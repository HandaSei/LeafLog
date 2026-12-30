const MINUTE = 60_000;
const DAY = 1440 * MINUTE;
const formatters = new Map<string, Intl.DateTimeFormat>();
// Grid cells, totals and exports often repeat the same shift boundaries.
type ClockReading = Readonly<{ date: string; time: string; wallTime: number; offset: number }>;
const readings = new Map<string, ClockReading>();

// Never use a local setter here: it resolves a repeated minute to its first occurrence.
export function minuteStart(value: Date | string) {
  return new Date(Math.floor(new Date(value).getTime() / MINUTE) * MINUTE);
}

export function calendarDay(date: string, days: number) {
  return new Date(Date.parse(date + "T00:00:00Z") + days * DAY).toISOString().slice(0, 10);
}

function formatter(zone: string) {
  let result = formatters.get(zone);
  if (!result) {
    result = new Intl.DateTimeFormat("en-GB", {
      timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit",
      hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
    });
    if (formatters.size >= 64) formatters.clear();
    formatters.set(zone, result);
  }
  return result;
}

export function validZone(zone: unknown): zone is string {
  if (typeof zone !== "string" || !zone || zone.length > 64) return false;
  try {
    formatter(zone);
    return true;
  } catch {
    return false;
  }
}

// UTC was the default for notification settings even on sites using local time.
export function workZone(accountZone?: string | null, localZone?: string) {
  if (accountZone !== "UTC" && validZone(accountZone)) return accountZone;
  if (localZone !== undefined) return validZone(localZone) ? localZone : "UTC";
  return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
}

export function localClock(value: number | Date, zone: string) {
  const ms = Number(value);
  const key = zone + ":" + ms;
  const cached = readings.get(key);
  if (cached) return cached;
  const parts = Object.fromEntries(formatter(zone).formatToParts(ms).map(p => [p.type, p.value]));
  const date = `${parts.year}-${parts.month}-${parts.day}`;
  const time = `${parts.hour}:${parts.minute}`;
  const wallTime = Date.parse(`${date}T${time}:${parts.second}Z`);
  const reading = { date, time, wallTime, offset: wallTime - Math.floor(ms / 1000) * 1000 };
  if (readings.size >= 4096) readings.clear();
  readings.set(key, reading);
  return reading;
}

// Sample both sides of any nearby offset change, then require an exact round trip.
// A skipped minute has no matches; a repeated one has two, in chronological order.
export function possibleTimes(date: string, time: string, zone: string): Date[] {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d(\.\d+)?)?$/.test(time)) return [];
  const wall = Date.parse(`${date}T${time.slice(0, 5)}:00Z`);
  if (!Number.isFinite(wall) || new Date(wall).toISOString().slice(0, 10) !== date) return [];
  const offsets = new Set([localClock(wall - DAY, zone).offset, localClock(wall + DAY, zone).offset]);
  return Array.from(offsets, offset => wall - offset)
    .filter(ms => localClock(ms, zone).wallTime === wall)
    .sort((a, b) => a - b).map(ms => new Date(ms));
}

export function punchLabel(instant: Date, zone: string) {
  const { date, time } = localClock(instant, zone);
  return possibleTimes(date, time, zone).length > 1 ? time + " " + offsetLabel(instant, zone) : time;
}

export function offsetLabel(instant: Date, zone: string) {
  const minutes = localClock(instant, zone).offset / MINUTE;
  const abs = Math.abs(minutes);
  return `UTC${minutes >= 0 ? "+" : "-"}${String(Math.floor(abs / 60)).padStart(2, "0")}:${String(abs % 60).padStart(2, "0")}`;
}

export function clockChange(start: Date, end: Date, zone: string) {
  return (localClock(start, zone).offset - localClock(end, zone).offset) / MINUTE;
}

export function changeLabel(minutes: number) {
  if (!minutes) return "";
  const abs = Math.abs(minutes);
  return `Clock change ${minutes > 0 ? "+" : "-"}${abs % 60 ? abs + "m" : abs / 60 + "h"}`;
}

type ShiftTime = { date: string; startTime: string; endTime: string };

export function scheduleWindow(shift: ShiftTime, zone: string) {
  const { date, startTime, endTime } = shift;
  const starts = possibleTimes(date, startTime, zone);
  if (!starts.length) return null;
  const start = starts[0];
  const sameDayEnds = possibleTimes(date, endTime, zone);
  // Schedules contain wall times, not offsets. Cover the repeated interval,
  // but retain the existing full-day meaning of identical start/end times.
  const overnight = endTime.slice(0, 5) === startTime.slice(0, 5) ||
    (endTime.slice(0, 5) < startTime.slice(0, 5) && !sameDayEnds.some(end => end > start));
  const ends = overnight ? possibleTimes(calendarDay(date, 1), endTime, zone) : sameDayEnds;
  const end = ends.at(-1);
  if (!end || end <= start) return null;
  return {
    start, end, overnight,
    // A short shift can start on the first pass and end on the second.
    starts: starts.filter(time => time < end),
    ends: ends.filter(time => time > start),
    minutes: (end.getTime() - start.getTime()) / MINUTE,
    change: clockChange(start, end, zone),
  };
}

// A 02:50 to 02:10 shift can mean 20 minutes during a rollback but almost
// 24 hours a week later. Copy wall times only when the end day stays the same.
export function copiedScheduleWindow(target: ShiftTime, offsetDays: number, zone: string) {
  const planned = scheduleWindow(target, zone);
  if (!planned || target.endTime.slice(0, 5) >= target.startTime.slice(0, 5)) return planned;
  const source = scheduleWindow({ ...target, date: calendarDay(target.date, -offsetDays) }, zone);
  return source?.overnight === planned.overnight ? planned : null;
}

export type ShiftWindow = NonNullable<ReturnType<typeof scheduleWindow>>;

// Match an actual punch to the nearer occurrence, just like clock rounding.
// Keep the full planned duration separate from attendance comparisons.
export function endpointDelta(event: Date, endpoints: Date[]) {
  const ms = minuteStart(event).getTime();
  const nearest = endpoints.reduce((best, time) =>
    Math.abs(ms - time.getTime()) < Math.abs(ms - best.getTime()) ? time : best);
  return (ms - nearest.getTime()) / MINUTE;
}

export function minutesFromStart(event: Date, shift: ShiftWindow) {
  const elapsed = (minuteStart(event).getTime() - shift.start.getTime()) / MINUTE;
  return elapsed < -60 || elapsed > shift.minutes + 120 ? null : elapsed;
}

// Alert windows overlap for nearby shifts. Compare only the nearest scheduled
// punch so an on-time arrival cannot also be "late" for an earlier shift.
export function matchScheduledPunch<T extends ShiftTime>(
  event: Date, type: "clock-in" | "clock-out", shifts: T[], zone: string,
) {
  let best: { shift: T; window: ShiftWindow; delta: number } | undefined;
  for (const shift of shifts) {
    const window = scheduleWindow(shift, zone);
    if (!window || minutesFromStart(event, window) === null) continue;
    const delta = endpointDelta(event, type === "clock-in" ? window.starts : window.ends);
    if (!best || Math.abs(delta) < Math.abs(best.delta)) best = { shift, window, delta };
  }
  return best;
}

export function overlaps(a: ShiftWindow, b: ShiftWindow) {
  return a.start < b.end && b.start < a.end;
}

export function gapMinutes(a: ShiftWindow, b: ShiftWindow) {
  return Math.max(a.start.getTime() - b.end.getTime(), b.start.getTime() - a.end.getTime()) / MINUTE;
}
