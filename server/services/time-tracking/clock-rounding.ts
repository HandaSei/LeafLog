import type { Shift } from "@shared/schema";
import { calendarDay, localClock, scheduleWindow, validZone } from "@shared/shift-time";

const CLOCK_ROUNDING_WINDOW_MS = 5 * 60 * 1000;

type ClockAction = "clock-in" | "clock-out";
type ScheduledShift = Pick<Shift, "date" | "startTime" | "endTime">;

export function getClockRoundingShiftRange(type: ClockAction, actionTime: Date, timezone: string) {
  const zone = validZone(timezone) ? timezone : "UTC";
  const actual = actionTime.getTime();
  const firstDay = localClock(actual - CLOCK_ROUNDING_WINDOW_MS, zone).date;
  const lastDay = localClock(actual + CLOCK_ROUNDING_WINDOW_MS, zone).date;
  const from = type === "clock-in" ? firstDay : calendarDay(firstDay, -1);
  return { from, to: lastDay };
}

export function preservePunchOrder(candidate: Date, actionTime: Date, previousTime?: Date) {
  if (!previousTime || candidate.getTime() > previousTime.getTime()) return candidate;
  if (actionTime.getTime() > previousTime.getTime()) return actionTime;
  // Session readers require strict ordering even if the previous punch was rounded forward.
  return new Date(previousTime.getTime() + 1);
}

export function roundClockAction({
  type, actionTime, timezone, shifts, previousTime,
}: {
  type: ClockAction;
  actionTime: Date;
  timezone: string;
  shifts: readonly ScheduledShift[];
  previousTime?: Date;
}) {
  const actual = actionTime.getTime();
  const zone = validZone(timezone) ? timezone : "UTC";
  let match: { time: number; distance: number; shift: ScheduledShift } | undefined;
  for (const shift of shifts) {
    const window = scheduleWindow(shift, zone);
    if (!window) continue;
    // A real punch identifies the correct occurrence even if the schedule cannot.
    for (const endpoint of type === "clock-in" ? window.starts : window.ends) {
      const time = endpoint.getTime();
      const distance = Math.abs(time - actual);
      if (distance > CLOCK_ROUNDING_WINDOW_MS || (match && distance >= match.distance)) continue;
      match = { time, distance, shift };
    }
  }

  const nearestFive = Math.round(actual / CLOCK_ROUNDING_WINDOW_MS) * CLOCK_ROUNDING_WINDOW_MS;
  const candidate = new Date(match?.time ?? nearestFive);
  const timestamp = preservePunchOrder(candidate, actionTime, previousTime);
  const matchedShift = timestamp === candidate ? match?.shift : undefined;
  const reason = timestamp !== candidate ? "chronology"
    : matchedShift ? (type === "clock-in" ? "shift-start" : "shift-end") : "nearest-5";

  return {
    timestamp,
    applied: timestamp.getTime() !== actual,
    reason,
    originalTimestamp: actionTime.toISOString(),
    roundedTimestamp: timestamp.toISOString(),
    ...(matchedShift && {
      message: type === "clock-in" ? "You're on time for your shift" : "You completed your shift successfully",
      shiftLabel: `${matchedShift.startTime.slice(0, 5)} - ${matchedShift.endTime.slice(0, 5)}`,
    }),
  };
}
