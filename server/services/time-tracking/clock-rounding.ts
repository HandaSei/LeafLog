import type { Shift } from "@shared/schema";

const CLOCK_ROUNDING_WINDOW_MS = 5 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

type ClockAction = "clock-in" | "clock-out";
type ScheduledShift = Pick<Shift, "date" | "startTime" | "endTime">;

function getLocalClock(timezone: string) {
  const options: Intl.DateTimeFormatOptions = {
    year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
  };
  let formatter: Intl.DateTimeFormat;
  try {
    formatter = new Intl.DateTimeFormat("en-GB", { ...options, timeZone: timezone });
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
    formatter = new Intl.DateTimeFormat("en-GB", { ...options, timeZone: "UTC" });
  }
  return (timestamp: number) => {
    const parts = Object.fromEntries(formatter.formatToParts(timestamp).map(({ type, value }) => [type, value]));
    const date = `${parts.year}-${parts.month}-${parts.day}`;
    const wallTime = Date.parse(`${date}T${parts.hour}:${parts.minute}:${parts.second}Z`);
    return { date, wallTime, offset: wallTime - Math.floor(timestamp / 1000) * 1000 };
  };
}

export function getClockRoundingShiftRange(type: ClockAction, actionTime: Date, timezone: string) {
  const getLocal = getLocalClock(timezone);
  const actual = actionTime.getTime();
  const firstDay = getLocal(actual - CLOCK_ROUNDING_WINDOW_MS).date;
  const lastDay = getLocal(actual + CLOCK_ROUNDING_WINDOW_MS).date;
  const from = type === "clock-in"
    ? firstDay
    : new Date(Date.parse(firstDay) - DAY_MS).toISOString().slice(0, 10);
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
  const getLocal = getLocalClock(timezone);
  // A repeated DST hour can have two valid instants. Check the offsets on both sides
  // of the rounding window and accept only instants that match the scheduled wall time.
  const offsets = new Set([
    getLocal(actual - CLOCK_ROUNDING_WINDOW_MS).offset,
    getLocal(actual).offset,
    getLocal(actual + CLOCK_ROUNDING_WINDOW_MS).offset,
  ]);
  let match: { time: number; distance: number; shift: ScheduledShift } | undefined;
  for (const shift of shifts) {
    const start = Date.parse(`${shift.date}T${shift.startTime}Z`);
    const end = Date.parse(`${shift.date}T${shift.endTime}Z`);
    const wallTime = type === "clock-in" ? start : end + (end <= start ? DAY_MS : 0);
    if (!Number.isFinite(wallTime)) continue;
    for (const offset of offsets) {
      const time = wallTime - offset;
      const distance = Math.abs(time - actual);
      if (distance > CLOCK_ROUNDING_WINDOW_MS || (match && distance >= match.distance)) continue;
      if (getLocal(time).wallTime !== wallTime) continue;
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
