import type { Shift } from "@shared/schema";
import { timeStringToMinutes } from "@shared/timekeeping";

type ScheduledTime = Pick<Shift, "employeeId" | "startTime" | "endTime" | "status">;

// Schedule the full shift on its start date, including Sunday nights. Equal
// times mean a full day, just as in the shift editor and overlap checks.
export function shiftMinutes(startTime: string, endTime: string) {
  const difference = timeStringToMinutes(endTime) - timeStringToMinutes(startTime);
  return difference > 0 ? difference : difference + 1440;
}

export function scheduledMinutes(shift: ScheduledTime) {
  return shift.status === "cancelled" ? 0 : shiftMinutes(shift.startTime, shift.endTime);
}

export function formatScheduledHours(minutes: number) {
  const hours = Math.floor(minutes / 60);
  return minutes % 60 ? `${hours}h ${minutes % 60}m` : `${hours}h`;
}

export function minutesByEmployee(shifts: readonly ScheduledTime[]) {
  const totals = new Map<number, number>();
  for (const shift of shifts) {
    totals.set(shift.employeeId, (totals.get(shift.employeeId) ?? 0) + scheduledMinutes(shift));
  }
  return totals;
}

export function projectedWeekMinutes(
  week: readonly (ScheduledTime & { id: number })[],
  draft: ScheduledTime,
  editingId?: number,
) {
  let minutes = scheduledMinutes(draft);
  for (const shift of week) {
    if (shift.employeeId === draft.employeeId && shift.id !== editingId) {
      minutes += scheduledMinutes(shift);
    }
  }
  return minutes;
}
