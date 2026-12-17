import assert from "node:assert/strict";
import { test } from "node:test";
import { inScheduleOrder, sameOrder, scheduleOrderSchema } from "../shared/schedule-order";
import { insertEmployeeSchema } from "../shared/schema";

test("custom positions come first without modifying the shared employee list", () => {
  const employees = [
    { id: 8, schedulePosition: null },
    { id: 4, schedulePosition: 2 },
    { id: 1, schedulePosition: null },
    { id: 5, schedulePosition: 1 },
  ];
  assert.deepEqual(inScheduleOrder(employees).map(e => e.id), [5, 4, 8, 1]);
  assert.deepEqual(employees.map(e => e.id), [8, 4, 1, 5]);
});

test("an employee returning to an occupied position keeps a deterministic place", () => {
  const employees = [
    { id: 8, schedulePosition: 2 },
    { id: 4, schedulePosition: 2 },
    { id: 5, schedulePosition: 1 },
  ];
  assert.deepEqual(inScheduleOrder(employees).map(e => e.id), [5, 8, 4]);
});

test("saves require a permutation of the roster or an explicit reset", () => {
  const expectedIds = [2, 1, 3];
  const valid = (employeeIds: unknown) => scheduleOrderSchema.safeParse({ expectedIds, employeeIds }).success;
  assert(valid([3, 1, 2]));
  assert(valid(null));
  for (const invalid of [undefined, [], [2, 1], [1, 2, 2], [1, 2, 9], [1, 2, "3"]]) {
    assert(!valid(invalid));
  }
  for (const ids of [[], [2, 2], [-1], [0], [1.5], [2147483648]]) {
    assert(!scheduleOrderSchema.safeParse({ expectedIds: ids, employeeIds: null }).success);
  }
});

test("a stale order or changed membership does not match the saved roster", () => {
  assert(sameOrder([2, 1], [2, 1]));
  assert(!sameOrder([2, 1], [1, 2]));
  assert(!sameOrder([2, 1], [2, 1, 3]));
  assert(!sameOrder([2, 1], [2]));
});

test("large teams can reorder, but oversized lists fail before per-ID validation", () => {
  const team = Array.from({ length: 1000 }, (_, i) => i + 1);
  assert(scheduleOrderSchema.safeParse({ expectedIds: team, employeeIds: [...team].reverse() }).success);
  for (const field of ["expectedIds", "employeeIds"]) {
    const result = scheduleOrderSchema.safeParse({
      expectedIds: team, employeeIds: null, [field]: Array(10_001).fill(null),
    });
    assert(!result.success);
    assert.equal(result.error.issues.length, 1);
    assert.deepEqual(result.error.issues[0].path, [field]);
  }
});

test("generic employee forms cannot change the schedule position", () => {
  assert(!("schedulePosition" in insertEmployeeSchema.parse({ name: "Alex", schedulePosition: 1 })));
  assert.deepEqual(insertEmployeeSchema.partial().parse({ schedulePosition: 3 }), {});
});
