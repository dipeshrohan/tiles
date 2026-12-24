// The sample site (#654): a plant to try Tiles on without a server. It answers the typed client
// (js/lib/api.ts) in place of `fetch`, with what the API itself answered for the die-casting sample
// plant, recorded by scripts/sample-site.js. Nothing in it is made up here: an answer is a recorded one,
// or worked out from recorded readings as the API does, and what neither gives is refused (501).
// In js/page-sample.js, with the recorded answers in js/page-sample-<part>.js: loaded when a page
// first shows the sample, never with the API.
//
// The plant's times are its own (its three months end on 1 June 2026) and are moved on by whole weeks,
// so that they end just before today: weekdays and shifts stay as they were. The number of weeks is kept
// in this browser, so nothing moves from visit to visit, until the data is STALE weeks behind. What
// people do here is kept in the plant's own time too, and moves with it.
import type { Membership, SavedView, SignalInfo, SimilarWarnings, Site, WarningDetail } from './api.ts';
import type { Graph } from './types.ts';
import { readSeries, type Stretch } from './sample-series.ts';
import { listWarnings, Refused, similarNow, step, worked, type Worked } from './sample-warnings.ts';
import { load, save } from './store.ts';
import { t } from './i18n.ts';

const WEEK = 7 * 24 * 3_600_000;
export const STALE = 4;
export const KEY = 'sample';

// What the recorder writes: js/page-sample-plant.js and js/page-sample-warnings.js.
export interface PlantData {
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

// The weeks to move the plant's times on by at `now`: as kept, unless that leaves them long ago or
// ahead of now (a clock put back).
export function weeksFor(end: number, now: number, kept: number | null): number {
  const latest = Math.max(0, Math.floor((now - end) / WEEK));
  return kept !== null && kept <= latest && latest - kept < STALE ? kept : latest;
}

const TIME = /\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?(Z|[+-]\d\d:\d\d)/g;

// Every time in an answer moved on by `ms`, and none past `latest`; one inside a sentence (a data-quality
// message) too, written as the API writes it there.
export function moved<T>(value: T, ms: number, latest = Infinity): T {
  if (typeof value === 'string')
    return value.replace(TIME, (time) => {
      const at = new Date(Math.min(Date.parse(time) + ms, latest)).toISOString();
      return time === value ? at : `${at.slice(0, 19)}+00:00`;
    }) as T;
  if (Array.isArray(value)) return value.map((v: unknown) => moved(v, ms, latest)) as T;
  if (value && typeof value === 'object')
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, moved(v as unknown, ms, latest)])) as T;
  return value;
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
  const weeks = weeksFor(Date.parse(plant.end), now(), was < 0 ? null : was);
  if (weeks !== was) keep({ weeks });
  const ms = weeks * WEEK;
  const out = <T>(v: T): T => moved(v, ms, now());
  const at = (): string => new Date(now() - ms).toISOString(); // now, in the plant's own time

  const me = (): Membership => ({ ...plant.me, ...o.user() });
  const members = (): Membership[] => plant.members.map((m) => (m.user_id === plant.me.user_id ? me() : m));

  const root = `/sites/${plant.site.id}/`;
  const refuse = (): never => {
    throw new Refused(501, null, t('sample.needsServer'));
  };

  async function warnings(method: string, path: string[], q: URLSearchParams, body: unknown): Promise<unknown> {
    const data = await o.part('warnings');
    const done = kept().warnings;
    const now = (w: WarningDetail) => worked(w, done[w.id]);
    const [id, action] = path;
    if (id === undefined)
      return method === 'GET' ? out(listWarnings(data.warnings.map(now), q, me().user_id)) : refuse();
    const recorded = data.warnings.find((w) => w.id === id);
    if (!recorded) throw new Refused(404, 'warning.not_found');
    if (method === 'GET' && action === undefined) return out(now(recorded));
    const similar = data.similar[id];
    if (method === 'GET' && action === 'similar' && similar)
      return out(similarNow(similar, (other) => data.warnings.filter((w) => w.id === other).map(now)[0]));
    if (method === 'GET' || action === undefined) return refuse();
    const next = step(now(recorded), done[id], action, body ?? {}, me(), members(), at());
    if (next) keep({ warnings: { ...kept().warnings, [id]: next } });
    return out(worked(recorded, next ?? done[id]));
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
    const read = readSeries(readings[id] ?? [], Date.parse(start) - ms, Date.parse(end) - ms, points);
    if (!read) return refuse();
    return { signal_id: id, tag: signal.tag, unit: signal.unit, start, end, ...out(read) };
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
        // Its recorded answers couldn't be loaded: said as such, never as an API out of reach.
        if (!(e instanceof Refused)) return json({ detail: t('pages.failedBody') }, 503);
        const { field, ...params } = e.params;
        return json({ detail: e.message, code: e.code, params, ...(field ? { field } : {}) }, e.status);
      }
    },
  };
}
