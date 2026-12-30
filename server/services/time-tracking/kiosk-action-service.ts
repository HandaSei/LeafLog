import { differenceInMinutes } from "date-fns";
import {
  calendarDay, endpointDelta, gapMinutes, localClock, matchScheduledPunch, minutesFromStart, possibleTimes, scheduleWindow, workZone,
} from "@shared/shift-time";
import {
  OFFLINE_ACTION_MAX_DRIFT_MS,
  isOpenSessionEntryType,
} from "@shared/timekeeping";
import { broadcastEntryUpdate } from "../../sse";
import { pool, storage as defaultStorage, DatabaseStorage } from "../../storage";
import type { Employee } from "@shared/schema";
import { autoCloseStaleSession } from "../../routes/auto-close";
import { toDateOnly } from "../../routes/utils";
import {
  getClockRoundingShiftRange,
  preservePunchOrder,
  roundClockAction,
} from "./clock-rounding";
import { canUsePaidPlanFeatures } from "../subscription-limits";
import { kioskEntry } from "../kiosk-data";

type KioskActionBody = {
  actionId?: string;
  ownerId?: number;
  employeeId?: unknown;
  type?: string;
  passcode?: string;
  notes?: string;
  offlineTimestamp?: string;
  deviceZone?: string;
};

type KioskActionResult = {
  status: number;
  body: unknown;
};

const result = (status: number, body: unknown): KioskActionResult => ({ status, body });

export async function handleKioskAction(body: KioskActionBody, ownerAccountId: number): Promise<KioskActionResult> {
  const { employeeId, type, passcode, notes, offlineTimestamp } = body;
  if (!employeeId || !type || !passcode) {
    return result(400, { message: "Employee ID, action type, and passcode are required" });
  }

  const employeeIdNum = Number(employeeId);
  if (body.ownerId !== undefined && body.ownerId !== ownerAccountId) {
    return result(403, { code: "WRONG_BUSINESS", message: "Sign in to the original business to sync." });
  }
  if (!Number.isSafeInteger(employeeIdNum) || !["clock-in", "clock-out", "break-start", "break-end"].includes(type)
      || (notes != null && typeof notes !== "string")) {
    return result(400, { message: "Invalid clock action" });
  }
  const emp = await defaultStorage.getEmployee(employeeIdNum);
  if (!emp || emp.ownerAccountId !== ownerAccountId) return result(404, { message: "Employee not found" });
  if (emp.status !== "active" || emp.hiddenFromSteepin) {
    return result(403, { code: "ARCHIVED", message: "Employee is archived" });
  }

  if (emp.accessCode !== passcode) {
    return result(401, { code: "INVALID_PIN", message: "Invalid passcode" });
  }

  const actionTime = offlineTimestamp ? new Date(offlineTimestamp) : new Date();
  if (Number.isNaN(actionTime.getTime())) {
    return result(400, { message: "Invalid offline timestamp" });
  }

  if (offlineTimestamp && Math.abs(actionTime.getTime() - Date.now()) > OFFLINE_ACTION_MAX_DRIFT_MS) {
    return result(400, { code: "OFFLINE_EXPIRED", message: "Offline timestamp too far from current time" });
  }

  const { actionId } = body;
  if (actionId !== undefined && (typeof actionId !== "string" || !/^[a-zA-Z0-9_-]{12,96}$/.test(actionId))) {
    return result(400, { message: "Invalid action ID" });
  }
  const deviceZone = typeof body.deviceZone === "string" ? body.deviceZone : undefined;
  await autoCloseStaleSession(employeeIdNum);
  // Even a legacy clock-in without a new note can move a previous clock-out note.
  if (!actionId && !notes?.trim() && type !== "clock-in") {
    return recordAction(emp, type, notes, actionTime, deviceZone, defaultStorage, broadcastEntryUpdate);
  }

  const client = await pool.connect();
  const events: Parameters<typeof broadcastEntryUpdate>[] = [];
  try {
    await client.query("BEGIN");
    const receipt = actionId && await client.query(
      `INSERT INTO kiosk_action_receipts (owner_account_id, action_id, employee_id, action_type)
       VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING RETURNING action_id`,
      [ownerAccountId, actionId, employeeIdNum, type],
    );
    if (receipt && !receipt.rows.length) {
      const previous = await client.query(
        "SELECT employee_id, action_type FROM kiosk_action_receipts WHERE owner_account_id = $1 AND action_id = $2",
        [ownerAccountId, actionId],
      );
      await client.query("ROLLBACK");
      const prior = previous.rows[0];
      return prior?.employee_id === employeeIdNum && prior.action_type === type
        ? result(200, { alreadyRecorded: true })
        : result(409, { message: "Clock action ID conflict" });
    }
    const outcome = await recordAction(emp, type, notes, actionTime, deviceZone, new DatabaseStorage(client),
      (...event) => { events.push(event); });
    await client.query(outcome.status === 201 ? "COMMIT" : "ROLLBACK");
    if (outcome.status === 201) for (const event of events) broadcastEntryUpdate(...event);
    return outcome;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

async function recordAction(
  emp: Employee, type: string, notes: string | undefined,
  actionTime: Date, deviceZone: string | undefined, storage: DatabaseStorage, publish: typeof broadcastEntryUpdate,
): Promise<KioskActionResult> {
  const employeeIdNum = emp.id;
  const connection = storage.connection;
  let notificationsChanged = false;
  // Keep an immutable copy even when notifications are disabled or the
  // time entry is later edited, removed, or converted into an unpaid break.
  const saveNote = async (entryId: number, entryDate: string, originalId = entryId, notifyNotes?: boolean) => {
    if (!notes?.trim() || !emp.ownerAccountId) return;
    const { rows } = await connection.query<{ id: number }>(
      `INSERT INTO employee_notes (employee_id, entry_key, linked_key, entry_date, timestamp, type, body)
       SELECT $1, $2, COALESCE(restored_from_id, id), $3, $4, $5, $6
       FROM time_entries WHERE id = $7 AND employee_id = $1 RETURNING id`,
      [emp.id, originalId, entryDate, actionTime, type, notes.trim(), entryId],
    );
    if (!rows.length) throw new Error("Note entry unavailable");
    if (notifyNotes ?? (await storage.getNotificationSettings(emp.ownerAccountId)).notifyNotes) {
      const action = type === "clock-in" ? "clocked in" : type === "clock-out" ? "clocked out" : type === "break-start" ? "started break" : "ended break";
      await storage.createNotification({
        accountId: emp.ownerAccountId, type: "employee-note", title: "Employee Note",
        message: `${emp.name} ${action} with a note.`,
        data: JSON.stringify({ employeeId: emp.id, entryId, entryDate, noteId: rows[0].id }),
      });
      notificationsChanged = true;
    }
  };
  const account = emp.ownerAccountId ? await storage.getAccount(emp.ownerAccountId) : undefined;
  const timezone = workZone(account?.timezone, deviceZone);
  let date = localClock(actionTime, timezone).date;
  let previousTime: Date | undefined;
  if (type !== "clock-in") {
    const openDate = await storage.getOpenSessionDate(employeeIdNum);
    if (openDate) {
      date = openDate;
    } else {
      return result(409, { message: `Cannot ${type}: no active shift found` });
    }

    const sessionStartRow = await connection.query(
      `SELECT timestamp FROM time_entries
       WHERE employee_id = $1 AND entry_date = $2 AND type = 'clock-in'
       ORDER BY timestamp DESC LIMIT 1`,
      [employeeIdNum, openDate],
    );
    const sessionStartTs = sessionStartRow.rows[0]?.timestamp;
    const sessionEntries = sessionStartTs
      ? await connection.query<{ type: string; timestamp: Date }>(
          `SELECT type, timestamp FROM time_entries
           WHERE employee_id = $1 AND timestamp >= $2
           ORDER BY timestamp ASC, id ASC`,
          [employeeIdNum, sessionStartTs],
        )
      : { rows: [] };
    const types = sessionEntries.rows.map((row) => row.type);
    const lastEntry = sessionEntries.rows.at(-1);
    const lastType = lastEntry?.type ?? null;
    if (lastEntry) previousTime = new Date(lastEntry.timestamp);

    if (type === "clock-out" && (lastType === "clock-out" || !types.includes("clock-in"))) {
      return result(409, { message: "Cannot clock out: employee is not clocked in" });
    }
    if (type === "break-start" && lastType !== "clock-in" && lastType !== "break-end") {
      return result(409, { message: "Cannot start break: employee is not in an active shift or already on break" });
    }
    if (type === "break-end" && lastType !== "break-start") {
      return result(409, { message: "Cannot end break: employee is not on break" });
    }
  }

  if (type === "clock-in") {
    const existingOpenDate = await storage.getOpenSessionDate(employeeIdNum);
    if (existingOpenDate) {
      const todayStr = date;
      let shouldAutoClose = false;
      let autoCloseTime: Date;
      let autoCloseDate: string;

      if (existingOpenDate !== todayStr) {
        shouldAutoClose = true;
        autoCloseDate = existingOpenDate;
        const lastMinute = possibleTimes(existingOpenDate, "23:59", timezone).at(-1);
        if (!lastMinute) return result(409, { message: "Please review the previous open shift before clocking in." });
        autoCloseTime = new Date(lastMinute.getTime() + 59000);
      } else {
        const shiftsToday = await storage.getShiftsByEmployeeAndDate(employeeIdNum, todayStr);
        const windows = shiftsToday.map(shift => scheduleWindow(shift, timezone)).filter(w => w !== null);
        const immediateShift = windows.find(window => {
          const diff = -endpointDelta(actionTime, window.starts);
          return diff >= -5 && diff <= 15;
        });
        if (immediateShift) {
          const isProximityPair = windows.some(other => {
            const gap = gapMinutes(immediateShift, other);
            return gap >= 0 && gap < 20;
          });
          if (!isProximityPair) {
            shouldAutoClose = true;
            autoCloseDate = todayStr;
            autoCloseTime = actionTime;
          }
        }
      }

      if (shouldAutoClose) {
        await storage.createTimeEntryManual(
          employeeIdNum,
          "clock-out",
          autoCloseDate!,
          autoCloseTime!,
          null,
          "auto-closed",
          false,
          "auto-close",
        );
        publish(employeeIdNum, {
          type: "clock-out",
          timestamp: autoCloseTime!.toISOString(),
          source: "auto-close",
          accountId: emp.ownerAccountId ?? undefined,
          date: autoCloseDate!,
        });
      }
    }
  }

  if (type === "clock-in") {
    const lastClockOut = await storage.getLastClockOutForEmployee(employeeIdNum);
    if (lastClockOut) {
      const lastClockOutDate = toDateOnly(lastClockOut.date as string | Date);
      previousTime = new Date(lastClockOut.timestamp);
      const minutesSince = differenceInMinutes(actionTime, previousTime);
      if (minutesSince < 2) {
        const previous = await connection.query<{ id: number }>(
          `SELECT id FROM time_entries WHERE employee_id = $1 AND entry_date = $2 AND type = 'clock-in'
           AND timestamp <= $3 ORDER BY timestamp DESC, id DESC LIMIT 1`,
          [emp.id, lastClockOutDate, lastClockOut.timestamp],
        );
        const linkedId = previous.rows[0]?.id ?? lastClockOut.id;
        await saveNote(linkedId, lastClockOutDate, lastClockOut.id);
        await relinkClockOutNotes(storage, emp.id, lastClockOut.id, linkedId);
        await storage.deleteTimeEntry(lastClockOut.id);
        publish(employeeIdNum, {
          type: "delete",
          timestamp: actionTime.toISOString(),
          source: "auto-reclock",
          notesChanged: true,
          notificationsChanged,
          accountId: emp.ownerAccountId ?? undefined,
          date: lastClockOutDate,
        });
        return result(201, { reClockHandled: true, action: "reopen", entryId: lastClockOut.id });
      } else if (minutesSince <= 10) {
        const start = await storage.createTimeEntryManual(
          employeeIdNum,
          "break-start",
          lastClockOutDate,
          new Date(lastClockOut.timestamp),
          null,
          null,
          true,
          "auto-reclock",
        );
        const entry = await storage.createTimeEntryManual(
          employeeIdNum,
          "break-end",
          lastClockOutDate,
          actionTime,
          null,
          null,
          true,
          "auto-reclock",
        );
        await saveNote(entry.id, lastClockOutDate);
        await relinkClockOutNotes(storage, emp.id, lastClockOut.id, start.id);
        await storage.deleteTimeEntry(lastClockOut.id);
        publish(employeeIdNum, {
          type: "break-end",
          timestamp: actionTime.toISOString(),
          source: "auto-reclock",
          notesChanged: true,
          notificationsChanged,
          accountId: emp.ownerAccountId ?? undefined,
          date: lastClockOutDate,
        });
        return result(201, {
          reClockHandled: true,
          action: "unpaid-break",
          gapMinutes: minutesSince,
          entryId: entry.id,
        });
      }
    }
  }

  const roundingEnabled = account?.roundClockTimesEnabled === true && canUsePaidPlanFeatures(account);
  let rounding: ReturnType<typeof roundClockAction> | undefined;
  let entryActionTime = actionTime;
  if (roundingEnabled) {
    if (type === "clock-in" || type === "clock-out") {
      const { from, to } = getClockRoundingShiftRange(type, actionTime, timezone);
      const shifts = await storage.getShiftsByEmployeeAndDateRange(employeeIdNum, from, to);
      rounding = roundClockAction({ type, actionTime, timezone, shifts, previousTime });
      entryActionTime = rounding.timestamp;
    } else {
      // Immediate break actions can follow a clock-in that was rounded into the future.
      entryActionTime = preservePunchOrder(actionTime, actionTime, previousTime);
    }
  }
  if (type === "clock-in") date = localClock(entryActionTime, timezone).date;
  const entry = await storage.createTimeEntryManual(employeeIdNum, type, date, entryActionTime, null, null, false, "employee");

  if (emp.ownerAccountId) {
    const settings = await storage.getNotificationSettings(emp.ownerAccountId);
    await saveNote(entry.id, date, entry.id, settings.notifyNotes);
    const today = localClock(entryActionTime, timezone).date;
    const yesterday = calendarDay(today, -1);

    const recentEntriesInWindow = async (entryType: string): Promise<Date[]> => {
      const since = new Date(entryActionTime.getTime() - 36 * 60 * 60 * 1000);
      const rows = await connection.query(
        `SELECT timestamp FROM time_entries
         WHERE employee_id = $1 AND type = $2 AND id <> $3 AND timestamp >= $4`,
        [employeeIdNum, entryType, entry.id, since.toISOString()],
      );
      return rows.rows.map((row: any) => new Date(row.timestamp));
    };

    const checkIn = type === "clock-in" && settings.notifyLate;
    const checkOut = type === "clock-out" && settings.notifyEarlyClockOut;
    if (checkIn || checkOut) {
      const shifts = [];
      for (const day of new Set(checkIn ? [today, yesterday] : [date, today, yesterday])) {
        const daily = await storage.getShiftsByEmployeeAndDate(employeeIdNum, day);
        for (const shift of daily) shifts.push({ ...shift, date: day });
      }
      const action = checkIn ? "clock-in" : "clock-out";
      const match = matchScheduledPunch(entryActionTime, action, shifts, timezone);
      if (match) {
        const { shift, window, delta } = match;
        const minutes = checkIn ? delta : -delta;
        const threshold = checkIn ? settings.lateThresholdMinutes : settings.earlyClockOutThresholdMinutes;
        if (minutes > threshold) {
          const prior = await recentEntriesInWindow(action);
          const alreadyRecorded = prior.some(time => {
            const off = minutesFromStart(time, window);
            if (off === null) return false;
            return checkIn ? off >= -30 && off <= window.minutes : off >= 0 && off <= window.minutes + 60;
          });
          if (!alreadyRecorded) {
            await storage.createNotification({
              accountId: emp.ownerAccountId,
              type: checkIn ? "employee-late" : "early-clock-out",
              title: checkIn ? "Late Clock-In" : "Early Clock-Out",
              message: checkIn
                ? `${emp.name} clocked in ${minutes} minutes after their scheduled shift start (${shift.startTime.slice(0, 5)}).`
                : `${emp.name} clocked out ${minutes} minutes before their scheduled shift end (${shift.endTime.slice(0, 5)}).`,
              data: JSON.stringify({ employeeId: emp.id, shiftId: shift.id, entryId: entry.id, entryDate: date }),
            });
            notificationsChanged = true;
          }
        }
      }
    }
  }

  publish(employeeIdNum, {
    type: entry.type,
    timestamp: entry.timestamp instanceof Date ? entry.timestamp.toISOString() : String(entry.timestamp),
    source: "employee",
    notesChanged: !!notes?.trim(),
    notificationsChanged,
    accountId: emp.ownerAccountId ?? undefined,
    date,
  });

  let updatedEntries = await storage.getTimeEntriesByEmployeeAndDate(employeeIdNum, date);
  const lastTypeAfter = updatedEntries.length > 0 ? updatedEntries[updatedEntries.length - 1].type : null;
  if (!isOpenSessionEntryType(lastTypeAfter)) {
    const openDateAfter = await storage.getOpenSessionDate(employeeIdNum);
    if (openDateAfter && openDateAfter !== date) {
      updatedEntries = await storage.getTimeEntriesByEmployeeAndDate(employeeIdNum, openDateAfter);
    }
  }

  return result(201, { ...kioskEntry(entry), entries: updatedEntries.map(kioskEntry), ...(rounding ? { rounding } : {}) });
}

async function relinkClockOutNotes(storage: DatabaseStorage, employeeId: number, oldId: number, nextId: number) {
  await storage.connection.query(
    `UPDATE employee_notes n SET linked_key = COALESCE(next.restored_from_id, next.id)
     FROM time_entries prev, time_entries next
     WHERE prev.id = $1 AND next.id = $2 AND n.employee_id = $3
       AND n.linked_key = COALESCE(prev.restored_from_id, prev.id)`,
    [oldId, nextId, employeeId],
  );
}
