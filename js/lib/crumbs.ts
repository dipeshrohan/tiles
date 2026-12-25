// A long trail in the breadcrumbs (#653): when it doesn't fit, the places between the first two and the
// last two go behind a "…" that lists them; the last but one too where the first two have no room. A phone shows the way back and this page only (css).
import { t } from './i18n.ts';

const ENDS = 2; // places kept at each end

// Measured as it is drawn: a style set for it would be read too early (with less motion, a transition).
const cut = (trail: Element, places: string): boolean =>
  [...trail.querySelectorAll(`:scope > ${places} > :is(a, b)`)].some((el) => el.scrollWidth > el.clientWidth) ||
  trail.scrollWidth > trail.clientWidth;

export function foldCrumbs(nav: HTMLElement): void {
  const trail = nav.querySelector('ol');
  if (!trail) return;
  const focused = nav.contains(document.activeElement) ? (document.activeElement as HTMLElement) : null;
  const old = trail.querySelector('.crumb-more');
  if (old) {
    old.before(...old.querySelectorAll('li'));
    old.remove();
  }
  const between = [...trail.children].slice(ENDS, -ENDS);
  if (between[0] && cut(trail, 'li') && matchMedia('(min-width: 641px)').matches) {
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
    list.addEventListener('beforetoggle', () => (list.style.left = `${button.getBoundingClientRect().left}px`));
    between[0].before(more);
    list.append(...between);
    more.append(button, list);
    if (more.nextSibling && cut(trail, 'li:not(.long)')) list.append(more.nextSibling);
    button.ariaLabel = t('app.crumbs.more', { count: list.children.length });
  }
  // Moved, a link loses the focus: it goes back to it, or to what holds it now.
  if (focused && focused !== document.activeElement)
    (focused.isConnected && !focused.closest('#crumb-list') ? focused : nav.querySelector('button'))?.focus();
}
