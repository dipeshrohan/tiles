// The sample site's wear check (#654): what POST …/signals/{id}/wear-check answers (api_wear.py, with
// wear.py's sums), from the readings themselves. test/fixtures/sample-wear.json holds both to the same.
import { workingSlots } from './analysis.ts';
import type { WearCheckQuery, WearCheckResult } from './api.ts';
import type { Reading } from './sample-series.ts';
import { median } from './stats.ts';

const MINUTE = 60_000;
const LOOKBACK = 3; // how many times its windows the check looks back over, for the idle time it leaves out
const MIN_BASELINE = 6;

type Direction = 'up' | 'down' | 'either';
interface Bucket {
  slot: number;
  value: number;
  n: number;
}

const windows = (q: WearCheckQuery) => {
  const width = (q.bucket_minutes ?? 60) * MINUTE;
  const slots = (hours: number): number => Math.round((hours * 60 * MINUTE) / width);
  return { width, recent: slots(q.recent_hours ?? 24), base: slots(q.baseline_hours ?? 72) };
};
// The earliest reading a check that ends at `end` depends on.
export const wearSince = (q: WearCheckQuery, end: number): number => {
  const { width, recent, base } = windows(q);
  return end - LOOKBACK * (recent + base) * width;
};

// To the even neighbour when halfway, as Python rounds.
function halfEven(x: number): number {
  const floor = Math.floor(x);
  if (x - floor !== 0.5) return Math.round(x);
  return floor % 2 ? floor + 1 : floor;
}
// `x` with `decimals`, as Python writes it: from the number's exact value, halfway to the even digit.
export function python(x: number, decimals: number): string {
  const [whole = '0', part = ''] = Math.abs(x).toFixed(100).split('.');
  const kept = BigInt(whole + part.slice(0, decimals));
  const rest = BigInt(part.slice(decimals).padEnd(1, '0'));
  const half = 5n * 10n ** BigInt(Math.max(1, part.length - decimals) - 1);
  const up = rest > half || (rest === half && kept % 2n === 1n);
  const digits = String(kept + (up ? 1n : 0n)).padStart(decimals + 1, '0');
  const cut = digits.length - decimals;
  return `${x < 0 ? '-' : ''}${digits.slice(0, cut)}${decimals ? `.${digits.slice(cut)}` : ''}`;
}
const grouped = (digits: string): string => digits.replace(/\B(?<!\.\d*)(?=(\d{3})+(?!\d))/g, ',');
const trimmed = (digits: string): string => (digits.includes('.') ? digits.replace(/\.?0+$/, '') : digits);
// `x` with that many significant digits, as Python's `:g` writes it.
export function general(x: number, digits = 6): string {
  if (!x) return '0';
  const [m = '', e = ''] = x.toExponential(digits - 1).split('e');
  const power = Number(e); // once rounded: 999.96 is 1,000 with four
  return power < -4 || power >= digits
    ? `${trimmed(m)}e${e.slice(0, 1)}${e.slice(1).padStart(2, '0')}`
    : trimmed(python(x, digits - 1 - power));
}
// notify.number_text: four significant digits, or whole from 1,000 on.
export const numberText = (x: number): string => grouped(Math.abs(x) >= 1000 ? python(x, 0) : general(x, 4));
const withUnit = (x: number, unit: string | null): string => (unit ? `${numberText(x)} ${unit}` : numberText(x));
const lasting = (hours: number): string =>
  hours < 1
    ? `${Math.max(1, halfEven(hours * 60))} min`
    : hours < 48
      ? `${python(hours, 0)} h`
      : `${python(hours / 24, 0)} days`;

// Hours until the level reaches the limit at that slope: 0 when it is there or past it, null when never.
function hoursTo(limit: number | null, level: number, slope: number | null, way: Direction): number | null {
  if (limit === null) return null;
  const gap = limit - level;
  if (gap === 0 || (way === 'up' && gap < 0) || (way === 'down' && gap > 0)) return 0;
  if (!slope || gap > 0 !== slope > 0) return null;
  return gap / slope;
}

// Sen's 95% interval of the slope, from the sorted slopes between every two points.
function senInterval(points: { at: number; value: number }[], slopes: number[]): [number, number] | null {
  const n = points.length;
  if (n < 3 || !slopes.length) return null;
  const counts = new Map<number, number>();
  for (const p of points) counts.set(p.value, (counts.get(p.value) ?? 0) + 1);
  const ties = [...counts.values()].reduce((a, k) => a + (k > 1 ? k * (k - 1) * (2 * k + 5) : 0), 0);
  const c = 1.96 * Math.sqrt(Math.max(0, (n * (n - 1) * (2 * n + 5) - ties) / 18));
  const low = Math.max(0, halfEven((slopes.length - c) / 2) - 1);
  const high = Math.min(slopes.length - 1, halfEven((slopes.length + c) / 2));
  return [slopes[low] ?? 0, slopes[high] ?? 0];
}

export function wearOf(
  signal: { id: string; tag: string; unit: string | null },
  rows: readonly Reading[], // every one from wearSince() to `end`
  end: number,
  q: WearCheckQuery,
): WearCheckResult {
  const { width, recent: nRecent, base: nBase } = windows(q);
  const [direction, threshold, limit, last] = [
    q.direction ?? 'either',
    q.threshold ?? 0.05,
    q.limit ?? null,
    q.last ?? 4,
  ];
  const since = wearSince(q, end);
  const bySlot = new Map<number, number[]>();
  for (const r of rows) {
    if (r.v === null || r.at < since || r.at >= end) continue;
    const slot = Math.floor((r.at - since) / width);
    const in_ = bySlot.get(slot);
    if (in_) in_.push(r.v);
    else bySlot.set(slot, [r.v]);
  }
  const buckets = (slots: number[]): Bucket[] =>
    slots.flatMap((slot) => {
      const v = bySlot.get(slot);
      return v ? [{ slot, value: median(v), n: v.length }] : [];
    });
  const kept = workingSlots([...bySlot.keys()], LOOKBACK * (nRecent + nBase)).slice(-(nRecent + nBase));
  const recent = buckets(kept.slice(-nRecent));
  const baseline = buckets(kept.slice(0, -nRecent));
  const timeOf = (slot: number): number => since + slot * width;
  const recentFrom = kept.length ? timeOf(kept.slice(-nRecent)[0] ?? 0) : end - nRecent * width;
  const start = kept.length > nRecent ? timeOf(kept[0] ?? 0) : recentFrom - nBase * width;

  let verdict: WearCheckResult['verdict'] = 'not_enough_data';
  let base: number | null = null;
  let level: number | null = null;
  let change: number | null = null;
  let slope: number | null = null;
  let hours: number | null = null;
  let between: [number, number | null] | null = null;
  if (baseline.length >= MIN_BASELINE && recent.length >= last) {
    base = median(baseline.map((b) => b.value));
    level = median(recent.slice(-last).map((b) => b.value));
    const points = recent.map((b) => ({ at: (timeOf(b.slot) - start) / (60 * MINUTE), value: b.value }));
    const slopes = points.flatMap((a, i) => points.slice(i + 1).map((b) => (b.value - a.value) / (b.at - a.at)));
    slopes.sort((a, b) => a - b);
    slope = slopes.length ? median(slopes) : null;
    change = base ? (level - base) / Math.abs(base) : null;
    if (change !== null) {
      const moved = { up: change >= threshold, down: change <= -threshold, either: Math.abs(change) >= threshold };
      verdict = moved[direction] ? 'wearing' : 'stable';
    }
    const way: Direction = direction !== 'either' || limit === null ? direction : limit >= base ? 'up' : 'down';
    hours = hoursTo(limit, level, slope, way);
    const at = level;
    const reached = (senInterval(points, slopes) ?? []).map((s) => hoursTo(limit, at, s, way));
    const times = reached.filter((x) => x !== null);
    if (times.length) between = [Math.min(...times), times.length === reached.length ? Math.max(...times) : null];
  }
  const iso = (ms: number): string => new Date(ms).toISOString();
  return {
    signal_id: signal.id,
    tag: signal.tag,
    unit: signal.unit,
    start: iso(start),
    recent_from: iso(recentFrom),
    end: iso(end),
    verdict,
    baseline: base,
    last: level,
    change,
    slope_per_day: slope === null ? null : slope * 24,
    hours_to_limit: hours,
    hours_to_limit_earliest: between?.[0] ?? null,
    hours_to_limit_latest: between?.[1] ?? null,
    baseline_buckets: baseline.length,
    recent_buckets: recent.length,
    text: explain(),
    buckets: [...baseline, ...recent].map((b) => ({ at: iso(timeOf(b.slot)), value: b.value, n: b.n })),
  };

  // The API's own sentence (api_wear.explain), which it writes in English.
  function explain(): string {
    if (verdict === 'not_enough_data' || base === null || level === null || change === null)
      return (
        `Not enough readings: ${baseline.length} baseline bucket(s) (at least ${MIN_BASELINE}) ` + // i18n-ok: the API's
        `and ${recent.length} recent one(s) (at least ${last}), with a baseline other than 0.` // i18n-ok: the API's
      );
    const unit = signal.unit;
    const parts = [
      `${verdict === 'wearing' ? 'Wearing' : 'Stable'}: the recent level is ${withUnit(level, unit)}, ` + // i18n-ok: the API's
        `${python(Math.abs(change) * 100, 1)}% ${change >= 0 ? 'above' : 'below'} the baseline of ` + // i18n-ok: the API's
        `${withUnit(base, unit)} (the threshold is ${Number((threshold * 100).toPrecision(6))}%)`, // i18n-ok: the API's
    ];
    if (slope !== null) {
      const day = slope * 24;
      const moving = day > 0 ? 'rises' : day < 0 ? 'falls' : 'holds steady';
      parts.push(`it ${moving}${day ? ` ${withUnit(Math.abs(day), unit)} a day` : ''}`); // i18n-ok: the API's
    }
    if (limit !== null) {
      const at = withUnit(limit, unit);
      if (hours === 0)
        parts.push(`it has reached the limit of ${at}`); // i18n-ok: the API's
      else if (hours !== null)
        parts.push(`at that pace it reaches ${at} in about ${lasting(hours)}`); // i18n-ok: the API's
      else parts.push(`it is not heading for the limit of ${at}`); // i18n-ok: the API's
    }
    return `${parts.join('; ')}.`;
  }
}
