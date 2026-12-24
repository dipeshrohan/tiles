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
import type { Membership, SavedView, SignalInfo, SimilarWarnings, Site, WarningDetail } from './api.ts';
import type { Graph } from './types.ts';
import { readSeries, type Stretch } from './sample-series.ts';
import { listWarnings, Refused, similarNow, step, worked, type Worked } from './sample-warnings.ts';
import { load, save } from './store.ts';
import { t } from './i18n.ts';

const HOUR = 3_600_000;
const WEEK = 7 * 24 * HOUR;
export const STALE = 4;
export const KEY = 'sample';

// What the recorder writes: js/page-sample-plant.js and js/page-sample-warnings.js.
export interface PlantData {
  start: string; // its first month, as its batch tables name it: 2026-03
  end: string; // the readings' end, in the plant's own time
  site: Site;
  me: Membership;
  members: Membership[];
  graph: Graph;
  signals: SignalInfo[];
}
export interface WarningsData {
  warnings: WarningDetail[];
  similar: Record<string, SimilarWarnings>;
  readings: Record<string, Stretch[]>; // by signal id, around its warnings
}
export interface Parts {
  plant: PlantData;
  warnings: WarningsData;
}

// What this browser keeps of it.
interface Kept {
  weeks: number;
  warnings: Record<string, Worked>;
  views: SavedView[];
}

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
  warnings: Record<string, Worked>,
  from: number,
  to: number,
  now: number,
): Record<string, Worked> {
  const all = Object.values(warnings).flatMap((w) => w.steps.map((s) => Date.parse(s.at) - from));
  const pace = Math.min(1, Math.max(0, now - to) / Math.max(1, ...all));
  const on = (at: string): string => new Date(to + Math.max(0, Date.parse(at) - from) * pace).toISOString();
  return Object.fromEntries(
    Object.entries(warnings).map(([id, w]) => [
      id,
      {
        ...w,
        acknowledged_at: w.acknowledged_at && on(w.acknowledged_at),
        resolved_at: w.resolved_at && on(w.resolved_at),
        steps: w.steps.map((s) => ({ ...s, at: on(s.at) })),
      },
    ]),
  );
}

export interface SampleSite {
  site: Site;
  me: Membership;
  members: Membership[];
  graph: Graph;
  fetch: typeof fetch;
}

export async function sampleSite(o: {
  part: <K extends keyof Parts>(name: K) => Promise<Parts[K]>;
  user: () => { name: string; email: string }; // this browser's profile: who acts here
  now?: () => number;
}): Promise<SampleSite> {
  const now = o.now ?? Date.now;
  const plant = await o.part('plant');
  const none: Kept = { weeks: -1, warnings: {}, views: [] };
  let memory: Kept | null = null; // when storage is blocked
  // Read at each request: another tab may have changed it.
  const kept = (): Kept => ({ ...none, ...load<Partial<Kept>>(KEY, memory ?? {}) });
  const keep = (change: Partial<Kept>): void => {
    const next = { ...kept(), ...change };
    save(KEY, next);
    memory = load(KEY, null) ? null : next;
  };
  const was = kept().weeks;
  const clock = clockOf(plant.site.timezone ?? 'UTC');
  const end = Date.parse(plant.end);
  const weeks = weeksFor(end + clock(end), now() + clock(now()), was < 0 ? null : was);
  const on = mover(clock, weeks);
  if (was >= 0 && weeks !== was)
    keep({ weeks, warnings: redated(kept().warnings, mover(clock, was)(end), on(end), now()) });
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

  async function signals(path: string[], q: URLSearchParams): Promise<unknown> {
    const [id, what] = path;
    if (id === undefined) {
      if ([...q.keys()].some((k) => !['linked', 'limit', 'offset'].includes(k))) return refuse();
      const linked = q.get('linked');
      const found = plant.signals.filter((s) => !linked || (linked === 'yes') === (s.node_id !== null));
      const from = Number(q.get('offset') ?? 0);
      return out({ total: found.length, signals: found.slice(from, from + Number(q.get('limit') ?? 100)) });
    }
    const signal = plant.signals.find((s) => s.id === id);
    if (!signal) throw new Refused(404, 'signal.not_found');
    if (what !== 'series') return refuse();
    const { readings } = await o.part('warnings');
    const [start, end] = [q.get('from') ?? '', q.get('to') ?? ''];
    const points = Number(q.get('points') ?? 1000);
    const read = readSeries(readings[id] ?? [], Date.parse(start), Date.parse(end), points, on);
    if (!read) return refuse();
    return { signal_id: id, tag: signal.tag, unit: signal.unit, start, end, ...read };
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
    if (method !== 'GET') return refuse();
    if (area === 'signals') return signals(rest, url.searchParams);
    if (area === 'me' && !rest.length) return me();
    if (area === 'members') return members();
    return refuse();
  }

  const json = (body: unknown, status: number): Response =>
    new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

  return {
    site: plant.site,
    me: me(),
    members: members(),
    graph: plant.graph,
    // In place of the browser's: the client sends `sample:/sites/…`, and nothing leaves the page.
    fetch: async (input, init) => {
      const url = new URL(String(input).replace(/^sample:/, ''), 'http://sample.invalid');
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
