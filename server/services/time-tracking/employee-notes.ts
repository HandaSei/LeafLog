import type { Pool, PoolClient } from "pg";
import type { EmployeeNote, Notification } from "@shared/schema";
import { noteActionLabel, parseAlertData } from "@shared/employee-notes";

type Connection = Pool | PoolClient;

// Do not derive authorship from the current source after enrollment: any
// time correction can change that field to "manager".
export async function migrateEmployeeNotes(db: Pool) {
  await db.query("ALTER TABLE time_entries ADD COLUMN IF NOT EXISTS restored_from_id integer");
  await db.query("ALTER TABLE IF EXISTS timesheet_backups ADD COLUMN IF NOT EXISTS notes_snapshot text");
  await db.query(`CREATE TABLE IF NOT EXISTS employee_notes (
    id integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY,
    employee_id integer NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
    entry_key integer NOT NULL, linked_key integer NOT NULL, entry_date date NOT NULL,
    timestamp timestamp NOT NULL, type text NOT NULL, body text NOT NULL,
    resolved boolean NOT NULL DEFAULT false, hidden boolean NOT NULL DEFAULT false
  )`);
  await db.query("CREATE UNIQUE INDEX IF NOT EXISTS employee_notes_origin_idx ON employee_notes (employee_id, entry_key, type)");
  await db.query("CREATE INDEX IF NOT EXISTS employee_notes_date_idx ON employee_notes (employee_id, entry_date)");
  await db.query("CREATE INDEX IF NOT EXISTS time_entries_restored_idx ON time_entries (restored_from_id) WHERE restored_from_id IS NOT NULL");
  // Only scan historical records once. The marker and backfill commit together.
  await db.query("CREATE TABLE IF NOT EXISTS leaflog_migrations (name text PRIMARY KEY)");
  const client = await db.connect();
  try {
    await client.query("BEGIN");
    const marker = await client.query("INSERT INTO leaflog_migrations VALUES ('employee-notes-v1') ON CONFLICT DO NOTHING RETURNING name");
    if (marker.rows.length) {
      await recoverNotifiedNotes(client);
      await backfillPunchNotes(client);
    }
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

// A prior time edit may have changed the source to "manager". Match the
// original message by business, worker and punch. Never guess from a name.
async function recoverNotifiedNotes(client: PoolClient) {
  let afterId = 0;
  for (;;) {
    const result = await client.query<{ id: number; data: string; message: string; account_id: number }>(
      `SELECT id, data, message, account_id FROM notifications
       WHERE id > $1 AND type = 'employee-note' AND data IS NOT NULL ORDER BY id LIMIT 500`, [afterId],
    );
    if (!result.rows.length) return;
    afterId = result.rows[result.rows.length - 1].id;
    const alerts = result.rows.flatMap(row => {
      const data = parseAlertData(row.data);
      const match = row.message.match(/ (?:clocked in|clocked out|started break|ended break) with note: "([\s\S]+)"$/);
      if (!match || !data?.entryId) return [];
      return [{ owner: row.account_id, employee: data.employeeId, entry: data.entryId, body: match[1] }];
    });
    if (!alerts.length) continue;
    await client.query(`
      INSERT INTO employee_notes(employee_id, entry_key, linked_key, entry_date, timestamp, type, body, hidden)
      SELECT t.employee_id, t.id, t.id, t.entry_date, t.timestamp, t.type, a.body,
             NULLIF(btrim(t.notes), '') IS NULL
      FROM jsonb_to_recordset($1::jsonb) AS a(owner int, employee int, entry int, body text)
      JOIN time_entries t ON t.id = a.entry AND t.employee_id = a.employee
      JOIN employees e ON e.id = t.employee_id AND e.owner_account_id = a.owner
      ON CONFLICT DO NOTHING`, [JSON.stringify(alerts)]);
  }
}

export async function backfillPunchNotes(db: Connection, employeeIds?: number[]) {
  await db.query(`
    INSERT INTO employee_notes(employee_id, entry_key, linked_key, entry_date, timestamp, type, body)
    SELECT employee_id, COALESCE(restored_from_id, id), COALESCE(restored_from_id, id),
           entry_date, timestamp, type, notes
    FROM time_entries WHERE source = 'employee' AND NULLIF(btrim(notes), '') IS NOT NULL
      AND NOT (type = 'clock-out' AND notes ~ '^auto-closed( after [0-9]+h)?$')
      AND ($1::int[] IS NULL OR employee_id = ANY($1))
    ON CONFLICT DO NOTHING`, [employeeIds ?? null]);
  // Move only exact copies out of the editable manager field. A manager's
  // separate comment on an old employee punch must stay where it was.
  await db.query(`
    UPDATE time_entries t SET notes = NULL FROM employee_notes n
    WHERE t.employee_id = n.employee_id AND COALESCE(t.restored_from_id, t.id) = n.entry_key
      AND n.type = t.type AND (n.body = t.notes OR n.body = btrim(t.notes))
      AND ($1::int[] IS NULL OR t.employee_id = ANY($1))`, [employeeIds ?? null]);
}

export async function getEmployeeNotes(db: Connection, ownerId: number, from: string, to: string, includeHidden: boolean) {
  const result = await db.query<Omit<EmployeeNote, "timestamp"> & { timestamp: Date }>(`
    SELECT n.id, n.employee_id AS "employeeId", n.entry_date::text AS "entryDate",
           n.timestamp, n.type, n.body, n.resolved, n.hidden, t.id AS "entryId"
    FROM employee_notes n
    JOIN employees e ON e.id = n.employee_id
    LEFT JOIN time_entries t ON t.employee_id = n.employee_id
      AND (t.id = n.linked_key OR t.restored_from_id = n.linked_key)
    WHERE e.owner_account_id = $1 AND e.status = 'active' AND e.hidden_from_steepin IS NOT TRUE
      AND n.entry_date BETWEEN $2 AND $3 AND ($4 OR NOT n.hidden)
    ORDER BY n.timestamp, n.id`, [ownerId, from, to, includeHidden]);
  return result.rows;
}

// Use the protected original for previews, not stale text embedded in older
// alerts. Load all previews together and apply the same limits as Timesheets.
export async function withNotePreviews(db: Connection, ownerId: number, alerts: Notification[], cutoff: string | null) {
  const refs = alerts.flatMap(alert => {
    if (alert.type !== "employee-note") return [];
    const data = parseAlertData(alert.data);
    if (!data || (!data.noteId && !data.entryId)) return [];
    return [{ alert: alert.id, employee: data.employeeId, note: data.noteId, entry: data.entryId }];
  });
  const { rows } = await db.query<{
    alert: number; name: string; type: string; hidden: boolean; resolved: boolean; body: string | null;
  }>(`
    SELECT a.alert, e.name, n.type, n.hidden, n.resolved, CASE WHEN NOT n.hidden THEN n.body END AS body
    FROM jsonb_to_recordset($1::jsonb) AS a(alert int, employee int, note int, entry int)
    JOIN employees e ON e.id = a.employee AND e.owner_account_id = $2
    JOIN employee_notes n ON n.employee_id = e.id
      AND (n.id = a.note OR (a.note IS NULL AND n.entry_key = a.entry))
    WHERE e.status = 'active' AND e.hidden_from_steepin IS NOT TRUE
      AND ($3::date IS NULL OR n.entry_date >= $3)`, [JSON.stringify(refs), ownerId, cutoff]);
  const byAlert = new Map(rows.map(row => [row.alert, row]));
  return alerts.map(alert => {
    if (alert.type !== "employee-note") return alert;
    const note = byAlert.get(alert.id);
    if (!note) return { ...alert, message: "This note is no longer available." };
    const status = [note.resolved && "Resolved", note.hidden && "Hidden"].filter(Boolean).join(", ");
    return {
      ...alert,
      title: status ? `Employee Note (${status})` : alert.title,
      message: `${note.name} · ${noteActionLabel(note.type)}${note.body ? "\n" + note.body : ""}`,
    };
  });
}
