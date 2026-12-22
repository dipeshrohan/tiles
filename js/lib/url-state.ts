// State in the address, and the scroll put back (U3.05). A page's filters, search, selected record
// and range are in its query (`#/warnings?show=all&warning=12`), so a link shares the view and a
// reload shows it again; the address is kept in step without a new history entry. Back and forward
// put the page back where it was scrolled to.

// The query of a hash: `#/warnings?show=all` → show=all.
export const queryOf = (hash: string): URLSearchParams => new URLSearchParams(hash.split('?')[1] ?? '');

// The hash with this query (values left out when empty): the path before it kept as it was.
export function withQuery(hash: string, values: Record<string, string | null | undefined>): string {
  const path = hash.split('?')[0] || '#/';
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(values)) if (v !== null && v !== undefined && v !== '') params.set(k, v);
  const q = params.toString();
  return q ? `${path}?${q}` : path;
}

// A node's place on the Ontology page.
export const nodeHref = (id: string): string => withQuery('#/ontology', { node: id });

// One of a query's allowed values, or the fallback (a link's nonsense is left out).
export const oneOf = <T extends string>(value: string | null, allowed: readonly T[], fallback: T): T =>
  (allowed as readonly string[]).includes(value ?? '') ? (value as T) : fallback;

// Shows `hash` in the address without a navigation (no hashchange, no history entry), keeping the
// entry's state. A browser that refuses (too many changes too fast) keeps the address it had.
export function showHash(hash: string): void {
  if (hash === location.hash) return;
  try {
    history.replaceState(history.state, '', `${location.pathname}${location.search}${hash}`);
  } catch {
    // the next change writes it
  }
}

// Shows `hash` as a history entry of its own, without a navigation (U1.06): Back then returns to what
// was shown before. The page stays where it is, so the new entry starts at the scroll of the last.
export function pushHash(hash: string): void {
  if (hash === location.hash) return;
  settle();
  const key = newKey();
  try {
    history.pushState({ key }, '', `${location.pathname}${location.search}${hash}`);
  } catch {
    return; // the next change writes it
  }
  positions.set(key, { ...positions.get(current), y: scrollY });
  current = key;
}

// ---- scroll -------------------------------------------------------------------------------
// Each history entry has a key (in its state, given once); how far each was scrolled is noted as it
// is scrolled, in memory and in the tab's session storage, not in the history (no write per scroll):
// the page, and each list that scrolls in its own frame (a data table's `.table-frame`, by its
// table's id). Back or forward to an entry scrolls there again, and keeps trying as the page grows
// or its lists arrive (their data may come later, drawn into a box without the page being drawn) for
// a few seconds; a new entry starts at the top. Scrolling, a key or a touch first leaves the page
// where it is.

const RESTORE_FOR_MS = 3000;
// Put back, the page is held there until nothing has changed for this long: what arrives after (a
// chart replacing its skeleton) can still move it. Scroll anchoring is off meanwhile (css/styles.css,
// `html[data-restoring]`), or the browser would move it to keep what is above in view.
const QUIET_MS = 600;
const SCROLL_KEY = 'tiles:scroll';
// Where an entry was: the page's scroll, and its lists' own (by table id).
export type Spot = { y: number; frames?: Record<string, number> };
const positions = new Map<string, Spot>();
let current = '';
// `end` is unset while the page waits for its site (a reload, below).
let pending: { spot: Spot; end?: ReturnType<typeof setTimeout>; quiet?: ReturnType<typeof setTimeout> } | null = null;
let growing: ResizeObserver | null = null;
let changing: MutationObserver | null = null;

// The key of a list scrolling in its own frame, or null for anything else that scrolls.
export function frameKey(el: Element): string | null {
  if (!el.classList.contains('table-frame')) return null;
  return el.closest<HTMLElement>('[data-table]')?.dataset.table ?? null;
}

const frameOf = (key: string): HTMLElement | null =>
  document.querySelector<HTMLElement>(`[data-table="${CSS.escape(key)}"] .table-frame`);

// A kept position: a number from before lists were kept, or a spot; anything else is none.
export function readSpot(v: unknown): Spot | null {
  const { y, frames } = (typeof v === 'number' ? { y: v } : (v ?? {})) as Partial<Spot>;
  if (!Number.isFinite(y)) return null;
  const kept = Object.entries(frames ?? {}).filter(([, top]) => Number.isFinite(top));
  return kept.length ? { y: y as number, frames: Object.fromEntries(kept) } : { y: y as number };
}

const newKey = (): string => Math.random().toString(36).slice(2, 10);
function entryKey(): string {
  const state: unknown = history.state;
  const key = state && typeof state === 'object' ? (state as { key?: unknown }).key : undefined;
  if (typeof key === 'string') return key;
  const made = newKey();
  try {
    history.replaceState({ ...(state && typeof state === 'object' ? state : {}), key: made }, '');
  } catch {
    // no key: this entry starts at the top
  }
  return made;
}

export function watchScroll(): void {
  if ('scrollRestoration' in history) history.scrollRestoration = 'manual';
  const kept = session();
  try {
    const raw = kept?.getItem(SCROLL_KEY);
    if (raw)
      for (const [k, v] of Object.entries(JSON.parse(raw) as Record<string, unknown>)) {
        const spot = readSpot(v);
        if (spot) positions.set(k, spot);
      }
  } catch {
    // none kept
  }
  current = entryKey();
  // The person's own scroll on the entry showing (the page's or a list's: a frame's scroll doesn't
  // bubble, so it is caught on its way down); not one being put back, nor one while leaving.
  addEventListener(
    'scroll',
    (e) => {
      if (pending || !current) return;
      const spot = positions.get(current) ?? { y: scrollY };
      const el = e.target instanceof Element ? e.target : null;
      const key = el ? frameKey(el) : null;
      if (key && el) spot.frames = { ...spot.frames, [key]: el.scrollTop };
      else if (!el) spot.y = scrollY;
      else return;
      positions.set(current, spot);
    },
    { passive: true, capture: true },
  );
  const stop = () => settle();
  for (const type of ['wheel', 'touchstart', 'keydown', 'mousedown'] as const)
    addEventListener(type, stop, { passive: true, capture: true });
  addEventListener('pagehide', () => {
    try {
      kept?.setItem(SCROLL_KEY, JSON.stringify(Object.fromEntries([...positions].slice(-50))));
    } catch {
      // not kept
    }
  });
}

// Leaving the entry showing: its place stays as noted (the new page, shorter, may clamp the scroll).
export function leaving(): void {
  settle();
  current = '';
}

// Where the entry now showing was scrolled to (0 for a new one).
export const savedScroll = (): number => positions.get(entryKey())?.y ?? 0;

// Puts the page and its lists where the spot says, as far as they are there yet; true once all are.
function putBack(spot: Spot): boolean {
  if (Math.abs(scrollY - spot.y) >= 2) scrollTo(0, spot.y);
  let there = Math.abs(scrollY - spot.y) < 2;
  for (const [key, top] of Object.entries(spot.frames ?? {})) {
    const frame = frameOf(key);
    if (frame && Math.abs(frame.scrollTop - top) >= 2) frame.scrollTop = top;
    if (!frame || Math.abs(frame.scrollTop - top) >= 2) there = false;
  }
  return there;
}

// Arriving at an entry (a link, back or forward, a reload): the last one's place is already noted; this
// one scrolls to its own, now and as the page grows or its lists arrive. A reload loads the site first
// (`site`): the few seconds are counted from then, or a slow API would leave the page at its top (#626).
export function scrollToSaved(site?: Promise<unknown>): void {
  settle();
  current = entryKey();
  const spot = positions.get(current) ?? { y: 0 };
  const there = putBack(spot);
  if (there && spot.y < 2 && !spot.frames) return; // the top: nothing to hold
  // Given up after a few seconds, changes or not.
  const mine: NonNullable<typeof pending> = (pending = { spot });
  const count = () => {
    if (pending !== mine) return; // over already: the person scrolled, or left
    mine.end = setTimeout(settle, RESTORE_FOR_MS);
    restoreScroll();
  };
  document.documentElement.setAttribute('data-restoring', '');
  if (site) void site.then(count, count);
  else count();
  growing = new ResizeObserver(() => restoreScroll());
  growing.observe(document.body);
  // A list drawn into its box (not by drawing the page) doesn't always change the page's height.
  changing = new MutationObserver(() => restoreScroll());
  changing.observe(document.body, { childList: true, subtree: true });
}

// Tries again after a drawing (or the page growing); held once there (holdQuiet), given up after a
// few seconds (its `end`).
export function restoreScroll(): void {
  if (!pending) return;
  if (putBack(pending.spot)) holdQuiet();
  else clearTimeout(pending.quiet);
}

// There: done once the page has stopped loading (no skeleton left: what replaces one changes the
// height above) and nothing has changed for a while; each change put back starts the wait again.
function holdQuiet(): void {
  if (!pending) return;
  clearTimeout(pending.quiet);
  const loading = pending.end === undefined || document.querySelector('#view .loading');
  pending.quiet = loading ? undefined : setTimeout(settle, QUIET_MS);
}

// Leaves the page where it is (arrived, given up, or the person took over).
export function settle(): void {
  clearTimeout(pending?.end);
  clearTimeout(pending?.quiet);
  pending = null;
  document.documentElement.removeAttribute('data-restoring');
  growing?.disconnect();
  growing = null;
  changing?.disconnect();
  changing = null;
}

// ---- the rest of a page's state -----------------------------------------------------------
// The pages' own state (ctx.ui: a tab chosen, a record open, a draft's text) is kept in this tab's
// session storage as the page is left, and read again by its next load: a reload keeps it. Never
// shared between tabs, gone when the tab closes, and dropped on signing out. Storage that can't be
// used keeps nothing.

const UI_KEY = 'tiles:ui';

// The tab's session storage, or null where it is blocked (reading it can throw).
export function session(): Storage | null {
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
}

export function saveUi(storage: Pick<Storage, 'setItem'> | null, ui: Record<string, object>): void {
  try {
    storage?.setItem(UI_KEY, JSON.stringify(ui));
  } catch {
    // full, or blocked: the next load starts afresh
  }
}

export function forgetUi(storage: Pick<Storage, 'removeItem'> | null): void {
  try {
    storage?.removeItem(UI_KEY);
  } catch {
    // nothing kept anyway
  }
}

export function loadUi(storage: Pick<Storage, 'getItem'> | null): Record<string, object> {
  try {
    const raw = storage?.getItem(UI_KEY);
    const ui: unknown = raw ? JSON.parse(raw) : null;
    if (!isPlain(ui)) return {};
    // Only pages' objects: anything else is left behind.
    return Object.fromEntries(Object.entries(ui).filter(([, v]) => isPlain(v))) as Record<string, object>;
  } catch {
    return {};
  }
}

const isPlain = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);

// A page's kept state over its defaults: a field of another kind than its default (or one added
// since) comes from the defaults, nested objects field by field; fields the defaults don't name go.
export function mergeKept<T extends object>(defaults: T, kept: unknown): T {
  if (!isPlain(kept)) return { ...defaults };
  const out: Record<string, unknown> = {};
  for (const [k, d] of Object.entries(defaults)) {
    const v = kept[k];
    if (isPlain(d)) out[k] = mergeKept(d, v);
    else if (d === null)
      out[k] = v === undefined ? null : v; // null: any kind (a selection, a range)
    else if (Array.isArray(d)) out[k] = Array.isArray(v) ? v : d;
    else out[k] = typeof v === typeof d ? v : d;
  }
  return out as T;
}
