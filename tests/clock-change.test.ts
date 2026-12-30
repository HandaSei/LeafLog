import assert from "node:assert/strict";
import { test } from "node:test";
import type { Employee, Shift, TimeEntry } from "../shared/schema";
import {
  calendarDay, clockChange, copiedScheduleWindow, endpointDelta, gapMinutes, localClock, matchScheduledPunch, minuteStart, minutesFromStart, offsetLabel, overlaps,
  possibleTimes, punchLabel, scheduleWindow, workZone,
} from "../shared/shift-time";
import { importTimes } from "../shared/import-times";
import { processEntriesForEmployee } from "../client/src/lib/timesheets/session-engine";
import { punchOptions, isNextDay } from "../client/src/lib/timesheets/punch-time";
import { getClockStatusForScheduled } from "../client/src/lib/dashboard/clock-status";
import { minutesByEmployee, projectedWeekMinutes } from "../client/src/lib/schedule-hours";
import { roundClockAction } from "../server/services/time-tracking/clock-rounding";

const zone = "Europe/Rome";
const date = "2026-10-25";
const spring = "2026-03-29";
const first = new Date("2026-10-25T02:30:00+02:00");
const second = new Date("2026-10-25T02:30:00+01:00");
const autumnNight = { date: "2026-10-24", startTime: "22:00", endTime: "06:00", employeeId: 1, id: 5, status: "scheduled" };
const springNight = { ...autumnNight, date: "2026-03-28" };
const emp = { id: 1 } as Employee;
function entry(type: string, value: string | Date, isUnpaid = false) {
  return { type, employeeId: 1, timestamp: new Date(value), isUnpaid, date: autumnNight.date } as TimeEntry;
}

test("truncating seconds keeps the second occurrence in a browser using local Rome time", () => {
  const prior = process.env.TZ;
  try {
    process.env.TZ = zone;
    const start = entry("clock-in", "2026-10-24T22:00:30+02:00");
    for (const [end, expected] of [[first, 270], [second, 330]] as const) {
      const out = entry("clock-out", new Date(end.getTime() + 57_999));
      assert.equal(minuteStart(out.timestamp).getTime(), end.getTime());
      const [session] = processEntriesForEmployee(emp, [out, start], 0);
      assert.equal(session.netWorkedMinutes, expected);
      assert.equal(session.clockOut?.getTime(), end.getTime());
      assert.equal(out.timestamp.getSeconds(), 57);
    }
    const [active] = processEntriesForEmployee(emp, [entry("clock-in", first)], 0, second);
    assert.equal(active.netWorkedMinutes, 60);
  } finally {
    if (prior === undefined) delete process.env.TZ;
    else process.env.TZ = prior;
  }
});

test("backward wall readings are positive elapsed time; paid and unpaid breaks apply exactly once", () => {
  const before = "2026-10-25T02:50:00+02:00";
  const after = "2026-10-25T02:10:00+01:00";
  const [short] = processEntriesForEmployee(emp, [entry("clock-in", before), entry("clock-out", after)]);
  assert.equal(short.netWorkedMinutes, 20);
  for (const forced of [true, false]) {
    const [session] = processEntriesForEmployee(emp, [
      entry("clock-in", "2026-10-24T22:00:00+02:00"), entry("break-start", before, forced),
      entry("break-end", after), entry("clock-out", "2026-10-25T06:00:00+01:00"),
    ], 15);
    assert.equal(session.totalWorkedMinutes, 520);
    assert.equal(session.totalBreakMinutes, 20);
    assert.equal(session.unpaidBreakMinutes, forced ? 20 : 5);
    assert.equal(session.netWorkedMinutes, forced ? 520 : 535);
  }
});

test("the spring gap is not worked or deducted as a break", () => {
  const [session] = processEntriesForEmployee(emp, [
    entry("clock-in", "2026-03-28T22:00:00+01:00"),
    entry("break-start", "2026-03-29T01:55:00+01:00"),
    entry("break-end", "2026-03-29T03:05:00+02:00"),
    entry("clock-out", "2026-03-29T06:00:00+02:00"),
  ], 0);
  assert.equal(session.totalBreakMinutes, 10);
  assert.equal(session.netWorkedMinutes, 410);
  assert.equal(possibleTimes(spring, "02:30", zone).length, 0);
  assert.equal(scheduleWindow({ ...springNight, endTime: "02:30" }, zone), null);
  assert.equal(scheduleWindow({ ...springNight, date: spring, startTime: "02:30" }, zone), null);
});

test("manual punch choices keep the exact original seconds, show both offsets and use real shift bounds", () => {
  assert.deepEqual(possibleTimes(date, "02:30:00", zone), [first, second]);
  assert.equal(offsetLabel(first, zone), "UTC+02:00");
  assert.equal(punchLabel(second, zone), "02:30 UTC+01:00");
  const original = new Date(second.getTime() + 13_123);
  const input = { label: "Break end", time: "02:30", date: autumnNight.date,
    clockIn: new Date("2026-10-24T22:00:00+02:00"), original };
  const choices = punchOptions(input, zone).choices;
  assert.equal(choices.length, 2);
  assert.equal(choices[1].current, true);
  assert.deepEqual(choices[1].value, original);
  assert.deepEqual(punchOptions({ ...input, after: first }, zone).choices.map(c => c.valid), [false, true]);
  assert.deepEqual(punchOptions({ ...input, before: second }, zone).choices.map(c => c.valid), [true, false]);
  assert.deepEqual(punchOptions({ ...input, original: undefined, time: "04:30" }, zone).choices[0].value,
    new Date("2026-10-25T04:30:00+01:00"));
  const corrected = punchOptions({ ...input, time: "06:00", original: "2026-10-25T06:00:00+01:00",
    clockIn: new Date("2026-10-24T01:00:00+02:00") }, zone);
  assert.equal(corrected.date, autumnNight.date);
  assert.equal(isNextDay(date, "02:50", "02:10", zone), false);
  assert.equal(isNextDay(autumnNight.date, "22:00", "02:10", zone), true);
  const springStart = new Date("2026-03-28T22:00:00+01:00");
  const skipped = punchOptions({ ...input, original: undefined, clockIn: springStart }, zone);
  assert.equal(skipped.date, spring);
  assert.deepEqual(skipped.choices, []);
});

test("a copied schedule and edit preview use the new date, including cancelled and equal-time shifts", () => {
  const normal = { ...autumnNight, date: "2026-10-17" };
  for (const [shift, expected, adjustment] of [[normal, 480, 0], [autumnNight, 540, 60], [springNight, 420, -60]] as const) {
    const window = scheduleWindow(shift, zone)!;
    assert.equal(window.minutes, expected);
    assert.equal(window.change, adjustment);
    assert.equal(minutesByEmployee([shift, { ...shift, status: "cancelled" }], zone).get(1), expected);
    assert.equal(projectedWeekMinutes([normal], shift, shift.id, zone), expected);
  }
  assert.equal(scheduleWindow({ ...normal, date, startTime: "00:00", endTime: "00:00" }, zone)?.minutes, 1500);
  assert.equal(scheduleWindow({ ...normal, date: spring, startTime: "00:00", endTime: "00:00" }, zone)?.minutes, 1380);
  assert.equal(scheduleWindow(autumnNight, "UTC")?.minutes, 480);
  assert.equal(scheduleWindow({ ...normal, date: "2026-04-04" }, "Australia/Lord_Howe")?.minutes, 510);
  assert.equal(scheduleWindow({ ...normal, date: "2026-10-03" }, "Australia/Lord_Howe")?.minutes, 450);
});

test("a weekly copy adapts elapsed hours, but cannot change a short rollback shift into an overnight one", () => {
  const short = { date, startTime: "02:50", endTime: "02:10" };
  assert.equal(copiedScheduleWindow({ ...short, date: calendarDay(date, 7) }, 7, zone), null);
  assert.equal(copiedScheduleWindow(short, 7, zone), null);
  assert.equal(copiedScheduleWindow({ ...springNight, endTime: "02:30" }, 7, zone), null);
  assert.equal(copiedScheduleWindow(autumnNight, 7, zone)?.minutes, 540);
  assert.equal(copiedScheduleWindow(springNight, 7, zone)?.minutes, 420);
});

test("overnight projections, overlap checks and alert windows use dated instants, not a 24h wrap", () => {
  const window = scheduleWindow(autumnNight, zone)!;
  assert.equal(minutesFromStart(first, window), 270);
  assert.equal(minutesFromStart(second, window), 330);
  assert.equal(minutesFromStart(window.end, window), window.minutes);
  assert.equal(minutesFromStart(new Date("2026-10-24T02:30:00+02:00"), window), null);
  assert.equal(calendarDay(date, -1), autumnNight.date);
  const repeated = scheduleWindow({ date, startTime: "02:50", endTime: "02:10" }, zone)!;
  assert.equal(repeated.minutes, 20);
  assert.equal(repeated.overnight, false);
  assert.deepEqual(repeated.starts, [repeated.start]);
  assert.deepEqual(repeated.ends, [repeated.end]);
  assert.equal(overlaps(window, repeated), true);
  const next = scheduleWindow({ date, startTime: "06:10", endTime: "13:10" }, zone)!;
  assert.equal(gapMinutes(window, next), 10);
  assert.equal(overlaps(window, next), false);
  assert.equal(clockChange(repeated.start, repeated.end, zone), 60);
});

test("dashboard and five-minute rounding preserve the second occurrence, independent of host timezone", () => {
  const actual = new Date("2026-10-25T02:32:00+01:00");
  const rounded = roundClockAction({ type: "clock-out", actionTime: actual, timezone: zone, shifts: [], previousTime: first });
  assert.deepEqual(rounded.timestamp, second);
  assert.equal(localClock(rounded.timestamp, zone).time, "02:30");
  const shift = { ...autumnNight, date, startTime: "01:30" } as Shift;
  const [status] = getClockStatusForScheduled(shift, emp, [entry("clock-in", second)], actual, 0, zone);
  assert.equal(status.kind, "clocked-late");
  if (status.kind === "clocked-late") assert.equal(status.minutesLate, 120);
  assert.equal(workZone(zone, "America/New_York"), zone);
  assert.equal(workZone(null, zone), zone);
  assert.equal(workZone("Etc/UTC", zone), "Etc/UTC");
});

test("either valid occurrence of a scheduled endpoint counts as on time, without changing planned hours", () => {
  const opening = { ...autumnNight, date, startTime: "02:30" } as Shift;
  const closing = { ...autumnNight, endTime: "02:30" };
  const planned = scheduleWindow(opening, zone)!;
  const finish = scheduleWindow(closing, zone)!;
  assert.equal(planned.minutes, 270);
  assert.equal(finish.minutes, 330);
  for (const punch of [first, second]) {
    const actual = new Date(punch.getTime() + 2 * 60000);
    assert.equal(endpointDelta(actual, planned.starts), 2);
    assert.equal(endpointDelta(punch, finish.ends), 0);
    const [status] = getClockStatusForScheduled(opening, emp, [entry("clock-in", punch)], actual, 0, zone);
    assert.equal(status.kind, "on-time");
    assert.deepEqual(roundClockAction({ type: "clock-in", actionTime: actual, timezone: zone, shifts: [opening] }).timestamp, punch);
    assert.deepEqual(roundClockAction({ type: "clock-out", actionTime: actual, timezone: zone, shifts: [closing] }).timestamp, punch);
  }
});

test("nearby alert windows match the right shift, even around a change of clocks", () => {
  const close = { ...autumnNight, endTime: "01:45" };
  const open = { ...autumnNight, date, startTime: "02:30", id: 8 };
  const onTime = matchScheduledPunch(first, "clock-in", [close, open], zone);
  assert.equal(onTime?.shift, open);
  assert.equal(onTime?.delta, 0);
  assert.equal(matchScheduledPunch(second, "clock-in", [open, close], zone)?.delta, 0);
  assert.equal(matchScheduledPunch(new Date("2026-10-25T02:52:00+01:00"), "clock-in", [open], zone)?.delta, 22);
  const early = new Date("2026-10-25T05:30:00+01:00");
  assert.equal(matchScheduledPunch(early, "clock-out", [autumnNight], zone)?.delta, -30);
  assert.equal(matchScheduledPunch(early, "clock-out", [springNight], zone), undefined);
  assert.equal(workZone("UTC", zone), zone);
  assert.equal(workZone(null, "Not/a-real-zone"), "UTC");
});

test("CSV imports resolve the actual date per punch and refuse ambiguous or missing clock readings", () => {
  const input = { date: autumnNight.date, clockIn: "22:00", clockOut: "06:00", breaks: [{ start: "23:55", end: "00:05" }] };
  const times = importTimes(input, zone);
  assert.equal(times.end!.getTime() - times.start.getTime(), 540 * 60000);
  assert.equal(times.breaks[0].to.getTime() - times.breaks[0].from.getTime(), 600000);
  assert.throws(() => importTimes({ ...input, clockOut: "02:30" }, zone), /occurs twice/);
  assert.throws(() => importTimes({ ...input, date: springNight.date, clockOut: "02:30" }, zone), /does not exist/);
  assert.equal(importTimes(input, -120).start.getTime(), times.start.getTime());
});
