import type { MaintenanceChoices, MaintenanceJob, MaintenanceQuery } from './api.ts';
import { bindTable, dataTable, type Column, type TableOptions } from './data-table.ts';
import { esc, escTag, fmt, onAll, onNavigate, onRetry, onSubmit, routeOf } from './dom.ts';
import { dateTime, upTo, zonedTime } from './format.ts';
import { t } from './i18n.ts';
import { HISTORY_FILTERS, type HistoryFilter, type HistoryUi } from './maintenance-query.ts';
import type { PageFile } from './pages.ts';
import { placeLink } from './plant.ts';
import { partFailed } from './sample.ts';
import { apiUnreachable, button, card, emptyState, field, input, linkButton, loadFailed, select } from './ui.ts';
import type { Context } from '../views/types.ts';

// Maintenance history's content (T13.06): the filters, and the past jobs a page at a time, the latest
// reported first. Under the head js/views/maintenance.ts draws, and in a file of its own
// (js/page-maintenance.js), loaded when the page is opened (js/lib/pages.ts).

const PAGE = 50;
const FIRST = 10; // of them on a phone, until all are asked for

interface Listing {
  key: string; // the site and the filters it answers
  site: string;
  total: number;
  jobs: MaintenanceJob[];
  page: number;
}
let listing: Listing | null = null;
let choices: { site: string; of: MaintenanceChoices } | null = null;
let failed: string | null = null; // the key whose load failed
let loading: string | null = null;
let asked = 0; // only the latest request's answer is shown

// On a phone, every job of a page: noted on the history entry, so Back and a reload show them again and a
// new visit starts with the first ones.
const whole = (): boolean => (history.state as { allJobs?: boolean } | null)?.allJobs === true;
function showWhole(allJobs: boolean): void {
  try {
    history.replaceState({ ...(history.state as object | null), allJobs }, '');
  } catch {
    // too many changes too fast: as it was
  }
}

const uiState = (ctx: Context): HistoryUi => ctx.ui<HistoryUi>('maintenance', { page: 1 });
const siteId = (ctx: Context): string => ctx.ontology.site?.id ?? '';
const keyOf = (ctx: Context): string => {
  const ui = uiState(ctx);
  return JSON.stringify([siteId(ctx), ui.page, ...HISTORY_FILTERS.map((f) => ui[f] ?? '')]);
};

// The moment a day starts on the site's clock, `days` later; nothing for what isn't a day.
export function dayStart(day: string | undefined, days = 0): string | undefined {
  const m = /^(\d{4})-(\d\d)-(\d\d)$/.exec(day ?? '');
  const at = m ? zonedTime(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + days) : NaN;
  return Number.isFinite(at) ? new Date(at).toISOString() : undefined;
}

// The filters as the API takes them: `to` is a day that counts whole.
export function queryFor(ui: HistoryUi): MaintenanceQuery {
  const { q, asset, type, component, code } = ui;
  return {
    q,
    asset,
    type,
    component,
    code,
    from: dayStart(ui.from),
    to: dayStart(ui.to, 1),
    limit: PAGE,
    offset: (ui.page - 1) * PAGE,
  };
}

async function load(ctx: Context, key: string): Promise<void> {
  const site = siteId(ctx);
  const api = ctx.api;
  if (!api) return;
  const mine = ++asked;
  loading = key;
  failed = null;
  const ui = uiState(ctx);
  const asking = ui.page;
  try {
    const [page, of] = await Promise.all([
      api.maintenance.list(site, queryFor(ui)),
      choices?.site === site ? choices.of : api.maintenance.choices(site),
    ]);
    if (mine !== asked) return;
    choices = { site, of };
    // Back, to the list still shown, asks for nothing: this answer is no longer the address's.
    if (key !== keyOf(ctx)) {
      loading = null;
      return;
    }
    // A link to a page past the last one opens the last.
    if (!page.jobs.length && page.total) ui.page = Math.ceil(page.total / PAGE);
    else listing = { key, site, ...page, page: asking };
  } catch {
    if (mine !== asked) return;
    failed = key; // the client showed why
  }
  loading = null;
  if (routeOf(location.hash) === 'maintenance') ctx.rerender();
}

// Others import meanwhile: each visit asks afresh.
const forget = (): void => {
  asked++;
  listing = choices = failed = loading = null;
};

const OPTIONS: readonly (readonly [HistoryFilter, () => string, (c: MaintenanceChoices) => [string, string][]])[] = [
  [
    'asset',
    () => t('maintenance.field.asset'),
    (c) =>
      c.assets.map((a) => [
        a.asset,
        a.machine_label && a.machine_label !== a.asset ? `${a.machine_label} (${a.asset})` : a.asset,
      ]),
  ],
  ['type', () => t('maintenance.field.type'), (c) => c.types.map((v) => [v, v])],
  ['component', () => t('maintenance.field.component'), (c) => c.components.map((v) => [v, v])],
  ['code', () => t('maintenance.field.code'), (c) => c.codes.map((v) => [v, v])],
];

// In columns of a set width: the fields stay where they are when their choices arrive.
export function filtersForm(ui: HistoryUi, of: MaintenanceChoices | null): string {
  const selects = OPTIONS.map(([f, label, list]) => {
    const now = ui[f] ?? '';
    const found = of ? list(of) : [];
    // What a link names stays chosen, though no job has it.
    const all: [string, string][] = [['', t('maintenance.all')], ...found];
    if (!all.some(([v]) => v === now)) all.push([now, now]);
    return field(label(), select(f, all, now));
  });
  const day = (f: 'from' | 'to', label: string): string => field(label, input({ name: f, type: 'date', value: ui[f] }));
  return `<form id="maintenance-filters" class="roi-form items-end" role="search">
    ${field(t('maintenance.search'), input({ name: 'q', type: 'search', value: ui.q, placeholder: t('maintenance.searchHint'), attrs: { maxlength: '200' } }))}
    ${selects.join('')}${day('from', t('maintenance.from'))}${day('to', t('maintenance.to'))}
    <div class="row nowrap gap-1">${button(t('maintenance.show'), { type: 'submit' })}
    ${button(t('filterBar.clearAll'), { variant: 'ghost', attrs: { 'data-maintenance-clear': true } })}</div>
  </form>`;
}

const under = (text: string): string => `<div class="small soft">${text}</div>`;
// Beneath the time reported, which names the zone.
const later = (iso: string): string => dateTime(iso, { zone: false });

const COLUMNS = (): Column<MaintenanceJob>[] => [
  {
    key: 'order',
    width: 125,
    label: t('maintenance.field.order'),
    cell: (j) => `<b class="mono">${escTag(j.work_order)}</b>${under(esc(j.type))}`,
  },
  {
    key: 'asset',
    label: t('maintenance.field.asset'),
    cell: (j) =>
      j.machine
        ? `<a href="${esc(placeLink(j.machine))}">${esc(j.machine_label ?? j.asset)}</a>${j.machine_label === j.asset ? '' : under(escTag(j.asset))}`
        : `${escTag(j.asset)}${under(esc(t('maintenance.notInModel')))}`,
  },
  { key: 'component', label: t('maintenance.field.component'), cell: (j) => esc(j.component ?? '–') },
  {
    key: 'code',
    width: 90,
    label: t('maintenance.field.code'),
    cell: (j) => escTag(j.code ?? '–'),
  },
  {
    key: 'times',
    width: 215,
    label: t('maintenance.times'),
    cell: (j) =>
      `${esc(dateTime(j.reported_at))}${j.started_at ? under(esc(t('maintenance.startedAt', { when: later(j.started_at) }))) : ''}${
        j.finished_at ? under(esc(t('maintenance.finishedAt', { when: later(j.finished_at) }))) : ''
      }`,
  },
  {
    key: 'hours',
    label: t('maintenance.field.hours'),
    numeric: true,
    cell: (j) => (j.labour_hours === null ? '–' : upTo(j.labour_hours, 2)),
  },
  {
    key: 'parts',
    label: t('maintenance.field.parts'),
    cell: (j) =>
      `${esc(j.parts ?? '–')}${j.parts_cost === null ? '' : under(esc(`${fmt(j.parts_cost, 2)}\u00a0${j.currency ?? ''}`))}`,
  },
  { key: 'description', label: t('maintenance.field.description'), cell: (j) => esc(j.description ?? '–') },
];

// The jobs on the page are the last answer's: those asked for since aren't here yet.
const isWaiting = (ctx: Context): boolean => listing?.key !== keyOf(ctx) && failed !== keyOf(ctx);

function tableOf(ctx: Context): TableOptions<MaintenanceJob> {
  const shown = listing?.site === siteId(ctx) ? listing : null; // the last answer stays until the next is here
  const waiting = shown !== null && isWaiting(ctx);
  const narrowed = HISTORY_FILTERS.some((f) => uiState(ctx)[f]);
  return {
    id: 'maintenance',
    label: t('maintenance.jobs'),
    columns: COLUMNS(),
    rows: waiting && !shown.jobs.length ? null : (shown?.jobs ?? null), // "none" was said of other filters
    key: (j) => j.work_order,
    wide: true,
    status: shown
      ? `<span role="status">${esc(waiting ? t('dataTable.loading', { what: t('maintenance.jobs') }) : t('maintenance.count', { count: shown.total }))}</span>`
      : '',
    empty: emptyState({
      illustration: 'inbox',
      compact: true,
      title: t(narrowed ? 'maintenance.none.title' : 'maintenance.empty.title'),
      body: t(narrowed ? 'maintenance.none.body' : 'maintenance.empty.body'),
      ...(narrowed || ctx.ontology.role === 'viewer'
        ? {}
        : { action: linkButton(t('maintenance.import'), '#/import', { size: 'sm' }) }),
    }),
  };
}

// The jobs of a page that a phone shows, and all of them at a press: said above Next, which would pass the
// rest by.
const more = (ctx: Context): number => {
  const count = listing?.site === siteId(ctx) ? listing.jobs.length : 0;
  return count > FIRST ? count : 0;
};
function fold(ctx: Context): string {
  const count = more(ctx);
  if (!count) return '';
  const label = whole() ? t('maintenance.showFirst', { count: FIRST }) : t('maintenance.showAll', { count });
  return `<div class="phone-only no-print mt-2">${whole() ? '' : `<p class="small mb-2" data-first-jobs>${esc(t('maintenance.firstShown', { first: FIRST, count }))}</p>`}
    ${button(label, { size: 'sm', class: 'mb-2', attrs: { 'data-maintenance-all': true, 'aria-expanded': String(whole()) } })}</div>`;
}

function pager(ctx: Context): string {
  if (listing?.site !== siteId(ctx) || listing.total <= PAGE) return '';
  const { page } = listing; // of the jobs shown, not of those on their way
  const from = (page - 1) * PAGE + 1;
  const step = (by: number, label: string, off: boolean): string =>
    button(label, { size: 'sm', disabled: off, attrs: { 'data-maintenance-page': page + by } });
  return `<nav class="table-paging row gap-2" aria-label="${esc(t('dataTable.pagesOf', { what: t('maintenance.jobs') }))}"><span class="small soft">${esc(
    t('dataTable.range', {
      from: fmt(from),
      to: fmt(Math.min(listing.total, from + PAGE - 1)),
      total: fmt(listing.total),
    }),
  )}</span>${step(-1, t('dataTable.previous'), page <= 1)}${step(1, t('dataTable.next'), from + PAGE > listing.total)}</nav>`;
}

// Another page, or other filters: a step Back returns from.
function show(ctx: Context, change: Partial<HistoryUi>): void {
  const all = whole();
  Object.assign(uiState(ctx), { page: 1 }, change);
  ctx.address({ entry: true });
  if (all) showWhole(true); // kept from page to page
  ctx.rerender();
}

const page: PageFile = {
  render(ctx) {
    const o = ctx.ontology;
    if (o.status === 'error')
      return apiUnreachable(o.error, { signIn: Boolean(ctx.auth.config?.enabled && !ctx.auth.signedIn) });
    const lost = failed === keyOf(ctx);
    const heading = `<h2 tabindex="-1" data-maintenance-list>${esc(t('maintenance.jobs'))}</h2>`;
    return `<div class="stack gap-4">${card(filtersForm(uiState(ctx), choices?.site === siteId(ctx) ? choices.of : null), { class: 'no-print' })}
      ${card(`${heading}${lost ? loadFailed(t('maintenance.jobs'), 3, false, partFailed(ctx)) : `<div${isWaiting(ctx) ? ' aria-busy="true"' : ''} class="jobs${more(ctx) && !whole() ? ' first-rows' : ''}">${dataTable(tableOf(ctx))}${fold(ctx)}${pager(ctx)}</div>`}`)}</div>`;
  },
  bind(root, ctx) {
    if (ctx.ontology.status !== 'ready') return;
    const key = keyOf(ctx);
    if (listing?.key !== key && failed !== key && loading !== key) void load(ctx, key);
    bindTable(root, tableOf(ctx));
    onSubmit(root, '#maintenance-filters', (form) => {
      const data = new FormData(form);
      show(ctx, Object.fromEntries(HISTORY_FILTERS.map((f) => [f, String(data.get(f) ?? '').trim()])));
    });
    onAll(root, '#maintenance-filters select', 'change', (el) => el.closest('form')?.requestSubmit());
    onAll(root, '[data-maintenance-clear]', 'click', () =>
      show(ctx, Object.fromEntries(HISTORY_FILTERS.map((f) => [f, '']))),
    );
    onAll(root, '[data-maintenance-all]', 'click', () => {
      showWhole(!whole());
      ctx.rerender();
      if (!whole()) return root.querySelector('[data-maintenance-all]')?.scrollIntoView({ block: 'nearest' });
      // The page stays where it is, and the focus goes on from the first job shown now: the button is far below.
      const next = root.querySelector<HTMLElement>(`.jobs tbody tr:nth-child(${FIRST + 1})`);
      if (next) next.tabIndex = -1;
      next?.focus({ preventScroll: true });
    });
    onAll(root, '[data-maintenance-page]', 'click', (el) => {
      show(ctx, { page: Number(el.dataset.maintenancePage) });
      // The next jobs from the top, for the eyes and for a screen reader.
      root.querySelector<HTMLElement>('[data-maintenance-list]')?.focus();
      root.querySelector('.table-frame')?.scrollTo(0, 0);
    });
  },
};

onRetry(() => (failed = null));
onNavigate((hash) => {
  if (routeOf(hash) !== 'maintenance') forget();
});

// By name, as the file exports other things too (its tests').
export const { render, bind } = page;
