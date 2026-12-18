import type { Router } from "express";
import { isMatch } from "date-fns";
import { isTimesheetAlert, parseAlertData, parseNoteChange, type TimesheetTarget } from "@shared/employee-notes";
import { requireRole } from "../auth";
import { pool } from "../storage";
import { broadcastManagerUpdate } from "../sse";
import { getRinseLimitedDateRange, getRinseTimesheetHistoryCutoff } from "../services/subscription-limits";
import { getEmployeeNotes } from "../services/time-tracking/employee-notes";
import { getDateRangeQuery } from "./utils";

const managers = requireRole("manager", "admin");

export function registerEmployeeNoteRoutes(router: Router) {
  router.get("/api/employee-notes", managers, async (req, res) => {
    const owner = req.session.userId!;
    const range = getDateRangeQuery(req);
    if (!range || "error" in range || !isMatch(range.from, "yyyy-MM-dd") || !isMatch(range.to, "yyyy-MM-dd")) {
      return res.status(400).json({ message: "A valid date range is required." });
    }
    const dates = await getRinseLimitedDateRange(owner, range.from, range.to);
    if (dates.empty) return res.json([]);
    res.json(await getEmployeeNotes(pool, owner, dates.from, dates.to, req.query.includeHidden === "true"));
  });

  router.patch("/api/employee-notes/:id", managers, async (req, res) => {
    const owner = req.session.userId!;
    const id = Number(req.params.id);
    const change = parseNoteChange(req.body);
    if (!Number.isSafeInteger(id) || id < 1 || id > 2147483647 || !change) {
      return res.status(400).json({ message: "Only note visibility or resolution can change." });
    }
    const cutoff = await getRinseTimesheetHistoryCutoff(owner);
    const { rows } = await pool.query(
      `UPDATE employee_notes n SET resolved = COALESCE($1, n.resolved), hidden = COALESCE($2, n.hidden)
       FROM employees e WHERE n.id = $3 AND n.employee_id = e.id AND e.owner_account_id = $4
         AND e.status = 'active' AND e.hidden_from_steepin IS NOT TRUE
         AND ($5::date IS NULL OR n.entry_date >= $5)
       RETURNING n.id, n.resolved, n.hidden`,
      ["resolved" in change ? change.resolved : null, "hidden" in change ? change.hidden : null, id, owner, cutoff],
    );
    if (!rows.length) return res.status(404).json({ message: "Note no longer available." });
    broadcastManagerUpdate(owner, { type: "notes-changed" });
    res.json(rows[0]);
  });

  // Resolve from the stored alert, never a caller-supplied business, worker or URL.
  router.get("/api/notifications/:id/timesheet", managers, async (req, res) => {
    const owner = req.session.userId!;
    const id = Number(req.params.id);
    const unavailable = () => res.status(404).json({ message: "This timesheet is no longer available." });
    if (!Number.isSafeInteger(id) || id < 1 || id > 2147483647) return unavailable();
    const alert = (await pool.query<{ type: string; data: string }>(
      "SELECT type, data FROM notifications WHERE id = $1 AND account_id = $2", [id, owner],
    )).rows[0];
    const data = parseAlertData(alert?.data);
    if (!data || !isTimesheetAlert(alert.type)) {
      return unavailable();
    }
    const { employeeId, entryId, noteId, shiftId } = data;
    const { rows } = await pool.query<{
      date: string | null; entryId: number | null; noteId: number | null; shiftDate: string | null;
    }>(`
      SELECT t.entry_date::text AS date, t.id AS "entryId", n.id AS "noteId", s.date::text AS "shiftDate"
      FROM employees e
      LEFT JOIN employee_notes n ON n.employee_id = e.id AND $5
        AND (n.id = $4 OR ($4::integer IS NULL AND n.entry_key = $3))
      LEFT JOIN time_entries t ON t.employee_id = e.id
        AND (t.id = COALESCE(n.linked_key, $3) OR t.restored_from_id = COALESCE(n.linked_key, $3))
      LEFT JOIN shifts s ON s.employee_id = e.id AND s.id = $6
      WHERE e.id = $1 AND e.owner_account_id = $2 AND e.status = 'active' AND e.hidden_from_steepin IS NOT TRUE
      LIMIT 1`, [employeeId, owner, entryId, noteId, alert.type === "employee-note", shiftId]);
    const match = rows[0];
    if (!match || (entryId && !match.entryId)) return unavailable();
    const date = match.date ?? match.shiftDate ?? data.entryDate;
    if (!date || !isMatch(date, "yyyy-MM-dd")) return unavailable();
    const cutoff = await getRinseTimesheetHistoryCutoff(owner);
    if (cutoff && date < cutoff) return unavailable();
    const target: TimesheetTarget = { employeeId, date, entryId: match.entryId, noteId: match.noteId ?? undefined };
    res.json(target);
  });
}
