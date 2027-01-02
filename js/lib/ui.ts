// Shared page components (U1.04), as HTML strings like the views. Text is escaped here; `*Html`
// options and `action` take markup the caller has built (with esc() on anything interpolated).
import { esc, escTag } from './dom.ts';
import { unreachableAddress } from './api.ts';
import { errorDetails } from './errors.ts';
import { VERSION } from './version.ts';
import { icon, type IconName } from './icons.ts';
import { illustration, type IllustrationName } from './illustrations.ts';
import { GLOSSARY, type GlossaryKey } from './glossary-data.ts';
import { termTip } from './glossary.ts';
import { t } from './i18n.ts';
import { dateTime, time } from './format.ts';

// setBusy lives in dom.ts (onSubmit and onAction use it); it is offered here with the components.
export { setBusy } from './dom.ts';

export interface EmptyOptions {
  title: string;
  body?: string;
  bodyHtml?: string;
  illustration?: IllustrationName;
  action?: string; // a button or link, e.g. `<a class="btn primary" href="#/settings">…</a>`
  compact?: boolean; // inside a card or a list: a smaller picture
  alert?: boolean; // something failed: read out at once
  level?: 2 | 3 | 4; // its heading's level, under the page's (2)
}

// What a place shows when it has nothing (U2.05): why, and what to do next.
export function emptyState(o: EmptyOptions): string {
  const body = o.bodyHtml ?? (o.body ? esc(o.body) : '');
  return `<div class="empty empty-state${o.compact ? ' compact' : ''}"${o.alert ? ' role="alert"' : ''}>${
    o.illustration ? illustration(o.illustration, o.compact ? 112 : 160) : ''
  }<h${o.level ?? 2} class="empty-title">${esc(o.title)}</h${o.level ?? 2}>${body ? `<p>${body}</p>` : ''}${o.action ? `<div class="empty-action">${o.action}</div>` : ''}</div>`;
}

// A page that needs the Tiles API, in local mode: why, and the way to Settings.
export function needsApi(bodyHtml: string, level?: 2 | 3 | 4): string {
  return emptyState({
    level,
    illustration: 'connect',
    title: t('ui.connectTitle'),
    bodyHtml,
    action: `<a class="btn primary" href="#/settings">${icon('plug')} ${esc(t('ui.openSettings'))}</a>`,
  });
}

// While something loads (U2.04): grey shapes like what is coming, so nothing jumps when it arrives.
// They show after 300 ms (a quick answer doesn't flash them) and shimmer (not with reduced motion);
// the region is aria-busy, and its words are read where they are (a live region made in the same
// render as its text isn't announced).
const WIDTHS = [92, 76, 84, 64, 88, 70];
const bar = (w: number): string => `<span class="skeleton" style="--w:${w}%"></span>`;
// The wait is counted from when loading began, not from each render: a page that re-renders while it
// loads (one phase to the next, a keystroke) doesn't hide its shapes for another 300 ms each time.
let loadingSince = 0;
let lastLoading = -Infinity;
const wait = (): number => {
  const now = typeof performance === 'undefined' ? Date.now() : performance.now();
  if (now - lastLoading > 1000) loadingSince = now; // a new wait after a pause in loading
  lastLoading = now;
  return Math.max(0, Math.round(300 - (now - loadingSince)));
};
// The words are beside the busy shapes (some screen readers hold back what is inside a busy region).
const loading = (label: string, kind: string, shapes: string): string =>
  `<div class="loading loading-${kind}"><span class="sr-only">${esc(label)}</span><div class="loading-shapes" aria-hidden="true" aria-busy="true" style="--wait:${wait()}ms">${shapes}</div></div>`;

export const skeleton = {
  // Lines of text.
  text(lines = 3, label = t('ui.loading')): string {
    return loading(
      label,
      'text',
      Array.from({ length: lines }, (_, i) => bar(WIDTHS[i % WIDTHS.length] ?? 80)).join(''),
    );
  },
  // A table: a header and rows of cells.
  table(rows = 5, cols = 4, label = t('ui.loading')): string {
    const row = (r: number) =>
      `<div class="skeleton-row${r < 0 ? ' head' : ''}">${Array.from({ length: cols }, (_, c) => bar(r < 0 ? 50 : (WIDTHS[(c + r) % WIDTHS.length] ?? 80))).join('')}</div>`;
    return loading(label, 'table', [row(-1), ...Array.from({ length: rows }, (_, r) => row(r))].join(''));
  },
  // A card's worth: a title and a few lines, and a chart under them when it has one.
  card(label = t('ui.loading'), o: { chart?: number } = {}): string {
    return loading(
      label,
      'card',
      `<span class="skeleton skeleton-title"></span>${[88, 72, 80].map(bar).join('')}${
        o.chart ? `<span class="skeleton skeleton-chart" style="--h:${o.chart}px"></span>` : ''
      }`,
    );
  },
  // Cards in a grid (key figures), each as tall as the card that replaces it (the stylesheet's
  // .loading-cards).
  cards(count: number, grid: string, card: string, label = t('ui.loading')): string {
    return `<div class="loading loading-cards"><span class="sr-only">${esc(label)}</span><div class="${grid}" aria-hidden="true" aria-busy="true">${`<div class="${card}"></div>`.repeat(count)}</div></div>`;
  },
  // A chart: a box the chart's height.
  chart(label = t('ui.loadingChart'), height = 240): string {
    return loading(label, 'chart', `<span class="skeleton skeleton-chart" style="--h:${height}px"></span>`);
  },
  // Rows of a list (requests, warnings, documents): a title line and a detail line each.
  list(items = 4, label = t('ui.loading')): string {
    return loading(
      label,
      'list',
      Array.from(
        { length: items },
        (_, i) => `<div class="skeleton-item">${bar(WIDTHS[i % WIDTHS.length] ?? 80)}${bar(48)}</div>`,
      ).join(''),
    );
  },
};

// Lines of text loading: skeleton.text with the label first.
export function loadingState(label = t('ui.loading'), rows = 3): string {
  return skeleton.text(rows, label);
}

// ---- Components (U1.04), after shadcn/ui's: each returns HTML with every text escaped. Options
// named `*Html` (and `action`) take markup the caller built; everything else is text.

export type Attrs = Record<string, string | number | boolean | null | undefined>;
// Attributes beside the ones a component sets itself: its class and type come from its options.
export type ExtraAttrs = Attrs & { class?: never; type?: never };

// ` name="value"` for each attribute, escaped; true is a bare attribute, false or null leaves it out.
export function attrs(a: Attrs = {}): string {
  return Object.entries(a)
    .map(([k, v]) =>
      v === true ? ` ${k}` : v === false || v === null || v === undefined ? '' : ` ${k}="${esc(String(v))}"`,
    )
    .join('');
}

const classes = (...c: (string | false | null | undefined)[]): string => c.filter(Boolean).join(' ');

export interface ButtonOptions {
  busy?: boolean; // its work is under way: a spinner over the label, the same width, disabled
  variant?: 'primary' | 'secondary' | 'ghost' | 'danger' | 'destructive';
  size?: 'sm' | 'lg';
  icon?: IconName; // before the label
  type?: 'button' | 'submit';
  disabled?: boolean;
  class?: string;
  attrs?: ExtraAttrs;
}

const buttonClass = (o: ButtonOptions, extra?: string): string => classes('btn', o.size, o.variant, extra, o.class);

export function button(label: string, o: ButtonOptions = {}): string {
  const content = `${o.icon ? `${icon(o.icon)} ` : ''}${esc(label)}`;
  return `<button${attrs({ class: buttonClass(o, o.busy ? 'busy' : undefined), type: o.type ?? 'button', disabled: o.disabled || o.busy, 'aria-busy': o.busy ? 'true' : undefined, ...o.attrs })}>${
    o.busy ? `<span class="btn-label">${content}</span><span class="btn-spinner" aria-hidden="true"></span>` : content
  }</button>`;
}

// A button with only an icon: named for screen readers, and in a tooltip for the eye.
export function iconButton(name: IconName, label: string, o: Omit<ButtonOptions, 'icon'> = {}): string {
  return `<button${attrs({ class: buttonClass(o, 'icon'), type: o.type ?? 'button', 'aria-label': label, 'data-tooltip': label, disabled: o.disabled, ...o.attrs })}>${icon(name)}</button>`;
}

// A glossary term (U4.05) where it first appears on a page: its words, dotted, with the definition
// from docs/ui/glossary.md in a tooltip on hover, focus or a tap. `text` is the words shown when
// they aren't the term itself ("d" for Cohen's d); then the tooltip names the term first. Until the
// definitions are loaded (js/lib/glossary.ts) the tooltip asks for them (js/lib/tooltip.ts).
// A term in brackets, kept with them: a line may not end in "(".
export const bracketed = (termHtml: string): string => `<span class="term-aside">(${termHtml})</span>`;

export function term(key: GlossaryKey, text?: string): string {
  const shown = text ?? GLOSSARY[key].term;
  return `<button${attrs({ class: 'term', type: 'button', 'data-tooltip': termTip(key, shown), 'data-term': key })}>${esc(shown)}</button>`;
}

// A link that looks like a button (it goes somewhere; a button does something).
export function linkButton(label: string, href: string, o: Omit<ButtonOptions, 'type' | 'disabled'> = {}): string {
  return `<a${attrs({ class: buttonClass(o), href, ...o.attrs })}>${o.icon ? `${icon(o.icon)} ` : ''}${esc(label)}</a>`;
}

// The badge colours css/styles.css has ('' is the plain one).
export type Tone = 'good' | 'bad' | 'warn' | 'accent' | 'info' | '';

export function badge(text: string, tone: Tone = '', o: { title?: string; attrs?: ExtraAttrs } = {}): string {
  return `<span${attrs({ class: classes('badge', tone), title: o.title, ...o.attrs })}>${esc(text)}</span>`;
}

// On a page that draws the browser's built-in demo plant while a Tiles API is connected (review
// H-01): says so near the top, so its machines aren't read as the site's.
export function demoNotice(text: string): string {
  return `<div class="card mb-4 row gap-2 wrap" role="note" data-demo-notice>${badge(t('ui.demoBadge'), 'warn')}<span>${esc(text)}</span></div>`;
}

// A toggle in a row of filters: aria-pressed says whether it's on.
export function chip(label: string, o: { pressed?: boolean; attrs?: ExtraAttrs } = {}): string {
  return `<button${attrs({ class: 'chip', type: 'button', 'aria-pressed': o.pressed === undefined ? undefined : String(o.pressed), ...o.attrs })}>${esc(label)}</button>`;
}

export function card(bodyHtml: string, o: { class?: string; attrs?: ExtraAttrs } = {}): string {
  return `<div${attrs({ class: classes('card', o.class), ...o.attrs })}>${bodyHtml}</div>`;
}

// Breadcrumbs (U1.06): links to each place above this one, the last (this one) marked current.
export function breadcrumbs(trail: readonly { label: string; href?: string }[]): string {
  const sep = `<span class="crumb-sep" aria-hidden="true">${icon('chevron-right', { size: 14 })}</span>`;
  return `<ol>${trail
    .map((c, i) => {
      const last = i === trail.length - 1;
      const item = last
        ? `<b aria-current="page">${esc(c.label)}</b>`
        : c.href
          ? `<a${attrs({ href: c.href })}>${esc(c.label)}</a>`
          : `<span>${esc(c.label)}</span>`;
      // Only a long name gives way to the others (css: .crumbs .long).
      return `<li${c.label.length > 20 ? ' class="long"' : ''}>${i ? sep : ''}${item}</li>`;
    })
    .join('')}</ol>`;
}

// What a page's data is when it is made up: a badge, one short line and the way to real data. The rest of
// what its reader must know is one press away: the badge opens it.
export function headNote(o: {
  badge: string;
  short: string;
  text: string;
  link: string;
  href: string;
  attrs?: ExtraAttrs;
}): string {
  return `<div${attrs({ class: 'head-note', ...o.attrs })}><details class="head-more"><summary><span class="badge">${esc(o.badge)}</span>${icon('chevron-down', { size: 14 })}</summary></details><span class="head-short">${esc(o.short)}</span><a class="no-print" href="${esc(o.href)}">${esc(o.link)}</a><p class="head-text">${esc(o.text)}</p></div>`;
}

// The top of a page: one quiet line with what the page is for (one press away), what its data is, and its
// actions. Its name is in the top bar; the heading is there for screen readers and on paper, and is shown
// when the top bar has no room for it whole (js/lib/crumbs.ts).
export function pageHead(o: {
  title: string;
  kind?: string; // what the page shows, where its name doesn't say: "Line" for Casting, or the site
  lead?: string;
  leadHtml?: string; // a lead with built markup: glossary terms (term())
  noteHtml?: string; // what its data is (headNote())
  actionsHtml?: string;
  actionBeside?: boolean; // a short action, beside the line on a phone too until its words are opened
  coming?: boolean; // a record's name is on its way: its line is held where the page shows it
  level?: 1 | 4; // 1 on a page; 4 for an example inside one
}): string {
  const h = `h${o.level ?? 1}`;
  // A page's heading takes the focus when the page opens (U3.02): focusable by script, not by Tab.
  const focusable = h === 'h1' ? ' tabindex="-1"' : '';
  const lead = o.leadHtml ?? esc(o.lead ?? '');
  const bare = !(o.kind || lead || o.noteHtml || o.actionsHtml); // its name alone: no line under the top bar
  const line = `${o.kind ? `<span class="head-kind">${esc(o.kind)}</span>` : ''}${
    lead
      ? `<details class="head-about"><summary>${icon('info', { size: 16 })}${esc(t('ui.aboutPage'))}</summary></details><p class="head-lead">${lead}</p>`
      : ''
  }${o.noteHtml ?? ''}`;
  return `<div class="page-head${bare ? ' bare' : ''}${o.coming ? ' coming' : ''}${o.actionBeside ? ' action-beside' : ''}"><${h} class="page-title"${focusable}>${esc(o.title)}</${h}>${bare ? '' : `<div class="head-line">${line}</div>`}${o.actionsHtml ? `<div class="head-actions">${o.actionsHtml}</div>` : ''}</div>`;
}

export interface InputOptions {
  name: string;
  type?: 'text' | 'search' | 'number' | 'email' | 'url' | 'file' | 'date' | 'datetime-local';
  value?: string;
  placeholder?: string;
  class?: string;
  attrs?: ExtraAttrs & { name?: never; value?: never };
}

export function input(o: InputOptions): string {
  return `<input${attrs({ type: o.type ?? 'text', name: o.name, value: o.value, placeholder: o.placeholder, class: o.class, ...o.attrs })}>`;
}

// <option>s from [value, label] pairs, the current value selected; a third item is the label's
// language, when it isn't the page's (a language named in itself: Deutsch).
export function options(
  list: readonly (readonly [string, string] | readonly [string, string, string])[],
  current: string,
): string {
  return list
    .map(([v, l, lang]) => `<option${attrs({ value: v, selected: v === current, lang })}>${esc(l)}</option>`)
    .join('');
}

export function select(
  name: string | null,
  list: readonly (readonly [string, string] | readonly [string, string, string])[],
  current: string,
  o: { attrs?: ExtraAttrs & { name?: never }; class?: string } = {},
): string {
  return `<select${attrs({ name, class: o.class, ...o.attrs })}>${options(list, current)}</select>`;
}

// A labelled control: the label wraps it, so it is named; a hint goes below it, and the control (the
// first input, select or textarea in it) is described by it, beside whatever describes it already.
let hints = 0;
// Hint ids count from the start of each page drawn (app.ts), so the same page drawn again gives its
// hints the same ids: the patch keeps them (U3.03).
export function resetIds(): void {
  hints = 0;
}
export function describedBy(controlHtml: string, id: string): string {
  return controlHtml.replace(/<(input|select|textarea)\b[^>]*>/, (tag) => {
    // \x22 is a double quote (written so, the catalogue's check reads quotes as strings).
    const has = /\saria-describedby=\x22([^\x22]*)\x22/.exec(tag);
    return has
      ? tag.replace(has[0], ` aria-describedby="${has[1] ? `${has[1]} ` : ''}${id}"`)
      : tag.replace(/^<(\w+)/, `<$1 aria-describedby="${id}"`);
  });
}

export function field(
  label: string,
  controlHtml: string,
  o: { class?: string; title?: string; hint?: string; inline?: boolean } = {},
): string {
  const hint = o.hint ? `ui-hint-${++hints}` : null;
  const control = hint ? describedBy(controlHtml, hint) : controlHtml;
  return `<label${attrs({ class: classes(o.inline ? 'row gap-1_5' : 'field', o.class), title: o.title })}>${esc(label)}${o.inline ? ' ' : ''}${control}${
    hint ? `<span class="small soft" id="${hint}">${esc(o.hint ?? '')}</span>` : ''
  }</label>`;
}

// The cells of a phone's block (#653): the record's name is its heading, each other value under its
// column's name, left out when it has nothing to say; short values two to a line, one without a
// neighbour, or a date with its time and zone, beside its column's name. `dashes`: a dash is an answer too.
// `even`: each value under its column's name, none beside it.
export function blockCells(
  cells: readonly { label?: string; html: string; name?: boolean; none?: boolean }[],
  dashes = false,
  even = false,
): Attrs[] {
  let pair: Attrs | null = null; // the short value waiting for another
  const lone = (): void => {
    if (pair && !even) pair['data-line'] = true;
    pair = null;
  };
  const out = cells.map(({ label, html, name, none: said }): Attrs => {
    // A word on its way takes the room of one.
    const text = html
      .replace(/<span class="skeleton">/g, 'skeleton')
      .replace(/<select[^]*?<\/select>|<[^>]*>|&\w+;/g, '')
      .trim();
    const none =
      said || (!name && (dashes ? !text : /^[–—]?$/.test(text)) && !/<(?:input|button|select|svg)/.test(html));
    const date = /^[^,]{6,16}, \d\d:\d\d\s\S+$/.test(text);
    const long = !label || (date ? !even : Math.max(text.length, label.length) > 20);
    const cell: Attrs = {
      'data-label': label,
      'data-name': name,
      'data-none': none,
      'data-long': !name && long && !date,
      'data-line': !name && date && !even,
    };
    if (none) return cell;
    if (name) return cell; // drawn first, wherever its column is
    if (long) lone();
    else if (pair) pair = null;
    else pair = cell;
    return cell;
  });
  lone();
  return out;
}

type Head = { label: string; html?: string; first?: boolean; srOnly?: boolean; numeric?: boolean };

// A table in a scrolling frame, its headers named for screen readers (an empty one is `sr-only`).
// A heading's `html` (built markup, such as a term) stands for its label in the head; with `first`, also over
// its value in a phone's first block, as the head isn't shown there.
// `stacks`: on a phone, a block per row, headed by its first cell, or the one at `name`, without the cells
// that hold only a dash, unless `dashes`; `even` as in blockCells.
export function table(o: {
  headers: (string | Head)[];
  rowsHtml: string;
  class?: string;
  stacks?: boolean | { name?: number; dashes?: boolean; even?: boolean };
}): string {
  const heads: Head[] = o.headers.map((h) => (typeof h === 'string' ? { label: h } : h));
  const stacks = typeof o.stacks === 'object' ? o.stacks : {};
  let first = true; // the first block, whose labels have their terms
  const rows = o.stacks
    ? o.rowsHtml.replace(/<tr\b[^]*?<\/tr>/g, (row) => {
        const cells = [...row.matchAll(/<(t[dh])\b([^>]*)>([^]*?)<\/\1>/g)];
        const labels: string[] = [];
        let column = 0;
        const block = blockCells(
          cells.map(([, , own = '', html = ''], i) => {
            const head = heads[column];
            const across = Number(/colspan="(\d+)"/.exec(own)?.[1] ?? 1);
            column += across;
            labels.push(first && head?.first ? `<span class="phone-only block-label">${head.html ?? ''}</span>` : '');
            return {
              label: head?.srOnly || across > 1 ? undefined : head?.label,
              html,
              name: i === (stacks.name ?? 0),
              none: own.includes('data-said'), // another cell says it
            };
          }),
          stacks.dashes,
          stacks.even,
        );
        first = false;
        let at = 0;
        return row.replace(/(<t[dh]\b[^>]*)>/g, (_tag, start: string) => {
          const label = labels[at] ?? '';
          return `${start}${attrs({ ...block[at++], 'data-labelled': Boolean(label) })}>${label}`;
        });
      })
    : o.rowsHtml;
  const th = heads
    .map(
      (h) =>
        `<th scope="col"${h.numeric ? ' class="num"' : ''}>${h.srOnly ? `<span class="sr-only">${esc(h.label)}</span>` : (h.html ?? esc(h.label))}</th>`,
    )
    .join('');
  return `<div class="table-wrap"><table${attrs({ class: classes(o.stacks && 'stacks', o.class) || undefined })}><thead><tr>${th}</tr></thead><tbody>${rows}</tbody></table></div>`;
}

// A file's table. With more columns than paper holds side by side it prints as a block per row, each
// value under its column's name (U6.05), which the stylesheet hides on screen.
export function fileTable(names: readonly string[], rows: readonly (readonly string[])[], cls = ''): string {
  const many = names.length > 6;
  const name = (i: number): string => (many ? `<b class="on-paper">${escTag(names[i])}</b>` : '');
  return `<div class="table-wrap"><table class="file first-stays ${cls}${many ? ' many' : ''}"><thead><tr>${names.map((n) => `<th>${escTag(n)}</th>`).join('')}</tr></thead><tbody>${rows
    .map((r) => `<tr>${names.map((_, i) => `<td>${name(i)}${esc(r[i] ?? '')}</td>`).join('')}</tr>`)
    .join('')}</tbody></table></div>`;
}

// Name and value pairs, each name a row header.
export function kv(rows: readonly (readonly [string, string])[], o: { valueClass?: string } = {}): string {
  return `<div class="table-wrap"><table class="small facts"><tbody>${rows
    .map(([k, v]) => `<tr><th scope="row">${esc(k)}</th><td${attrs({ class: o.valueClass })}>${esc(v)}</td></tr>`)
    .join('')}</tbody></table></div>`;
}

// A segmented control: filters of one list, the current one pressed. Toggle buttons, not ARIA tabs:
// there is no panel to switch, and Tab steps through them like any buttons.
export function tabs(o: {
  label: string;
  items: readonly (readonly [string, string])[];
  current: string;
  data: string;
}): string {
  return `<div class="tabs" role="group" aria-label="${esc(o.label)}">${o.items
    .map(
      ([v, l]) =>
        `<button${attrs({ class: classes('tab', v === o.current && 'active'), type: 'button', 'aria-pressed': String(v === o.current), [`data-${o.data}`]: v })}>${esc(l)}</button>`,
    )
    .join('')}</div>`;
}

// A page that needs the site from the Tiles API, which didn't come: what happened, why and what to do
// (U2.09). A connection that failed says to check the API and its address; an API that answered with
// a reason (no sites, no access, signed out) says that reason. Try again reconnects and Sign in signs
// in (both handled in app.ts).
const UNREACHABLE = /can.t reach|failed to fetch|networkerror|not reachable|timed out|load failed/i;
// The client's "can't reach" (api.ts knows its own, in any language) and the address it names; or,
// from elsewhere, the English.
function unreachableAt(reason: string): [string, string | undefined] | null {
  const address = unreachableAddress(reason);
  if (address !== null) return [reason, address];
  const english = /^Can.t reach the Tiles API(?: at (\S+?))?[.:]?(?:\s|$)/i.exec(reason);
  return english ? [english[0], english[1]] : null;
}

export function apiUnreachable(reason: string | null, o: { signIn?: boolean; size?: 'sm' | 'lg' } = {}): string {
  // "Can't reach the Tiles API at http://localhost:8000: Failed to fetch" says where, in words; the
  // browser's own wording stays in Copy details.
  const at = unreachableAt(reason ?? '');
  const why = at ? (at[1] ? t('ui.nothingAnsweredAt', { address: at[1] }) : '') : (reason ?? '').trim();
  const unreachable = !reason || Boolean(at) || UNREACHABLE.test(reason);
  const sentence = why && !/[.!?)]$/.test(why) ? `${why}.` : why;
  const size = o.size ?? 'sm';
  return card(
    errorState({
      title: unreachable ? t('ui.cantReach') : t('ui.siteNotLoaded'),
      body: [sentence, unreachable ? t('ui.checkApi') : ''].filter(Boolean).join(' '),
      retry: 'reconnect',
      compact: true,
      size,
      actionsHtml: `${o.signIn ? button(t('ui.signIn'), { variant: 'primary', size, attrs: { 'data-app-sign-in': true } }) : ''} ${linkButton(t('ui.openSettings'), '#/settings', { size })}`,
      details: errorDetails({
        what: reason ?? t('ui.cantReach'),
        page: typeof location === 'undefined' ? '' : location.hash || '#/',
        at: failedAt(reason),
        version: VERSION,
      }),
    }),
  );
}

// A time of day as pages show it ("09:05"), for "as of" and "updated" lines.
export const clockTime = (at: number | Date): string => time(at);
// The same for what was last known, which may be from another day: then with its date.
export const knownAt = (at: number): string => (Date.now() - at < 12 * 3_600_000 ? time(at) : dateTime(at));

// When a failure was first shown: a page drawn again for the same failure (every render) keeps the
// time it happened, so the copied details point support at the right moment.
let lastFailure: { reason: string | null; at: Date } | null = null;
function failedAt(reason: string | null): Date {
  if (lastFailure?.reason !== reason) lastFailure = { reason, at: new Date() };
  return lastFailure.at;
}

// "The report could not be loaded": `one` for one thing (the report, not the signals), as German has
// another verb for it.
export const couldNotLoad = (what: string, one = false): string =>
  t(one ? 'ui.oneCouldNotBeLoaded' : 'ui.couldNotBeLoaded', { what });

// A part of a page whose data didn't come: why, and Try again (which loads the site afresh).
export function loadFailed(what: string, level: 2 | 3 | 4 = 3, one = false, why?: string): string {
  return errorState({
    title: couldNotLoad(what, one),
    body: why ?? t(one ? 'ui.oneLoadFailedBody' : 'ui.loadFailedBody'),
    retry: 'reconnect',
    compact: true,
    level,
  });
}

// Something failed to load: why, and a button to try again (`retry` is its data attribute).
export function errorState(o: {
  title: string;
  body?: string;
  retry?: string;
  compact?: boolean;
  alert?: boolean; // false for one shown as an example, not a failure
  level?: 2 | 3 | 4;
  actionsHtml?: string; // more ways out, after Try again (built by the caller)
  size?: 'sm' | 'lg'; // its buttons ('lg' on the shopfloor tablet)
  details?: string; // what "Copy details" copies for support (errorDetails); app.ts copies it
}): string {
  const size = o.size ?? 'sm';
  const retry = o.retry
    ? button(t('ui.tryAgain'), { size, icon: 'refresh-cw', attrs: { [`data-${o.retry}`]: true } })
    : '';
  const copy = o.details
    ? button(t('ui.copyDetails'), { size, variant: 'ghost', icon: 'copy', attrs: { 'data-copy-details': o.details } })
    : '';
  return emptyState({
    illustration: 'error',
    compact: o.compact,
    alert: o.alert ?? true,
    level: o.level,
    title: o.title,
    body: o.body,
    action: retry || o.actionsHtml || copy ? [retry, o.actionsHtml, copy].filter(Boolean).join(' ') : undefined,
  });
}
