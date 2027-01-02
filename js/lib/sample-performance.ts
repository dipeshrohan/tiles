// The sample site's warning performance (#654), by the API's rules (performance.py, backtest.score): each
// detector's warnings scored against its machine's events over the part of the period it judged, and in total.
// test/fixtures/sample-performance.json holds both (test/sample-performance.test.js,
// api/tests/test_sample_site.py), and scripts/sample-site.js --check the recorded plant's figures to the API's own.
import type { Distribution, PerformanceReport, PlannedStop, Scores, WarningInfo } from './api.ts';
import { Refused } from './sample-warnings.ts';

// A detector, with what it has judged: from its signal's first reading to where its runs got to.
export interface Judged {
  id: string;
  name: string;
  signal_tag: string;
  asset: string;
  from: string;
  until: string;
}
export interface SiteEvent {
  at: number;
  asset: string;
  kind: 'downtime' | 'scrap' | 'other';
  signal_tag: string;
  code: string;
}
export interface Scored {
  start: number;
  end: number;
  horizon: number; // ms
  codes: readonly string[]; // none: every event
  detectors: readonly Judged[];
  warnings: readonly WarningInfo[];
  events: readonly SiteEvent[];
  stops: readonly Pick<PlannedStop, 'asset' | 'starts_at' | 'ends_at'>[];
  planned: readonly string[]; // the MES's codes for planned downtime
  clock: (t: number) => number; // the site's distance from UTC
}

const DAY = 24 * 3_600_000;
export const MAX_EVENTS = 20_000; // in a period, as the API reads at once
const SHOWN = 200;
const iso = (t: number): string => new Date(t).toISOString();

function spreadOf(seconds: readonly number[]): Distribution | null {
  const s = [...seconds].sort((a, b) => a - b);
  const q = (p: number): number => {
    const x = p * (s.length - 1);
    const low = s[Math.floor(x)] ?? 0;
    return low + ((s[Math.floor(x) + 1] ?? low) - low) * (x - Math.floor(x));
  };
  return s.length ? { count: s.length, min: q(0), p10: q(0.1), median: q(0.5), p90: q(0.9), max: q(1) } : null;
}

interface Started {
  at: number;
  w: WarningInfo;
}
// Warnings against events, both in the order of their times, over history judged from `start` to `end`.
function score(
  warnings: readonly Started[],
  events: readonly SiteEvent[],
  horizon: number,
  start: number,
  end: number,
) {
  const inside = events.filter((e) => start <= e.at && e.at <= end);
  // An event is warned of by the earliest warning within the horizon before it.
  const outcomes = inside.map((e) => ({ e, by: warnings.find((w) => w.at > e.at - horizon && w.at <= e.at) ?? null }));
  const counted = warnings.filter((w) => w.at >= start);
  let [right, wrong, pending] = [0, 0, 0];
  for (const w of counted) {
    const next = inside.find((e) => e.at >= w.at);
    if (next && next.at < w.at + horizon) right++;
    else if (w.at + horizon > end) pending++;
    else wrong++;
  }
  const seconds = outcomes.flatMap(({ e, by }) => (by ? [(e.at - by.at) / 1000] : []));
  return { outcomes, counted: counted.length, right, wrong, pending, seconds };
}

const sum = <T>(of: readonly T[], what: (x: T) => number): number => of.reduce((n, x) => n + what(x), 0);
// Its figures, as the API gives them.
function scores(all: readonly ReturnType<typeof score>[], days: number, period: readonly Started[]): Scores {
  // What people said of every warning in the period, before the detector's first reading there too.
  const said = { true_alarm: 0, false_alarm: 0, unknown: 0, unresolved: 0 };
  for (const { w } of period) said[w.outcome ?? 'unresolved']++;
  const seconds = all.flatMap((s) => s.seconds);
  const [right, wrong] = [sum(all, (s) => s.right), sum(all, (s) => s.wrong)];
  const events = sum(all, (s) => s.outcomes.length);
  return {
    warnings: sum(all, (s) => s.counted),
    true_warnings: right,
    false_warnings: wrong,
    pending_warnings: sum(all, (s) => s.pending),
    events,
    caught: seconds.length,
    recall: events ? seconds.length / events : null,
    precision: right + wrong ? right / (right + wrong) : null,
    false_per_day: days > 0 ? wrong / days : null,
    warning_seconds: spreadOf(seconds),
    confirmed: said,
  };
}

// Whether an event, or a warning on an asset, is planned work: never counted.
type Stops = Scored['stops'];
function planning(stops: Stops): (at: number, asset: string) => boolean {
  const all = stops.map((s) => ({ asset: s.asset, from: Date.parse(s.starts_at), to: Date.parse(s.ends_at) }));
  return (at, asset) => all.some((s) => at >= s.from && at < s.to && (s.asset === null || s.asset === asset));
}
export function leftOut(stops: Stops, planned: readonly string[]): (e: SiteEvent) => boolean {
  const within = planning(stops);
  return (e) => e.kind === 'downtime' && (planned.includes(e.code) || within(e.at, e.asset));
}

export function performanceOf(o: Scored): PerformanceReport & { caught_by: Record<string, number> } {
  const { start, end, horizon } = o;
  const within = planning(o.stops);
  const planned = leftOut(o.stops, o.planned);
  const events = o.events.filter(
    (e) =>
      e.at >= start && e.at <= end && e.code !== '' && (!o.codes.length || o.codes.includes(e.code)) && !planned(e),
  );
  // At the same moment in the API's order, or the latest listed would differ.
  const order = (x: string, y: string): number => (x < y ? -1 : x > y ? 1 : 0);
  events.sort((a, b) => a.at - b.at || order(a.asset, b.asset) || order(a.signal_tag, b.signal_tag));
  if (events.length > MAX_EVENTS) {
    const reason = `More than ${MAX_EVENTS} events in this period: choose a shorter one, or some codes`; // i18n-ok: the API's
    throw new Refused(422, 'performance.invalid', reason, { reason });
  }
  const detectors = o.detectors.map((d) => {
    const since = Math.max(start, Date.parse(d.from));
    return { ...d, since, to: Math.max(since, Math.min(end, Date.parse(d.until))) };
  });
  // From a horizon before the period: such a warning may warn of an event in it (it isn't counted).
  const warnings = o.warnings
    .map((w): Started => ({ at: Date.parse(w.started_at), w }))
    .filter(({ at }) => at >= start - horizon && at <= end)
    .sort((a, b) => a.at - b.at);
  const of = (d: (typeof detectors)[number]): Started[] =>
    warnings.filter(({ at, w }) => w.detector_id === d.id && !within(at, d.asset));
  const inPeriod = (ws: readonly Started[]): Started[] => ws.filter(({ at }) => at >= start);
  const on = (asset: string): SiteEvent[] => events.filter((e) => e.asset === asset);

  const rows = detectors.map((d) => ({
    ...{ id: d.id, name: d.name, signal_tag: d.signal_tag, asset: d.asset },
    ...{ judged_from: iso(d.since), judged_until: iso(d.to), matched: true },
    ...scores([score(of(d), on(d.asset), horizon, d.since, d.to)], (d.to - d.since) / DAY, inPeriod(of(d))),
  }));

  // The totals: per machine, every detector's warnings together, so an event counts once.
  const watched = [...new Set(detectors.map((d) => d.asset))].sort();
  const whole = watched.map((asset) => {
    const theirs = detectors.filter((d) => d.asset === asset);
    const mine = theirs.flatMap(of).sort((a, b) => a.at - b.at);
    const [since, to] = [Math.min(...theirs.map((d) => d.since)), Math.max(...theirs.map((d) => d.to))];
    return { mine, ...score(mine, on(asset), horizon, since, to) };
  });
  const shown = whole
    .flatMap(({ mine, outcomes }) => outcomes.map((x) => ({ mine, ...x })))
    .map(({ mine, e, by }) => {
      // Its cause: when the warning that warned of it was resolved as a true alarm.
      const known = by && mine.find((w) => w.at === by.at && w.w.outcome === 'true_alarm')?.w.resolved_at;
      const cause = known ? Date.parse(known) : null;
      return {
        ...{ at: iso(e.at), asset: e.asset, kind: e.kind, signal_tag: e.signal_tag, code: e.code },
        warned_at: by && iso(by.at),
        warning_seconds: by && (e.at - by.at) / 1000,
        detector: by && by.w.detector,
        cause_seconds: cause === null ? null : Math.max(0, (cause - e.at) / 1000),
      };
    })
    .sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
  const months = new Map<string, number[]>();
  const caughtBy = new Map<string, number>();
  for (const e of shown) {
    if (e.detector) caughtBy.set(e.detector, (caughtBy.get(e.detector) ?? 0) + 1);
    if (e.kind !== 'downtime' || e.cause_seconds === null) continue;
    const at = Date.parse(e.at);
    const month = iso(at + o.clock(at)).slice(0, 7);
    months.set(month, [...(months.get(month) ?? []), e.cause_seconds]);
  }
  const unwatched = new Map<string, number>();
  for (const e of events) if (!watched.includes(e.asset)) unwatched.set(e.asset, (unwatched.get(e.asset) ?? 0) + 1);
  const inOrder = <T>(of: Map<string, T>): [string, T][] => [...of].sort(([a], [b]) => (a < b ? -1 : 1));
  return {
    start: iso(start),
    end: iso(end),
    horizon_seconds: horizon / 1000,
    totals: scores(whole, (end - start) / DAY, inPeriod(detectors.flatMap(of))),
    detectors: rows,
    unwatched: inOrder(unwatched).map(([asset, n]) => ({ asset, events: n })),
    events: shown.slice(0, SHOWN),
    time_to_cause: inOrder(months).map(([month, seconds]) => ({
      ...{ month, stops: seconds.length, median_seconds: spreadOf(seconds)?.median ?? 0 },
    })),
    caught_by: Object.fromEntries(inOrder(caughtBy)),
  };
}
