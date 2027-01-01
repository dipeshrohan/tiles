// Split view for records (U3.08): the list alone has the whole width (#653); a record open from it is
// beside it on a wide screen and takes its place on a narrow one, the way back above; j and k move through the
// list (keyboard shortcuts, U4.03: not while typing, and not when turned off). Used by Warnings, Change reviews, Insights and Documents.

import { bringRow, listOrder } from './data-table.ts';
import { bound, esc, onNavigate, routeOf, scrollBehavior } from './dom.ts';
import { icon } from './icons.ts';
import { forShortcut } from './shortcuts.ts';
import { t } from './i18n.ts';
import { showHash } from './url-state.ts';

export interface SplitOptions {
  open: boolean; // a record is open (on a narrow screen it takes the list's place)
  back: string; // the list's address, for the way back
  label?: string; // what the list is ("warnings"), for the way back's words
  inBar?: boolean; // on a phone the top bar's arrow is the way back (the View's `back`)
}

export const backTo = (list: string): string => t('split.backTo', { list });

// The list, and the record once one is open. Each is given as built HTML (a card, usually).
export function split(listHtml: string, recordHtml: string, o: SplitOptions): string {
  const list = `<div class="split-list">${listHtml}</div>`;
  if (!o.open) return `<div class="split roomy">${list}</div>`;
  const back = `<a class="split-back${o.inBar ? ' in-bar' : ''}" href="${esc(o.back)}">${icon('arrow-left', { size: 14 })}${esc(backTo(o.label ?? t('split.list')))}</a>`;
  return `<div class="split roomy has-record">${back}${list}<div class="split-record">${recordHtml}</div></div>`;
}

// The record an address names after its page: #/reviews/12 → 12; null for the list alone.
export function recordFromHash(page: string, hash: string): number | null {
  const m = new RegExp(`^#/${page}/(\\d+)(?:[?/]|$)`, 'i').exec(hash);
  return m ? Number(m[1]) : null;
}

// Another site is opening: its records have numbers of their own, so the page goes back to its list.
export function closeRecord(page: string): void {
  if (routeOf(location.hash) === page && location.hash.split('/').length > 2) showHash(`#/${page}`);
}

// What of a row takes a click and the focus: the row, when it is a link or a button, or its first link.
export function rowTarget(row: Element | null | undefined): HTMLElement | null {
  if (!row) return null;
  // A table's row (U5.02) opens its record with the button in its first cell.
  return row.matches('a[href], button')
    ? (row as HTMLElement)
    : row.querySelector<HTMLElement>('a[href], button.row-open');
}

// Whether a row is shown (a narrow screen hides the list while a record is open).
export const shown = (el: Element): boolean =>
  typeof el.checkVisibility === 'function' ? el.checkVisibility() : (el as HTMLElement).offsetParent !== null;

// The row j (+1) or k (-1) moves to, from the one open (-1 when none): the first on j, the last on
// k; null past either end.
export function nextRow(count: number, current: number, step: 1 | -1): number | null {
  if (count === 0) return null;
  if (current < 0) return step === 1 ? 0 : count - 1;
  const next = current + step;
  return next >= 0 && next < count ? next : null;
}

// The row with this key takes the focus once the page has drawn it (by a click or the address it set),
// scrolled into view; `instead` does when the record has taken the list's place (a narrow screen).
export function focusRow(key: string, instead?: string): void {
  requestAnimationFrame(() => {
    bringRow(document, key); // a long list draws only the rows in view
    const row = document.querySelector<HTMLElement>(`[data-key="${CSS.escape(key)}"]`);
    if (!row || !shown(row)) return void (instead && document.querySelector<HTMLElement>(instead)?.focus());
    rowTarget(row)?.focus({ preventScroll: true });
    row.scrollIntoView({ block: 'nearest', behavior: scrollBehavior() });
  });
}

// The record a page has open, kept to know its row once it is closed.
let open: { page: string; key: string; waited: boolean; seen: boolean } | null = null;
// The row asked for by a click or a key, until its page comes: j pressed meanwhile goes on from it.
let asked: string | null = null;
onNavigate((hash) => {
  if (open && routeOf(hash) !== open.page) open = null;
});

// A record opened, by a row or by its address: its row is seen in the list's frame, however far down.
// Whether it could be: a narrow screen hides the list.
function reveal(key: string): boolean {
  document.querySelectorAll('.split-list').forEach((list) => bringRow(list, key));
  const row = document.querySelector(`.split-list [data-key="${CSS.escape(key)}"]`);
  const frame = row?.closest('.table-frame');
  if (!row || !frame || !shown(row)) return false;
  const [r, f] = [row.getBoundingClientRect(), frame.getBoundingClientRect()];
  const head = frame.querySelector('thead')?.getBoundingClientRect().height ?? 0;
  if (r.top < f.top + head || r.bottom > f.bottom) frame.scrollTop += r.top - f.top - (f.height - r.height) / 2;
  return true;
}

// Called as a page binds, with the key of the record open (null: none) and whether its list is there:
// a record closed for the list, by whatever way back, leaves the focus on its row, once the list has
// come (unless the reader has moved on meanwhile).
export function followRecord(page: string, key: string | number | null, listed: boolean): void {
  if (asked && (key === null || asked === `row-${key}` || open?.key !== `row-${key}`)) asked = null;
  if (key !== null) {
    const seen = open?.page === page && open.key === `row-${key}` && open.seen;
    open = { page, key: `row-${key}`, waited: false, seen };
    const see = (): void => {
      if (open && !open.seen) open.seen = reveal(open.key);
    };
    if (!listed) return;
    see();
    // Once: the list stays where the reader scrolls it. Widened, a narrow window shows the list.
    window.addEventListener('resize', see, { signal: bound() });
  } else if (open?.page === page) {
    if (!listed) return void (open.waited = true);
    if (!open.waited || document.activeElement?.matches('body, h1, .split *')) focusRow(open.key);
    open = null;
  }
}

// A list drawn as a table (U5.02): a click anywhere in a row opens its record, as its first cell's
// link or button does; on the list, so rows the table draws again keep it. Boxes, buttons and links
// in a row do their own.
export function rowClicks(root: ParentNode, list: string, rows: string): void {
  root.querySelectorAll(list).forEach((el) =>
    el.addEventListener(
      'click',
      (e) => {
        const t = e.target instanceof Element ? e.target : null;
        const row = t?.closest(rows);
        if (!row || t?.closest('a, button, input, label, .select-col')) return;
        rowTarget(row)?.click();
      },
      { signal: bound() },
    ),
  );
}

// j and k open the row after and before the one open (followRecord's), in the order of the table in
// `list`. A row is opened as a click on it would; it takes the focus once the page has drawn it, in view.
export function listKeys(root: ParentNode, list: string): void {
  root.querySelector(list)?.addEventListener(
    'click',
    (e) => {
      const target = e.target instanceof Element ? e.target.closest('a, button') : null;
      const row = target?.closest('[data-key]');
      if (row && rowTarget(row) === target) asked = row.getAttribute('data-key');
    },
    { signal: bound() },
  );
  document.addEventListener(
    'keydown',
    (e) => {
      if ((e.key !== 'j' && e.key !== 'k') || !forShortcut(e)) return;
      const box = root.querySelector(list);
      const keys = box && listOrder(box); // the list's own order: a long one draws only some rows
      if (!keys) return;
      const at = nextRow(keys.length, keys.indexOf(asked ?? open?.key ?? ''), e.key === 'j' ? 1 : -1);
      const key = at === null ? undefined : keys[at];
      if (!key) return;
      e.preventDefault();
      bringRow(box, key);
      rowTarget(box.querySelector(`[data-key="${CSS.escape(key)}"]`))?.click();
      focusRow(key);
    },
    { signal: bound() },
  );
}
