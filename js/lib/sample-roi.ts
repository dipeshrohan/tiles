// The sample site's ROI report (#654), by the API's rules (roi.py): the pilot period against the baseline,
// its Markdown and its digest to the letter. test/fixtures/sample-roi.json holds both sides
// (test/sample-roi.test.js, api/tests/test_sample_site.py), and scripts/sample-site.js --check the recorded
// plant's reports to the API's own.
import { t } from './i18n.ts';
import { dumps, isoformat, order } from './python-text.ts';
import type { RoiAvoided, RoiPeriod, RoiReport, RoiRequest } from './roi.ts';
import { leftOut, MAX_EVENTS, performanceOf, type Scored, type SiteEvent } from './sample-performance.ts';
import { markdown } from './sample-roi-text.ts';
import { Refused } from './sample-warnings.ts';
import { sha256 } from './sha256.ts';

type Counts = RoiPeriod['counts'];
const HOUR = 3_600_000;
const MAX_STOP = 24 * 30; // hours, as the API takes
const FLOATS = ['hours_per_stop', 'cost_per_hour', 'cost_per_scrap', 'baseline_parts', 'pilot_parts'];

function check(q: RoiRequest): void {
  const ends = (['baseline', 'pilot'] as const).find((p) => Date.parse(q[`${p}_end`]) <= Date.parse(q[`${p}_start`]));
  if (ends) throw new Refused(422, 'roi.empty', '', { field: `${ends}_end` });
  if (Date.parse(q.baseline_end) > Date.parse(q.pilot_start))
    throw new Refused(422, 'roi.order', '', { field: 'baseline_end' });
  if ((q.hours_per_stop ?? 0) > MAX_STOP)
    throw new Refused(422, null, t('api.field.less_than_equal', { le: MAX_STOP }), { field: 'hours_per_stop' });
}

// Stops and scrap avoided, made into hours and cost.
function avoidedOf(stops: number, scrap: number, q: RoiRequest): RoiAvoided {
  const hours = q.hours_per_stop === null ? null : stops * q.hours_per_stop;
  const money = [
    ...(hours === null || q.cost_per_hour === null ? [] : [hours * q.cost_per_hour]),
    ...(q.cost_per_scrap === null ? [] : [scrap * q.cost_per_scrap]),
  ];
  return { stops, downtime_hours: hours, scrap, cost: money.length ? money.reduce((a, b) => a + b, 0) : null };
}

export type RoiSite = Pick<Scored, 'detectors' | 'warnings' | 'events' | 'stops' | 'planned' | 'clock'>;

export function roiOf(site: RoiSite, q: RoiRequest): RoiReport {
  check(q);
  const tooMany = (): never => {
    throw new Refused(422, 'roi.too_many', '', { limit: MAX_EVENTS });
  };
  const byUnit = q.baseline_parts !== null && q.pilot_parts !== null;
  const planned = leftOut(site.stops, site.planned);
  const downtime = site.events.filter((e) => e.kind === 'downtime');
  const counted = (events: readonly SiteEvent[]): Counts => {
    const stops = events.filter((e) => e.kind === 'downtime').length;
    return { downtime: stops, scrap: events.length - stops };
  };
  const rateOf = (count: number, days: number, parts: number | null): number =>
    parts === null ? count / days : (count / parts) * 1000;

  const made = (name: 'baseline' | 'pilot') => {
    const [start, end] = [Date.parse(q[`${name}_start`]), Date.parse(q[`${name}_end`])];
    const scored = (() => {
      try {
        // Its end is inclusive there: a microsecond earlier, so that a stop at the boundary counts once.
        const to = end - 0.001;
        return performanceOf({
          ...{ ...site, start, end: to, events: downtime, codes: q.codes, horizon: q.horizon_hours * HOUR },
        });
      } catch (e) {
        if (e instanceof Refused) return tooMany();
        throw e;
      }
    })();
    const events = site.events
      .filter(
        (e) =>
          (e.kind === 'scrap' || (e.kind === 'downtime' && (!q.codes.length || q.codes.includes(e.code)))) &&
          e.at >= start &&
          e.at < end &&
          e.code !== '' &&
          !planned(e),
      )
      .sort((a, b) => a.at - b.at || order(a.asset, b.asset) || order(a.kind, b.kind) || order(a.code, b.code));
    if (events.length > MAX_EVENTS) tooMany();
    const days = (end - start) / (24 * HOUR);
    const parts = byUnit ? q[`${name}_parts`] : null;
    const counts = counted(events);
    const { totals, caught_by } = scored;
    const period: RoiPeriod = {
      start: new Date(start).toISOString(),
      end: new Date(end).toISOString(),
      days,
      parts,
      counts,
      rates: { downtime: rateOf(counts.downtime, days, parts), scrap: rateOf(counts.scrap, days, parts) },
      by_asset: [...new Set(events.map((e) => e.asset))]
        .sort(order)
        .map((asset) => ({ asset, ...counted(events.filter((e) => e.asset === asset)) })),
      warnings: {
        warnings: totals.warnings,
        events: totals.events,
        caught: totals.caught,
        recall: totals.recall,
        precision: totals.precision,
        false_per_day: totals.false_per_day,
        median_warning_seconds: totals.warning_seconds?.median ?? null,
      },
    };
    return { period, events, caught: caught_by, span: [isoformat(start), isoformat(end)] };
  };
  const [b, p] = [made('baseline'), made('pilot')];
  const scale = p.period.parts === null ? p.period.days : p.period.parts / 1000; // the pilot in the rates' unit
  const avoided = (before: Counts, after: Counts): RoiAvoided => {
    const of = (k: keyof Counts): number => rateOf(before[k], b.period.days, b.period.parts) * scale - after[k];
    return avoidedOf(of('downtime'), of('scrap'), q);
  };
  const total = avoided(b.period.counts, p.period.counts);
  const none = { downtime: 0, scrap: 0 };
  const at = (x: RoiPeriod, asset: string): Counts => {
    const { downtime: stops, scrap } = x.by_asset.find((y) => y.asset === asset) ?? none;
    return { downtime: stops, scrap };
  };
  const assets = [...new Set([...b.period.by_asset, ...p.period.by_asset].map((x) => x.asset))].sort(order);
  const warned = Object.values(p.caught).reduce((a, n) => a + n, 0);
  const [from, to] = [Date.parse(q.baseline_start), Date.parse(q.pilot_end)];
  const inputs = {
    hours_per_stop: q.hours_per_stop,
    hours_source: q.hours_source,
    cost_per_hour: q.cost_per_hour,
    cost_per_scrap: q.cost_per_scrap,
    currency: q.currency,
    baseline_parts: q.baseline_parts,
    pilot_parts: q.pilot_parts,
    codes: q.codes,
    horizon_seconds: q.horizon_hours * 3600,
    planned_codes: [...site.planned].sort(order),
    planned_stops: site.stops
      .map((s) => ({
        asset: s.asset,
        start: isoformat(Date.parse(s.starts_at)),
        end: isoformat(Date.parse(s.ends_at)),
      }))
      .filter((s) => Date.parse(s.start) < to && Date.parse(s.end) > from)
      .sort((x, y) => order(x.start, y.start) || order(x.asset ?? '', y.asset ?? '') || order(x.end, y.end)),
  };
  const events = (of: readonly SiteEvent[]) => of.map((e) => [isoformat(e.at), e.asset, e.kind, e.code]);
  const body = {
    caught: { baseline: b.caught, pilot: p.caught },
    inputs,
    periods: { baseline: b.span, pilot: p.span },
    events: { baseline: events(b.events), pilot: events(p.events) },
  };
  const report = {
    periods: { baseline: b.period, pilot: p.period },
    avoided: total,
    by_machine: assets.map((asset) => {
      const [before, after] = [at(b.period, asset), at(p.period, asset)];
      return { asset, baseline: before, pilot: after, avoided: avoided(before, after) };
    }),
    by_model: Object.entries(p.caught)
      .sort(([x, n], [y, m]) => m - n || order(x, y))
      .map(([detector, stops_warned]) => {
        const share = stops_warned / warned;
        const hours = total.downtime_hours === null ? null : total.downtime_hours * share;
        const cost = hours === null || q.cost_per_hour === null ? null : hours * q.cost_per_hour;
        return { detector, stops_warned, share, stops: (total.stops ?? 0) * share, downtime_hours: hours, cost };
      }),
    inputs,
    digest: sha256(dumps(body, [...FLOATS, 'horizon_seconds'])),
  };
  return { ...report, markdown: markdown(report) };
}
