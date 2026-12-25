// What the Maintenance history page is narrowed to (T13.06), as its address names it.
export const HISTORY_FILTERS = ['q', 'asset', 'type', 'component', 'code', 'from', 'to'] as const;
export type HistoryFilter = (typeof HISTORY_FILTERS)[number];
export type HistoryUi = Partial<Record<HistoryFilter, string>> & {
  page: number;
  weeks?: number | null; // the sample's: how far its dates were moved on when the days were set
}; // days as 2026-03-01
