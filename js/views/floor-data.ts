import { isOffline, LATE_MS, onRetry, fmt, onNavigate, routeOf } from '../lib/dom.ts';
import { knownAt } from '../lib/ui.ts';
import { onWrite, type DetectorInfo, type SignalInfo, type WarningInfo } from '../lib/api.ts';
import {
  floorOrder,
  machineOf,
  machinesWatched,
  pathOf,
  placeWarning,
  type FloorItem,
  type FloorState,
} from '../lib/shopfloor.ts';
import { howFar } from '../lib/warnings.ts';
import type { Graph } from '../lib/types.ts';
import type { Context } from './types.ts';
import { t } from '../lib/i18n.ts';
import { isSample, onSampleOpen } from '../lib/sample.ts';

// What the Shopfloor (T5.16) and Plant (T5.17) pages share: the site's open warnings and its
// signal catalogue's linked tags (which place warnings on machines, and give a machine's signals
// their latest readings), and its detectors (what is watched). Fetched when one of the two pages shows, and afresh when you go from one
// to the other or come back (others work the warnings meanwhile), what was read last shown until then.

export const PAGE = 100; // the newest open warnings shown
const LINKS_PAGE = 500;
const MAX_LINKS = 10_000; // a site's linked tags fetched; beyond, warnings are placed by their tags

const ROUTES = new Set(['shopfloor', 'plant']);

// `stale`: the last refresh failed (or hasn't answered in LATE_MS), so the list is as of `at` (kept, rather than emptied).
let listing: { site: string; items: WarningInfo[] | null; at: number | null; more: boolean; stale?: boolean } | null =
  null;
// `links`: tag → Signal node, made once per fetch. `read`: all of it has been read (once: a failed
// refresh keeps it); `failed`: the last fetch did.
interface Catalogue {
  site: string;
  signals: SignalInfo[] | null;
  links: Map<string, string>;
  read?: boolean;
  failed?: boolean;
}
let catalogue: Catalogue | null = null;
// The site's detectors, which say what is watched (#654); `list` null until read. `failed`: the last read
// failed or is late, and what is watched isn't known (the list is the one read before).
let detecting: { site: string; list: DetectorInfo[] | null; failed: boolean } | null = null;
let stale = false; // one of the two pages is opened: fetch again, showing the last meanwhile
const WARM = 10_000;
// What is shown was read before this visit, its fresh answers on their way: it stays on screen, but nothing says
// that all is well by it. Each until its own answer comes, or fails (then that is said).
const due = { warnings: false, links: false, detectors: false };
const allDue = (): void => void Object.assign(due, { warnings: true, links: true, detectors: true });
const again = (): void => {
  stale = true;
  allDue();
};
const RECENT = 45_000; // longer than the Shopfloor's own refresh, whose answers follow each other
let warmed = 0; // when they were last asked for ahead of a visit (warmFloor), nothing changed since
onWrite(() => (warmed = 0)); // a warning taken, a tag linked: asked for again on the visit
let lastRoute = typeof location === 'undefined' ? '' : routeOf(location.hash);
let listSeq = 0;
let catalogueSeq = 0;
let detectorSeq = 0;

// Cut off from where the readings come from: never on the sample, which is here.
export const cutOff = (ctx: Context): boolean => isOffline() && !isSample(ctx);

const siteId = (ctx: Context): string | null => ctx.ontology.site?.id ?? null;
const shown = (): boolean => ROUTES.has(routeOf(location.hash));

onNavigate((hash) => {
  const route = routeOf(hash);
  const from = lastRoute;
  lastRoute = route;
  if (ROUTES.has(route)) {
    // Within a page (from place to place), what is shown stands; so does what was just asked for.
    if (from !== route) {
      stale = Date.now() - warmed > WARM || Boolean(listing?.stale || catalogue?.failed || detecting?.failed);
      if (stale) allDue();
    }
    return;
  }
  // What was read stays for the next visit; what is on its way is dropped with the visit that has ended.
  if (!listing?.items) listing = null;
  if (!catalogue?.read) catalogue = null;
  if (!detecting?.list) detecting = null;
  warmed = 0;
  ++listSeq;
  ++catalogueSeq;
  ++detectorSeq;
});

// This site's listing: none in local mode, nor for another site (the sample's stays while this browser's
// own plant is shown).
const listingOf = (ctx: Context) => (ctx.api && listing?.site === siteId(ctx) ? listing : null);

// When the open warnings were last fetched, and whether more than a page of them are open.
export const listed = (ctx: Context): { at: number | null; more: boolean; stale: boolean } => {
  const mine = listingOf(ctx);
  return { at: mine?.at ?? null, stale: mine?.stale ?? false, more: mine?.more ?? false };
};

// The open warnings asked for and never read: not "none", which would say all is clear (#587).
export const warningsUnread = (ctx: Context): boolean => {
  const mine = listingOf(ctx);
  return Boolean(mine?.stale && mine.at === null);
};
// When the warnings shown were read, if they no longer stand as current: the last refresh failed, or
// the network is gone. Then nothing may say that all is well (#587). Null while they do.
export const warningsAsOf = (ctx: Context): string | null => {
  const mine = listingOf(ctx);
  return mine && mine.at !== null && (mine.stale || due.warnings || cutOff(ctx)) ? knownAt(mine.at) : null;
};
// They couldn't be read again, rather than being on their way.
export const warningsFailed = (ctx: Context): boolean => Boolean(listingOf(ctx)?.stale) || cutOff(ctx);
// Something was read before this visit and its fresh answer isn't here yet.
export const isChecking = (ctx: Context): boolean =>
  Boolean(listingOf(ctx)?.items) && !warningsFailed(ctx) && (due.warnings || due.links || due.detectors);

// The links that place warnings, not all read (still loading, or the last fetch failed): a warning
// may then be on a machine that shows none.
export const linksFailed = (ctx: Context): boolean =>
  Boolean(ctx.api && catalogue?.site === siteId(ctx) && catalogue.failed);
export const linksUnread = (ctx: Context): boolean =>
  Boolean(ctx.api) && (linksFailed(ctx) || !(catalogue?.site === siteId(ctx) && catalogue.read));

// Why a machine (or place) without a warning can't be called OK now: what was last known of it, or
// '' when an open warning may be its own, the links unread. Null when it is OK.
export function notKnown(ctx: Context, items: readonly FloorItem[]): string | null {
  if (items.length && linksUnread(ctx)) return '';
  const at = warningsAsOf(ctx);
  return at !== null ? t('floor.noneAt', { at }) : null;
}
let early = false; // asked for by the connection being made (earlyFloor)
onRetry(() => {
  if (!early) again(); // all fetched again, what is shown kept meanwhile
  early = false;
});

// The open warnings, newest first. A quiet refresh keeps what is shown until the answer comes.
export async function fetchWarnings(ctx: Context, quiet = false, site = siteId(ctx), silent = false): Promise<void> {
  if (!ctx.api || !site) return;
  const seq = ++listSeq;
  if (!quiet || listing?.site !== site) listing = { site, items: null, at: null, more: false };
  // Nothing to show yet (a first load, or a quiet one for another site): show none, as a loud failure
  // does, rather than load for ever; otherwise keep the list, marked as stale.
  const failed = () => {
    due.warnings = false;
    if (listing?.items) listing.stale = true;
    else listing = { site, items: [], at: null, more: false, stale: true };
  };
  const late = setTimeout(() => {
    if (seq !== listSeq) return;
    failed();
    if (shown()) ctx.rerender();
  }, LATE_MS);
  try {
    const items = await ctx.api.warnings.list(site, { status: 'unresolved', limit: PAGE }, { silent });
    if (seq === listSeq) {
      listing = { site, items, at: Date.now(), more: items.length === PAGE };
      due.warnings = false;
    }
  } catch {
    if (seq === listSeq) failed(); // the client showed why
  }
  clearTimeout(late);
  if (seq === listSeq && shown()) ctx.rerender();
}

// Every linked signal of the site, a page at a time.
export async function fetchCatalogue(ctx: Context, site = siteId(ctx), silent = false): Promise<void> {
  if (!ctx.api || !site) return;
  const seq = ++catalogueSeq;
  if (catalogue?.site !== site) catalogue = { site, signals: null, links: new Map() };
  const signals: SignalInfo[] = [];
  let failed = false;
  const late = setTimeout(() => {
    if (seq !== catalogueSeq || !catalogue) return;
    due.links = false;
    catalogue.failed = true;
    if (shown()) ctx.rerender();
  }, LATE_MS);
  try {
    for (let offset = 0; offset < MAX_LINKS; offset += LINKS_PAGE) {
      const page = await ctx.api.signals.list(site, { linked: 'yes', limit: LINKS_PAGE, offset }, { silent });
      if (seq !== catalogueSeq) return;
      signals.push(...page.signals);
      if (page.signals.length < LINKS_PAGE || offset + LINKS_PAGE >= page.total) break;
    }
  } catch {
    if (seq !== catalogueSeq) return; // the client showed why
    failed = true;
  } finally {
    clearTimeout(late);
  }
  if (seq !== catalogueSeq || !catalogue) return;
  due.links = false;
  if (failed && catalogue.read) {
    catalogue.failed = true; // the links read before still place warnings
    if (shown()) ctx.rerender();
    return;
  }
  const links = new Map(signals.flatMap((s) => (s.node_id ? [[s.tag, s.node_id] as const] : [])));
  catalogue = { site, signals, links, read: !failed, failed }; // the pages fetched serve meanwhile
  if (shown()) ctx.rerender();
}

// The site's detectors, on their own: the links place warnings whether or not they come.
async function fetchDetectors(ctx: Context, site = siteId(ctx), silent = false): Promise<void> {
  if (!ctx.api || !site) return;
  const seq = ++detectorSeq;
  if (detecting?.site !== site) detecting = { site, list: null, failed: false };
  const now = (list: DetectorInfo[] | null) => {
    if (seq !== detectorSeq) return;
    due.detectors = false;
    const last = detecting?.site === site ? detecting.list : null;
    detecting = { site, list: list ?? last, failed: !list };
    if (shown()) ctx.rerender();
  };
  const late = setTimeout(() => now(null), LATE_MS);
  const list = await ctx.api.detectors(site, { silent }).catch(() => null); // the client showed why
  clearTimeout(late);
  now(list);
}

// Asked for with the plant model rather than after it, when one of the two pages is what the app opens
// on: they are there, or nearly, when it is drawn.
export function earlyFloor(ctx: Context, site: string): Promise<unknown> | undefined {
  early = shown() && listing?.site !== site && catalogue?.site !== site && detecting?.site !== site;
  if (!early) return;
  return Promise.all([fetchWarnings(ctx, false, site), fetchCatalogue(ctx, site), fetchDetectors(ctx, site)]);
}

onSampleOpen((ctx) => ctx.ontology.site && earlyFloor(ctx, ctx.ontology.site.id));

// The two pages' own, asked for as a link to one of them is pointed at or focused on another page (app.ts), so
// that they are there, or nearly, when it opens. A failure is said there, not here.
export function warmFloor(ctx: Context, route: string): void {
  const site = siteId(ctx);
  if (!ROUTES.has(route) || shown() || !ctx.api || !site || ctx.ontology.status !== 'ready' || cutOff(ctx)) return;
  if (Date.now() - warmed < WARM) return;
  warmed = Date.now();
  allDue();
  void fetchWarnings(ctx, true, site, true);
  void fetchCatalogue(ctx, site, true);
  void fetchDetectors(ctx, site, true);
}

// Starts the fetches this site hasn't had yet (app.ts calls it as the page is gone to, before it is drawn, and
// bind on every render).
// Seen offline (U5.08): drawn again once the network is back (app.ts does), both are fetched afresh.
let offlineSeen = false;
export function ensureFloor(ctx: Context): void {
  if (!ctx.api || ctx.ontology.status !== 'ready') return;
  const site = siteId(ctx);
  if (cutOff(ctx)) {
    offlineSeen = true;
    if (listing?.items) listing.stale = true; // until read again, also once the network is back
  } else if (offlineSeen) {
    offlineSeen = false;
    again();
  }
  if (stale) {
    stale = false;
    if (listing?.site === site) void fetchWarnings(ctx, true);
    if (catalogue?.site === site) void fetchCatalogue(ctx);
    if (detecting?.site === site) void fetchDetectors(ctx);
  }
  if (listing?.site !== site) void fetchWarnings(ctx);
  if (catalogue?.site !== site) void fetchCatalogue(ctx);
  if (detecting?.site !== site) void fetchDetectors(ctx);
}

// Asked for by hand, or by a tab shown again after a while: what is on screen is too old to say that all is well.
function overdue(ctx: Context, links: boolean): void {
  if (!listing?.items || Date.now() - (listing.at ?? 0) < RECENT) return;
  Object.assign(due, { warnings: true, links: links || due.links, detectors: true });
  ctx.rerender();
}

// The Shopfloor's own refresh: the warnings, the detectors (one may have been stopped: nothing is OK
// then), and the links if they could not be read.
export function pollFloor(ctx: Context): void {
  overdue(ctx, Boolean(catalogue?.failed));
  void fetchWarnings(ctx, true);
  void fetchDetectors(ctx);
  if (catalogue?.failed) void fetchCatalogue(ctx);
}

// Fetches all of it again, keeping what is shown meanwhile.
export function refreshFloor(ctx: Context): void {
  overdue(ctx, true);
  void fetchWarnings(ctx, true);
  void fetchCatalogue(ctx);
  void fetchDetectors(ctx);
}

// The catalogue's linked signals of this site (none until fetched, or in local mode).
export function linkedSignals(ctx: Context): SignalInfo[] {
  const site = siteId(ctx);
  return (catalogue?.site === site && catalogue.signals) || [];
}

// The tag-to-node links that place warnings.
function links(ctx: Context): Map<string, string> {
  return (catalogue?.site === siteId(ctx) && catalogue.links) || new Map();
}

// The machines something watches (#654), by the detectors and links read last; null until the detectors
// were. In local mode, the one the demo detector does. Worked out once for a plant model, its links and
// its detectors: every place's card asks.
let known: { graph: Graph; list: DetectorInfo[]; map: Map<string, string>; on: ReadonlySet<string> } | null = null;
function lastWatched(ctx: Context, graph: Graph): ReadonlySet<string> | null {
  if (!ctx.api) return new Set([demoMachine(graph)].filter((id): id is string => id !== null));
  const list = detecting?.site === siteId(ctx) ? detecting.list : null;
  if (!list) return null;
  const map = catalogue?.site === siteId(ctx) ? catalogue.links : NO_LINKS;
  if (known?.graph !== graph || known.list !== list || known.map !== map)
    known = { graph, list, map, on: machinesWatched(graph, list, map) };
  return known.on;
}
const NO_LINKS = new Map<string, string>();
// The last read of the detectors failed, or is late.
export const detectorsUnread = (ctx: Context): boolean =>
  Boolean(ctx.api && detecting?.site === siteId(ctx) && detecting.failed);

// Whether something watches a machine. Null while that isn't known: the detectors or the links couldn't
// be read (again), or no detector found for it with the links still on their way, which may name one.
export function isWatched(ctx: Context, graph: Graph, machine: string): boolean | null {
  const on = detectorsUnread(ctx) || linksFailed(ctx) ? null : lastWatched(ctx, graph);
  if (on?.has(machine)) return due.detectors || due.links ? null : true; // stopped since, or its tag unlinked
  return !on || linksUnread(ctx) ? null : false;
}
// Whether nothing watched it when the detectors and links were last read, whether or not that still stands.
export const wasUnwatched = (ctx: Context, graph: Graph, machine: string): boolean =>
  (!ctx.api || Boolean(catalogue?.site === siteId(ctx) && catalogue.read)) &&
  lastWatched(ctx, graph)?.has(machine) === false;

// Whether anything is watched: one of the plant's machines, or, while the plant model has none, any
// signal. Null until that is known, 'failed' when it couldn't be read.
export function anyWatched(ctx: Context, graph: Graph): boolean | null | 'failed' {
  if (detectorsUnread(ctx)) return 'failed';
  const machines = lastWatched(ctx, graph);
  if (!machines) return null;
  if (ctx.api && !Object.values(graph.nodes).some((n) => n.type === 'Machine'))
    return detecting?.list?.some((d) => d.enabled) ?? null;
  if (linksUnread(ctx)) return linksFailed(ctx) ? 'failed' : null;
  return machines.size > 0; // as last read: the headline says first that it is being checked
}

function demoMachine(graph: Graph): string | null {
  const model = Object.values(graph.nodes).find((n) => n.type === 'Model' && /friction/i.test(n.label));
  return model ? machineOf(graph, model.id) : null;
}

// A warning by id, as the API last gave it.
export const warningById = (id: string): WarningInfo | undefined => listing?.items?.find((w) => w.id === id);

// The open warnings as the floor reads them, worst first: from the API, or the browser's demo
// detector in local mode. Null while loading.
export function floorItems(ctx: Context, graph: Graph): FloorItem[] | null {
  if (!ctx.api) {
    const machineId = demoMachine(graph);
    const machine = machineId ? graph.nodes[machineId] : undefined;
    return ctx.state.detection.alerts.map((a, i) => ({
      id: `demo-${i}`,
      tag: t('floor.demoTag'),
      problem: null,
      machineId,
      machine: machine?.label ?? t('floor.demoMachine'),
      path: machineId ? pathOf(graph, machineId) : [],
      state: 'new' as FloorState,
      status: 'raised' as const,
      out: false,
      startedAt: null,
      endedAt: null,
      assignee: null,
      assigneeId: null,
      detail: t('floor.demoDetail', { first: fmt(a.firstShot), last: fmt(a.lastShot), peak: fmt(a.peak, 2) }),
    }));
  }
  const site = siteId(ctx);
  if (!site || listing?.site !== site || listing.items === null || warningsUnread(ctx)) return null;
  const map = links(ctx);
  return listing.items.map((w) => placeWarning(graph, w, map, howFar(w))).sort(floorOrder);
}

// Getters, so a label is read in the current language.
export const STATE_LABEL: Readonly<Record<FloorState, [cls: string, label: string]>> = {
  get out(): [string, string] {
    return ['bad', t('floor.state.out')];
  },
  get new(): [string, string] {
    return ['bad', t('floor.state.new')];
  },
  get taken(): [string, string] {
    return ['warn', t('floor.state.taken')];
  },
  get ok(): [string, string] {
    return ['good', t('floor.state.ok')];
  },
};
