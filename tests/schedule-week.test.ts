import assert from "node:assert/strict";
import { test } from "node:test";
import { formatScheduledHours, minutesByEmployee, projectedWeekMinutes, shiftMinutes } from "../client/src/lib/schedule-hours";
import { employeeWindow } from "../client/src/lib/schedule-viewport";
import { scheduleSheets } from "../client/src/lib/reports/schedule-pdf";

test("weekly export balances employee columns, including large and uneven groups", () => {
  const day = new Date(2026, 11, 14);
  for (const n of [1, 4, 5, 9, 10, 18, 19, 30, 100, 301]) {
    const { groups } = scheduleSheets(day, day, n);
    const widths = groups.map(({ from, to }) => to - from);
    assert.equal(groups[0].from, 0);
    assert.equal(groups[groups.length - 1].to, n);
    assert(groups.every(({ from }, i) => i === 0 || from === groups[i - 1].to));
    assert(Math.max(...widths) <= 9 && Math.min(...widths) >= 1);
    assert(Math.max(...widths) - Math.min(...widths) <= 1);
  }
});

test("weekly export respects partial weeks, Sunday nights and the end of the year", () => {
  const from = new Date(2026, 11, 27);
  const to = new Date(2027, 0, 5);
  const { weeks } = scheduleSheets(from, to, 18);
  assert.deepEqual(weeks.map((week) => week.length), [1, 7, 2]);
  assert.deepEqual(weeks.map((week) => week[0].getDay()), [0, 1, 1]);
  assert.equal(weeks[2][1].getTime(), to.getTime());
  assert.throws(() => scheduleSheets(to, from, 18));
  assert.throws(() => scheduleSheets(from, to, 0));
});

const early = { id: 1, employeeId: 7, status: "scheduled", startTime: "07:35:00", endTime: "14:55:00" };
const late = { ...early, id: 2, startTime: "18:00", endTime: "03:55" };
const other = { ...early, id: 3, employeeId: 8, startTime: "09:00", endTime: "17:00" };

test("schedule duration uses wall-clock minutes including overnight and full-day shifts", () => {
  assert.equal(shiftMinutes("07:35:00", "14:55:00"), 440);
  assert.equal(shiftMinutes("23:55", "00:00"), 5);
  assert.equal(shiftMinutes("18:00", "03:55"), 595);
  assert.equal(shiftMinutes("09:00", "09:00"), 1440);
  assert.equal(formatScheduledHours(0), "0h");
  assert.equal(formatScheduledHours(2860), "47h 40m");
});

test("weekly hours sum separate shifts per employee, ignoring cancelled shifts", () => {
  const cancelled = { ...early, id: 4, status: "cancelled" };
  const week = [early, other, late, cancelled];
  assert.deepEqual([...minutesByEmployee(week)], [[7, 1035], [8, 480]]);
  assert.equal(minutesByEmployee(week.slice(0, 2)).get(7), 440);
  assert.equal(minutesByEmployee([]).size, 0);
});

test("a draft adds to the chosen employee's week without double counting an edit", () => {
  const week = [early, other, late];
  assert.equal(projectedWeekMinutes(week, early, early.id), 1035);
  assert.equal(projectedWeekMinutes(week, { ...early, endTime: "15:00" }, early.id), 1040);
  const moved = { ...early, employeeId: other.employeeId };
  assert.equal(projectedWeekMinutes(week, moved, early.id), 920);
  assert.equal(projectedWeekMinutes([], moved, early.id), 440);
  assert.equal(projectedWeekMinutes(week, { ...other, employeeId: 7 }), 1515);
  assert.equal(minutesByEmployee(week).get(7), 1035);
});

test("all employees fit: no paging, even with fractional layout rounding", () => {
  const all = employeeWindow(20, 96, 1919.8, 0);
  assert.equal(all.visible, 20);
  assert.equal(all.steps, 0);
  assert.equal(all.left + all.right, 0);
});

test("partial columns count toward their respective hidden sides, including at the end", () => {
  const middle = employeeWindow(100, 96, 304, 813);
  assert.deepEqual([middle.left, middle.visible, middle.right], [9, 2, 89]);
  const end = employeeWindow(100, 96, 304, 10000);
  assert.deepEqual([end.left, end.visible, end.right], [97, 3, 0]);
  assert.equal(end.position, end.steps);
  assert.equal(employeeWindow(100, 96, 304, -12).left, 0);
});

test("the paging buttons reach all 100 employees without skipping any in either direction", () => {
  for (const [width, available] of [[132, 1098], [96, 1384], [132, 274], [96, 304], [132, 234]]) {
    let view = employeeWindow(100, width, available, 0);
    const seen = new Set<number>();
    for (let i = 0; i < 101; i++) {
      for (let j = view.left; j < 100 - view.right; j++) seen.add(j);
      if (!view.right) break;
      view = employeeWindow(100, width, available, view.next);
    }
    assert.equal(seen.size, 100);
    seen.clear();
    for (let i = 0; i < 101; i++) {
      for (let j = view.left; j < 100 - view.right; j++) seen.add(j);
      if (!view.left) break;
      view = employeeWindow(100, width, available, view.previous);
    }
    assert.equal(seen.size, 100);
  }
});

test("even at extreme zoom, arrows move when the viewport is narrower than one employee", () => {
  const middle = employeeWindow(8, 132, 90, 150);
  assert(middle.next > 150);
  assert(middle.previous < 150);
});

test("a narrow swipe shows the two partial employees instead of zero, with edges reachable", () => {
  const middle = employeeWindow(100, 132, 234, 813);
  assert.deepEqual([middle.left, middle.visible, middle.right], [6, 2, 92]);
  const first = employeeWindow(2, 132, 234, 15);
  assert(first.partial && first.canGoLeft && first.canGoRight);
  assert.equal(first.previous, 0);
  assert.equal(first.next, 30);
});
