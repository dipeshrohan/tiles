// How the sample site's readings are written in its files (#654): whole numbers as the steps from one to
// the next, each in as few characters as it needs, times shared by the signals read together, and each
// signal's values times a power of ten that makes them whole. scripts/sample-site.js packs, the page unpacks.
import type { Reading } from './sample-series.ts';

const DIGITS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz-_';
const VALUE = new Map([...DIGITS].map((c, i) => [c, i]));

// The readings come in a file for each large machine's signals and one for the rest's: a page loads those
// of the signals it plots.
export const GROUPS = ['dc01', 'dc02', 'dc03', 'dc04', 'other'] as const;
export type Group = (typeof GROUPS)[number];
export const groupOf = (tag: string): Group => GROUPS.find((g) => tag.startsWith(g)) ?? 'other';

// Whole numbers as written: five bits a character, the sixth says that more follow; the sign first.
// `apart`: each by itself rather than as the step from the one before it.
export function packed(numbers: readonly number[], apart = false): string {
  let last = 0;
  let out = '';
  for (const n of numbers) {
    const step = n - last;
    if (!apart) last = n;
    let rest = step < 0 ? -2 * step - 1 : 2 * step;
    do {
      const five = rest % 32;
      rest = Math.floor(rest / 32);
      out += DIGITS.charAt(five + (rest ? 32 : 0));
    } while (rest);
  }
  return out;
}

export function unpacked(text: string, apart = false): number[] {
  const out: number[] = [];
  let [last, n, unit] = [0, 0, 1];
  for (const c of text) {
    const v = VALUE.get(c) ?? 0;
    n += (v % 32) * unit;
    unit *= 32;
    if (v >= 32) continue;
    const step = n % 2 ? -(n + 1) / 2 : n / 2;
    out.push(last + step);
    if (!apart) last += step;
    [n, unit] = [0, 1];
  }
  return out;
}

// How many decimals a signal's values are written with; 99 when one is too small to be written with any.
const most = (values: readonly number[]): number =>
  values.reduce((a, v) => Math.max(a, /e/.test(String(v)) ? 99 : (String(v).split('.')[1] ?? '').length), 0);
// The decimals to keep of them by the hour: all, of a tag of the plant; of a model's output, worked out to
// the last bit, as many as give its largest value 9 digits.
export function decimalsFor(values: readonly number[]): number {
  const written = most(values);
  if (written <= 5) return written;
  return Math.max(0, 8 - Math.floor(Math.log10(values.reduce((a, v) => Math.max(a, Math.abs(v)), 0) || 1)));
}

const whole = (v: number, decimals: number): number => Math.round(v * 10 ** decimals);
// Back from it: rounded, so that 712 hundredths are 7.12 and not a last bit more.
const back = (n: number, decimals: number): number => Number((n / 10 ** decimals).toPrecision(15));

// Every reading of some signals from `from` on (each its own, if later) to the end of the data.
export interface WeekData {
  from: number;
  times: string[];
  // `t`: which times. A tag of the plant: `d` its decimals, `v` its values times that power of ten. A model's
  // output, to its last bit (a wear check may turn on it): `x` its values, each once, `v` which of them.
  signals: Record<string, { from?: number; t: number; v: string } & ({ d: number } | { x: number[] })>;
}
export function packWeek(from: number, signals: readonly { id: string; from: number; rows: Reading[] }[]): WeekData {
  const times: string[] = [];
  const out: WeekData = { from, times, signals: {} };
  for (const s of signals) {
    const values = s.rows.map((r) => r.v ?? 0);
    const d = most(values);
    const x = [...new Set(values)].sort((a, b) => a - b);
    const which = new Map(x.map((v, i) => [v, i]));
    out.signals[s.id] = {
      ...(s.from === from ? {} : { from: s.from }),
      t: shared(times, packed(s.rows.map((r) => r.at - from))),
      ...(d <= 5
        ? { d, v: packed(values.map((v) => whole(v, d))) }
        : { x, v: packed(values.map((v) => which.get(v) ?? 0)) }),
    };
  }
  return out;
}
export function weekOf(data: WeekData, id: string): { from: number; rows: Reading[] } | null {
  const s = data.signals[id];
  if (!s) return null;
  const v = unpacked(s.v);
  const value = (n: number): number => ('x' in s ? (s.x[n] ?? 0) : back(n, s.d));
  const rows = unpacked(data.times[s.t] ?? '').map((at, i) => ({ at: data.from + at, v: value(v[i] ?? 0) }));
  return { from: s.from ?? data.from, rows };
}

// Each clock hour of some signals: how many readings, their average, minimum and maximum.
export interface Hour {
  at: number; // its start
  read?: number; // when its one reading was, of a signal never read more than once an hour
  n: number;
  mean: number;
  min: number;
  max: number;
}
export interface HoursData {
  from: number;
  // The hours with readings, and how many in each: "<hours> <counts>"; for signals read once an hour, the
  // times they were read, in milliseconds.
  times: string[];
  // `min`, `max` as its distance from it, and `sum` as its from n times it: whole numbers all, so the average
  // of a plant's tag is exact. Neither where every hour has one reading.
  signals: Record<string, { t: number; d: number; min: string; max?: string; sum?: string }>;
}
const HOUR = 3_600_000;
export function packHours(from: number, signals: readonly { id: string; hours: Hour[] }[]): HoursData {
  const times: string[] = [];
  const out: HoursData = { from, times, signals: {} };
  for (const { id, hours } of signals) {
    const d = decimalsFor(hours.flatMap((h) => [h.min, h.max]));
    const min = hours.map((h) => whole(h.min, d));
    const off = (of: (h: Hour, low: number) => number) =>
      packed(
        hours.map((h, i) => of(h, min[i] ?? 0)),
        true,
      );
    out.signals[id] = {
      t: shared(
        times,
        hours.every((h) => h.read !== undefined)
          ? packed(hours.map((h) => (h.read ?? 0) - from))
          : `${packed(hours.map((h) => (h.at - from) / HOUR))} ${off((h) => h.n)}`,
      ),
      d,
      min: packed(min),
      ...(hours.every((h) => h.n === 1)
        ? {}
        : { max: off((h, low) => whole(h.max, d) - low), sum: off((h, low) => whole(h.mean * h.n, d) - low * h.n) }),
    };
  }
  return out;
}
export function hoursOf(data: HoursData, id: string): Hour[] | null {
  const s = data.signals[id];
  if (!s) return null;
  const [at = '', counts] = (data.times[s.t] ?? '').split(' ');
  const min = unpacked(s.min);
  if (counts === undefined)
    return unpacked(at).map((ms, i) => {
      const v = back(min[i] ?? 0, s.d);
      const read = data.from + ms;
      return { at: Math.floor(read / HOUR) * HOUR, read, n: 1, mean: v, min: v, max: v };
    });
  const n = unpacked(counts, true);
  const [max, sum] = [unpacked(s.max ?? '', true), unpacked(s.sum ?? '', true)];
  return unpacked(at).map((h, i) => {
    const [low, count] = [min[i] ?? 0, n[i] ?? 1];
    return {
      at: data.from + h * HOUR,
      n: count,
      mean: back(low + (sum[i] ?? 0) / count, s.d),
      min: back(low, s.d),
      max: back(low + (max[i] ?? 0), s.d),
    };
  });
}

// The event streams, whole: when, and which of the stream's texts.
export type EventsData = Record<string, { t: string; texts: string[]; v: string }>;
export function packEvents(rows: readonly Reading[]): EventsData[string] {
  const texts = [...new Set(rows.map((r) => r.text ?? ''))];
  return { t: packed(rows.map((r) => r.at)), texts, v: packed(rows.map((r) => texts.indexOf(r.text ?? ''))) };
}
export function eventsOf(data: EventsData, id: string): Reading[] | null {
  const s = data[id];
  if (!s) return null;
  const which = unpacked(s.v);
  return unpacked(s.t).map((at, i) => ({ at, v: null, text: s.texts[which[i] ?? 0] ?? '' }));
}

function shared(times: string[], one: string): number {
  const at = times.indexOf(one);
  return at >= 0 ? at : times.push(one) - 1;
}
