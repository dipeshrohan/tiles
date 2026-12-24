// The sample site's readings (#654): kept as recorded, delta-coded, and cut into buckets as the API's
// api_series.py does, so a chart of them is the chart the API would give.
import type { SignalSeries } from './api.ts';

// Readings of one signal over stretches of time, each whole between `from` and `to` (excluded), in
// milliseconds: `t` each reading's time after the one before it (the first after `from`), `v` its value.
export interface Stretch {
  from: number;
  to: number;
  t: number[];
  v: number[];
}

// A signal's readings from `from` to `to` in at most `points`: as they are, or in equal buckets with
// their average, minimum and maximum. Null when they weren't recorded for all of that time.
export function readSeries(
  stretches: readonly Stretch[],
  from: number,
  to: number,
  points: number,
  on: (t: number) => number = (t) => t, // moves a recorded time on to the one it is shown at
): Pick<SignalSeries, 'bucket_s' | 'points'> | null {
  const s = stretches.find((x) => on(x.from) <= from && to <= on(x.to));
  if (!s) return null;
  const rows: { at: number; v: number }[] = [];
  let at = s.from;
  s.t.forEach((d, i) => {
    at += d;
    const v = s.v[i];
    const shown = on(at);
    if (shown >= from && shown < to && v !== undefined) rows.push({ at: shown, v });
  });
  rows.sort((a, b) => a.at - b.at); // an hour the clock skips lands on the next
  const iso = (ms: number): string => new Date(ms).toISOString();
  if (rows.length <= points)
    return {
      bucket_s: null,
      points: rows.map(({ at, v }) => ({ at: iso(at), value: v, min: v, max: v, n: 1, text: null })),
    };
  const width = Math.ceil((to - from) / points);
  const buckets = new Map<number, { sum: number; min: number; max: number; n: number }>();
  for (const { at, v } of rows) {
    const k = Math.floor((at - from) / width);
    const b = buckets.get(k);
    if (!b) buckets.set(k, { sum: v, min: v, max: v, n: 1 });
    else Object.assign(b, { sum: b.sum + v, min: Math.min(b.min, v), max: Math.max(b.max, v), n: b.n + 1 });
  }
  return {
    bucket_s: width / 1000,
    points: [...buckets].map(([k, b]) => ({
      at: iso(from + k * width),
      value: b.sum / b.n,
      min: b.min,
      max: b.max,
      n: b.n,
      text: null,
    })),
  };
}
