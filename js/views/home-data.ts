// Home's data with the Tiles API (U5.01): the cards you keep, and what they read (open warnings,
// reviews, signals, agents…), fetched when Home shows and only for the cards on it; afresh on each
// visit, the last shown meanwhile.
import { isOffline, LATE_MS, onRetry, onNavigate, routeOf } from '../lib/dom.ts';
import type { EdgeAgent, InsightSummary, ReviewSummary, SignalInfo, WarningInfo } from '../lib/api.ts';
import { cleanCards, type CardId, type Need } from '../lib/home-cards.ts';
import type { Context } from './types.ts';

export interface NeedData {
  'my-warnings': WarningInfo[];
  'open-warnings': WarningInfo[];
  'recent-warnings': WarningInfo[];
  reviews: { list: ReviewSummary[]; waiting: number | null }; // the menu's exact count, when it answers
  insights: InsightSummary[];
  signals: SignalInfo[];
  links: SignalInfo[]; // every linked signal: they place warnings on machines
  agents: EdgeAgent[];
  quality: SignalInfo[];
}

// Lists are fetched a page at a time; a full page means there may be more (the cards say so).
export const WARNINGS_PAGE = 200;
export const SIGNALS_PAGE = 500;
const REVIEWS_PAGE = 200;
const MAX_LINKS = 10_000;

// `at`: when the value was read; `failed`: the last read failed, or hasn't answered in LATE_MS (the
// value, if any, is then what was last known: #587).
type Slot<N extends Need> = { value: NeedData[N] | null; failed: boolean; at: number };

let data: { site: string; slots: { [N in Need]?: Slot<N> }; asked: Set<Need> } | null = null;
// `cards`: null for the role's; `loaded`: answered (or failed: the role's are shown).
let layout: { site: string; cards: CardId[] | null; loaded: boolean } | null = null;
let confirmed: CardId[] | null = null; // the cards the API last kept (or gave)
let edits = 0; // changes made here: an answer from before one is stale
let saving: Promise<unknown> = Promise.resolve(); // changes are sent one after another, in order
let fresh = true; // a new visit: fetch again
let seq = 0;

onNavigate((hash) => {
  if (routeOf(hash) !== 'home') fresh = true;
});

// What failed is asked for again: the visit starts afresh, what was read shown meanwhile.
onRetry(() => {
  fresh = true;
  for (const need of Object.keys(data?.slots ?? {}) as Need[]) {
    const s = data?.slots[need];
    if (s?.failed && s.value === null) delete data?.slots[need];
  }
});

const siteId = (ctx: Context): string | null => ctx.ontology.site?.id ?? null;

// Every linked signal of a site (they place warnings on machines: Home, and the Warnings page, H-06).
// `silent`: a failure isn't said (the Warnings page places warnings without them).
export async function allLinks(ctx: Context, site: string, silent = false): Promise<SignalInfo[]> {
  const out: SignalInfo[] = [];
  for (let offset = 0; offset < MAX_LINKS; offset += SIGNALS_PAGE) {
    const page = await ctx.api!.signals.list(site, { linked: 'yes', limit: SIGNALS_PAGE, offset }, { silent });
    out.push(...page.signals);
    if (page.signals.length < SIGNALS_PAGE || offset + SIGNALS_PAGE >= page.total) break;
  }
  return out;
}

function fetcher(ctx: Context, site: string, need: Need): Promise<NeedData[Need]> {
  const api = ctx.api!;
  switch (need) {
    case 'my-warnings':
      return api.warnings.list(site, { status: 'unresolved', assignee: 'me', limit: WARNINGS_PAGE });
    case 'open-warnings':
      return api.warnings.list(site, { status: 'unresolved', limit: WARNINGS_PAGE });
    case 'recent-warnings':
      return api.warnings.list(site, { status: 'all', limit: WARNINGS_PAGE });
    case 'reviews':
      return Promise.all([
        api.reviews.list(site, 'open', { limit: REVIEWS_PAGE }),
        api.menu.counts(site).then(
          (c) => c.reviews_waiting,
          () => null,
        ),
      ]).then(([list, waiting]) => ({ list, waiting }));
    case 'insights':
      // The newest by number, then the card sorts by last change: twenty to choose five from.
      return api.insights.list(site, { limit: 20 }).then((r) => r.insights);
    case 'signals':
      return api.signals.list(site, { limit: SIGNALS_PAGE }).then((r) => r.signals);
    case 'links':
      return allLinks(ctx, site);
    case 'agents':
      return api.agents.list(site);
    case 'quality':
      return Promise.all([
        api.signals.list(site, { quality: 'bad', limit: 50 }),
        api.signals.list(site, { quality: 'warn', limit: 50 }),
      ]).then(([bad, warn]) => [...bad.signals, ...warn.signals]);
  }
}

// What a card's need holds: its value, or null while it loads; `failed` when the last read was, or
// the network is gone (what was read before is then what was last known).
export function slot<N extends Need>(ctx: Context, need: N): Slot<N> {
  const s = data?.site === siteId(ctx) ? (data.slots[need] as Slot<N> | undefined) : undefined;
  return { value: s?.value ?? null, failed: s ? s.failed || isOffline() : false, at: s?.at ?? 0 };
}

export function homeLayout(ctx: Context): { cards: CardId[] | null; loaded: boolean } {
  const site = siteId(ctx);
  return layout?.site === site ? layout : { cards: null, loaded: false };
}

const shown = (): boolean => routeOf(location.hash) === 'home';

// Everything read again, what is shown kept meanwhile (the tab shown again).
export function refreshHome(ctx: Context): void {
  if (isOffline() || !data) return;
  fresh = true;
  ctx.rerender();
}

// Asks for the cards kept (once a visit); the page waits for them before fetching what cards need.
export function ensureLayout(ctx: Context): void {
  const site = siteId(ctx);
  if (!ctx.api || !site || ctx.ontology.status !== 'ready') return;
  // Offline: until read again, also once the network is back, nothing read before stands as current.
  if (isOffline() && data?.site === site) for (const s of Object.values(data.slots)) s.failed = true;
  if (!fresh && data?.site === site) return;
  fresh = false;
  ++seq;
  data = { site, slots: data?.site === site ? data.slots : {}, asked: new Set() };
  if (layout?.site !== site) layout = { site, cards: null, loaded: false };
  const mine = seq;
  const before = edits;
  // Refused, or no answer yet: the cards kept before, or the role's.
  const failed = () => {
    clearTimeout(late);
    if (mine !== seq || before !== edits) return;
    layout = { site, cards: layout?.site === site ? layout.cards : null, loaded: true };
    if (shown()) ctx.rerender();
  };
  const late = setTimeout(failed, LATE_MS);
  ctx.api.home.get(site).then((r) => {
    clearTimeout(late);
    // A change made here since it was asked for wins (its PUT is on its way, or done).
    if (mine !== seq || before !== edits) return;
    confirmed = cleanCards(r.cards);
    layout = { site, cards: confirmed, loaded: true };
    if (shown()) ctx.rerender();
  }, failed);
}

// Fetches what Home's cards need and haven't this visit.
export function ensureNeeds(ctx: Context, needs: readonly Need[]): void {
  const site = siteId(ctx);
  const current = data;
  if (!ctx.api || !site || !current || current.site !== site) return;
  for (const need of needs) {
    if (current.asked.has(need)) continue;
    current.asked.add(need);
    const mine = seq;
    const keep = (s: Slot<Need>) => {
      clearTimeout(late);
      if (mine !== seq || data !== current) return;
      (current.slots as Record<Need, Slot<Need>>)[need] = s;
      if (shown()) ctx.rerender();
    };
    // What was shown before stays, as last known.
    const failed = () => keep({ value: null, at: 0, ...(current.slots[need] as Slot<Need> | undefined), failed: true });
    const late = setTimeout(failed, LATE_MS);
    fetcher(ctx, site, need).then((value) => keep({ value, failed: false, at: Date.now() }), failed);
  }
}

// Keeps the cards chosen: shown at once, sent after any change still on its way. A refusal puts
// back the cards the API last kept, unless a later change has been made since.
export function keepCards(ctx: Context, cards: CardId[] | null): Promise<boolean> {
  const site = siteId(ctx);
  const api = ctx.api;
  if (!api || !site) return Promise.resolve(false);
  const mine = ++edits;
  layout = { site, cards, loaded: true };
  ctx.rerender();
  const sent = saving.then<unknown>(() => (cards === null ? api.home.reset(site) : api.home.set(site, cards)));
  saving = sent.catch(() => undefined);
  return sent.then(
    () => {
      confirmed = cards;
      return true;
    },
    () => {
      if (mine === edits && layout?.site === site) {
        layout = { site, cards: confirmed, loaded: true };
        ctx.rerender();
      }
      return false;
    },
  );
}
