// The sample site in the app (#654): without the Tiles API, a page in SAMPLED shows a made-up plant
// that answers as the API does (js/lib/sample-site.ts, in a file of its own, loaded the first time such
// a page is opened, never with the API). The page gets it through its context, as it gets a site.
import type { Context, OntologyContext } from '../views/types.ts';
import { ApiError, createApiClient, type ApiClient } from './api.ts';
import { onNavigate, retryFailed, routeOf } from './dom.ts';
import { showApiErrors } from './forms.ts';
import { t } from './i18n.ts';
import type { PAGE_BUILDS } from './page-builds.ts';
import { fileOnDemand } from './pages.ts';
import type { Parts, SampleSite } from './sample-site.ts';
import { local } from './store.ts';
import { takeSaved } from './undo.ts';
import { showsOwn } from './which-plant.ts';
import { button, card, errorState, headNote, linkButton } from './ui.ts';

// The pages on the sample site so far: the others say they need the API, or show the demo plant.
const SAMPLED: readonly string[] = [
  'warnings',
  'signals',
  'explorer',
  'plant',
  'shopfloor',
  'maintenance',
  'work-orders',
  'correlate',
  'insights',
  'performance',
];
const URL = 'sample:';
const OUTSIDE = 'sample_range';

export const isSample = (ctx: Pick<Context, 'api'>): boolean => ctx.api?.baseUrl === URL;
export const sampled = (page: string): boolean => SAMPLED.includes(page);
// Whether a link to `page` stays on the site shown.
export const reaches = (ctx: Context, page: string): boolean => !isSample(ctx) || sampled(page);

// Whether the site shown has that batch table: the sample has the last month's of the plant's.
export const hasTable = (ctx: Context, id: string): boolean => !isSample(ctx) || Boolean(site?.tables.includes(id));

// A file of the sample site: 'missing' when it can't be loaded, 'outdated' when it is of another build.
const asks = new Map<string, () => Promise<unknown>>(); // one each: it knows a cache kept a broken answer
async function file<T>(id: keyof typeof PAGE_BUILDS): Promise<T> {
  const ask = asks.get(id) ?? fileOnDemand<T>(id);
  asks.set(id, ask);
  const made = await ask().catch(() => {
    throw new Error('missing');
  });
  if (made === null) throw new Error('outdated');
  return made as T;
}

let site: SampleSite | null = null;
let error: string | null = null;
let opening = false;
let api: ApiClient | null = null;

// When the sample's readings end; now, on a connected site: what a page's “last 24 hours” counts back from.
export const latestOf = (ctx: Pick<Context, 'api'>): number => (isSample(ctx) && site ? site.end : Date.now());
// By how many weeks its times are moved on: in a page's address, so that a link opened after they moved
// again still shows what it showed. Null on a connected site.
export const sampleWeeks = (ctx: Pick<Context, 'api'>): number | null => (isSample(ctx) && site ? site.weeks : null);
export function sinceLink(ctx: Pick<Context, 'api'>, weeks: string | null): (t: number) => number {
  return isSample(ctx) && site && weeks && /^\d{1,5}$/.test(weeks) ? site.since(Number(weeks)) : (t) => t;
}
// Why the sample doesn't answer over a range (sample-site.ts), and one over which it does.
export function rangeRefused(e: unknown): { why: string; from?: string; to?: string } | null {
  if (!(e instanceof ApiError) || e.code !== OUTSIDE) return null;
  const { from, to } = e.params;
  return { why: e.message, ...(from && to ? { from: String(from), to: String(to) } : {}) };
}

export function forgetSample(): void {
  site = null;
  error = null;
}

async function open(ctx: Context): Promise<void> {
  if (opening) return;
  opening = true;
  error = null;
  const parts: { [K in keyof Parts]?: Promise<Parts[K]> } = {};
  const part = <K extends keyof Parts>(name: K): Promise<Parts[K]> => {
    const asked = (parts[name] ??= file<Parts[K]>(`sample-${name}`) as (typeof parts)[K])!;
    asked.catch((e: Error) => {
      delete parts[name]; // asked for again the next time
      if (e.message !== 'outdated') return;
      // No Try again helps: the page asks for a reload.
      site = null;
      error = e.message;
      ctx.rerender();
    });
    return asked;
  };
  try {
    // What these two pages ask for first comes beside the plant.
    if (['plant', 'shopfloor'].includes(routeOf(location.hash)))
      for (const name of ['warnings', 'floor'] as const) void part(name);
    const { sampleSite } = await file<typeof import('./sample-site.ts')>('sample');
    site = await sampleSite({ part, user: () => ctx.state.user });
  } catch (e) {
    site = null;
    error = (e as Error).message;
    if (error !== 'missing' && error !== 'outdated') console.error(e); // a fault of Tiles' own
  }
  // A view deleted as the page was left, its Undo still showing.
  if (site) for (const r of takeSaved(local, URL)) await api?.views.remove(r.site, r.id).catch(() => undefined);
  // Drawn with what is answered from the parts already here (some 30 ms); a part still on its way is
  // not waited for.
  if (site) {
    const asked = [...openers].map((ask) => ask(sampleContext(ctx, routeOf(location.hash))));
    await Promise.race([Promise.all(asked), new Promise((done) => setTimeout(done, 60))]);
  }
  opening = false;
  retryFailed();
  ctx.rerender();
}

// What a page asks for as the sample opens, before it is drawn.
const openers = new Set<(ctx: Context) => unknown>();
export const onSampleOpen = (ask: (ctx: Context) => unknown): void => void openers.add(ask);

// Another tab, opened weeks later, has moved the plant's dates on: what this one shows is of before. Its
// changes, which name the old dates, are refused with why, and it loads again once another page or record
// is opened, not under what is being typed.
let readOn = ['', '']; // the page and the record shown when the dates were last this tab's
// The address's page, and the record its query names (a warning, a batch table, what a work order is drafted
// from): the rest of the query is filters, written as they are typed.
const RECORDS = ['warning', 'dataset', 'id'];
function shownHere(): [page: string, record: string] {
  const [page = '', query] = location.hash.split('?');
  const params = new URLSearchParams(query);
  return [page, RECORDS.flatMap((k) => params.get(k) ?? []).join()];
}
function leftBehind(): boolean {
  const [page, record] = shownHere();
  if (page === readOn[0] && (!record || record === readOn[1])) return false;
  location.reload();
  return true;
}
// A link may open a record that asks for nothing, such as a work order's draft.
let connected = false; // to a server: the sample is no longer shown
onNavigate((hash) => {
  if (connected || !site || !sampled(routeOf(hash))) return;
  if (site.current()) readOn = shownHere();
  else leftBehind();
});
async function ask(...[input, init]: Parameters<typeof fetch>): Promise<Response> {
  if (!site) throw new Error();
  const current = site.current();
  if (!current && (init?.method ?? 'GET') !== 'GET')
    return Response.json({ detail: t('sample.movedOn') }, { status: 501 });
  if (current) readOn = shownHere();
  else if (leftBehind()) return new Promise(() => undefined);
  return site.fetch(input, init);
}

// The app's context as the page `id` gets it: on the sample site when there is no API and it has it.
let its: Context | null = null;
export function sampleContext(ctx: Context, id: string): Context {
  connected = Boolean(ctx.api);
  if (ctx.api || !sampled(id) || showsOwn(ctx, id)) return ctx;
  if (!site && !error) void open(ctx);
  api ??= createApiClient({
    baseUrl: URL,
    fetch: ask,
    onError: (e) => {
      if (e.code === OUTSIDE) return; // said where the answer would be
      if (!showApiErrors(e.fields)) ctx.toast(e.message, { type: 'error' });
    },
  });
  const ontology: OntologyContext = {
    reconnect: () => void open(ctx),
    get status() {
      return opening ? 'loading' : site ? 'ready' : error ? 'error' : 'loading';
    },
    get site() {
      return site?.site ?? null;
    },
    get role() {
      return site?.me.role ?? null;
    },
    get userId() {
      return site?.me.user_id ?? null;
    },
    get members() {
      return site?.members ?? [];
    },
    reviewRequired: false,
    get error() {
      return error;
    },
    act: () => {
      ctx.toast(t('sample.needsServer'), { type: 'error' });
      return Promise.resolve(false);
    },
    reload: () => Promise.resolve(true),
  };
  return (its ??= Object.create(ctx, {
    api: { value: api },
    ontology: { value: ontology },
    // Its pages' own state, so a filter set here never narrows a real site's list, nor the other way round.
    ui: { value: <T extends object>(page: string, defaults: T): T => ctx.ui(`${URL}${page}`, defaults) },
    graph: { get: () => site?.graph ?? { nodes: {}, edges: {} } },
  }) as Context);
}

// A button that can't work without a server says so, on pointing, focus and use (app.ts), in place of
// failing: its attributes on the sample site.
// (A function declaration: pages.ts, which this file uses, has it in its KIT.)
export function needsServer(ctx: Context): Record<string, string> {
  return isSample(ctx)
    ? { 'aria-disabled': 'true', 'data-needs-server': '', 'data-tooltip': t('sample.needsServer') }
    : {};
}

// Under a page's head: once, quietly, that what it shows is made up, whose clock it is on (unless this
// device's was chosen), and the way to a real site.
// `also`: what else its reader must know of this page.
export const sampleNote = (ctx: Context, also = ''): string =>
  isSample(ctx)
    ? headNote({
        badge: t('sample.badge'),
        short: t('sample.short'),
        text: `${t('sample.note', { clock: ctx.preferences.current.timeZone })}${also && ` ${also}`}`,
        link: t('sample.connect'),
        href: '#/settings',
        attrs: { 'data-sample': true },
      })
    : '';

// Why a part of the sample's page is missing: a file of its own wasn't loaded, never an API or its settings.
// (A function declaration, as needsServer.)
export function partFailed(ctx: Context): string | undefined {
  return isSample(ctx) ? t('pages.failedBody') : undefined;
}

// The sample site's files didn't load, or are of another version of Tiles than the page.
export function sampleFailed(): string {
  const outdated = error === 'outdated';
  return card(
    errorState({
      title: t(outdated ? 'pages.outdated' : 'pages.failed'),
      body: outdated
        ? t('pages.outdatedBody')
        : error === 'missing'
          ? t('pages.failedBody')
          : t('sample.broken', { error: error ?? '' }),
      compact: true,
      level: 2,
      ...(outdated ? {} : { retry: 'reconnect' }),
      actionsHtml: outdated
        ? button(t('pages.reload'), { size: 'sm', icon: 'refresh-cw', attrs: { 'data-page-reload': true } })
        : linkButton(t('ui.openSettings'), '#/settings', { size: 'sm' }),
    }),
  );
}
