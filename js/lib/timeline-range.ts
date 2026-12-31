// The ranges a machine's timeline is shown over (T10.01).
export const RANGES = ['day', 'week', 'month'] as const;
export type Range = (typeof RANGES)[number];
const DAY = 86_400_000;
export const RANGE_MS: Record<Range, number> = { day: DAY, week: 7 * DAY, month: 30 * DAY };

// The range ending at `now`, as the API takes it.
export function rangeOf(range: Range, now: number): { from: string; to: string } {
  return { from: new Date(now - RANGE_MS[range]).toISOString(), to: new Date(now).toISOString() };
}
