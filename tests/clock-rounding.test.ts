import assert from "node:assert/strict";
import { test } from "node:test";
import { getOpenSessionDateFromEntries } from "../shared/timekeeping";
import {
  getClockRoundingShiftRange,
  preservePunchOrder,
  roundClockAction,
} from "../server/services/time-tracking/clock-rounding";

process.env.TZ = "UTC";

const date = "2026-05-18";
const shift = { date, startTime: "09:03", endTime: "17:03" };

test("snaps both punches to the scheduled time in the account timezone on a UTC host", () => {
  const timezone = "Europe/Berlin";
  const clockIn = roundClockAction({
    type: "clock-in", actionTime: new Date("2026-05-18T07:01:00Z"), timezone, shifts: [shift],
  });
  assert.equal(clockIn.reason, "shift-start");
  assert.equal(clockIn.roundedTimestamp, "2026-05-18T07:03:00.000Z");
  assert.equal(clockIn.shiftLabel, "09:03 - 17:03");

  const clockOut = roundClockAction({
    type: "clock-out", actionTime: new Date("2026-05-18T15:08:00Z"), timezone, shifts: [shift],
  });
  assert.equal(clockOut.reason, "shift-end");
  assert.equal(clockOut.roundedTimestamp, "2026-05-18T15:03:00.000Z");

  const outsideWindow = roundClockAction({
    type: "clock-out", actionTime: new Date("2026-05-18T15:08:01Z"), timezone, shifts: [shift],
  });
  assert.equal(outsideWindow.reason, "nearest-5");
  assert.equal(outsideWindow.roundedTimestamp, "2026-05-18T15:10:00.000Z");
});

test("includes the correct schedule dates near local midnight and for overnight shift ends", () => {
  const timezone = "Europe/Berlin";
  const actionTime = new Date("2026-05-18T21:59:00Z");
  assert.deepEqual(getClockRoundingShiftRange("clock-in", actionTime, timezone), {
    from: "2026-05-18", to: "2026-05-19",
  });
  const overnightTime = new Date("2026-05-19T00:02:00Z");
  assert.deepEqual(getClockRoundingShiftRange("clock-out", overnightTime, timezone), {
    from: "2026-05-18", to: "2026-05-19",
  });
  const clockOut = roundClockAction({
    type: "clock-out", actionTime: overnightTime, timezone,
    shifts: [{ date, startTime: "22:00", endTime: "02:04" }],
  });
  assert.equal(clockOut.reason, "shift-end");
  assert.equal(clockOut.roundedTimestamp, "2026-05-19T00:04:00.000Z");
});

test("uses the nearest valid occurrence of a repeated hour and skips nonexistent DST times", () => {
  const timezone = "Europe/Berlin";
  const repeated = { date: "2026-10-25", startTime: "02:03", endTime: "09:00" };
  for (const utcHour of ["00", "01"]) {
    const clockIn = roundClockAction({
      type: "clock-in", timezone, shifts: [repeated],
      actionTime: new Date(`2026-10-25T${utcHour}:01:00Z`),
    });
    assert.equal(clockIn.reason, "shift-start");
    assert.equal(clockIn.roundedTimestamp, `2026-10-25T${utcHour}:03:00.000Z`);
  }
  const skipped = { date: "2026-03-29", startTime: "02:59", endTime: "09:00" };
  const clockIn = roundClockAction({
    type: "clock-in", timezone, shifts: [skipped], actionTime: new Date("2026-03-29T01:01:00Z"),
  });
  assert.equal(clockIn.reason, "nearest-5");
  assert.equal(clockIn.roundedTimestamp, "2026-03-29T01:00:00.000Z");
});

test("same-bucket clock-out keeps a later actual time and closes the session", () => {
  const clockIn = roundClockAction({
    type: "clock-in", actionTime: new Date("2026-05-18T09:00:10Z"), timezone: "UTC", shifts: [],
  });
  const clockOut = roundClockAction({
    type: "clock-out", actionTime: new Date("2026-05-18T09:01:40Z"), timezone: "UTC", shifts: [],
    previousTime: clockIn.timestamp,
  });
  assert.equal(clockOut.roundedTimestamp, "2026-05-18T09:01:40.000Z");
  assert.equal(getOpenSessionDateFromEntries([
    { type: "clock-in", date, timestamp: clockIn.timestamp },
    { type: "clock-out", date, timestamp: clockOut.timestamp },
  ]), null);
});

test("clock-out cannot be placed before a break, even if the scheduled end matches", () => {
  const clockOut = roundClockAction({
    type: "clock-out", actionTime: new Date("2026-05-18T17:01:40Z"), timezone: "UTC",
    shifts: [{ ...shift, endTime: "17:00" }], previousTime: new Date("2026-05-18T17:01:00Z"),
  });
  assert.equal(clockOut.reason, "chronology");
  assert.equal(clockOut.roundedTimestamp, "2026-05-18T17:01:40.000Z");
  assert.equal("message" in clockOut, false);
});

test("immediate breaks and clock-out stay ordered after a clock-in rounded forward", () => {
  const actual = new Date("2026-05-18T09:02:00Z");
  const clockIn = roundClockAction({ type: "clock-in", timezone: "UTC", shifts: [shift], actionTime: actual });
  const breakStart = preservePunchOrder(actual, actual, clockIn.timestamp);
  const breakEnd = preservePunchOrder(actual, actual, breakStart);
  const clockOut = roundClockAction({
    type: "clock-out", actionTime: actual, timezone: "UTC", shifts: [], previousTime: breakEnd,
  });
  assert.equal(breakStart.getTime(), clockIn.timestamp.getTime() + 1);
  assert.equal(breakEnd.getTime(), breakStart.getTime() + 1);
  assert.equal(clockOut.timestamp.getTime(), breakEnd.getTime() + 1);
  assert.equal(getOpenSessionDateFromEntries([
    { type: "clock-in", date, timestamp: clockIn.timestamp },
    { type: "break-start", date, timestamp: breakStart },
    { type: "break-end", date, timestamp: breakEnd },
    { type: "clock-out", date, timestamp: clockOut.timestamp },
  ]), null);
});
