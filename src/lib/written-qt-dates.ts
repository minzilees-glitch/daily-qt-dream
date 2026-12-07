import type { QtCompletion } from "@/types";

/**
 * Sorted unique YYYY-MM-DD list of days where this user completed a 큐티.
 * Used by 「나의 큐티」 sheet horizontal swipe between written entries.
 */
export function listWrittenQtDates(
  completions: QtCompletion[],
  userId: string,
  opts?: { minDate?: string; maxDate?: string },
): string[] {
  const dates: string[] = [];
  for (const c of completions) {
    if (c.userId !== userId || !c.completed) continue;
    if (opts?.minDate && c.date < opts.minDate) continue;
    if (opts?.maxDate && c.date > opts.maxDate) continue;
    dates.push(c.date);
  }
  dates.sort();
  const unique: string[] = [];
  for (const d of dates) {
    if (unique[unique.length - 1] !== d) unique.push(d);
  }
  return unique;
}

/**
 * Neighbor written date relative to `selected`.
 * direction 1 = later (swipe left); -1 = earlier (swipe right).
 * Works when `selected` itself is not in the list (empty / future day):
 * finds the first date after / last date before.
 */
export function adjacentWrittenQtDate(
  dates: readonly string[],
  selected: string,
  direction: -1 | 1,
): string | null {
  if (dates.length === 0) return null;
  if (direction === 1) {
    for (const d of dates) {
      if (d > selected) return d;
    }
    return null;
  }
  for (let i = dates.length - 1; i >= 0; i--) {
    const d = dates[i];
    if (d && d < selected) return d;
  }
  return null;
}
