import { queryOptions } from "@tanstack/react-query";
import type { Shift } from "@shared/schema";
import { apiRequest, queryClient } from "@/lib/queryClient";

export const WEEK_OPTIONS = { weekStartsOn: 1 as const };

export function shiftRangeQuery(from: string, to: string) {
  return queryOptions({
    queryKey: ["/api/shifts", "range", from, to] as const,
    queryFn: async (): Promise<Shift[]> => {
      const res = await apiRequest("GET", `/api/shifts?from=${from}&to=${to}`);
      return res.json();
    },
  });
}

// Use confirmed server results immediately, including when a shift changes
// employee or week. Keep the normal refetch to reconcile concurrent edits.
export function refreshSchedule(change: { saved: Shift[] } | { deletedId: number }) {
  const saved = "saved" in change ? change.saved : [];
  const ids = new Set("deletedId" in change ? [change.deletedId] : saved.map(s => s.id));
  const ranges = queryClient.getQueriesData<Shift[]>({ queryKey: ["/api/shifts", "range"] });
  for (const [key, current] of ranges) {
    const [, , from, to] = key;
    if (!current || typeof from !== "string" || typeof to !== "string") continue;
    const additions = saved.filter(shift => shift.date >= from && shift.date <= to);
    if (!additions.length && !current.some(shift => ids.has(shift.id))) continue;
    const next = current.filter(shift => !ids.has(shift.id)).concat(additions);
    next.sort((a, b) => a.date.localeCompare(b.date) || a.startTime.localeCompare(b.startTime));
    queryClient.setQueryData(key, next);
  }
  void queryClient.invalidateQueries({ queryKey: ["/api/shifts"] });
}
