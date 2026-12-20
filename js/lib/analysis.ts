// Root-cause tools over process data.

import { cohensD, mean, pearson, median } from './stats.ts';
import type { Variable } from './types.ts';
import { t } from './i18n.ts';
import { number } from './format.ts';

// Rows are plain records; fields are looked up by name.
const field = (row: object, key: string): unknown => (row as Record<string, unknown>)[key];

export interface Finding {
  segment: string;
  variable: string;
  label: string;
  unit: string;
  ngMean: number;
  okMean: number;
  effect: number;
  r: number;
  ngCount: number;
  okCount: number;
}

export interface Explanation extends Finding {
  direction: 'high' | 'low';
  delta: number;
  text: string;
}

const num = (row: object, key: string): number => Number(field(row, key));

// Rank variables by how strongly they separate failed (NG) from healthy rows.
// When `splitBy` is set the ranking is done per segment, which exposes
// effects that cancel out when everything is pooled.
export function correlationFinder<R extends object>(
  rows: readonly R[],
  variables: readonly Variable[],
  { outcome = 'ng', splitBy = null }: { outcome?: string; splitBy?: string | null } = {},
): Finding[] {
  const segments = splitBy ? [...new Set(rows.map((r) => String(field(r, splitBy))))] : ['all'];
  const findings: Finding[] = [];
  for (const seg of segments) {
    const subset = splitBy ? rows.filter((r) => String(field(r, splitBy)) === seg) : rows;
    const bad = subset.filter((r) => field(r, outcome));
    const good = subset.filter((r) => !field(r, outcome));
    for (const v of variables) {
      const a = bad.map((r) => num(r, v.key));
      const b = good.map((r) => num(r, v.key));
      findings.push({
        segment: seg,
        variable: v.key,
        label: v.label,
        unit: v.unit,
        ngMean: mean(a),
        okMean: mean(b),
        effect: cohensD(a, b),
        r: pearson(
          subset.map((r) => num(r, v.key)),
          subset.map((r) => (field(r, outcome) ? 1 : 0)),
        ),
        ngCount: a.length,
        okCount: b.length,
      });
    }
  }
  return findings.sort((x, y) => Math.abs(y.effect) - Math.abs(x.effect));
}

// Explain the top finding per segment in plain language.
export function explain(findings: readonly Finding[], { minEffect = 0.8 } = {}): Explanation[] {
  const bySeg = new Map<string, Finding>();
  for (const f of findings) if (!bySeg.has(f.segment)) bySeg.set(f.segment, f);
  return [...bySeg.values()]
    .filter((f) => Math.abs(f.effect) >= minEffect)
    .map((f) => ({
      ...f,
      direction: f.ngMean > f.okMean ? 'high' : 'low',
      delta: f.ngMean - f.okMean,
      text: t('analysis.explain', {
        segment: cap(f.segment),
        label: f.label.toLowerCase(),
        direction: f.ngMean > f.okMean ? 'high' : 'low',
        ng: fmt(f.ngMean),
        ok: fmt(f.okMean),
        delta: signed(f.ngMean - f.okMean),
        unit: f.unit,
      }),
    }));
}

export interface WearResult {
  channel: string;
  baseline: number;
  last: number;
  change: number;
}

// A gap more than this many times a signal's usual spacing between readings is idle (#566).
export const IDLE_FACTOR = 4;

// Of the hours 0 to total - 1, in order, those that aren't idle, given the ones with readings, as
// the API's wear.working_slots: the usual spacing is the median gap between hours with readings
// (1 with fewer than two); the empty hours of a gap more than IDLE_FACTOR times it are idle, and so
// are those after the last reading when `total` is that far from it.
export function workingSlots(occupied: readonly number[], total: number): number[] {
  const have = [...new Set(occupied)].sort((a, b) => a - b);
  const gaps = have.slice(1).map((b, i) => b - have[i]!);
  const longest = IDLE_FACTOR * (gaps.length ? median(gaps) : 1);
  const idle = new Set<number>();
  const drop = (from: number, to: number): void => {
    for (let s = from; s < to; s++) idle.add(s);
  };
  have.slice(1).forEach((b, i) => {
    if (b - have[i]! > longest) drop(have[i]! + 1, b);
  });
  const lastSeen = have.at(-1);
  if (lastSeen !== undefined && total - lastSeen > longest) drop(lastSeen + 1, total);
  return Array.from({ length: total }, (_, s) => s).filter((s) => !idle.has(s));
}

// Compare the last `windowHours` of a channel with its earlier baseline. An hour whose value isn't
// a number has no reading; idle stretches of them (a night, a weekend for a signal read every
// minute, not a 6-hourly signal's usual gap) are skipped, so the windows are working hours.
export function wearCheck<K extends string>(
  series: readonly Record<K, number>[],
  channel: K,
  { until, windowHours = 24 }: { until?: number; windowHours?: number } = {},
): WearResult {
  const values = series.slice(0, until ?? series.length).map((s) => s[channel]);
  const kept = workingSlots(
    values.flatMap((v, i) => (Number.isFinite(v) ? [i] : [])),
    values.length,
  );
  const of = (slots: number[]): number[] => slots.map((s) => values[s]!).filter(Number.isFinite);
  const end = kept.length;
  const recent = of(kept.slice(Math.max(0, end - windowHours), end));
  const baseline = of(kept.slice(0, Math.max(1, end - windowHours)));
  const base = median(baseline);
  const last = median(recent.slice(-4));
  return { channel, baseline: base, last, change: (last - base) / base };
}

const cap = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);
const fmt = (n: number): string => number(Math.round(n));
const signed = (n: number): string => `${n >= 0 ? '+' : '−'}${fmt(Math.abs(n))}`;
