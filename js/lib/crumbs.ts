// A long trail in the breadcrumbs (#653): when it doesn't fit, the places between the first two and the
// last two go behind a "…" that lists them; the last but one too where the first two have no room. A
// phone shows the way back and this page only (css).
import { t } from './i18n.ts';

const WIDE = '(min-width: 641px)'; // a phone has the way back and the page alone
const SHORT = 'li:not(.long)';
// Measured as it is drawn: a style set for it would be read too early (with less motion, a transition).
const cut = (trail: Element, places: string): boolean =>
  [...trail.querySelectorAll(`:scope > ${places} > :is(a, b)`)].some((el) => el.scrollWidth > el.clientWidth) ||
  trail.scrollWidth > trail.clientWidth;

// Whether all of a name is shown: its text measured, as a fraction of a pixel short already ends it in "…",
// and within the bar, which enlarged letters can be taller than.
function whole(el: HTMLElement): boolean {
  const text = document.createRange();
  text.selectNodeContents(el);
  const { top, bottom, width } = el.getBoundingClientRect();
  const bar = el.closest('.topbar')?.getBoundingClientRect();
  return (
    text.getBoundingClientRect().width <= width + 0.1 &&
    el.scrollHeight <= el.clientHeight + 1 &&
    (!bar || (top >= bar.top && bottom <= bar.bottom))
  );
}

// The page's name is the last of the trail, large (css). One with no room for that (on a phone, one that
// takes more than a line) is drawn smaller, on two lines; one that still isn't there whole is shown on the page
// as well, as is a heading the trail doesn't have (body.name-on-page). On a phone a place's or a machine's is
// always on the page (pageHead's `named`): it comes late, and would push the page down where it has no room.
// Measured once for a name and its heading, not as often as the page is drawn (it lays the page out).
let measured: { name: HTMLElement; heading: string | undefined; named: boolean } | null = null;
export function nameInBar(): void {
  const name = document.querySelector<HTMLElement>('#crumbs li:last-child b');
  const h1 = document.querySelector<HTMLElement>('#view .page-head > h1');
  const heading = h1?.textContent;
  const named = Boolean(h1?.parentElement?.matches('.named'));
  const list = document.body.classList;
  if (!name) return list.remove('name-on-page');
  if (measured?.name === name && measured.heading === heading && measured.named === named) return;
  name.className = '';
  // The places above give way before the name gets smaller.
  const nav = name.closest<HTMLElement>('#crumbs');
  const wide = matchMedia(WIDE).matches;
  if (nav && wide && !whole(name)) foldCrumbs(nav, true);
  const oneLine = name.clientHeight < 1.5 * parseFloat(getComputedStyle(name).lineHeight);
  if (!whole(name) || !oneLine) name.className = 'small';
  const fits = whole(name);
  // Letters so large that two lines are cut by the bar: one line, ended in "…".
  if (!fits && name.offsetHeight > (name.closest<HTMLElement>('.topbar')?.clientHeight ?? Infinity))
    name.className = 'small line';
  const there =
    name.textContent === heading
      ? fits
      : [...document.querySelectorAll('#crumbs li > a')].some((a) => a.textContent === heading);
  list.toggle('name-on-page', Boolean(heading) && (!there || (named && !wide)));
  measured = { name, heading, named };
}

// `all`: every place between the first two and the page, for a name that has no room beside one.
export function foldCrumbs(nav: HTMLElement, all = false): void {
  const trail = nav.querySelector('ol');
  if (!trail) return;
  measured = null;
  const focused = nav.contains(document.activeElement) ? (document.activeElement as HTMLElement) : null;
  nav.querySelector('b[class]')?.removeAttribute('class'); // as large as nameInBar has it first
  const old = trail.querySelector('.crumb-more');
  const open = old?.querySelector('#crumb-list')?.matches(':popover-open') ?? false;
  if (old) {
    old.before(...old.querySelectorAll('li'));
    old.remove();
  }
  // Of four, the third, once Home and the page have no room; two long names may be cut before that.
  const n = trail.children.length;
  const between =
    n > 3 && (all || cut(trail, n > 4 ? 'li' : SHORT)) ? [...trail.children].slice(2, Math.max(3, n - 2)) : [];
  if (between[0] && matchMedia(WIDE).matches) {
    const more = document.createElement('li');
    more.className = 'crumb-more';
    more.append(between[0].firstElementChild?.cloneNode(true) ?? '');
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = '…';
    const list = document.createElement('ol');
    list.id = 'crumb-list';
    list.popover = 'auto'; // Escape, or a click elsewhere, closes it
    button.setAttribute('popovertarget', list.id);
    list.addEventListener('beforetoggle', () => {
      const { left } = button.getBoundingClientRect();
      list.style.left = `${left}px`;
      list.style.maxWidth = `calc(100vw - ${left}px - var(--space-4))`;
    });
    list.addEventListener('click', (e) => (e.target as Element).closest('a') && list.hidePopover());
    between[0].before(more);
    list.append(...between);
    more.append(button, list);
    const next = more.nextElementSibling;
    if (next && next !== trail.lastElementChild && (all || cut(trail, SHORT))) list.append(next);
    button.ariaLabel = t('app.crumbs.more', { count: list.children.length });
    if (open) list.showPopover(); // as it was
  }
  // Moved, a link loses the focus: it goes back to it, or to what holds it now.
  if (focused && focused !== document.activeElement)
    (focused.isConnected && (!focused.closest('#crumb-list') || open) ? focused : nav.querySelector('button'))?.focus();
}
