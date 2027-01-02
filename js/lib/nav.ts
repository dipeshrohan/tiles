// The menu (U3.06): groups that fold away, pages pinned and the last ones visited, counts beside
// the pages that have something waiting, and an icon rail for wide data pages. What each person
// chose (folded groups, pins, the rail, recent pages) is kept per person in this browser.

import { esc } from './dom.ts';
import { icon, type IconName } from './icons.ts';
import { t } from './i18n.ts';

export interface NavPage {
  id: string;
  title: string;
  icon: IconName;
  needsApi?: boolean; // it shows only that it needs the Tiles API when this browser has none (H-15)
}

export interface NavGroup {
  id: string; // a key for folding ('' for the unnamed groups, which don't fold)
  title: string;
  pages: NavPage[];
}

export interface NavPrefs {
  folded: string[]; // groups folded away (and `server`, which is folded to begin with, when opened)
  pinned: string[]; // pages pinned, in the order pinned
  recent: string[]; // pages visited, latest first
  rail: boolean; // the menu as a rail of icons
  start?: string; // the page the app opens at when its address names none (U4.06: from the role chosen)
}

export const DEFAULT_PREFS: NavPrefs = { folded: [], pinned: [], recent: [], rail: false };
export const RECENT = 5;
export const MAX_PINNED = 8;

// A count beside a page: how many, and what they are ("3 open warnings").
export interface NavBadge {
  count: number;
  tone: '' | 'bad' | 'warn';
  says: string;
}

// The prefs kept, checked: what isn't a page now is left out.
export function cleanPrefs(raw: unknown, pages: readonly string[]): NavPrefs {
  const o = raw && typeof raw === 'object' ? (raw as Partial<Record<keyof NavPrefs, unknown>>) : {};
  const ids = (v: unknown, max: number) =>
    Array.isArray(v)
      ? [...new Set(v.filter((x): x is string => typeof x === 'string' && pages.includes(x)))].slice(0, max)
      : [];
  const groups = Array.isArray(o.folded) ? o.folded.filter((x): x is string => typeof x === 'string') : [];
  const start = typeof o.start === 'string' && pages.includes(o.start) ? o.start : undefined;
  return {
    folded: groups,
    pinned: ids(o.pinned, MAX_PINNED),
    recent: ids(o.recent, RECENT),
    rail: o.rail === true,
    ...(start ? { start } : {}),
  };
}

// A page visited goes to the top of the recent pages (Home isn't one).
export function visited(prefs: NavPrefs, id: string): NavPrefs {
  if (id === 'home' || prefs.recent[0] === id) return prefs;
  return { ...prefs, recent: [id, ...prefs.recent.filter((r) => r !== id)].slice(0, RECENT) };
}

// Pins or unpins a page. With MAX_PINNED pinned already, another isn't pinned: the same prefs come
// back (the caller says why), rather than an older pin silently going.
export function togglePin(prefs: NavPrefs, id: string): NavPrefs {
  if (prefs.pinned.includes(id)) return { ...prefs, pinned: prefs.pinned.filter((p) => p !== id) };
  if (prefs.pinned.length >= MAX_PINNED) return prefs;
  return { ...prefs, pinned: [...prefs.pinned, id] };
}

export function toggleFold(prefs: NavPrefs, group: string): NavPrefs {
  const folded = prefs.folded.includes(group) ? prefs.folded.filter((g) => g !== group) : [...prefs.folded, group];
  return { ...prefs, folded };
}

const href = (id: string) => `#/${id === 'home' ? '' : id}`;

// The pages whose counts the API gives, after the menu is drawn: their place is kept, so a long name
// takes as many lines without one as with it (#687).
const COUNTED = ['warnings', 'reviews'];
const ROOM = '<span class="nav-room" aria-hidden="true"></span>';

function badgeHtml(b: NavBadge | undefined, room: boolean): string {
  if (!b || b.count <= 0) return room ? ROOM : '';
  const shown = b.count > 99 ? '99+' : String(b.count);
  return `<span class="badge${b.tone ? ` ${b.tone}` : ''}" aria-hidden="true">${shown}</span><span class="sr-only">, ${esc(b.says)}</span>`;
}

// One page's row: its link (the current page marked), and a pin for it.
function row(p: NavPage, o: NavDraw, where: 'menu' | 'pinned' | 'recent'): string {
  const current = p.id === o.active;
  const pinned = o.prefs.pinned.includes(p.id);
  const marked = current || p.id === o.under;
  // The menu's own link is the one marked current (pinned and recent copies aren't a second "here").
  const aria = current && where === 'menu' ? ' aria-current="page"' : '';
  // Without the API, a page that needs it says so (review H-15), in words to screen readers and in its
  // tooltip; pinned or recent, outside the group named for it, with a plug after its name too.
  const needs = Boolean(o.local && p.needsApi);
  const tipText = o.prefs.rail
    ? needs
      ? t('nav.titleNeedsApi', { page: p.title })
      : p.title
    : needs
      ? t('nav.needsApi')
      : '';
  const tip = tipText ? ` data-tooltip="${esc(tipText)}"` : '';
  const hint = needs
    ? `${where === 'menu' ? '' : `<span class="nav-hint" aria-hidden="true">${icon('plug', { size: 14 })}</span>`}<span class="sr-only">, ${esc(t('nav.needsApiSaid'))}</span>`
    : '';
  const pin =
    where === 'recent'
      ? ''
      : `<button class="nav-pin" type="button" data-nav-pin="${esc(p.id)}" aria-pressed="${pinned}" aria-label="${esc(t(pinned ? 'nav.unpin' : 'nav.pin', { page: p.title }))}">${icon(pinned ? 'pin-off' : 'pin', { size: 14 })}</button>`;
  return `<div class="nav-row" data-key="nav-${where}-${esc(p.id)}"><a class="nav-link${marked ? ' active' : ''}" href="${href(p.id)}"${aria}${tip}><span class="ico">${icon(p.icon)}</span><span class="nav-label">${esc(p.title)}</span>${hint}${badgeHtml(o.badges[p.id], !o.local && COUNTED.includes(p.id))}</a>${pin}</div>`;
}

export interface NavDraw {
  groups: NavGroup[];
  active: string; // the page shown
  under?: string; // the page it belongs to (the style guide: Settings)
  prefs: NavPrefs;
  badges: Record<string, NavBadge>;
  views?: NavView[]; // saved views (U5.06): yours and those shared on the site
  waiting?: Partial<Record<'pinned' | 'views' | 'recent', number>>; // rows on their way: their places kept (#647)
  local?: boolean; // no Tiles API: the pages that need it are in a group of their own
}

export interface NavView {
  id: string;
  name: string;
  href: string;
  shared: boolean;
  mine: boolean;
}

function viewRow(v: NavView, o: NavDraw): string {
  const tip = o.prefs.rail ? ` data-tooltip="${esc(v.name)}"` : '';
  const whose = v.mine ? (v.shared ? t('nav.shared') : '') : t('nav.sharedWithYou');
  return `<div class="nav-row" data-key="nav-view-${esc(v.id)}"><a class="nav-link" href="${esc(v.href)}" data-nav-view="${esc(v.id)}"${tip}><span class="ico">${icon('bookmark')}</span><span class="nav-label">${esc(v.name)}</span><span class="sr-only">${esc(whose)}</span></a></div>`;
}

// The places of rows on their way (as many as last time), so the pages under them don't move (#647).
const WAITING_ROW =
  '<div class="loading-shapes" aria-hidden="true"><span class="nav-link"><span class="skeleton"></span>&nbsp;</span></div>'; // i18n-ok
const waitingRows = (n = 0): string => WAITING_ROW.repeat(n);

// A section of the menu: its heading folds it (a named group), or just names it.
function section(id: string, title: string, rows: string, foldable: boolean, folded: boolean, apart = false): string {
  // An unnamed group after others stands apart (Settings, below the named groups).
  const key = `data-key="nav-section-${esc(id)}"`;
  if (!title) return `<div class="nav-section${apart ? ' apart' : ''}" ${key}>${rows}</div>`;
  const list = `nav-list-${esc(id)}`;
  const head = foldable
    ? `<button class="nav-group" type="button" data-nav-fold="${esc(id)}" aria-expanded="${!folded}" aria-controls="${list}"><span class="nav-label">${esc(title)}</span>${icon('chevron-down', { size: 14 })}</button>`
    : `<div class="nav-group"><span class="nav-label">${esc(title)}</span></div>`;
  return `<div class="nav-section${folded ? ' folded' : ''}" ${key}>${head}<div class="nav-list" id="${list}"${folded ? ' hidden' : ''}>${rows}</div></div>`;
}

// The recent pages the menu lists: not the page shown, nor one that is pinned.
export const recentShown = (prefs: Pick<NavPrefs, 'pinned' | 'recent'>, active: string, under?: string): string[] =>
  prefs.recent.filter((id) => id !== active && id !== under && !prefs.pinned.includes(id));

// Without the API, the pages that only say they need it go in one group, folded until opened, before the
// unnamed group that ends the menu: what works here comes first.
export const SERVER = 'server';
function grouped(o: NavDraw): NavGroup[] {
  const needs = (p: NavPage) => Boolean(o.local && p.needsApi);
  const pages = o.groups.flatMap((g) => g.pages.filter(needs));
  if (!pages.length) return o.groups;
  const groups = o.groups.map((g) => ({ ...g, pages: g.pages.filter((p) => !needs(p)) })).filter((g) => g.pages.length);
  const at = groups.at(-1)?.title ? groups.length : groups.length - 1;
  groups.splice(at, 0, { id: SERVER, title: t('nav.server'), pages });
  return groups;
}

export function navHtml(o: NavDraw): string {
  const all = o.groups.flatMap((g) => g.pages);
  const page = (id: string) => all.find((p) => p.id === id);
  const pinned = o.prefs.pinned.flatMap((id) => page(id) ?? []);
  const recent = recentShown(o.prefs, o.active, o.under).flatMap((id) => page(id) ?? []);
  const folded = (id: string) => o.prefs.folded.includes(id);
  const rail = `<button class="nav-rail-toggle" type="button" data-nav-rail aria-pressed="${o.prefs.rail}" aria-label="${esc(t(o.prefs.rail ? 'nav.showNames' : 'nav.showIcons'))}" data-tooltip="${esc(t(o.prefs.rail ? 'nav.names' : 'nav.iconsOnly'))}">${icon(o.prefs.rail ? 'panel-left-open' : 'panel-left-close', { size: 16 })}</button>`;
  // A person's own sections: none when there is nothing in it, nor on its way.
  const own = (id: 'pinned' | 'views' | 'recent', title: string, rows: string[]): string => {
    const html = rows.join('') || waitingRows(o.waiting?.[id]);
    return html && section(id, title, html, true, folded(id));
  };
  return [
    rail,
    own(
      'pinned',
      t('nav.pinned'),
      pinned.map((p) => row(p, o, 'pinned')),
    ),
    own(
      'views',
      t('nav.savedViews'),
      (o.views ?? []).map((v) => viewRow(v, o)),
    ),
    ...grouped(o).map((g, i) => {
      const rows = g.pages.map((p) => row(p, o, 'menu')).join('');
      // Kept the other way round, folded unless opened; with the page shown in it, it stays open.
      if (g.id === SERVER) {
        const here = g.pages.some((p) => p.id === o.active);
        return section(g.id, g.title, rows, !here, !here && !folded(g.id));
      }
      return section(g.id, g.title, rows, Boolean(g.title), folded(g.id), i > 0);
    }),
    // Last: it changes with every page opened, and nothing under it is moved.
    own(
      'recent',
      t('common.recent'),
      recent.map((p) => row(p, o, 'recent')),
    ),
  ].join('');
}
