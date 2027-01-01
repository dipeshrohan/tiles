// What the Maintenance history page is narrowed to (T13.06), as its address names it.
export const HISTORY_FILTERS = ['q', 'asset', 'type', 'component', 'code', 'from', 'to'] as const;
export type HistoryFilter = (typeof HISTORY_FILTERS)[number];
export type HistoryUi = Partial<Record<HistoryFilter, string>> & {
  page: number;
  weeks?: number | null; // the sample's: how far its dates were moved on when the days were set
}; // days as 2026-03-01

// A day (YYYY-MM-DD) so many days later; anything else, or what is no day any more, as it was.
export function movedDay(day: string, days: number): string {
  const at = /^\d{4}-\d\d-\d\d$/.test(day) ? Date.parse(day) : NaN;
  const moved = Number.isFinite(at) ? new Date(at + days * 86_400_000).toISOString().slice(0, 10) : '';
  return /^\d{4}-\d\d-\d\d$/.test(moved) ? moved : day;
}
