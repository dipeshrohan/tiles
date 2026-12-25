// The sample site's readings (#654): cut into buckets as the API's api_series.py does, so a chart of them
// is the chart the API would give. test/fixtures/sample-warnings.json holds both to the same results.
import type { SignalSeries } from './api.ts';
import type { Hour } from './sample-pack.ts';

export interface Reading {
  at: number; // ms
  v: number | null; // null: a text
  text?: string;
}
type Cut = Pick<SignalSeries, 'bucket_s' | 'points'>;

// Readings of one signal over stretches of time, each whole between `from` and `to` (excluded), in
// milliseconds: `t` each reading's time after the one before it (the first after `from`), `v` its value.
export interface Stretch {
  from: number;
  to: number;
  t: number[];
  v: number[];
}

// A signal's readings from `from` to `to` in at most `points`, or null when they weren't recorded for
// all of that time.
export function readSeries(
  stretches: readonly Stretch[],
  from: number,
  to: number,
  points: number,
  on: (t: number) => number = (t) => t, // moves a recorded time on to the one it is shown at
): Cut | null {
  const s = stretches.find((x) => on(x.from) <= from && to <= on(x.to));
  if (!s) return null;
  let at = s.from;
  const rows = s.t.map((d, i) => ({ at: (at += d), v: s.v[i] ?? null }));
  return cut(rows, from, to, points, on);
}

const iso = (ms: number): string => new Date(ms).toISOString();
const same = (t: number): number => t;

// Each at the time it is shown at, in order: an hour the clock skips lands on the next.
export function shownAt<T extends { at: number }>(rows: readonly T[], on: (t: number) => number): readonly T[] {
  return on === same ? rows : rows.map((r) => ({ ...r, at: on(r.at) })).sort((a, b) => a.at - b.at);
}

// Those of `rows` from `from` to `to` in at most `points`: as they are, or in equal buckets with their
// average, minimum and maximum (a text's bucket: its last).
export function cut(
  all: readonly Reading[],
  from: number,
  to: number,
  points: number,
  on: (t: number) => number = same,
): Cut {
  const rows = shownAt(all, on).filter((r) => r.at >= from && r.at < to);
  if (rows.length <= points)
    return {
      bucket_s: null,
      points: rows.map(({ at, v, text }) => ({ at: iso(at), value: v, min: v, max: v, n: 1, text: text ?? null })),
    };
  const width = Math.ceil((to - from) / points);
  const buckets = new Map<number, Reading[]>();
  for (const r of rows) {
    const k = Math.floor((r.at - from) / width);
    const b = buckets.get(k);
    if (b) b.push(r);
    else buckets.set(k, [r]);
  }
  return {
    bucket_s: width / 1000,
    points: [...buckets].map(([k, b]) => {
      const v = b.flatMap((r) => (r.v === null ? [] : [r.v]));
      const of = (f: (a: number, x: number) => number) => (v.length ? v.reduce(f) : null);
      const sum = of((a, x) => a + x);
      return {
        at: iso(from + k * width),
        value: sum === null ? null : sum / v.length,
        min: of((a, x) => Math.min(a, x)),
        max: of((a, x) => Math.max(a, x)),
        n: b.length,
        text: b.at(-1)?.text ?? null,
      };
    }),
  };
}

const HOUR = 3_600_000;

// The whole hours of a range: the hour of the `last` reading counts as whole when the range goes past it.
// Null when there is none.
export function wholeHours(from: number, to: number, last: number): { from: number; to: number } | null {
  const start = Math.ceil(from / HOUR) * HOUR;
  const end = (to > last ? Math.ceil(to / HOUR) : Math.floor(to / HOUR)) * HOUR;
  return end > start ? { from: start, to: end } : null;
}

// Each clock hour's readings: how many, their average, minimum and maximum.
export function hourly(rows: readonly Reading[]): Hour[] {
  const [first, last] = [rows[0], rows.at(-1)];
  if (!first || !last) return [];
  const from = Math.floor(first.at / HOUR) * HOUR;
  const hours = Math.floor((last.at - from) / HOUR) + 1;
  const cutUp = new Map<number, Reading[]>();
  for (const r of rows) {
    const h = Math.floor((r.at - from) / HOUR);
    cutUp.set(h, [...(cutUp.get(h) ?? []), r]);
  }
  return Array.from({ length: hours }, (_, h) => cutUp.get(h) ?? []).flatMap((in_, h) => {
    const v = in_.flatMap((r) => (r.v === null ? [] : [r.v]));
    if (!v.length) return [];
    const mean = v.reduce((a, b) => a + b, 0) / v.length;
    return [{ at: from + h * HOUR, n: v.length, mean, min: Math.min(...v), max: Math.max(...v) }];
  });
}

// A signal from its hours: in buckets of whole hours, at most `points`, over the hours that lie in the
// range whole. As the API gives for that range on the hour, asked for as many points as there are
// buckets. Null when the range holds no whole hour.
export function readHours(
  hours: readonly Hour[],
  from: number,
  to: number,
  points: number,
  last: number, // when the signal was last read, as shown
  on: (t: number) => number = same,
): Cut | null {
  const shown = shownAt(hours, on);
  const first = shown[0]?.at;
  if (first === undefined || from > last || to <= first) return { bucket_s: null, points: [] };
  const whole = wholeHours(from, to, last);
  if (!whole) return null;
  const { from: start, to: end } = whole;
  const width = Math.max(1, Math.ceil((end - start) / HOUR / points)) * HOUR;
  const buckets = new Map<number, Hour[]>();
  for (const h of shown) {
    if (h.at < start || h.at >= end) continue;
    const k = Math.floor((h.at - start) / width);
    buckets.set(k, [...(buckets.get(k) ?? []), h]);
  }
  return {
    bucket_s: width / 1000,
    points: [...buckets].map(([k, b]) => {
      const n = b.reduce((a, h) => a + h.n, 0);
      return {
        at: iso(start + k * width),
        value: b.reduce((a, h) => a + h.mean * h.n, 0) / n,
        min: Math.min(...b.map((h) => h.min)),
        max: Math.max(...b.map((h) => h.max)),
        n,
        text: null,
      };
    }),
  };
}
