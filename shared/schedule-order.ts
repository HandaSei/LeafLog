import { z } from "zod";

type Positioned = { id: number; schedulePosition: number | null };

// Keep the incoming alphabetical order for employees who have no saved position.
export function inScheduleOrder<T extends Positioned>(employees: readonly T[]): T[] {
  const last = Number.MAX_SAFE_INTEGER;
  return [...employees].sort((a, b) => (a.schedulePosition ?? last) - (b.schedulePosition ?? last));
}

export function sameOrder(a: readonly number[], b: readonly number[]) {
  return a.length === b.length && a.every((id, i) => id === b[i]);
}

// Reject oversized requests before Zod allocates validation errors for each ID.
const employeeIds = z.custom<unknown[]>(value => Array.isArray(value) && value.length <= 10_000)
  .pipe(z.array(z.number().int().positive().max(2147483647)).min(1))
  .refine(ids => new Set(ids).size === ids.length);

export const scheduleOrderSchema = z.object({
  expectedIds: employeeIds,
  employeeIds: employeeIds.nullable(),
}).refine(({ expectedIds, employeeIds }) => {
  if (!employeeIds) return true; // Reset to the default order.
  const ids = new Set(expectedIds);
  return ids.size === employeeIds.length && employeeIds.every(id => ids.has(id));
});

export type ScheduleOrderChange = z.infer<typeof scheduleOrderSchema>;
