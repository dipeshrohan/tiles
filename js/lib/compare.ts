// Compare mode (U5.09): two time ranges of one signal, or two signals over one range, on one chart
// and with their difference. Two ranges are shift-aligned: each point is placed by the time since
// its range began, so last week's Monday lies under this week's. Pure, so it is unit-tested; the
// Data explorer draws the result with lineChart.

import { duration } from './format.ts';
import type { MessageKey } from './i18n.ts';

export type Against = 'before' | 'day' | 'week' | 'custom';
// Each choice's words, by message key (translated where shown).
export const AGAINST: Readonly<Record<Against, MessageKey>> = {
  before: 'compare.against.before',
  day: 'compare.against.day',
  week: 'compare.against.week',
  custom: 'compare.against.custom',
};

// A day or a week earlier on the calendar, in local time: across a clock change "the same time"
// stays the same time of day.
function daysEarlier(t: number, days: number): number {
  const d = new Date(t);
  d.setDate(d.getDate() - days);
  return d.getTime();
}

export interface Span {
  from: number; // ms; `to` is excluded
  to: number;
}

// The range compared with `range`: as long, starting earlier (or at `start`, for custom).
export function otherRange(range: Span, against: Against, start: number | null = null): Span {
  const length = range.to - range.from;
  const from =
    against === 'before'
      ? range.from - length
      : against === 'day'
        ? daysEarlier(range.from, 1)
        : against === 'week'
          ? daysEarlier(range.from, 7)
          : (start ?? range.from - length);
  return { from, to: from + length };
}

// Whether two ranges share time: then the difference is the signal against itself, shifted.
export const overlap = (a: Span, b: Span): boolean => a.from < b.to && b.from < a.to;

export interface Reading {
  t: number; // ms
  v: number;
}

// Each reading's mean per bucket: `buckets` equal parts of `span`, null where none fell.
export function bucketMeans(readings: readonly Reading[], span: Span, buckets: number): (number | null)[] {
  const sum = new Array<number>(buckets).fill(0);
  const count = new Array<number>(buckets).fill(0);
  const width = (span.to - span.from) / buckets;
  if (!(width > 0)) return new Array<null>(buckets).fill(null);
  for (const r of readings) {
    const i = Math.floor((r.t - span.from) / width);
    if (i < 0 || i >= buckets || !Number.isFinite(r.v)) continue;
    sum[i] = (sum[i] ?? 0) + r.v;
    count[i] = (count[i] ?? 0) + 1;
  }
  return sum.map((s, i) => ((count[i] ?? 0) ? s / (count[i] ?? 1) : null));
}

// In how many buckets to compare readings over `length`: `most`, or fewer when either's usual step is
// longer than such a bucket, each then one and a half steps long, so that none between two readings is empty.
export function bucketsFor(both: readonly (readonly { t: number }[])[], length: number, most: number): number {
  const steps = both.map((all) => {
    const apart = all.slice(1).map((r, i) => r.t - all[i]!.t);
    return apart.sort((a, b) => a - b)[Math.floor((apart.length - 1) / 2)] ?? 0;
  });
  const step = Math.max(...steps);
  return step <= length / most ? most : Math.max(1, Math.floor(length / (1.5 * step)));
}

// y − x, or 0 where it is only the rounding of a sum: under a millionth of a millionth of their size.
const minus = (y: number, x: number, size = Math.max(Math.abs(x), Math.abs(y))): number =>
  Math.abs(y - x) <= 1e-12 * size ? 0 : y - x;

export interface Aligned {
  a: (number | null)[];
  b: (number | null)[];
  diff: (number | null)[]; // b − a where both have a value
  width: number; // ms per bucket
}

// Two series on one grid of `buckets`: each by the time since its own span began (two ranges), or
// on the same span (two signals: pass it twice).
export function align(
  a: readonly Reading[],
  aSpan: Span,
  b: readonly Reading[],
  bSpan: Span,
  buckets: number,
): Aligned {
  const am = bucketMeans(a, aSpan, buckets);
  const bm = bucketMeans(b, bSpan, buckets);
  return {
    a: am,
    b: bm,
    diff: am.map((x, i) => {
      const y = bm[i];
      return x === null || y === null || y === undefined ? null : minus(y, x);
    }),
    width: (aSpan.to - aSpan.from) / buckets,
  };
}

export interface Summary {
  meanA: number | null;
  meanB: number | null;
  diff: number | null; // meanB − meanA, over the buckets both have
  // The difference as a share of meanA; null when meanA is 0, or so near it (against how much its own values
  // vary, their standard deviation; or ten times over) that the share says nothing (#653).
  pct: number | null;
  shared: number; // buckets with both
}

// The means over the buckets where both have a value (so a gap in one doesn't tilt it).
export function summarise(x: Aligned): Summary {
  let sa = 0;
  let sb = 0;
  let squares = 0;
  let n = 0;
  x.a.forEach((v, i) => {
    const w = x.b[i];
    if (v === null || w === null || w === undefined) return;
    sa += v;
    squares += v * v;
    sb += w;
    n++;
  });
  if (!n) return { meanA: null, meanB: null, diff: null, pct: null, shared: 0 };
  const meanA = sa / n;
  const meanB = sb / n;
  const diff = minus(meanB, meanA, Math.sqrt(squares / n)); // means near 0 are sums of larger values
  const spread = Math.sqrt(Math.max(0, squares / n - meanA * meanA));
  const near = Math.abs(meanA) < Math.max(spread, Math.abs(diff) / 10);
  const pct = meanA === 0 || near ? null : (diff / Math.abs(meanA)) * 100;
  return { meanA, meanB, diff, pct, shared: n };
}

// How far into the range a bucket is, for the shared axis (docs/ui/writing.md's durations):
// "+45 min", "+2 h 30 min", "+3 days", "+3 days 5 h".
export function offsetLabel(ms: number): string {
  const minutes = Math.round(ms / 60_000);
  if (minutes < 60) return `+${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return minutes % 60 ? `+${hours} h ${minutes % 60} min` : `+${hours} h`;
  const days = Math.floor(hours / 24);
  return `+${duration(days * 24 * 3_600_000)}${hours % 24 ? ` ${hours % 24} h` : ''}`;
}
