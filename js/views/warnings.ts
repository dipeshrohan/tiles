import { ux } from '../lib/analytics.ts';
import {
  onRetry,
  esc,
  need,
  onAll,
  onNavigate,
  onPageItself,
  routeOf,
  bound,
  scrollBehavior,
  escTag,
} from '../lib/dom.ts';
import { fitBox, gapFor, TIME_CHART, timeChart, toPoints } from '../lib/svg.ts';
import {
  isGone,
  type Membership,
  type SignalSeries,
  type SimilarWarnings,
  type WarningDetail,
  type WarningInfo,
  type WarningOutcome,
} from '../lib/api.ts';
import {
  actionsFor,
  activityText,
  chartRange,
  DEFAULT_FILTERS,
  filtersFromQuery,
  filtersQuery,
  howFar,
  machineFor,
  problemFor,
  OUTCOMES,
  payload,
  queryFor,
  SHOW_LABELS,
  STATUS,
  type Filters,
  type Show,
  type WarningMachine,
  when,
} from '../lib/warnings.ts';
import { allLinks } from './home-data.ts';
import type { Context, View } from './types.ts';
import { followedText, match, summary, whyText } from '../lib/similar.ts';
import { isPhone } from '../lib/crumbs.ts';
import { draftHref } from '../lib/work-orders.ts';
import { bindFilterBar, filterBar, type BarOptions } from '../lib/filter-bar.ts';
import { backTo, focusRow, followRecord, listKeys, rowTarget, split } from '../lib/split.ts';
import { withQuery } from '../lib/url-state.ts';
import {
  loadFailed,
  badge,
  button,
  card,
  emptyState,
  errorState,
  field,
  iconButton,
  kv,
  pageHead,
  select,
  tabs,
  table,
  linkButton,
  skeleton,
  apiUnreachable,
  term,
} from '../lib/ui.ts';
import { hasTable, isSample, reaches, sampleFailed, sampleNote } from '../lib/sample.ts';
import { keyAttrs } from '../lib/shortcuts.ts';
import {
  besideRecord,
  bindTable,
  clearSelection,
  dataTable,
  tableOrder,
  type TableOptions,
} from '../lib/data-table.ts';
import { t, tHtml } from '../lib/i18n.ts';
import { dateTime, duration, roughly, shortWhen } from '../lib/format.ts';

// The warnings inbox (T3.08): the warnings detectors raised on the site, filtered by where they
// are in their workflow and who has them; each with a chart of its signal around it, its payload
// and activity, and the steps people take: acknowledge, assign, resolve with an outcome, reopen,
// comment. Shared through the Tiles API; without it, the sample site's (#654, js/lib/sample.ts), worked
// on in this browser only.

interface Ui {
  filters: Filters;
  selected: string | null;
  site: string | null; // the site `selected` is a warning of
}

const uiState = (ctx: Context) =>
  ctx.ui<Ui>('warnings', { filters: { ...DEFAULT_FILTERS }, selected: null, site: null });

// Fetched data, for the site and filters (or warning) it was fetched for.
// `more`: the last page was full, so older warnings may follow.
let listing: { key: string; items: WarningInfo[] | null; more: boolean; failed?: string } | null = null;
let detail: { key: string; warning: WarningDetail } | null = null;
let detailFailed: string | null = null; // the detail key whose fetch failed (not because it is gone)
// The readings around a warning, and the stretch of time they were fetched for (undefined data: loading).
let series: { key: string; data: SignalSeries | null | undefined; range: ReturnType<typeof chartRange> } | null = null;
let members: { site: string; people: Membership[] } | null = null;
// The site's linked signals (tag → Signal node), which place warnings on machines as the Shopfloor
// does (H-06); null while fetched (warnings are placed by their tags and assets meanwhile).
let linked: { site: string; links: Map<string, string> | null } | null = null;
// Similar past warnings (T10.02), for the warning they were asked for (undefined data: loading).
let similar: { key: string; data: SimilarWarnings | null | undefined } | null = null;
let similarSeq = 0;
let listSeq = 0;
let detailSeq = 0;
let seriesSeq = 0;
let busy: string | false = false; // the step on its way (its button shows it); the others wait
let draft = { key: '', text: '' }; // the note being written, kept across re-renders

const PAGE = 100;

const ago = (iso: string): string => when(iso, Date.now());

const siteId = (ctx: Context): string | null => ctx.ontology.site?.id ?? null;

// A warning a link named (U3.05), opened once the site has loaded.
let linkedWarning: string | null = null;
function openLinked(ctx: Context): void {
  const site = siteId(ctx);
  if (!linkedWarning || !site) return;
  Object.assign(uiState(ctx), { selected: linkedWarning, site });
  linkedWarning = null;
}

function closeWarning(ctx: Context): void {
  linkedWarning = null;
  uiState(ctx).selected = null;
}

// The page itself asked for with a warning open (the breadcrumb above it): the list alone.
let closeOpen = false;
onPageItself('warnings', (itself) => (closeOpen = itself));

// Others act on warnings and detectors raise new ones while you are elsewhere: each visit fetches afresh.
onNavigate((hash) => {
  if (routeOf(hash) !== 'warnings') {
    acted = null;
    wantNext = false;
    listing = null;
    detail = null;
    detailFailed = null;
    series = null;
    similar = null;
    members = null; // roles change, and people join
    linked = null; // signals are linked meanwhile
  }
});

onRetry(() => {
  if (listing?.failed) listing = null;
  detailFailed = null;
});

const listKey = (ctx: Context): string => `${siteId(ctx)}|${JSON.stringify(uiState(ctx).filters)}`;
const detailKey = (ctx: Context): string => `${siteId(ctx)}|${uiState(ctx).selected}`;
const seriesKey = (w: WarningDetail): string => `${w.signal_id}|${w.started_at}|${w.ended_at ?? w.last_at}`;

function statusBadge(w: Pick<WarningInfo, 'status'>): string {
  const [cls, label] = STATUS[w.status];
  return badge(label, cls);
}

const placed = (ctx: Context) => linked?.site === siteId(ctx) && linked.links;
const linksOf = (ctx: Context): Map<string, string> => placed(ctx) || new Map<string, string>();
// The list, once it is known what its rows say: the links, asked for with it, give a warning its machine and its
// signal's name, and words that changed a moment later would move the columns (#687).
const listed = (ctx: Context) => (listing?.key === listKey(ctx) && placed(ctx) ? listing.items : null);
// The machine a warning is on (H-06), placed as the Shopfloor places it, and what is wrong with it.
const machineOf = (ctx: Context, w: WarningInfo): WarningMachine | null => machineFor(ctx.graph, w, linksOf(ctx));
const problem = (ctx: Context, w: WarningInfo): string => problemFor(ctx.graph, w, linksOf(ctx));

// How long its signal was out, or has been.
const outMs = (w: WarningInfo): number =>
  Math.max(0, (w.ended_at ? Date.parse(w.ended_at) : Date.now()) - Date.parse(w.started_at));
// Whether it is still out, or since when it is back: said in words, not by colour alone.
const outOrBack = (w: WarningInfo, brief = false): string => {
  const time = roughly(outMs(w));
  // Beside a record not in red: on the open one's row it would be hard to read.
  if (!w.ended_at)
    return `<b class="${brief ? '' : 'text-bad '}one-line says-it">${esc(t('warnings.stillOutFor', { time }))}</b>`;
  const back = t('warnings.backSince', { when: shortWhen(w.ended_at, Date.now()) });
  const was = brief ? '' : ` <span class="one-line soft">${esc(t('warnings.wasOut', { time }))}</span>`;
  return `<span class="one-line says-it">${esc(back)}${brief ? '' : ','}</span>${was}`;
};

// One quiet line over the list (#687): which warnings, as toggles where there is room and as a list
// where there isn't; the other filters behind a button; the saved views, and Refresh.
function toolbar(ctx: Context, f: Filters): string {
  const shows = (Object.keys(SHOW_LABELS) as Show[]).map((s) => [s, SHOW_LABELS[s]] as const);
  const label = t('warnings.filter.status');
  return `<div class="list-tools"><div class="list-which" data-tour="warning-filters">${tabs({ label, items: shows, current: f.show, data: 'show' })}${select(
    null,
    shows,
    f.show,
    { attrs: { 'data-filter': 'show', 'aria-label': label } },
  )}</div>${filterBar(ctx, barOptions(ctx))}${iconButton('refresh-cw', t('warnings.refresh'), { size: 'sm', variant: 'ghost', attrs: { 'data-refresh-warnings': true } })}</div>`;
}

function filterPanel(f: Filters): string {
  const choice = (name: 'who' | 'signal', label: string, items: [string, string][]) =>
    field(label, select(null, items, f[name], { attrs: { 'data-filter': name } }));
  return `${choice('who', t('warnings.filter.assignedTo'), [
    ['anyone', t('warnings.filter.anyone')],
    ['me', t('warnings.filter.me')],
    ['none', t('warnings.filter.nobody')],
  ])}${choice('signal', t('warnings.filter.signal'), [
    ['all', t('warnings.filter.outOrBack')],
    ['open', t('warnings.stillOut')],
    ['ended', t('warnings.filter.backIn')],
  ])}`;
}

// The filter bar and saved views (U5.06): the same filters as chips, with the count listed.
function barOptions(ctx: Context): BarOptions {
  const ui = uiState(ctx);
  return {
    page: 'warnings',
    panel: { html: () => filterPanel(ui.filters), beside: 'show' },
    filters: () => ({ ...ui.filters }),
    count: () => {
      const items = listing?.key === listKey(ctx) ? listing.items : null;
      if (!items || listing?.failed) return '';
      return t('warnings.count', { shown: `${items.length}${listing?.more ? '+' : ''}`, count: items.length });
    },
    apply: (f) => {
      acted = null;
      ui.filters = filtersFromQuery(new URLSearchParams(f));
      ctx.rerender();
    },
  };
}

const STATUS_RANK: Record<WarningInfo['status'], number> = { raised: 0, acknowledged: 1, resolved: 2 };

// What engineers do to the warnings selected at once.
function bulkActions(ctx: Context): { id: string; label: string; variant?: 'primary' }[] {
  const can = actionsFor({ status: 'raised' }, ctx.ontology.role);
  return [
    ...(can.includes('acknowledge')
      ? [{ id: 'acknowledge', label: t('warnings.acknowledge'), variant: 'primary' as const }]
      : []),
    ...(can.includes('assign') && ctx.ontology.userId ? [{ id: 'assign-me', label: t('warnings.assignToMe') }] : []),
  ];
}

// What opens a warning: its machine, then what is wrong; what is wrong alone when no machine is known.
function openButton(ctx: Context, ui: Ui, w: WarningInfo): string {
  const machine = machineOf(ctx, w)?.label;
  const what = esc(problem(ctx, w));
  return `<button class="row-open lead" type="button"${ui.selected === w.id ? ' aria-current="true"' : ''}>${
    machine ? `<b>${esc(machine)}</b> <span>${what}</span>` : `<b>${what}</b>`
  }</button>`;
}

// Where it stands: with who has it, or what it turned out to be.
const standing = (w: WarningInfo): string => {
  const more = w.outcome ? OUTCOMES[w.outcome] : w.assignee;
  return `<span class="says-it">${statusBadge(w)}</span>${more ? ` <span class="small soft">${escTag(more)}</span>` : ''}`;
};

// The warnings as the page lists them: the table, or the compact list beside an open record.
function listTable(ctx: Context, ui: Ui, items: WarningInfo[] | null, empty: string): TableOptions<WarningInfo> {
  const full = fullTable(ctx, ui, items, empty);
  if (ui.selected === null || !items?.length) return full;
  return besideRecord(
    full,
    t('warnings.col.warning'),
    (w) => `${openButton(ctx, ui, w)}${standing(w)} <span class="small">${outOrBack(w, true)}</span>`,
    (w) => ago(w.started_at),
  );
}

// The warnings as a table (U5.02): each one's button opens it beside the list; sorted, its columns
// chosen, exported; engineers acknowledge the ones selected at once.
function fullTable(ctx: Context, ui: Ui, items: WarningInfo[] | null, empty: string): TableOptions<WarningInfo> {
  const bulk = bulkActions(ctx);
  return {
    id: 'warnings',
    label: t('warnings.title'),
    quiet: true,
    status: toolbar(ctx, ui.filters),
    more: button(t('warnings.refresh'), {
      size: 'sm',
      variant: 'ghost',
      icon: 'refresh-cw',
      attrs: { 'data-refresh-warnings': true },
    }),
    columns: [
      {
        key: 'warning',
        label: t('warnings.col.warning'),
        value: (w) => `${machineOf(ctx, w)?.label ?? ''} ${problem(ctx, w)}`.trim(),
        csv: (w) => problem(ctx, w),
        cell: (w) => openButton(ctx, ui, w),
      },
      {
        key: 'status',
        label: t('warnings.col.status'),
        value: (w) => STATUS_RANK[w.status],
        csv: (w) => w.status,
        cell: standing,
      },
      {
        key: 'started',
        label: t('warnings.col.started'),
        value: (w) => w.started_at,
        csv: (w) => w.started_at,
        cell: (w) => `<span class="one-line says-it">${esc(ago(w.started_at))}</span>`,
      },
      {
        key: 'out',
        label: t('warnings.col.outOrBack'),
        value: outMs,
        csv: (w) => (w.ended_at ? t('warnings.csvBack') : t('warnings.stillOut')),
        cell: (w) => outOrBack(w),
      },
      {
        key: 'signal',
        label: t('warnings.col.signal'),
        value: (w) => w.signal_tag,
        csv: (w) => w.signal_tag,
        cell: (w) => `<span class="mono small soft says-it">${escTag(w.signal_tag)}</span>`,
      },
      {
        key: 'machine',
        label: t('warnings.col.machine'),
        extra: true,
        value: (w) => machineOf(ctx, w)?.label ?? null,
        cell: (w) => esc(machineOf(ctx, w)?.label ?? '—'),
      },
      {
        key: 'detector',
        label: t('warnings.col.detector'),
        extra: true,
        value: (w) => w.detector,
        cell: (w) => escTag(w.detector),
      },
      {
        key: 'assignee',
        label: t('warnings.col.assignee'),
        extra: true,
        value: (w) => w.assignee,
        cell: (w) => escTag(w.assignee ?? t('warnings.unassigned')),
      },
      {
        key: 'outcome',
        label: t('warnings.col.outcome'),
        extra: true,
        value: (w) => (w.outcome ? OUTCOMES[w.outcome] : null),
        cell: (w) => (w.outcome ? esc(OUTCOMES[w.outcome]) : '—'),
      },
    ],
    rows: items,
    key: (w) => w.id,
    empty,
    rowAttrs: (w) => ({ 'data-warning': w.id, class: ui.selected === w.id ? 'sel' : undefined }),
    select: bulk.length ? { actions: bulk, run: (action, keys) => bulkAct(ctx, action, keys) } : undefined,
    csv: isSample(ctx) ? 'sample-warnings.csv' : 'warnings.csv',
  };
}

// Acknowledges the warnings selected that nobody has yet, or assigns them to me (those not mine
// already), four at a time. A refusal stops it (the client says why); what was done is said, and
// the list fetched again.
async function bulkAct(ctx: Context, action: string, keys: string[]): Promise<void> {
  const site = siteId(ctx);
  const api = ctx.api;
  const me = ctx.ontology.userId;
  if (!site || !api) return;
  const byId = new Map((listing?.items ?? []).map((w) => [w.id, w]));
  const assigning = action === 'assign-me';
  // Only those it would change: not mine yet and not resolved (assigning), or new (acknowledging).
  const raised = keys.filter((k) => {
    const w = byId.get(k);
    return assigning ? Boolean(me) && w?.status !== 'resolved' && w?.assignee_id !== me : w?.status === 'raised';
  });
  let done = 0;
  let failed = false;
  const queue = [...raised];
  const worker = async (): Promise<void> => {
    for (let id = queue.shift(); id !== undefined && !failed; id = queue.shift()) {
      try {
        await (assigning ? api.warnings.assign(site, id, me) : api.warnings.acknowledge(site, id));
        done++;
      } catch {
        failed = true;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(4, queue.length) }, worker));
  if (done) {
    ctx.toast(t(assigning ? 'warnings.bulk.assigned' : 'warnings.bulk.acknowledged', { count: done }), {
      type: 'success',
      description: failed
        ? t('warnings.bulk.failed', { count: raised.length - done })
        : raised.length < keys.length
          ? t(assigning ? 'warnings.bulk.hadBeenYours' : 'warnings.bulk.hadBeenAcknowledged', {
              count: keys.length - raised.length,
            })
          : undefined,
    });
    ux('task', assigning ? 'warning.assign' : 'warning.acknowledge');
  } else if (!failed)
    ctx.toast(t(assigning ? 'warnings.bulk.nothingToAssign' : 'warnings.bulk.nothingToAcknowledge'), {
      description: t(assigning ? 'warnings.bulk.allYours' : 'warnings.bulk.allAcknowledged'),
    });
  clearSelection('warnings');
  clearSelection('warnings-open');
  listing = null;
  detail = null;
  ctx.rerender();
}

function listCard(ctx: Context, ui: Ui): string {
  const items = listed(ctx);
  const unfiltered = ui.filters.show === 'unresolved' && ui.filters.who === 'anyone' && ui.filters.signal === 'all';
  // Every warning shown, and none: the site has none yet (not a filter hiding them).
  const none = ui.filters.show === 'all' && ui.filters.who === 'anyone' && ui.filters.signal === 'all';
  const empty = listing?.failed
    ? loadFailed(t('warnings.title'), 2, false, isSample(ctx) ? listing.failed : undefined)
    : none
      ? emptyState({
          illustration: 'inbox',
          compact: true,
          title: t('warnings.empty.noneTitle'),
          body: t('warnings.empty.noneBody'),
        })
      : unfiltered
        ? emptyState({
            illustration: 'done',
            compact: true,
            title: t('warnings.empty.doneTitle'),
            body: t('warnings.empty.doneBody'),
            action: button(t('warnings.empty.showAll'), { size: 'sm', attrs: { 'data-show': 'all' } }),
          })
        : emptyState({
            illustration: 'search',
            compact: true,
            title: t('warnings.empty.filteredTitle'),
            body: t('warnings.empty.filteredBody'),
            action: button(t('warnings.empty.clear'), { size: 'sm', attrs: { 'data-clear-filters': true } }),
          });
  const rows = dataTable(listTable(ctx, ui, items, empty));
  const more =
    items && listing?.more
      ? button(t('warnings.showOlder'), { size: 'sm', attrs: { 'data-more-warnings': true } })
      : '';
  // A tour's "Pick a warning" (U4.07) lights the list only when there is one to pick.
  const tour = items && !items.length ? '' : ' data-tour="warning-list"';
  const loading = items === null ? ' data-page-loading' : ''; // the tests wait for it to go
  return card(`<div data-warning-list${tour}${loading}>${rows}</div>${more}`);
}

function chartCard(w: WarningDetail): string {
  const fetched = series?.key === seriesKey(w) ? series : null;
  const s = fetched?.data;
  // Said from the start, so that what is under it stays where it is as the chart comes.
  const how = `<p class="small soft mt-1">${tHtml('warnings.chart.how', { detector: term('detector', t('term.detector')), baseline: term('baseline', t('warnings.chart.baseline')), threshold: term('threshold', t('warnings.chart.threshold')), persistence: term('persistence', t('term.persistence')) })}</p>`;
  if (!fetched || s === undefined)
    return `<div class="explorer-chart">${skeleton.chart(t('warnings.chart.loading'), TIME_CHART.height)}${how}</div>`;
  if (s === null) return `<p class="small muted">${esc(t('warnings.chart.failed'))}</p>`;
  const { from, to, start, end } = fetched.range; // the range the readings were fetched for
  const points = toPoints(s);
  return `<div class="explorer-chart" data-tour="warning-chart">${timeChart({
    points,
    from,
    to,
    gap: gapFor(s, points),
    yLabel: s.unit ?? '',
    title: s.unit
      ? t('warnings.chart.titleUnit', { tag: w.signal_tag, unit: s.unit })
      : t('warnings.chart.title', { tag: w.signal_tag }),
    // As wide as the record's card shows it, so its labels keep their size (H-07).
    width: fitBox(
      typeof document === 'undefined' ? null : document.querySelector('[data-warning-detail]'),
      TIME_CHART.width,
    ),
    levels: [
      { v: w.threshold, label: t('warnings.chart.threshold') },
      { v: w.baseline, label: t('warnings.chart.baseline') },
    ],
    spans: [{ from: start, to: end }],
  })}${how}</div>`;
}

function actionsForm(ctx: Context, w: WarningDetail): string {
  const actions = actionsFor(w, ctx.ontology.role);
  if (!actions.length) return '';
  const people = (members?.site === siteId(ctx) ? members.people : []).filter((m) => m.role !== 'viewer');
  // The current assignee stays chosen even when not listed (members still loading, or since demoted),
  // so Assign never unassigns by accident.
  const current: [string, string][] =
    w.assignee_id && !people.some((m) => m.user_id === w.assignee_id)
      ? [[w.assignee_id, w.assignee ?? t('warnings.currentAssignee')]]
      : [];
  const has = (a: string) => actions.includes(a as never);
  // One primary button (review H-19): Acknowledge while the warning is new, then Resolve.
  const primary = has('acknowledge') ? 'acknowledge' : 'resolve';
  const actButton = (label: string, a: string) =>
    button(label, {
      variant: a === primary ? 'primary' : undefined,
      busy: busy === a,
      attrs: {
        'data-act': a,
        ...(a === 'acknowledge' ? keyAttrs('a') : a === 'assign-me' ? keyAttrs('s') : {}),
      },
    });
  const assign = has('assign')
    ? `<span class="row gap-2">${field(
        t('warnings.assignTo'),
        select(
          'assignee',
          [
            ['', t('warnings.filter.nobody')],
            ...current,
            ...people.map(
              (m) =>
                [m.user_id, m.user_id === ctx.ontology.userId ? t('warnings.me', { name: m.name }) : m.name] as const,
            ),
          ],
          w.assignee_id ?? '',
        ),
        { inline: true },
      )}${actButton(t('warnings.assign'), 'assign')}</span>`
    : '';
  const outcomes = (Object.keys(OUTCOMES) as WarningOutcome[]).map((o) => [o, OUTCOMES[o]] as const);
  const resolve = has('resolve')
    ? `<span class="row gap-2">${field(t('warnings.outcome'), select('outcome', outcomes, '', { attrs: keyAttrs('r') }), { inline: true })}${actButton(t('warnings.resolve'), 'resolve')}</span>`
    : '';
  // One press each, side by side.
  const quick = `${has('acknowledge') ? actButton(t('warnings.acknowledge'), 'acknowledge') : ''}${
    has('assign') && ctx.ontology.userId && w.assignee_id !== ctx.ontology.userId
      ? actButton(t('warnings.assignToMe'), 'assign-me')
      : ''
  }${has('reopen') ? actButton(t('warnings.reopen'), 'reopen') : ''}`;
  return `<form class="mt-2 mb-3 no-print" id="warning-form" data-tour="warning-actions">
      <fieldset class="stack gap-2 border-0 p-0 m-0 min-w-0" ${busy ? 'disabled' : ''}>
        <span class="row gap-2"><textarea name="note" rows="1" maxlength="2000" placeholder="${esc(t('warnings.notePlaceholder'))}" aria-label="${esc(t('warnings.note'))}">${draft.key === detailKey(ctx) ? esc(draft.text) : ''}</textarea>${actButton(t('warnings.comment'), 'comment')}</span>
        <div class="row gap-y-2 gap-x-4 wrap acts">${quick ? `<span class="row gap-2">${quick}</span>` : ''}
        ${assign}
        ${resolve}</div>
      </fieldset>
    </form>`;
}

// The earlier warnings most like this one, how they ended and what followed; and the batch tables
// that name its machine or tag, to open in the correlation finder (T10.02).
function similarCard(ctx: Context, w: WarningDetail): string {
  const shown = similar?.key === w.id ? similar.data : undefined;
  const head = `<h3 class="mt-4 mb-1_5 m-0">${esc(t('similar.title'))}</h3>`;
  if (shown === undefined) return `<div data-similar>${head}${skeleton.text(2, t('similar.loading'))}</div>`;
  if (shown === null) return `<div data-similar>${head}<p class="small muted">${esc(t('similar.failed'))}</p></div>`;
  const heads = [
    t('similar.started'),
    t('similar.warning'),
    t('similar.match'),
    t('similar.outcome'),
    t('similar.followedHead'),
  ];
  const rows = shown.similar
    .map(
      (s) => `<tr data-key="${esc(s.id)}">
        <td class="nowrap">${esc(ago(s.started_at))}</td>
        <td><a href="#/warnings?show=all&amp;warning=${encodeURIComponent(s.id)}">${esc(s.detector)}</a> <span class="small soft mono">${escTag(s.signal_tag)}</span></td>
        <td>${esc(match(s))}</td>
        <td>${s.outcome ? esc(OUTCOMES[s.outcome]) : esc(t('similar.open'))}${s.resolution_note ? ` <span class="small soft">· ${esc(s.resolution_note)}</span>` : ''}</td>
        <td>${esc(followedText(s))}</td>
      </tr>`,
    )
    .join('');
  const list = shown.similar.length
    ? `<p class="small">${esc(summary(shown))}</p>${table({
        headers: heads,
        rowsHtml: rows,
        stacks: true,
      })}`
    : `<p class="small soft">${esc(t('similar.none', { count: shown.compared }))}</p>`;
  const finder = reaches(ctx, 'correlate');
  const datasets = shown.datasets.length
    ? `<ul class="small m-0">${shown.datasets
        .map(
          (d) =>
            `<li>${finder && hasTable(ctx, d.id) ? `<a href="#/correlate?dataset=${encodeURIComponent(d.id)}">${esc(t('similar.openDataset', { name: d.name }))}</a>` : esc(d.name)} <span class="soft">· ${esc(whyText(d))}</span></li>`,
        )
        .join('')}</ul>`
    : `<p class="small soft">${esc(t('similar.noDataset', { name: shown.asset ?? w.signal_tag }))}${finder ? ` <a href="#/correlate">${esc(t('similar.correlate'))}</a>` : ''}</p>`;
  return `<div data-similar>${head}${list}<h4 class="mt-3 mb-1 m-0 small">${esc(t('similar.correlateHead'))}</h4>${datasets}</div>`;
}

// Where the warning is (H-06): its machine, linked to its sheet on the Plant page when the ontology
// has it; what is wrong; then the places above it, and its signal and detector by name.
function detailHead(ctx: Context, w: WarningDetail): string {
  const m = machineOf(ctx, w);
  const what = esc(problem(ctx, w));
  const name =
    m?.id && reaches(ctx, 'plant')
      ? `<a href="#/plant/${encodeURIComponent(m.id)}">${esc(m.label)}</a>`
      : esc(m?.label ?? '');
  const line = [
    t('warnings.detail.startedAt', { when: ago(w.started_at) }),
    w.ended_at
      ? t('warnings.detail.backSince', { when: dateTime(w.ended_at, { zone: false }), time: duration(outMs(w)) })
      : t('warnings.detail.stillOutFor', { time: duration(outMs(w)) }),
    t('warnings.detail.readingsOut', { count: w.readings }),
    w.assignee ? t('warnings.detail.for', { name: w.assignee }) : t('warnings.detail.unassigned'),
  ];
  return `<div class="record-head">
      <h2${m ? ' data-warning-machine' : ''}>${m ? name : what}</h2>
      <span class="row gap-2">${statusBadge(w)}${w.ended_at ? '' : badge(t('warnings.detail.signalStillOut'), 'bad')}</span>
      ${m ? `<p class="record-what">${what}</p>` : ''}
      <p class="small soft">${m?.path.length ? `${esc(m.path.join(' › '))} · ` : ''}${esc(line.join(' · '))}</p>
      <p class="small soft"><span class="mono">${escTag(w.signal_tag)}</span> · ${esc(t('warnings.col.detector'))} ${escTag(w.detector)}</p>
    </div>`;
}

function detailCard(ctx: Context, ui: Ui): string {
  if (ui.selected === null) return ''; // the list has the whole width
  const w = detail?.key === detailKey(ctx) ? detail.warning : null;
  if (!w && detailFailed === detailKey(ctx))
    return card(errorState({ title: t('warnings.detail.failedTitle'), body: t('warnings.detail.failedBody') }), {
      attrs: { 'data-warning-detail': true },
    });
  if (!w || !placed(ctx))
    return card(skeleton.card(undefined, { chart: TIME_CHART.height }), {
      attrs: { 'data-warning-detail': true },
    });
  const activity = w.activity
    .map(
      (a) => `
      <div class="comment">
        <div class="small muted"><b>${esc(activityText(a))}</b> · ${ago(a.at)}</div>
        ${a.note ? `<div class="comment-body">${esc(a.note)}</div>` : ''}
      </div>`,
    )
    .join('');
  const resolved =
    w.status === 'resolved' && w.outcome
      ? `<p class="small">${esc(t('warnings.detail.resolvedBy', { outcome: OUTCOMES[w.outcome], who: w.resolved_by ?? t('warnings.detail.someone'), when: w.resolved_at ? ago(w.resolved_at) : '' }))}${w.resolution_note ? `: ${esc(w.resolution_note)}` : '.'}</p>`
      : '';
  const readOnly =
    ctx.ontology.role === 'viewer' ? `<p class="small soft">${esc(t('warnings.detail.readOnly'))}</p>` : '';
  return card(
    `
      ${detailHead(ctx, w)}
      <p class="small" data-how-far>${esc(howFar(w))}</p>
      ${resolved}
      ${readOnly}
      ${actionsForm(ctx, w)}
      ${acted?.id === w.id ? `<p class="row gap-2 mt-2_5">${button(t('warnings.detail.next'), { variant: 'primary', icon: 'arrow-right', attrs: { 'data-next-warning': true, ...keyAttrs('n') } })}</p>` : ''}
      ${chartCard(w)}
      ${similarCard(ctx, w)}
      ${
        (ctx.ontology.role === 'engineer' || ctx.ontology.role === 'admin') && reaches(ctx, 'work-orders')
          ? `<p class="row gap-2 mt-3 no-print">${linkButton(t('workOrders.draftLink'), draftHref('warning', w.id, t('workOrders.titleFor.warning', { detector: w.detector, tag: w.signal_tag })), { size: 'sm', icon: 'clipboard-list', attrs: { 'data-draft-work-order': '' } })}</p>`
          : ''
      }
      <h3 class="mt-4 mb-1_5 m-0">${esc(t('warnings.detail.activity'))}</h3>
      <div class="thread">${activity}</div>
      <details class="mt-3_5"><summary class="small">${esc(t('warnings.detail.payload'))}</summary>
        ${kv(payload(w), { valueClass: 'mono' })}
      </details>`,
    { attrs: { 'data-warning-detail': true } },
  );
}

async function fetchList(ctx: Context): Promise<void> {
  const site = siteId(ctx);
  if (!ctx.api || !site) return;
  const key = listKey(ctx);
  const seq = ++listSeq;
  listing = { key, items: null, more: false };
  try {
    const items = await ctx.api.warnings.list(site, { ...queryFor(uiState(ctx).filters), limit: PAGE });
    if (seq === listSeq) listing = { key, items, more: items.length === PAGE };
  } catch (e) {
    // The client showed why.
    if (seq === listSeq) listing = { key, items: [], more: false, failed: (e as Error).message || key };
  }
  if (seq === listSeq) ctx.rerender();
}

// The next page of the list, after the ones shown.
async function fetchMore(ctx: Context): Promise<void> {
  const site = siteId(ctx);
  const shown = listing;
  if (!ctx.api || !site || !shown?.items || shown.key !== listKey(ctx)) return;
  const seq = ++listSeq;
  try {
    const query = { ...queryFor(uiState(ctx).filters), limit: PAGE, offset: shown.items.length };
    const page = await ctx.api.warnings.list(site, query);
    if (seq !== listSeq) return;
    const seen = new Set(shown.items.map((w) => w.id)); // one may have moved up meanwhile
    listing = {
      key: shown.key,
      items: [...shown.items, ...page.filter((w) => !seen.has(w.id))],
      more: page.length === PAGE,
    };
  } catch {
    if (seq !== listSeq) return;
    listing = { ...shown, more: true }; // the client showed why; try again
  }
  ctx.rerender();
}

async function fetchSeries(ctx: Context, w: WarningDetail): Promise<void> {
  const site = siteId(ctx);
  if (!ctx.api || !site) return;
  const key = seriesKey(w);
  const seq = ++seriesSeq;
  const range = chartRange(w, Date.now());
  series = { key, data: undefined, range };
  const { from, to } = range;
  let data: SignalSeries | null;
  try {
    data = await ctx.api.signals.series(
      site,
      w.signal_id,
      new Date(from).toISOString(),
      new Date(to).toISOString(),
      400,
    );
  } catch {
    data = null; // the client showed why
  }
  if (seq !== seriesSeq) return;
  series = { key, data, range };
  ctx.rerender();
}

async function fetchSimilar(ctx: Context, w: WarningDetail): Promise<void> {
  const site = siteId(ctx);
  if (!ctx.api || !site) return;
  const seq = ++similarSeq;
  similar = { key: w.id, data: undefined };
  let data: SimilarWarnings | null;
  try {
    data = await ctx.api.warnings.similar(site, w.id);
  } catch {
    data = null; // the client showed why
  }
  if (seq !== similarSeq) return;
  similar = { key: w.id, data };
  ctx.rerender();
}

async function fetchDetail(ctx: Context): Promise<void> {
  const site = siteId(ctx);
  const id = uiState(ctx).selected;
  if (!ctx.api || !site || id === null) return;
  const key = detailKey(ctx);
  const seq = ++detailSeq;
  detailFailed = null;
  try {
    const warning = await ctx.api.warnings.get(site, id);
    if (seq !== detailSeq) return;
    detail = { key, warning };
  } catch (e) {
    if (seq !== detailSeq) return;
    // Gone (or another site's): let it go. Otherwise keep it selected, to try again.
    if (isGone(e)) uiState(ctx).selected = null;
    else detailFailed = key;
  }
  ctx.rerender();
}

async function fetchLinks(ctx: Context): Promise<void> {
  const site = siteId(ctx);
  if (!ctx.api || !site) return;
  linked = { site, links: null };
  // The list waits for them, but not long (thousands of tags, or an answer that doesn't come).
  setTimeout(() => {
    if (linked?.site !== site || linked.links) return;
    linked.links = new Map();
    ctx.rerender();
  }, 2000);
  let links: Map<string, string>;
  try {
    const signals = await allLinks(ctx, site, true);
    links = new Map(signals.flatMap((s) => (s.node_id ? [[s.tag, s.node_id] as const] : [])));
  } catch {
    links = new Map(); // a background read: warnings are placed by their tags and assets, quietly
  }
  if (linked?.site !== site) return; // left the page, or another site
  linked = { site, links };
  // The machines may have changed: a list sorted by them is sorted again (the table keeps its
  // order until its rows change).
  if (listing?.items) listing = { ...listing, items: [...listing.items] };
  ctx.rerender();
}

async function fetchMembers(ctx: Context): Promise<void> {
  const site = siteId(ctx);
  if (!ctx.api || !site) return;
  members = { site, people: [] };
  try {
    const people = await ctx.api.members(site);
    if (members.site === site) members = { site, people };
  } catch {
    // The client showed why; assigning lists nobody.
  }
  ctx.rerender();
}

// The warning last acted on, and where it was in the list's order: Next warning opens the one after
// it (or, when it left the list, the one that took its place). `wantNext`: asked for while the list
// was being fetched again, or its next page; done when it comes.
let acted: { id: string; at: number } | null = null;
let wantNext = false;

// The list's warnings in the order its table shows them, every one (drawn or not); null while fetched.
function inOrder(ctx: Context): WarningInfo[] | null {
  const items = listing?.key === listKey(ctx) ? listing.items : null;
  return items ? tableOrder(listTable(ctx, uiState(ctx), items, '')) : null;
}

function nextWarning(ctx: Context): void {
  if (!acted) return;
  const list = inOrder(ctx);
  if (!list) {
    wantNext = true; // the list is on its way
    return;
  }
  wantNext = false;
  const here = list.findIndex((w) => w.id === acted?.id);
  const next = here >= 0 ? list[here + 1] : list[Math.min(Math.max(acted.at, 0), list.length - 1)];
  if (!next) {
    if (listing?.more) {
      wantNext = true; // older warnings first
      void fetchMore(ctx);
      return;
    }
    acted = null;
    ctx.rerender();
    ctx.toast(t('warnings.lastInList'));
    return;
  }
  acted = null;
  Object.assign(uiState(ctx), { selected: next.id });
  ctx.rerender();
  ux('task', 'warning.next');
  // As j and k do: the focus on its row, in view.
  requestAnimationFrame(() => {
    const row = document.querySelector(`[data-warning-list] [data-warning="${CSS.escape(next.id)}"]`);
    rowTarget(row)?.focus({ preventScroll: true });
    row?.scrollIntoView({ block: 'nearest', behavior: scrollBehavior() });
  });
}

async function act(ctx: Context, action: string, note: string, form: HTMLFormElement): Promise<void> {
  const site = siteId(ctx);
  const w = detail?.warning;
  if (!ctx.api || !site || !w || busy) return;
  const api = ctx.api.warnings;
  const value = (name: string) => form.querySelector<HTMLSelectElement>(`[name="${name}"]`)?.value ?? '';
  const calls: Record<string, () => Promise<WarningDetail>> = {
    acknowledge: () => api.acknowledge(site, w.id, note),
    assign: () => api.assign(site, w.id, value('assignee') || null, note),
    'assign-me': () => api.assign(site, w.id, ctx.ontology.userId, note),
    resolve: () => api.resolve(site, w.id, value('outcome') as WarningOutcome, note),
    reopen: () => api.reopen(site, w.id, note),
    comment: () => api.comment(site, w.id, note),
  };
  const call = calls[action];
  if (!call) return;
  busy = action;
  ++detailSeq; // a fetch of the warning started before this step must not replace its result
  // Acknowledging is shown at once (U2.08), and undone if the API refuses it.
  const before = { detail, item: listing?.items?.find((i) => i.id === w.id) };
  if (action === 'acknowledge' && detail) {
    const now = new Date().toISOString();
    const shown = { status: 'acknowledged' as const, acknowledged_at: now, acknowledged_by: ctx.state.user.name };
    detail = { ...detail, warning: { ...detail.warning, ...shown } };
    if (listing?.items) listing.items = listing.items.map((i) => (i.id === w.id ? { ...i, ...shown } : i));
  }
  ctx.rerender();
  try {
    const warning = await call();
    const key = `${site}|${warning.id}`;
    detail = { key, warning };
    if (draft.key === key) draft = { key: '', text: '' };
    // Assigning it to whom it already was changes nothing (a note is kept as a comment).
    const same = (action === 'assign' || action === 'assign-me') && warning.assignee_id === w.assignee_id;
    const kept = note ? 'yes' : 'no';
    const done: Record<string, string> = {
      acknowledge: t('warnings.done.acknowledged'),
      assign: same
        ? warning.assignee
          ? t('warnings.done.alreadyAssignedTo', { name: warning.assignee, note: kept })
          : t('warnings.done.alreadyUnassigned', { note: kept })
        : warning.assignee
          ? t('warnings.done.assignedTo', { name: warning.assignee })
          : t('warnings.done.unassigned'),
      'assign-me': same ? t('warnings.done.alreadyYours', { note: kept }) : t('warnings.done.assignedToYou'),
      resolve: t('warnings.done.resolvedAs', { outcome: warning.outcome ?? '' }),
      reopen: t('warnings.done.reopened'),
      comment: t('warnings.done.comment'),
    };
    ctx.toast(done[action] ?? t('warnings.done.other'));
    ux('task', `warning.${action === 'assign-me' ? 'assign' : action}`);
    if (action !== 'comment' && !same) listing = null; // it may have left the list's filters
    // Done with this one: Next warning (n) opens the one after it in the list (U5.04).
    if (action !== 'comment') acted = { id: w.id, at: inOrder(ctx)?.findIndex((i) => i.id === w.id) ?? 0 };
  } catch {
    // The client showed why. An acknowledgement shown at once is taken back at once; then, as after
    // any refused step, the warning and the list are fetched again (someone may have changed it).
    if (action === 'acknowledge' && before.detail) {
      detail = before.detail;
      const item = before.item;
      if (listing?.items && item) listing.items = listing.items.map((i) => (i.id === w.id ? item : i));
      void fetchDetail(ctx);
      void fetchList(ctx);
    } else {
      detail = null;
      listing = null;
    }
  } finally {
    busy = false;
    ctx.rerender();
  }
}

// Opens this page on one warning, whatever the filters show (the shopfloor view's Details).
export function openWarning(ctx: Context, id: string): void {
  Object.assign(uiState(ctx), { selected: id, site: siteId(ctx) });
  location.hash = '#/warnings';
}

const listHref = (ui: Ui): string => withQuery('#/warnings', filtersQuery(ui.filters));

const view: View = {
  id: 'warnings',
  needsApi: true,
  get title() {
    return t('warnings.title');
  },
  icon: 'triangle-alert',
  // Its filters and the warning open, in the address (U3.05): `#/warnings?show=all&warning=12`.
  query: {
    read(params, ctx) {
      const ui = uiState(ctx);
      // A link naming only a warning (the command palette's) keeps the filters you set.
      if (['show', 'who', 'signal'].some((k) => params.has(k))) ui.filters = filtersFromQuery(params);
      // The warning a link opens: on this site, once the site is known.
      linkedWarning = params.get('warning');
      if (!linkedWarning) {
        closeWarning(ctx);
        ui.site = null;
      }
      openLinked(ctx);
    },
    write(ctx) {
      const ui = uiState(ctx);
      return { ...filtersQuery(ui.filters), warning: linkedWarning ?? (ui.site === siteId(ctx) ? ui.selected : null) };
    },
  },
  // The warning open has its machine's name as its own heading: the bar keeps the page's, and the tab says both.
  back(ctx) {
    const ui = uiState(ctx);
    if (!ctx.api || (ui.selected === null && !linkedWarning)) return null;
    const w = ui.selected !== null && detail?.key === detailKey(ctx) ? detail.warning : null;
    const machine = w && machineOf(ctx, w)?.label;
    return {
      label: backTo(t('warnings.splitLabel')),
      href: listHref(ui),
      tab: w ? [machine, problem(ctx, w)].filter(Boolean).join(': ') : undefined,
    };
  },
  render(ctx) {
    if (closeOpen) closeWarning(ctx);
    closeOpen = false;
    openLinked(ctx); // a linked warning waiting for the site
    const head = pageHead({
      title: t('warnings.title'),
      lead: t('warnings.lead'),
      noteHtml: sampleNote(ctx),
    });
    const o = ctx.ontology;
    if (o.status === 'loading')
      return `${head}${card(skeleton.card(t(isSample(ctx) ? 'sample.loading' : 'warnings.loading')), { attrs: { 'data-page-loading': true } })}`;
    if (o.status !== 'ready')
      return `${head}${isSample(ctx) ? sampleFailed() : apiUnreachable(o.error, { signIn: Boolean(ctx.auth.config?.enabled && !ctx.auth.signedIn) })}`;
    const ui = uiState(ctx);
    return `${head}${split(listCard(ctx, ui), detailCard(ctx, ui), {
      open: ui.selected !== null,
      back: listHref(ui),
      label: t('warnings.splitLabel'),
      inBar: true,
    })}`;
  },
  bind(root, ctx) {
    if (!ctx.api || ctx.ontology.status !== 'ready') return;
    const ui = uiState(ctx);
    const site = siteId(ctx);
    if (ui.site !== site) {
      Object.assign(ui, { selected: null, site }); // another site's warning
      acted = null;
    }
    if (wantNext && listing?.key === listKey(ctx) && listing.items) nextWarning(ctx); // asked for while it came
    if (listing?.key !== listKey(ctx)) void fetchList(ctx);
    // A failed fetch waits for Refresh, rather than retrying at every render.
    if (ui.selected !== null && detail?.key !== detailKey(ctx) && detailFailed !== detailKey(ctx))
      void fetchDetail(ctx);
    const shown = detail?.key === detailKey(ctx) ? detail.warning : null;
    if (shown && series?.key !== seriesKey(shown)) void fetchSeries(ctx, shown); // once per warning
    if (shown && similar?.key !== shown.id) void fetchSimilar(ctx, shown);
    if (site && linked?.site !== site) void fetchLinks(ctx);
    if (site && members?.site !== site && actionsFor({ status: 'raised' }, ctx.ontology.role).length)
      void fetchMembers(ctx);

    onAll(root, '[data-show]', 'click', (el) => {
      acted = null; // another list: no next in it
      ui.filters = { ...ui.filters, show: (el.dataset.show as Show | undefined) ?? 'unresolved' };
      ctx.rerender();
    });
    onAll(root, '[data-clear-filters]', 'click', () => {
      ui.filters = { ...DEFAULT_FILTERS };
      ctx.rerender();
    });
    onAll(root, '[data-filter]', 'change', (el) => {
      acted = null;
      const value = (el as HTMLSelectElement).value;
      ui.filters = { ...ui.filters, [el.dataset.filter ?? '']: value } as Filters;
      ctx.rerender();
    });
    // On the list, not each row: the table draws rows again as it sorts and scrolls.
    onAll(root, '[data-warning-list]', 'click', (_el, e) => {
      const target = e.target instanceof Element ? e.target : null;
      const row = target?.closest<HTMLElement>('[data-warning]');
      if (!row || target?.closest('.select-col, .table-tools, .bulk-bar')) return; // a box ticked, not the row opened
      const alone = ui.selected === null;
      ui.selected = row.dataset.warning ?? null;
      if (alone) ctx.address({ entry: true }); // Back returns to the list
      ctx.rerender();
      if (row.dataset.key) focusRow(row.dataset.key, isPhone() ? '#crumbs a' : '.split-back');
    });
    const items = listed(ctx);
    if (items?.length) bindTable(root, listTable(ctx, ui, items, ''));
    listKeys(root, '[data-warning-list]');
    // Back to the list: no warning open, though the address keeps the filters.
    onAll(root, '.split-back', 'click', () => closeWarning(ctx));
    followRecord('warnings', ui.selected, Boolean(items));
    onAll(root, '[data-refresh-warnings]', 'click', () => {
      if (busy) return; // the step's answer refreshes it
      listing = null;
      detail = null;
      detailFailed = null;
      series = null;
      similar = null;
      ctx.rerender();
    });
    onAll(root, '[data-more-warnings]', 'click', () => void fetchMore(ctx));
    bindFilterBar(root, ctx, barOptions(ctx));
    root.querySelector<HTMLTextAreaElement>('#warning-form textarea')?.addEventListener(
      'input',
      (e) => {
        draft = { key: detailKey(ctx), text: (e.target as HTMLTextAreaElement).value };
      },
      { signal: bound() },
    );
    onAll(root, '[data-next-warning]', 'click', () => nextWarning(ctx));
    onAll(root, '[data-act]', 'click', (el) => {
      const form = need<HTMLFormElement>(root, '#warning-form');
      const box = need<HTMLTextAreaElement>(form, 'textarea');
      const action = el.dataset.act ?? '';
      const note = box.value.trim();
      if (action === 'comment' && !note) {
        ctx.toast(t('warnings.writeCommentFirst'));
        return void box.focus();
      }
      void act(ctx, action, note, form);
    });
  },
};

export default view;
