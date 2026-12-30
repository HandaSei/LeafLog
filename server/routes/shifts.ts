import type { Router } from "express";
import { addDays, differenceInCalendarDays, format, parseISO } from "date-fns";
import { calendarDay, copiedScheduleWindow, gapMinutes, overlaps, scheduleWindow, workZone, type ShiftWindow } from "@shared/shift-time";
import { insertShiftSchema } from "@shared/schema";
import { scheduleOrderSchema } from "@shared/schedule-order";
import { requireAuth, requireRole } from "../auth";
import { pool, storage } from "../storage";
import { getDateRangeQuery, DATE_ONLY_RE, toDateOnly } from "./utils";
import { broadcastManagerUpdate } from "../sse";
import {
  assertCanUsePaidPlanFeature,
  PaidFeatureLimitError,
  sendPaidFeatureLimitError,
} from "../services/subscription-limits";

function scheduleZone(accountZone: string | null, deviceZone: unknown) {
  return workZone(accountZone, typeof deviceZone === "string" ? deviceZone : undefined);
}

async function checkTimes(
  employeeId: number, draft: { date: string; startTime: string; endTime: string },
  zone: string, excludeId?: number, warnProximity = false,
) {
  const proposed = scheduleWindow(draft, zone);
  if (!proposed) {
    return { status: 400, body: { message: "Invalid shift time. Check the date and any skipped hour when clocks move forward." } };
  }
  const shifts = await storage.getShiftsByEmployeeAndDateRange(
    employeeId, calendarDay(draft.date, -1), calendarDay(draft.date, 1),
  );
  let nearbyShift;
  for (const shift of shifts) {
    if (shift.id === excludeId) continue;
    const date = toDateOnly(shift.date);
    const existing = scheduleWindow({ ...shift, date }, zone);
    if (!existing) {
      // Do not assume a previously skipped local time is an empty slot.
      const wall = scheduleWindow({ ...shift, date }, "UTC");
      const draftWall = scheduleWindow(draft, "UTC");
      if (!wall || !draftWall || !overlaps(draftWall, wall)) continue;
      return { status: 409, body: { message: `Review the existing shift on ${date}: it includes a skipped clock time.` } };
    }
    if (overlaps(proposed, existing)) {
      return { status: 409, body: {
        message: `This shift overlaps with an existing shift on ${date} (${shift.startTime.slice(0, 5)} - ${shift.endTime.slice(0, 5)}) for this employee.`,
      } };
    }
    if (warnProximity && date === draft.date && !nearbyShift && gapMinutes(proposed, existing) < 20) {
      nearbyShift = { id: shift.id, startTime: shift.startTime.slice(0, 5), endTime: shift.endTime.slice(0, 5) };
    }
  }
  if (nearbyShift) {
    return { status: 409, body: {
      type: "proximity-warning", nearbyShift,
      message: `This shift is less than 20 minutes away from an existing shift (${nearbyShift.startTime} - ${nearbyShift.endTime}). Consider merging them into one shift instead.`,
    } };
  }
}

export function registerShiftRoutes(router: Router) {
  router.patch("/api/schedule/employee-order", requireRole("admin", "manager"), async (req, res) => {
    const change = scheduleOrderSchema.safeParse(req.body);
    if (!change.success) return res.status(400).json({ message: "Invalid employee order." });
    const accountId = req.session.userId!;
    if (!await storage.setScheduleOrder(accountId, change.data)) {
      return res.status(409).json({ message: "The team or its order changed. Reopen employee order and try again." });
    }
    broadcastManagerUpdate(accountId, { type: "employees-changed", source: "manager" });
    res.json({ employeeIds: change.data.employeeIds });
  });

  // === SHIFTS ===
  router.get("/api/shifts", requireAuth, async (req, res) => {
    const ownerAccountId = req.session.userId!;
    const range = getDateRangeQuery(req);
    if (range && "error" in range) return res.status(400).json({ message: range.error });
    if (range) {
      const shifts = await storage.getShiftsByDateRange(ownerAccountId, range.from, range.to);
      return res.json(shifts);
    }
    const allShifts = await storage.getShifts(ownerAccountId);
    res.json(allShifts);
  });

  router.post("/api/shifts/copy-week", requireRole("admin", "manager"), async (req, res) => {
    const { sourceWeekStart, targetWeekStart } = req.body;
    if (
      typeof sourceWeekStart !== "string" ||
      typeof targetWeekStart !== "string" ||
      !DATE_ONLY_RE.test(sourceWeekStart) ||
      !DATE_ONLY_RE.test(targetWeekStart)
    ) {
      return res.status(400).json({ message: "sourceWeekStart and targetWeekStart must be yyyy-MM-dd dates" });
    }

    const sourceStart = parseISO(sourceWeekStart);
    const targetStart = parseISO(targetWeekStart);
    if (Number.isNaN(sourceStart.getTime()) || Number.isNaN(targetStart.getTime())) {
      return res.status(400).json({ message: "Invalid week date" });
    }

    const sourceEnd = format(addDays(sourceStart, 6), "yyyy-MM-dd");
    const targetEnd = format(addDays(targetStart, 6), "yyyy-MM-dd");
    const offsetDays = differenceInCalendarDays(targetStart, sourceStart);
    if (offsetDays === 0) {
      return res.status(400).json({ message: "Source and target weeks must be different" });
    }

    try {
      await assertCanUsePaidPlanFeature(req.session.userId!, "Schedule copy");
    } catch (err) {
      if (err instanceof PaidFeatureLimitError) {
        return sendPaidFeatureLimitError(res, err);
      }
      throw err;
    }

    let copiedCount = 0;
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT pg_advisory_xact_lock(826341, $1::int)", [req.session.userId!]);

      const targetCount = await client.query<{ count: number }>(
        `SELECT COUNT(*)::int AS count
         FROM shifts s
         JOIN employees e ON e.id = s.employee_id
         WHERE e.owner_account_id = $1
           AND e.status = 'active'
           AND COALESCE(e.hidden_from_steepin, false) = false
           AND s.date >= $2
           AND s.date <= $3`,
        [req.session.userId!, targetWeekStart, targetEnd],
      );
      if ((targetCount.rows[0]?.count ?? 0) > 0) {
        await client.query("ROLLBACK");
        return res.status(409).json({ message: "The target week already has shifts. Clear those shifts before copying into it." });
      }

      const inserted = await client.query<{ employeeId: number; date: string; startTime: string; endTime: string }>(
        `INSERT INTO shifts (employee_id, date, start_time, end_time, status, notes, color, role)
         SELECT s.employee_id,
                (s.date + $4::int)::date,
                s.start_time,
                s.end_time,
                s.status,
                s.notes,
                s.color,
                s.role
         FROM shifts s
         JOIN employees e ON e.id = s.employee_id
         WHERE e.owner_account_id = $1
           AND e.status = 'active'
           AND COALESCE(e.hidden_from_steepin, false) = false
           AND s.date >= $2
           AND s.date <= $3
         ORDER BY s.date ASC, s.start_time ASC
         RETURNING employee_id AS "employeeId", date::text, start_time AS "startTime", end_time AS "endTime"`,
        [req.session.userId!, sourceWeekStart, sourceEnd, offsetDays],
      );

      if (inserted.rowCount === 0) {
        await client.query("ROLLBACK");
        return res.status(404).json({ message: "No active employee shifts found in the source week." });
      }
      // Check the actual target dates inside the copy transaction, never leave a partial week.
      const zone = scheduleZone(res.locals.accountZone, req.body.deviceZone);
      const windows = new Map<number, ShiftWindow[]>();
      for (const row of inserted.rows) {
        const window = copiedScheduleWindow(row, offsetDays, zone);
        const prior = windows.get(row.employeeId) ?? [];
        if (!window || prior.some(other => overlaps(window, other))) {
          await client.query("ROLLBACK");
          return res.status(409).json({
            message: `Clock change on or after ${row.date}: ${row.startTime.slice(0, 5)} - ${row.endTime.slice(0, 5)} would be invalid, change end day or overlap. No shifts were copied.`,
          });
        }
        prior.push(window);
        windows.set(row.employeeId, prior);
      }
      copiedCount = inserted.rowCount ?? 0;

      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK").catch(() => {});
      throw err;
    } finally {
      client.release();
    }

    const copiedShifts = await storage.getShiftsByDateRange(req.session.userId!, targetWeekStart, targetEnd);
    broadcastManagerUpdate(req.session.userId!, {
      type: "shifts-changed",
      date: targetWeekStart,
      source: "manager",
    });
    res.status(201).json({
      copied: copiedCount,
      shifts: copiedShifts,
      sourceWeekStart,
      targetWeekStart,
    });
  });

  router.get("/api/shifts/:id", requireAuth, async (req, res) => {
    const shift = await storage.getShift(Number(req.params.id), req.session.userId!);
    if (!shift) return res.status(404).json({ message: "Shift not found" });
    res.json(shift);
  });

  router.post("/api/shifts", requireRole("admin", "manager"), async (req, res) => {
    const parsed = insertShiftSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ message: parsed.error.issues[0].message });
    }
    const shiftData = parsed.data as {
      employeeId: number;
      date: string;
      startTime: string;
      endTime: string;
      [key: string]: any;
    };
    const emp = await storage.getEmployee(shiftData.employeeId);
    if (!emp || emp.ownerAccountId !== req.session.userId) {
      return res.status(403).json({ message: "Access denied" });
    }
    const issue = await checkTimes(shiftData.employeeId, shiftData, scheduleZone(res.locals.accountZone, req.body.deviceZone),
      req.body.excludeId ? Number(req.body.excludeId) : undefined, !req.body.allowProximity);
    if (issue) return res.status(issue.status).json(issue.body);
    const shift = await storage.createShift(shiftData);
    broadcastManagerUpdate(req.session.userId!, {
      type: "shifts-changed",
      employeeId: shift.employeeId,
      date: toDateOnly(shift.date),
      shiftId: shift.id,
      source: "manager",
    });
    res.status(201).json(shift);
  });

  router.patch("/api/shifts/:id", requireRole("admin", "manager"), async (req, res) => {
    const partial = insertShiftSchema.partial().safeParse(req.body);
    if (!partial.success) {
      return res.status(400).json({ message: partial.error.issues[0].message });
    }
    const existing = await storage.getShift(Number(req.params.id), req.session.userId!);
    if (!existing) return res.status(404).json({ message: "Shift not found" });
    const shiftPatch = partial.data as Partial<{
      employeeId: number;
      date: string;
      startTime: string;
      endTime: string;
      [key: string]: any;
    }>;
    const employeeId = shiftPatch.employeeId ?? existing.employeeId;
    if (employeeId !== existing.employeeId) {
      const target = await storage.getEmployee(employeeId);
      if (!target || target.ownerAccountId !== req.session.userId) {
        return res.status(403).json({ message: "Access denied" });
      }
    }
    const date = shiftPatch.date ?? existing.date;
    const startTime = shiftPatch.startTime ?? existing.startTime;
    const endTime = shiftPatch.endTime ?? existing.endTime;
    const issue = await checkTimes(employeeId, { date: toDateOnly(date), startTime, endTime },
      scheduleZone(res.locals.accountZone, req.body.deviceZone), existing.id);
    if (issue) return res.status(issue.status).json(issue.body);
    const shift = await storage.updateShift(Number(req.params.id), shiftPatch, req.session.userId!);
    if (shift) {
      broadcastManagerUpdate(req.session.userId!, {
        type: "shifts-changed",
        employeeId: shift.employeeId,
        date: toDateOnly(shift.date),
        shiftId: shift.id,
        source: "manager",
      });
    }
    res.json(shift);
  });

  router.delete("/api/shifts/:id", requireRole("admin", "manager"), async (req, res) => {
    const existing = await storage.deleteShift(Number(req.params.id), req.session.userId!);
    if (existing) {
      broadcastManagerUpdate(req.session.userId!, {
        type: "shifts-changed",
        employeeId: existing.employeeId,
        date: toDateOnly(existing.date),
        shiftId: existing.id,
        source: "manager",
      });
    }
    res.status(204).send();
  });
}
