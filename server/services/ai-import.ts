import type { PoolClient } from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import { shifts, type Shift } from "@shared/schema";
import { calendarDay, gapMinutes, overlaps, scheduleWindow, validZone, workZone } from "@shared/shift-time";
import { validateImport, type ImportBatch } from "@shared/ai-import";
import { DatabaseStorage, pool } from "../storage";
import { broadcastEntryUpdate, broadcastManagerUpdate } from "../sse";
import { AI_IMPORT_BACKUP_LABEL, getRinseHistoryCutoffDate, isRinseAccountId } from "./subscription-limits";
import { ImportError } from "./ai-provider";

type Person = { id: number; color: string; role: string };
type Issues = Record<number, string>;
type Punch = { employeeId: number; date: string; type: string; timestamp: Date };

async function checkExisting(
  client: PoolClient, batch: ImportBatch, ids: number[], issues: Issues,
  windows: ReturnType<typeof validateImport>["windows"],
) {
  const { rows, week, zone } = batch;
  if (batch.kind === "schedule") {
    const existing = await client.query<Pick<Shift, "employeeId" | "date" | "startTime" | "endTime">>(
      `SELECT employee_id AS "employeeId", date::text, start_time AS "startTime", end_time AS "endTime"
       FROM shifts WHERE employee_id = ANY($1) AND date BETWEEN $2 AND $3`,
      [ids, calendarDay(week, -1), calendarDay(week, 7)],
    );
    for (const shift of existing.rows) {
      const current = scheduleWindow(shift, zone);
      rows.forEach((row, i) => {
        if (row.employeeId !== shift.employeeId || issues[i]) return;
        if (!current || overlaps(current, windows[i])) issues[i] = "Check an existing shift on " + shift.date + ".";
        else if (row.date === shift.date && gapMinutes(current, windows[i]) < 20) {
          issues[i] = "Less than 20 minutes from an existing shift. Add it manually to confirm.";
        }
      });
    }
    return;
  }

  // Existing workdays are never replaced. Include the adjacent dates to
  // detect overnight entries, including a previous shift still in progress.
  const dates = new Set<string>();
  for (const row of rows) {
    for (const n of [-1, 0, 1]) dates.add(calendarDay(row.date, n));
  }
  const punches = await client.query<Punch>(
    `SELECT employee_id AS "employeeId", entry_date::text AS date, type, timestamp
     FROM time_entries WHERE employee_id = ANY($1) AND entry_date = ANY($2::date[])
     AND type <> 'shift-reopened' ORDER BY timestamp, id`, [ids, [...dates]],
  );
  const byDay = new Map<string, Punch[]>();
  for (const item of punches.rows) {
    const key = item.employeeId + ":" + item.date;
    const day = byDay.get(key) ?? [];
    day.push(item);
    byDay.set(key, day);
  }
  rows.forEach(({ employeeId, date }, i) => {
    const prefix = employeeId + ":";
    const previous = byDay.get(prefix + calendarDay(date, -1))?.at(-1);
    const next = byDay.get(prefix + calendarDay(date, 1))?.[0];
    if (byDay.has(prefix + date)) issues[i] = "This employee already has entries on this day.";
    else if ((previous && (previous.type !== "clock-out" || previous.timestamp >= windows[i].start)) ||
        (next && next.timestamp <= windows[i].end)) issues[i] = "Check an adjacent overnight or open shift.";
  });
}

async function insertBatch(
  client: PoolClient, owner: number, batch: ImportBatch, people: Map<number, Person>,
  colors: Map<string, string>, times: ReturnType<typeof validateImport>["times"], rinse: boolean,
) {
  if (batch.kind === "schedule") {
    const data = batch.rows.map(row => ({
      employeeId: row.employeeId, date: row.date, startTime: row.start, endTime: row.end,
      role: row.role || null, notes: row.notes || null,
      color: colors.get(row.role) || people.get(row.employeeId)!.color || "#9CA3AF",
    }));
    return drizzle(client).insert(shifts).values(data).returning();
  }
  const storage = new DatabaseStorage(client);
  const backup = await storage.createTimesheetBackup(owner, AI_IMPORT_BACKUP_LABEL);
  if (rinse) {
    await client.query("DELETE FROM timesheet_backups WHERE owner_account_id = $1 AND id <> $2", [owner, backup.id]);
  }
  const entries = batch.rows.flatMap(({ employeeId, date, role, notes }, i) => {
    const base = { employeeId, date };
    const { start, end, breaks } = times[i];
    return [
      { ...base, type: "clock-in", timestamp: start, role: role || null, notes: notes || null },
      ...breaks.flatMap(b => [
        { ...base, type: "break-start", timestamp: b.from, isUnpaid: b.isUnpaid },
        { ...base, type: "break-end", timestamp: b.to },
      ]),
      { ...base, type: "clock-out", timestamp: end!, role: role || null },
    ];
  });
  await storage.batchCreateTimeEntries(entries);
  return [];
}

export async function reviewBatch(owner: number, accountZone: string | null, batch: ImportBatch, save: boolean) {
  const { rows, week, zone, kind } = batch;
  if (!validZone(zone) || zone !== workZone(accountZone, zone)) {
    throw new ImportError("The business timezone changed. Reopen the import.", 409);
  }
  if (kind === "schedule" && new Date(week + "T00:00:00Z").getUTCDay() !== 1) {
    throw new ImportError("Select a week beginning on Monday.");
  }
  const { issues, windows, times } = validateImport(batch);
  if (Object.keys(issues).length) return { issues };
  const ids = [...new Set(rows.map(r => r.employeeId))];
  const rinse = kind === "timesheets" && await isRinseAccountId(owner);
  const cutoff = rinse ? getRinseHistoryCutoffDate() : null;
  const client = await pool.connect();
  let saved: Shift[];
  try {
    await client.query("BEGIN");
    if (save) await client.query("SELECT pg_advisory_xact_lock(826341, $1::int)", [owner]);
    const employees = await client.query<Person>(
      `SELECT id, color, role FROM employees WHERE owner_account_id = $1 AND id = ANY($2)
       AND status = 'active' AND hidden_from_steepin IS NOT TRUE ORDER BY id ${save ? "FOR UPDATE" : ""}`,
      [owner, ids],
    );
    const roles = await client.query<{ name: string; color: string }>(
      "SELECT name, color FROM custom_roles WHERE owner_account_id = $1", [owner],
    );
    const people = new Map(employees.rows.map(person => [person.id, person]));
    const colors = new Map(roles.rows.map(role => [role.name, role.color]));
    rows.forEach((row, i) => {
      const person = people.get(row.employeeId);
      if (!person) issues[i] = "Choose an active employee.";
      else if (cutoff && row.date < cutoff) issues[i] = "Outside the Rinse history limit.";
      else if (row.role && row.role !== person.role && !colors.has(row.role)) issues[i] = "Choose an existing role.";
    });
    if (!Object.keys(issues).length) await checkExisting(client, batch, ids, issues, windows);
    if (!save || Object.keys(issues).length) {
      await client.query("ROLLBACK");
      return { issues };
    }
    saved = await insertBatch(client, owner, batch, people, colors, times, rinse);
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
  if (kind === "schedule") {
    broadcastManagerUpdate(owner, { type: "shifts-changed", date: week, source: "manager" });
  } else {
    const timestamp = new Date().toISOString();
    broadcastManagerUpdate(owner, { type: "entries-changed", source: "manager" });
    for (const id of ids) broadcastEntryUpdate(id, { type: "import", timestamp, source: "manager" });
  }
  return { issues, created: rows.length, shifts: saved };
}
