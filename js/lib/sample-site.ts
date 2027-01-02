// The sample site (#654): a plant to try Tiles on without a server. It answers the typed client
// (js/lib/api.ts) in place of `fetch`, with what the API itself answered for the die-casting sample
// plant, recorded by scripts/sample-site.js. Nothing in it is made up here: an answer is a recorded one,
// or worked out from recorded readings as the API does, and what neither gives is refused (501).
// In js/page-sample.js, with the recorded answers in js/page-sample-<part>.js: loaded when a page
// first shows the sample, never with the API.
//
// The plant's times are its own (its three months end on 1 June 2026) and are moved on by whole weeks on
// the plant's clock, so that they end just before today: weekdays and shifts stay as they were, also
// across a clock change. The number of weeks is kept in this browser, so nothing moves from visit to
// visit, until the data is STALE weeks behind. What people do here is kept as they did it, when they did
// it; only as the data moves on is it dated anew, once, so that it still follows what it was done to.
import type {
  MachineTimeline,
  InsightDraft,
  InsightSource,
  Membership,
  SavedView,
  SignalInfo,
  SimilarWarnings,
  Site,
  WarningDetail,
  WearCheckQuery,
  WorkOrderIn,
} from './api.ts';
import type { Graph } from './types.ts';
import {
  eventsOf,
  groupOf,
  hoursOf,
  weekOf,
  type EventsData,
  type Group,
  type HoursData,
  type WeekData,
} from './sample-pack.ts';
import { coverageOf, lifeOf, timelineOf, type FloorData } from './sample-floor.ts';
import { cut, readHours, readSeries, shownAt, wholeHours, type Reading, type Stretch } from './sample-series.ts';
import { canList, listSignals } from './sample-signals.ts';
import { listJobs, unpackJobs, type JobsData } from './sample-maintenance.ts';
import { listWarnings, readableSteps, Refused, similarNow, step, worked, type Worked } from './sample-warnings.ts';
import {
  drafted,
  draftsOf,
  exported,
  lastRun,
  LEAD_DAYS,
  listOrders,
  readable,
  restamped,
  shownOrder,
  stepped,
  type Order,
  type OrdersOf,
} from './sample-orders.ts';
import { columnOf, correlate, type Question, type Table, type TableData, type TableInfo } from './sample-tables.ts';
import {
  insightOf,
  insightStep,
  keptResult,
  listInsights,
  NO_INSIGHTS,
  readableInsights,
  savedInsight,
  type Insights,
  type KeptInsight,
} from './sample-insights.ts';
import { performanceOf, type SiteEvent } from './sample-performance.ts';
import type { RoiRequest } from './roi.ts';
import { roiOf, type RoiSite } from './sample-roi.ts';
import { MADE_UP } from './sample-roi-text.ts';
import { wearOf, wearSince } from './sample-wear.ts';
import { dateTime } from './format.ts';
import { assetOf } from './graph-index.ts';
import { ownerOf } from './machine-signals.ts';
import { HIERARCHY } from './ontology.ts';
import { load, save } from './store.ts';
import { t } from './i18n.ts';

const HOUR = 3_600_000;
const WEEK = 7 * 24 * HOUR;
export const STALE = 4;
export const KEY = 'sample';

// What the recorder writes, each in its js/page-sample-<part>.js.
export interface PlantData {
  start: string; // its first month, as its batch tables name it: 2026-03
  end: string; // the readings' end, in the plant's own time
  site: Site;
  me: Membership;
  members: Membership[];
  graph: Graph;
  signals: SignalInfo[];
  tables: TableInfo[]; // the batch tables recorded, a file each
  tablesInAll: number; // of how many
}
export interface WarningsData {
  warnings: WarningDetail[];
  similar: Record<string, SimilarWarnings>;
  readings: Record<string, Stretch[]>; // by signal id, around its warnings
}
// Every reading of the last week by machine, three months of them by the hour, and the event streams whole.
export type Parts = {
  plant: PlantData;
  warnings: WarningsData;
  events: EventsData;
  floor: FloorData;
  maintenance: JobsData;
} & Record<`week-${Group}`, WeekData> &
  Record<`hours-${Group}`, HoursData> &
  Record<`table-${Table}`, TableData>;

// What this browser keeps of it.
interface Kept {
  weeks: number;
  warnings: Record<string, Worked>;
  views: SavedView[];
  orders: Order[] | null; // null: nobody has changed one
  insights: Insights;
}

// Of the saved views kept here, those that can be read.
const isObject = (v: unknown): boolean => typeof v === 'object' && v !== null && !Array.isArray(v);
const readableViews = (kept: unknown): SavedView[] =>
  (Array.isArray(kept) ? (kept as (Partial<SavedView> | null)[]) : []).filter(
    (v): v is SavedView =>
      [v?.id, v?.name, v?.page].every((x) => typeof x === 'string') &&
      isObject(v?.query) &&
      (!v?.table || isObject(v.table)),
  );

// A clock's distance from UTC at `t` (the plant's, whatever clock the page shows). It changes on the hour.
const PARSED = 'sv-SE'; // 2026-03-10 06:35:00
export function clockOf(zone: string): (t: number) => number {
  const wall = new Intl.DateTimeFormat(PARSED, { timeZone: zone, dateStyle: 'short', timeStyle: 'medium' });
  const known = new Map<number, number>();
  return (t) => {
    const hour = Math.floor(t / HOUR) * HOUR;
    let ms = known.get(hour);
    if (ms === undefined) known.set(hour, (ms = Date.parse(`${wall.format(hour).replace(' ', 'T')}Z`) - hour));
    return ms;
  };
}

// Moves a time on by whole weeks on that clock: 06:00 stays 06:00.
export function mover(clock: (t: number) => number, weeks: number): (t: number) => number {
  return (t) => {
    const wall = t + clock(t) + weeks * WEEK;
    return wall - clock(wall - clock(wall));
  };
}

// The weeks to move the plant's times on by at `now` (both on the plant's clock): as kept, unless that
// leaves them long ago or ahead of now (a clock put back).
export function weeksFor(end: number, now: number, kept: number | null): number {
  const latest = Math.max(0, Math.floor((now - end) / WEEK));
  return kept !== null && kept <= latest && latest - kept < STALE ? kept : latest;
}

const TIME = /\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?(Z|[+-]\d\d:\d\d)/g;

// Every time in a recorded answer moved by `on`; one inside a sentence (a data-quality message) too,
// written as the API writes it there. Never for what a person wrote.
export function moved<T>(value: T, on: (t: number) => number): T {
  if (typeof value === 'string')
    return value.replace(TIME, (time) => {
      const at = new Date(on(Date.parse(time))).toISOString();
      return time === value ? at : `${at.slice(0, 19)}+00:00`;
    }) as T;
  if (Array.isArray(value)) return value.map((v: unknown) => moved(v, on)) as T;
  if (value && typeof value === 'object')
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, moved(v as unknown, on)])) as T;
  return value;
}

// What people did, dated anew as the data it was done to moves on: after the readings' new end (`to`),
// as long after it as it was after the old one (`from`), but drawn together so that none is past `now`.
// Their order stays.
export function redated(
  { warnings, orders, insights }: Pick<Kept, 'warnings' | 'orders' | 'insights'>,
  from: number,
  to: number,
  now: number,
  plant: (t: number) => number, // where a time of the plant's goes: a planned stop, a day something is due
): Pick<Kept, 'warnings' | 'orders' | 'insights'> {
  const all = [
    ...Object.values(warnings).flatMap((w) => w.steps.map((s) => s.at)),
    ...(orders ?? []).flatMap((o) => [o.drafted_at, o.approved_at, o.exported_at, o.closed_at]),
    ...insights.all.flatMap((i) => [i.created_at, i.updated_at, i.reviewed_at]),
  ].flatMap((at) => (at === null ? [] : [Date.parse(at) - from]));
  const pace = Math.min(1, Math.max(0, now - to) / Math.max(1, ...all));
  const on = (at: string): string => new Date(to + Math.max(0, Date.parse(at) - from) * pace).toISOString();
  const withPlant = (at: string): string => {
    try {
      return new Date(plant(Date.parse(at))).toISOString();
    } catch {
      return at; // a day no clock reaches (the year 0202, half typed): it stays as it is
    }
  };
  return {
    warnings: Object.fromEntries(
      Object.entries(warnings).map(([id, w]) => [
        id,
        {
          ...w,
          acknowledged_at: w.acknowledged_at && on(w.acknowledged_at),
          resolved_at: w.resolved_at && on(w.resolved_at),
          steps: w.steps.map((s) => ({ ...s, at: on(s.at) })),
        },
      ]),
    ),
    orders:
      orders &&
      orders.map((o) => ({
        ...o,
        drafted_at: on(o.drafted_at),
        approved_at: o.approved_at && on(o.approved_at),
        exported_at: o.exported_at && on(o.exported_at),
        closed_at: o.closed_at && on(o.closed_at),
        due_at: o.due_at && withPlant(o.due_at),
        description: o.drafted_by_id === null ? restamped(o.description, withPlant) : o.description,
      })),
    insights: {
      ...insights,
      all: insights.all.map((i) => ({
        ...i,
        created_at: on(i.created_at),
        updated_at: on(i.updated_at),
        reviewed_at: i.reviewed_at && on(i.reviewed_at),
        // The readings it asked about, where they are now.
        query:
          i.query.kind === 'series'
            ? { ...i.query, start: withPlant(i.query.start), end: withPlant(i.query.end) }
            : i.query,
      })),
    },
  };
}

export interface SampleSite {
  end: number; // the readings' end, as shown
  weeks: number; // by how many the plant's times are moved on
  current: () => boolean; // false once another tab has moved them on again
  // Moves a time shown when they were moved on by `weeks` to where it is shown now.
  since: (weeks: number) => (t: number) => number;
  site: Site;
  me: Membership;
  members: Membership[];
  graph: Graph;
  tables: readonly string[]; // the ids of the batch tables it has
  fetch: typeof fetch;
}

export async function sampleSite(o: {
  part: <K extends keyof Parts>(name: K) => Promise<Parts[K]>;
  user: () => { name: string; email: string }; // this browser's profile: who acts here
  now?: () => number;
}): Promise<SampleSite> {
  const now = o.now ?? Date.now;
  const plant = await o.part('plant');
  const none: Kept = { weeks: -1, warnings: {}, views: [], orders: null, insights: NO_INSIGHTS };
  let memory: Kept | null = null; // when storage is blocked
  // Read at each request: another tab may have changed it.
  const kept = (): Kept => {
    const k = { ...none, ...load<Partial<Record<keyof Kept, unknown>> | null>(KEY, memory ?? {}) };
    return {
      weeks: Number.isInteger(k.weeks) && (k.weeks as number) <= 99_999 ? (k.weeks as number) : -1, // more is no date
      warnings: readableSteps(k.warnings),
      views: readableViews(k.views),
      orders: readable(k.orders),
      insights: readableInsights(k.insights),
    };
  };
  const keep = (change: Partial<Kept>): void => {
    const next = { ...kept(), weeks, ...change };
    save(KEY, next);
    memory = load(KEY, null) ? null : next;
  };
  let weeks = -1;
  const was = kept().weeks;
  const clock = clockOf(plant.site.timezone ?? 'UTC');
  const end = Date.parse(plant.end);
  weeks = weeksFor(end + clock(end), now() + clock(now()), was < 0 ? null : was);
  const on = mover(clock, weeks);
  if (was >= 0 && weeks !== was)
    keep({ weeks, ...redated(kept(), mover(clock, was)(end), on(end), now(), mover(clock, weeks - was)) });
  else if (weeks !== was) keep({ weeks });
  const out = <T>(v: T): T => moved(v, (t) => Math.min(on(t), now())); // now is before the end: a clock put back

  const me = (): Membership => ({ ...plant.me, ...o.user() });
  const members = (): Membership[] => plant.members.map((m) => (m.user_id === plant.me.user_id ? me() : m));

  const root = `/sites/${plant.site.id}/`;
  const refuse = (): never => {
    throw new Refused(501, null, t('sample.needsServer'));
  };

  // A batch table is named by a month of the plant's own year, which its moved dates no longer show: by the
  // month of the sample instead, 1 the first.
  const first = Number(plant.start.slice(0, 4)) * 12 + Number(plant.start.slice(5, 7));
  const monthsOf = (name: string): string =>
    name.replace(/^(.*) (\d{4})-(\d\d)$/, (_, table: string, year: string, month: string) =>
      t('sample.month', { name: table, n: Number(year) * 12 + Number(month) - first + 1 }),
    );

  async function warnings(method: string, path: string[], q: URLSearchParams, body: unknown): Promise<unknown> {
    const data = await o.part('warnings');
    const done = kept().warnings;
    // As recorded, moved on, with what was done to it here as it was written.
    const shown = (w: WarningDetail) => worked(out(w), done[w.id]);
    const [id, action] = path;
    if (id === undefined) return method === 'GET' ? listWarnings(data.warnings.map(shown), q, me().user_id) : refuse();
    const recorded = data.warnings.find((w) => w.id === id);
    if (!recorded) throw new Refused(404, 'warning.not_found');
    if (method === 'GET' && action === undefined) return shown(recorded);
    const similar = data.similar[id];
    if (method === 'GET' && action === 'similar' && similar) {
      const like = similarNow(out(similar), (other) => data.warnings.filter((w) => w.id === other).map(shown)[0]);
      return { ...like, datasets: like.datasets.map((d) => ({ ...d, name: monthsOf(d.name) })) };
    }
    if (method === 'GET' || action === undefined) return refuse();
    const at = new Date(now()).toISOString();
    const next = step(shown(recorded), done[id], action, body ?? {}, me(), members(), at);
    if (next) keep({ warnings: { ...kept().warnings, [id]: next } });
    return worked(out(recorded), next ?? done[id]);
  }

  // Asked over a range the sample doesn't answer as a server would: why, and a range that it does.
  const outside = (why: string, from: number, to: number): never => {
    throw new Refused(501, 'sample_range', why, { from: new Date(from).toISOString(), to: new Date(to).toISOString() });
  };
  const DAY = 24 * HOUR;
  const last = on(end); // the readings' end, as shown
  const whole = end - WEEK; // from here on every reading is kept

  // Each signal's readings as shown, unpacked once.
  const unpackedOnce = new Map<string, unknown>();
  const once = <T>(key: string, make: () => T): T => {
    if (!unpackedOnce.has(key)) unpackedOnce.set(key, make());
    return unpackedOnce.get(key) as T;
  };

  // A file of readings for one signal's answer. Those asked for together all wait for the same file, and
  // unpacking them in one go holds the page up (U3.07): each has a turn of its own.
  const readings = async <K extends `week-${Group}` | `hours-${Group}`>(name: K): Promise<Parts[K]> => {
    const data = await o.part(name);
    await new Promise((done) => setTimeout(done));
    return data;
  };

  // A signal's readings, every one, from `from` on: null when it begins before they are kept.
  async function every(signal: SignalInfo, from: number): Promise<readonly Reading[] | null> {
    if (typeof signal.last_value === 'string') {
      const events = await o.part('events');
      return once(signal.id, () => shownAt(eventsOf(events, signal.id) ?? [], on));
    }
    if (from < on(whole - HOUR)) return null;
    const week = await weekFor(signal);
    return week && from >= on(week.from) ? week.rows : null;
  }
  async function weekFor(signal: SignalInfo): Promise<{ from: number; rows: readonly Reading[] } | null> {
    const data = await readings(`week-${groupOf(signal.tag)}`);
    return once(signal.id, () => {
      const week = weekOf(data, signal.id);
      return week && { from: week.from, rows: shownAt(week.rows, on) };
    });
  }
  // The latest shots' curves are kept for less than the week.
  const shots = async (signal: SignalInfo): Promise<number | null> => {
    const from = (await weekFor(signal))?.from ?? 0;
    return from > whole ? from : null;
  };

  async function series(signal: SignalInfo, from: number, to: number, points: number): Promise<unknown> {
    const rows = await every(signal, from);
    if (rows) return cut(rows, from, to, points);
    const around = readSeries((await o.part('warnings')).readings[signal.id] ?? [], from, to, points, on);
    if (around) return around;
    const data = await readings(`hours-${groupOf(signal.tag)}`);
    const hours = once(`${signal.id} hours`, () => shownAt(hoursOf(data, signal.id) ?? [], on));
    // Read once an hour: every reading there is, at its own time.
    if (hours.length && hours.every((h) => h.read !== undefined))
      return cut(
        once(`${signal.id} read`, () => hours.map((h) => ({ at: on(h.read ?? 0), v: h.mean }))),
        from,
        to,
        points,
      );
    const read = signal.last_at ? on(Date.parse(signal.last_at)) : last;
    const by = readHours(hours, from, to, points, read);
    if (by) {
      // Only whole hours: which, when they aren't all of the range.
      const shown = by.bucket_s === null ? null : wholeHours(from, to, read);
      if (!shown) return by;
      const [start, until] = [Math.max(from, shown.from), Math.min(to, shown.to)];
      return { ...by, start: new Date(start).toISOString(), end: new Date(until).toISOString() };
    }
    const curves = await shots(signal);
    return curves && signal.last_at
      ? outside(t('sample.shotsKept', { from: dateTime(on(curves)) }), on(curves), on(Date.parse(signal.last_at)) + 1)
      : outside(t('sample.hoursKept', { from: dateTime(on(whole)) }), last - WEEK, last);
  }

  async function wearCheck(signal: SignalInfo, q: WearCheckQuery): Promise<unknown> {
    const to = q.end ? Date.parse(q.end) : on(Date.parse(signal.last_at ?? plant.end)) + 1;
    const rows = await every(signal, wearSince(q, to));
    if (rows) return wearOf(signal, rows, to, q);
    if (typeof signal.last_value !== 'string' && (await shots(signal)))
      throw new Refused(501, 'sample_range', t('sample.wearShots'));
    return outside(t('sample.wearKept', { end: dateTime(last) }), last - 2 * DAY, last);
  }

  async function signals(method: string, path: string[], q: URLSearchParams, body: unknown): Promise<unknown> {
    const [id, what] = path;
    if (id === undefined) return method === 'GET' && canList(q) ? out(listSignals(plant.signals, q)) : refuse();
    const signal = plant.signals.find((s) => s.id === id);
    if (id === 'suggestions' || (!signal && method !== 'GET')) return refuse();
    if (!signal) throw new Refused(404, 'signal.not_found');
    if (method === 'POST' && what === 'wear-check') return wearCheck(signal, body as WearCheckQuery);
    if (method !== 'GET') return refuse();
    if (what === undefined) return out(signal);
    if (what !== 'series') return refuse();
    const at = (name: string): number => Date.parse(q.get(name) ?? '');
    return seriesOf(signal, at('from'), at('to'), Number(q.get('points') ?? 1000));
  }

  const seriesOf = async (signal: SignalInfo, from: number, to: number, points: number): Promise<object> => ({
    signal_id: signal.id,
    tag: signal.tag,
    unit: signal.unit,
    start: new Date(from).toISOString(),
    end: new Date(to).toISOString(),
    ...((await series(signal, from, to, points)) as object),
  });

  async function timeline(q: URLSearchParams): Promise<unknown> {
    const machine = q.get('machine') ?? '';
    const [from, to] = [Date.parse(q.get('from') ?? ''), Date.parse(q.get('to') ?? '')];
    const { warnings } = await o.part('warnings');
    const done = kept().warnings;
    const made = await timelineOf(await floor(), {
      graph: plant.graph,
      machine,
      from,
      to,
      signals: plant.signals,
      warnings: warnings.map((w) => worked(out(w), done[w.id])),
      events: async (s) => (await every(s, from)) ?? [],
      series: async (s, points) => (await seriesOf(s, from, to, points)) as MachineTimeline['signals'][number],
    });
    if (!made) throw new Refused(404, 'timeline.no_machine', '', { machine });
    return made;
  }

  // The plant's machines, with its planned stops in the shown times: those to come aren't held back to now.
  const floor = async (): Promise<FloorData> => {
    const data = await o.part('floor');
    return once('floor', () => ({ ...moved({ ...data, models: [] }, on), models: data.models }));
  };

  // What is set up for its machines: none of these are on the sample, as on the server it was recorded from.
  const NONE = ['detector-templates', 'recommendations', 'recommendation-limits'];
  async function machines(area: string, q: URLSearchParams): Promise<unknown> {
    if (area === 'timeline') return timeline(q);
    if (area === 'models' || area === 'detectors') return (await floor())[area];
    if (NONE.includes(area)) return [];
    const place = q.get('place') ?? '';
    if (!HIERARCHY.includes(plant.graph.nodes[place]?.type ?? 'Signal'))
      throw new Refused(404, 'coverage.no_place', '', { place });
    const data = await floor();
    return area === 'coverage' ? coverageOf(data, plant.graph, place) : lifeOf(data, plant.graph, place, now());
  }
  const AREAS = ['coverage', 'remaining-life', 'timeline', 'models', 'detectors', ...NONE];

  // How its warnings did: what the report and the ROI report go by, and the planned stops both leave out.
  async function history(): Promise<RoiSite> {
    const [data, { warnings }, streams] = await Promise.all([floor(), o.part('warnings'), o.part('events')]);
    const done = kept().warnings;
    const events = once('scored', () =>
      plant.signals.flatMap(({ id, tag, asset, event_kind: kind }): SiteEvent[] =>
        asset && kind
          ? (eventsOf(streams, id) ?? []).map((e) => ({
              at: on(e.at),
              asset,
              kind,
              signal_tag: tag,
              code: e.text ?? '',
            }))
          : [],
      ),
    );
    return {
      detectors: data.judged,
      warnings: warnings.map((w) => worked(out(w), done[w.id])),
      events,
      stops: data.stops,
      planned: data.codes,
      clock,
    };
  }
  // Over the last `days` of its readings.
  const scored = async (q: URLSearchParams): Promise<unknown> =>
    performanceOf({
      ...(await history()),
      start: last - Number(q.get('days') ?? 30) * DAY,
      end: last,
      horizon: Number(q.get('horizon_hours') ?? 8) * HOUR,
      codes: q.getAll('codes'),
    });
  async function roi(q: RoiRequest): Promise<unknown> {
    const report = roiOf(await history(), q);
    return { ...report, markdown: report.markdown.replace('\n\n', `\n\n${MADE_UP}\n\n`) };
  }
  async function plannedStops(): Promise<unknown> {
    const { stops, codes } = await floor();
    const by = { created_by: plant.me.name, created_at: new Date(last).toISOString() };
    return { stops: stops.map((s) => ({ ...s, ...by })).reverse(), more: false, codes };
  }

  // Its past maintenance jobs, the latest reported first.
  async function maintenance(what: string | undefined, q: URLSearchParams): Promise<unknown> {
    const data = await o.part('maintenance');
    if (what === 'choices') return data.choices;
    if (what !== undefined) return refuse();
    const jobs = once('jobs', () => unpackJobs(data, (t) => Math.min(on(t), now())));
    return listJobs(jobs, q);
  }

  // Its work orders: Tiles' own draft and what people did to it or drafted here, kept in this browser.
  async function orders(method: string, path: string[], q: URLSearchParams, body: unknown): Promise<unknown> {
    const [what, action] = path;
    // How early Tiles drafts them is the sample's own; the job that does runs on a server.
    if (what === 'policy') return method === 'GET' ? { lead_days: LEAD_DAYS } : refuse();
    const { warnings } = await o.part('warnings');
    const asset = (signal: string): string | null => {
      const s = plant.signals.find((x) => x.id === signal);
      const machine = plant.graph.nodes[(s?.node_id && ownerOf(plant.graph, s.node_id, s.asset)) || ''];
      return (machine ? assetOf(machine) : s?.asset) || null;
    };
    const of: OrdersOf = {
      asset,
      signal: (id) => plant.signals.find((s) => s.id === id),
      warning: (id) => {
        const w = warnings.find((x) => x.id === id);
        return w && out(w);
      },
    };
    const components = lifeOf(await floor(), plant.graph, null, now()).components;
    // Tiles' own are worked out at each request, as its job's latest run left them, and kept once someone changes one.
    const were = kept().orders ?? [];
    const all = [...were, ...draftsOf(were, components, { now: lastRun(now()), asset })];
    const mine = me();
    const given = (order: Order | undefined) => order && shownOrder(order, of, mine.user_id);
    const number = Number(what);
    if (method === 'GET') {
      if (what === undefined) return listOrders(all, q.get('show') ?? 'open').map(given);
      const one = given(all.find((x) => x.number === number));
      if (!one) throw new Refused(404, 'work_order.not_found', '', { number: what });
      return one;
    }
    const at = new Date(now()).toISOString();
    if (what === 'export') {
      const made = exported(all, (body as { again?: string } | undefined)?.again, of, at);
      keep({ orders: [...made.orders] });
      return made.file;
    }
    if (what === undefined) {
      const next = drafted(all, body as WorkOrderIn, of, mine, at);
      keep({ orders: next });
      return given(next.at(-1));
    }
    if (action === undefined) return refuse();
    const next = stepped(all, number, action, body ?? {}, mine, at);
    keep({ orders: next });
    return given(next.find((x) => x.number === number));
  }

  // Its batch tables, and the correlation finder run over one.
  const named = (d: TableInfo): TableInfo => ({ ...out(d), name: monthsOf(d.name) });
  async function tables(method: string, [id, what]: string[], body: unknown): Promise<unknown> {
    if (id === undefined) {
      if (method !== 'GET') return refuse();
      return plant.tables.map((d) => ({ ...named(d), splits: undefined, file: undefined }));
    }
    const d = plant.tables.find((x) => x.id === id);
    if (!d) throw new Refused(404, 'dataset.not_found');
    if (method === 'POST' && what === 'correlate') return correlation(d, body as Question);
    if (method !== 'GET' || what !== undefined) return refuse();
    const column = await columns(d);
    const first = await Promise.all(d.columns.map(async (c) => [c.name, (await column(c.name)).slice(0, 20)] as const));
    const preview = Array.from({ length: Math.min(20, d.row_count) }, (_x, i) =>
      Object.fromEntries(first.map(([name, values]) => [name, values[i] ?? null])),
    );
    return { ...named(d), file: undefined, preview };
  }
  // A table's columns, each unpacked once, in a turn of its own: a month of shots holds the page up (U3.07).
  async function columns(d: TableInfo) {
    const data = await o.part(`table-${d.file}`);
    return async (name: string) => {
      await pause();
      return once(`${d.id} ${name}`, () => columnOf(data, name, (t) => Math.min(on(t), now())));
    };
  }
  let busySince = 0;
  const pause = async (): Promise<void> => {
    if (performance.now() - busySince < 12) return;
    await new Promise((done) => setTimeout(done));
    busySince = performance.now();
  };
  const correlation = async (d: TableInfo, q: Question) => correlate(d, await columns(d), q, pause);

  // What people save of it, its evidence worked out from the question each time: the data never changes.
  async function evidenceOf(q: InsightSource): Promise<object> {
    if (q.kind === 'correlation') {
      const d = plant.tables.find((x) => x.id === q.dataset_id);
      if (!d) throw new Refused(404, 'dataset.not_found');
      const result = await correlation(d, q);
      return {
        dataset: { id: d.id, name: monthsOf(d.name), row_count: d.row_count },
        result: keptResult(result),
        findings_total: result.findings.length,
      };
    }
    const [from, to] = [Date.parse(q.start), Date.parse(q.end)];
    const of = q.signals.map((id) => {
      const signal = plant.signals.find((s) => s.id === id);
      if (!signal) throw new Refused(404, 'signal.not_found');
      return signal;
    });
    return { series: await Promise.all(of.map((s) => seriesOf(s, from, to, q.points ?? 600))) };
  }
  async function insights(method: string, path: string[], q: URLSearchParams, body: unknown): Promise<unknown> {
    const [what, action] = path;
    const at = new Date(now()).toISOString();
    // One whose table, column or signal a later recording no longer has can still be read, edited and deleted.
    const gone = (e: unknown): object => {
      if (e instanceof Refused) return {};
      throw e;
    };
    const whole = async (i: KeptInsight) => ({ ...i, evidence: await evidenceOf(i.query).catch(gone) });
    if (what === undefined) {
      if (method === 'GET') return listInsights(kept().insights, q);
      const draft = body as InsightDraft & { source: InsightSource };
      const evidence = await evidenceOf(draft.source);
      const next = savedInsight(kept().insights, draft, me(), at);
      keep({ insights: next });
      return { ...insightOf(next, next.last), evidence };
    }
    const number = Number(what);
    if (method === 'GET') return whole(insightOf(kept().insights, number));
    const step = method === 'DELETE' ? 'delete' : action;
    const next = insightStep(kept().insights, number, step, body ?? {}, me(), at);
    keep({ insights: next });
    return step === 'delete' ? undefined : whole(insightOf(next, number));
  }

  // A person's saved views: kept in this browser, shared with nobody.
  function views(method: string, id: string | undefined, body: Partial<SavedView>): unknown {
    const all = kept().views;
    if (method === 'GET') return all;
    if (body.shared) throw new Refused(501, null, t('sample.sharingNeedsServer'));
    if (method === 'POST') {
      const name = (body.name ?? '').trim();
      if (all.some((v) => v.page === body.page && v.name === name))
        throw new Refused(409, 'view.name_taken', '', { name, field: 'name' });
      const view = { ...body, name, id: `view-${now()}`, mine: true, owner: me().name };
      const made = { ...view, updated_at: new Date(now()).toISOString() } as SavedView;
      const order = (v: SavedView): string => `${v.page} ${v.name.toLowerCase()}`; // i18n-ok: to sort by, not shown
      keep({ views: [...all, made].sort((a, b) => (order(a) < order(b) ? -1 : 1)) });
      return made;
    }
    if (!all.some((v) => v.id === id)) throw new Refused(404, 'view.not_found');
    if (method !== 'DELETE') return refuse();
    keep({ views: all.filter((v) => v.id !== id) });
    return undefined;
  }

  async function answer(method: string, url: URL, body: unknown): Promise<unknown> {
    if (!url.pathname.startsWith(root)) return refuse();
    const [area, ...rest] = url.pathname.slice(root.length).split('/').map(decodeURIComponent);
    if (area === 'warnings') return warnings(method, rest, url.searchParams, body);
    if (area === 'views') return views(method, rest[0], (body ?? {}) as Partial<SavedView>);
    if (area === 'signals') return signals(method, rest, url.searchParams, body);
    if (area === 'work-orders') return orders(method, rest, url.searchParams, body);
    if (area === 'datasets') return tables(method, rest, body);
    if (area === 'insights') return insights(method, rest, url.searchParams, body);
    if (area === 'roi' && method === 'POST') return roi(body as RoiRequest);
    if (method !== 'GET') return refuse();
    if (area === 'me' && !rest.length) return me();
    if (area === 'members') return members();
    if (area === 'performance') return scored(url.searchParams);
    if (area === 'planned-stops' && !url.search) return plannedStops();
    if (area === 'maintenance-jobs') return maintenance(rest[0], url.searchParams);
    if (area !== undefined && !rest.length && AREAS.includes(area)) return machines(area, url.searchParams);
    return refuse();
  }

  const json = (body: unknown, status: number): Response =>
    new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

  return {
    end: last,
    weeks,
    current: () => [-1, weeks].includes(kept().weeks),
    since: (then) => mover(clock, weeks - then),
    site: plant.site,
    me: me(),
    members: members(),
    graph: plant.graph,
    tables: plant.tables.map((d) => d.id),
    // In place of the browser's: the client sends `sample:/sites/…`, and nothing leaves the page.
    fetch: async (input, init) => {
      const url = new URL(String(input).replace(/^sample:/, ''), 'http://sample.invalid');
      // Each answer in a turn of its own, so that a page asking for several stays usable (U3.07).
      await new Promise((done) => setTimeout(done));
      try {
        const sent = typeof init?.body === 'string' ? (JSON.parse(init.body) as unknown) : undefined;
        const body = await answer(init?.method ?? 'GET', url, sent);
        return body === undefined ? new Response(null, { status: 204 }) : json(body, 200);
      } catch (e) {
        if (!(e instanceof Refused)) {
          // Its recorded answers couldn't be loaded, said as such; anything else is a fault of Tiles' own.
          const why = (e as Error).message;
          if (why === 'missing') return json({ detail: t('pages.failedBody') }, 503);
          if (why === 'outdated') return json({ detail: t('pages.outdatedBody') }, 503);
          console.error(e);
          return json({ detail: t('sample.broken', { error: why }) }, 500);
        }
        const { field, ...params } = e.params;
        return json({ detail: e.message, code: e.code, params, ...(field ? { field } : {}) }, e.status);
      }
    },
  };
}
