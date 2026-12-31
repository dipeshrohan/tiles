import { onRetry, esc, fmt, onAll, bound, onNavigate, onShown, routeOf, escTag } from '../lib/dom.ts';
import type { Coverage, CoverageGap, SignalInfo } from '../lib/api.ts';
import {
  findPlaces,
  machineSheet,
  machinesUnder,
  parentPlace,
  placeFromHash,
  placeLink as linkTo,
  placesIn,
  rollUp,
  startPlace,
  trail,
} from '../lib/plant.ts';
import { assetOf } from '../lib/graph-index.ts';
import { HIERARCHY } from '../lib/ontology.ts';
import { tab } from '../lib/store.ts';
import { fileOnDemand, outdated } from '../lib/pages.ts';
import { safeWorkingGraph } from '../lib/ontology-store.ts';
import { unplaced, type FloorItem } from '../lib/shopfloor.ts';
import { nodeHref, withQuery } from '../lib/url-state.ts';
import type { Graph, OntologyNode } from '../lib/types.ts';
import { when } from '../lib/warnings.ts';
import {
  cutOff,
  detectorsUnread,
  ensureFloor,
  floorItems,
  linkedSignals,
  linksFailed,
  linksUnread,
  notKnown,
  refreshFloor,
  STATE_LABEL,
  isWatched,
  isChecking,
  warningsAsOf,
  warningsFailed,
  warningsUnread,
} from './floor-data.ts';
import { lookAgain, type LinkedNode } from './linked-node.ts';
import { closeRecord } from '../lib/split.ts';
import type { Context, Crumb, View } from './types.ts';
import {
  button,
  card,
  emptyState,
  errorState,
  linkButton,
  pageHead,
  skeleton,
  apiUnreachable,
  loadFailed,
  table,
} from '../lib/ui.ts';
import { openWarning } from './warnings.ts';
import { lifeCard, lifeWanted, loadLife } from './remaining-life.ts';
import { bindTimeline, loadTimeline, timelineCard } from './timeline.ts';
import { keyAttr } from '../lib/shortcuts.ts';
import { t, tHtml } from '../lib/i18n.ts';
import { isSample, partFailed, reaches, sampleFailed, sampleNote } from '../lib/sample.ts';
import { bindSwitch, hasOwn, ownMissing, plantMissing, plantQuery, plantSwitch } from '../lib/which-plant.ts';

// The plant navigator (T5.17): the ontology's hierarchy as places to drill into, site → workcenter
// → line or cell → machine, each with its open warnings rolled up; a machine shows what it has
// (its signals with their latest readings, controllers, processes, documents, models) and the
// machines next to it on the line. `#/plant/<node id>` opens a place.

// The plant shown is this browser's: its places' links say so.
let own = false;
const placeLink = (id: string): string => linkTo(id, own);

interface Ui {
  query: string;
}

const uiState = (ctx: Context) => ctx.ui<Ui>('plant', { query: '' });

// The place a link names that the graph lacks, being looked for again.
let looked: LinkedNode | null = null;
onNavigate(() => (looked = null));
onRetry(() => {
  if (looked?.asked === 'failed') looked = null;
});

let searching = false; // the search box has the focus
let typing: ReturnType<typeof setTimeout> | undefined;

// The trail to the place the page last showed, for the breadcrumbs (worked out once, in render).
let shownTrail: Crumb[] = [];

// The coverage of the place shown (T7.01): asked once per place, again on Refresh. null: loading.
let coverage: { key: string; data: Coverage | null | 'failed' } | null = null;
// On a phone the first machines only (css), until every one is asked for.
const FIRST = 10;
let coverageWhole = '';
const coverageKey = (ctx: Context, place: string): string => `${ctx.ontology.site?.id ?? ''}|${place}`;

// How tall each place's was when it was left, at this width: held while it is asked for again.
const tall = new Map<string, number>();
const tallKey = (key: string): string => `${key}|${innerWidth}`;

// Tags are linked and detectors added on other pages: coming back asks again.
onNavigate((hash) => {
  const was = document.querySelector<HTMLElement>('[data-coverage]');
  if (was && coverage?.data) tall.set(tallKey(coverage.key), was.offsetHeight);
  if (routeOf(hash) === 'plant') return;
  coverage = null;
  whole.clear();
});

onRetry(() => {
  if (coverage?.data === 'failed') coverage = null;
});

async function loadCoverage(ctx: Context, place: string, redraw = false): Promise<void> {
  const site = ctx.ontology.site?.id;
  if (!ctx.api || !site) return;
  const key = coverageKey(ctx, place);
  coverage = { key, data: null };
  if (redraw) ctx.rerender(); // a refresh shows the skeleton while it loads (a first load already does)
  let data: Coverage | 'failed';
  try {
    data = await ctx.api.coverage(site, place);
  } catch {
    data = 'failed'; // the client showed why
  }
  if (coverage?.key === key) {
    coverage = { key, data };
    ctx.rerender();
  }
}

// The cards of detector templates and setpoint recommendations: from a file of their own, asked for as the
// page opens, beside the plant itself.
type Cards = typeof import('../lib/plant-cards.ts');
const askCards = fileOnDemand<Cards>('cards');
let cards: Cards | null = null;
let cardsAre: 'asked' | 'missing' | 'outdated' | null = null;
onRetry(() => {
  if (cardsAre === 'missing') cardsAre = null;
});

function loadCards(ctx: Context): void {
  if (cards || cardsAre) return;
  cardsAre = 'asked';
  askCards()
    .then(
      (made) => {
        cards = made;
        if (!made) cardsAre = 'outdated';
      },
      () => (cardsAre = 'missing'),
    )
    .finally(() => {
      if (routeOf(location.hash) === 'plant') ctx.rerender();
    });
}

function fromFile(
  ctx: Context,
  {
    title,
    lead,
    columns,
    loading,
    attrs,
  }: { title: string; lead: string; columns: number; loading: string; attrs: Record<string, string> },
  body: (cards: Cards) => string | null,
): string {
  if (!ctx.api || !ctx.ontology.site) return '';
  const said =
    cardsAre === 'missing'
      ? errorState({
          title: t('ui.couldNotBeLoaded', { what: title }),
          body: t('pages.failedBody'),
          retry: 'cards-retry', // the file alone: the page beside it works
          compact: true,
          level: 3,
        })
      : cardsAre === 'outdated'
        ? outdated(3)
        : ((cards && body(cards)) ?? skeleton.table(2, columns, loading));
  return card(`<div class="card-head"><h2>${esc(title)}</h2></div><p class="small soft">${esc(lead)}</p>${said}`, {
    attrs,
  });
}

const recsCard = (ctx: Context, asset: string, signals: SignalInfo[]): string =>
  fromFile(
    ctx,
    {
      title: t('plant.recs.title'),
      lead: t('plant.recs.lead'),
      columns: 4,
      loading: t('plant.recs.loading'),
      attrs: { 'data-recs': asset },
    },
    (c) => c.recsBody(ctx, asset, signals),
  );

const templatesCard = (ctx: Context, place: string): string =>
  fromFile(
    ctx,
    {
      title: t('plant.templates.title'),
      lead: t('plant.templates.lead'),
      columns: 5,
      loading: t('plant.templates.loading'),
      attrs: { 'data-templates': '' },
    },
    (c) => c.templatesBody(ctx, place),
  );

const GAP_LABEL: Record<CoverageGap, () => string> = {
  signal_nodes: () => t('plant.coverage.gap.signalNodes'),
  linked_tags: () => t('plant.coverage.gap.linkedTags'),
  detector: () => t('plant.coverage.gap.detector'),
  event_stream: () => t('plant.coverage.gap.eventStream'),
};

function coverageCard(ctx: Context, place: string): string {
  if (!ctx.ontology.site) return '';
  const shown = coverage?.key === coverageKey(ctx, place) ? coverage.data : null;
  const title = `<div class="card-head"><h2>${esc(t('plant.coverage.title'))}</h2></div>`;
  const hint = `<p class="small soft">${esc(t('plant.coverage.hint'))}</p>`;
  if (shown === 'failed')
    return card(`${title}${loadFailed(t('plant.coverage.title'), 3, true, partFailed(ctx))}`, {
      attrs: { 'data-coverage': '' },
    });
  if (!shown) {
    const machines = machinesUnder(ctx.graph, place).length;
    const more = machines > FIRST;
    const height = tall.get(tallKey(coverageKey(ctx, place)));
    return card(
      `${title}<p class="small held-line"></p>${skeleton.table(machines, 6, t('plant.coverage.loading'))}${more ? '<div class="phone-only held-button"></div>' : ''}${hint}`,
      {
        class: more ? 'first-rows' : undefined,
        attrs: { 'data-coverage': '', style: height ? `min-height:${height}px` : undefined },
      },
    );
  }
  if (!shown.machines.length)
    return card(`${title}<p class="small soft">${esc(t('plant.coverage.noMachines'))}</p>`, {
      attrs: { 'data-coverage': '' },
    });
  const rows = shown.machines
    .map((m) => {
      const gaps = m.missing.length
        ? m.missing.map((g) => `<span class="badge warn">${esc(GAP_LABEL[g]())}</span>`).join(' ')
        : `<span class="badge good">${esc(t('plant.coverage.complete'))}</span>`;
      // On a phone, "No detector" says a 0 too.
      const count = (n: number): string =>
        `<td${!n && m.missing.includes('detector') ? ' data-said' : ''}>${esc(fmt(n))}</td>`;
      const events = m.event_streams.length
        ? escTag(m.event_streams.map((e) => e.tag).join(', '))
        : `<span class="soft">${esc(t('plant.coverage.noEvents', { asset: m.asset }))}</span>`;
      return `<tr data-key="${esc(m.id)}">
          <td><a href="${placeLink(m.id)}" data-place="${esc(m.id)}">${esc(m.label)}</a></td>
          <td>${gaps}</td>
          <td>${esc(t('plant.coverage.signalsOf', { linked: m.signals, nodes: m.signal_nodes }))}</td>
          ${count(m.detectors)}
          ${count(m.models)}
          <td class="small">${events}</td>
        </tr>`;
    })
    .join('');
  const s = shown.totals;
  const more = shown.machines.length > FIRST;
  const whole = coverageWhole === coverageKey(ctx, place);
  return card(
    `${title}
      <p class="small soft" data-coverage-summary>${esc(t('plant.coverage.summary', { covered: s.covered, machines: s.machines }))}</p>
      ${table({
        headers: [
          t('plant.coverage.machine'),
          t('plant.coverage.missing'), // on a phone, beside the machine
          t('plant.coverage.signals'),
          t('plant.coverage.detectors'),
          t('plant.coverage.models'),
          t('plant.coverage.events'),
        ],
        rowsHtml: rows,
        stacks: true,
      })}
      ${more ? button(whole ? t('plant.coverage.showFirst', { count: FIRST }) : t('plant.coverage.showAll', { count: s.machines }), { size: 'sm', class: 'phone-only mb-2', attrs: { 'data-coverage-all': true, 'aria-expanded': String(whole) } }) : ''}
      ${hint}`,
    { class: more && !whole ? 'first-rows' : undefined, attrs: { 'data-coverage': '' } },
  );
}

const badge = (state: FloorItem['state'], count: number): string => {
  if (!count) return `<span class="badge good">${esc(t('plant.ok'))}</span>`;
  return `<span class="badge ${STATE_LABEL[state][0]}">${esc(t('plant.badge', { count, state }))}</span>`;
};

// A node's type in the page's language (the Ontology page keeps the model's own names).
const typeName = (type: string): string => t('plant.type', { type });

function placeCard(ctx: Context, graph: Graph, node: OntologyNode, items: FloorItem[] | null): string {
  const under = machinesUnder(graph, node.id);
  const machines = under.length;
  const empty = machines === 0;
  const what =
    node.type === 'Machine' || empty
      ? typeName(node.type)
      : `${typeName(node.type)} · ${t('plant.machines', { count: machines })}`;
  const { state, warnings } = items ? rollUp(graph, items, node.id, under) : { state: 'ok' as const, warnings: [] };
  // OK only what something watches (#654): without a detector a machine shows no warnings whatever happens.
  const on = under.map((id) => isWatched(ctx, graph, id));
  const quiet = on.filter((is) => is === false).length;
  const unwatched = machines > 0 && quiet === machines && !warnings.length;
  const doubt = items && !warnings.length ? notKnown(ctx, items) : null;
  const unknown = doubt !== null || (on.includes(null) && !warnings.length);
  const none = empty && !warnings.length; // nothing in it that could be OK
  const plain = !items || none || unwatched || unknown;
  const said = none
    ? `<span class="badge">${esc(t('plant.noMachines'))}</span>`
    : !items
      ? ''
      : unwatched
        ? `<span class="badge">${esc(t('floor.state.unwatched'))}</span>`
        : unknown
          ? `<span class="badge">${esc(t('floor.state.unknown'))}</span>`
          : badge(state, warnings.length);
  // Under it, on a line of its own that is there from the start.
  const more =
    none || !items
      ? ''
      : unwatched
        ? t('floor.noDetector')
        : unknown
          ? (doubt ?? '')
          : node.type !== 'Machine' && quiet
            ? t('plant.unwatched', { count: quiet, machines: fmt(machines) })
            : '';
  return `<a class="place-card s-${plain ? 'none' : state}" href="${placeLink(node.id)}" data-place="${esc(node.id)}"${unwatched ? ' data-unwatched' : ''}>
      <span class="small soft">${esc(what)}</span>
      <b>${esc(node.label)}</b>
      <span class="place-state">${said}</span>
      <span class="place-count small soft">${esc(more)}</span>
    </a>`;
}

const warningRow = (i: FloorItem, now: number, onMachine: boolean): string => {
  const [cls, label] = STATE_LABEL[i.state];
  const about = [
    onMachine ? '' : esc(i.machine),
    i.startedAt ? esc(when(i.startedAt, now)) : '',
    i.assignee ? esc(t('plant.hasIt', { name: i.assignee })) : '',
  ].filter(Boolean);
  return `<li class="plant-warning">
      <span><span class="badge ${cls}">${label}</span> <b class="mono">${esc(i.tag)}</b> <span class="small soft">${about.join(' · ')}</span></span>
      ${i.id.startsWith('demo-') ? '' : `<button class="btn sm" data-open-warning="${esc(i.id)}">${esc(t('plant.details'))}</button>`}
    </li>`;
};

// The first few, in their order, and the rest at a press, for as long as the page is open.
const URGENT = 3;
const whole = new Set<string>(); // the places whose every warning is shown
const placeKey = (ctx: Context, place: string): string => `${ctx.ontology.site?.id ?? ''}|${place}`;
function warningList(ctx: Context, items: FloorItem[], place: string, now: number, onMachine: boolean): string {
  const key = placeKey(ctx, place);
  const all = whole.has(key);
  const few = items.length <= URGENT;
  const more = few
    ? ''
    : `${button(all ? t('plant.fewerWarnings') : t('plant.allWarnings', { count: fmt(items.length) }), {
        size: 'sm',
        attrs: { 'data-all-warnings': place, 'aria-expanded': String(all) },
      })}${all ? '' : `<p class="on-paper small soft">${esc(t('plant.moreWarnings', { count: items.length - URGENT }))}</p>`}`;
  return `<ul class="plant-list">${(all ? items : items.slice(0, URGENT)).map((i) => warningRow(i, now, onMachine)).join('')}</ul>${more}`;
}
// While they load, as many rows as the place had last in this tab, or one.
const ROWS = 'plant-warnings';
const lastRows = (): Record<string, number> => {
  try {
    return JSON.parse(tab.getItem(ROWS) ?? '{}') as Record<string, number>;
  } catch {
    return {};
  }
};
function keepRows(ctx: Context, place: string, count: number): void {
  const [rows, key] = [lastRows(), placeKey(ctx, place)];
  if ((rows[key] ?? 0) !== count) tab.setItem(ROWS, JSON.stringify({ ...rows, [key]: count }));
}
function warningsComing(ctx: Context, place: string): string {
  const key = placeKey(ctx, place);
  const count = lastRows()[key] ?? 0;
  const rows = whole.has(key) ? count : Math.min(count, URGENT);
  return `${skeleton.list(Math.max(1, rows), t('plant.loading'))}${count > URGENT ? '<div class="warnings-more" aria-hidden="true"></div>' : ''}`;
}

const warningsBox = (bodyHtml: string, title: string, attr: string, checking = false): string =>
  `<div class="card" ${attr}><div class="card-head"><h2>${esc(title)}</h2>${checking ? `<span class="small soft grow" data-checking>${esc(t('floor.checking'))}</span>` : ''}<a class="btn sm" href="#/shopfloor${own ? '?plant=own' : ''}">${esc(t('plant.shopfloor'))}</a></div>${bodyHtml}</div>`;

// The warnings, links or detectors that couldn't be read (again), one at a time, the warnings first: in the card
// of open warnings (`short`), or above a page that has none.
function notRead(ctx: Context): { what: string; body: string; short: string } | null {
  const asOf = warningsAsOf(ctx);
  if (warningsUnread(ctx))
    return { what: t('warnings.title'), body: partFailed(ctx) ?? t('ui.loadFailedBody'), short: '' };
  if (asOf !== null && warningsFailed(ctx)) {
    const body = t('ui.asOf', { at: asOf, offline: cutOff(ctx) ? 'yes' : 'no' });
    return { what: t('warnings.title'), body, short: body };
  }
  if (linksFailed(ctx)) return { what: t('floor.links'), body: t('floor.linksBody'), short: t('plant.linksMissing') };
  if (detectorsUnread(ctx))
    return { what: t('floor.detectors'), body: t('floor.detectorsBody'), short: t('plant.watchedMissing') };
  return null;
}

// The open warnings of the place or machine shown (`on`: whether something watches it), the card there
// from the start, so that they push nothing down when they come: as rows, or what it means that there
// are none.
function warningsCard(
  ctx: Context,
  graph: Graph,
  items: FloorItem[] | null,
  id: string,
  on: boolean | null,
  now: number,
): string {
  // What couldn't be read is said in the card, which stays where it is: a notice above the page would push all of it.
  const note = notRead(ctx);
  const said = note
    ? `<div class="plant-note row gap-2 wrap small" role="alert"><div><b>${esc(t('ui.couldNotBeLoaded', { what: note.what }))}</b>${note.short ? `<div>${esc(note.short)}</div>` : ''}</div>${button(t('ui.tryAgain'), { size: 'sm', icon: 'refresh-cw', attrs: { 'data-reconnect': true } })}</div>`
    : '';
  const checking = isChecking(ctx);
  const box = (bodyHtml: string) =>
    warningsBox(`${bodyHtml}${said}`, t('plant.openWarnings'), 'data-warnings', checking);
  if (warningsUnread(ctx)) return box('');
  const onMachine = graph.nodes[id]?.type === 'Machine';
  const mine = items && rollUp(graph, items, id).warnings;
  if (mine && !linksUnread(ctx)) keepRows(ctx, id, mine.length);
  if (mine?.length) return box(warningList(ctx, mine, id, now, onMachine));
  const failed = linksFailed(ctx) || detectorsUnread(ctx);
  if (!mine || (on === null && !failed && !checking)) return box(warningsComing(ctx, id));
  const asOf = warningsAsOf(ctx);
  const none =
    notKnown(ctx, items ?? []) === ''
      ? esc(t('floor.state.unknown'))
      : asOf !== null
        ? esc(t('shopfloor.headline.unknown', { at: asOf }))
        : on === null
          ? esc(t(failed ? 'shopfloor.headline.unread' : 'floor.state.unknown'))
          : on
            ? esc(t('shopfloor.headline.none'))
            : onMachine // with what that means (#654)
              ? `<span class="row gap-2 wrap" data-unwatched><span class="badge">${esc(t('floor.state.unwatched'))}</span><span>${esc(t('plant.unwatchedMachine'))}</span></span>`
              : esc(t('shopfloor.headline.unwatched'));
  return box(`<div class="plant-none small soft">${none}</div>`);
}

const lostCard = (ctx: Context, items: FloorItem[], now: number, title: string): string =>
  items.length ? warningsBox(warningList(ctx, items, '', now, true), title, 'data-lost') : '';

const LINE = '<div class="small">\u00a0</div>'; // the room of the line that comes there
// `coming`: the links are still on their way.
const reading = (s: SignalInfo | undefined, now: number, coming: boolean): string => {
  if (!s || s.last_value === null || !s.last_at) return `<span class="soft">—</span>${coming ? LINE : ''}`;
  const v =
    typeof s.last_value === 'number' ? fmt(s.last_value, Math.abs(s.last_value) < 10 ? 2 : 1) : String(s.last_value);
  return `${esc(v)}${s.unit ? ` ${esc(s.unit)}` : ''}<div class="small soft one-line">${esc(when(s.last_at, now))}</div>`;
};

function signalsCard(ctx: Context, signals: OntologyNode[], now: number): string {
  if (!signals.length) return '';
  const catalogue = linkedSignals(ctx);
  const coming = linksUnread(ctx) && !linksFailed(ctx);
  const byNode = new Map(catalogue.flatMap((s) => (s.node_id ? [[s.node_id, s] as const] : [])));
  const shown = signals.map((n) => {
    const own = n.props['tag'];
    const s = byNode.get(n.id); // only a tag linked to this node: its own `tag` may be linked elsewhere
    const unit = n.props['unit'];
    return { n, s, tag: s?.tag ?? (typeof own === 'string' ? own : ''), unit: typeof unit === 'string' ? unit : '' };
  });
  const rows = shown
    .map(
      ({ n, s, tag, unit }) => `<tr>
          <td>${esc(n.label)}${tag ? `<div class="mono small soft">${escTag(tag)}</div>` : coming ? LINE : ''}</td>
          <td>${ctx.api ? reading(s, now, coming) : esc(unit)}</td>
          <td class="no-print">${s ? `<a class="btn sm" href="#/explorer?signal=${encodeURIComponent(s.id)}">${esc(t('plant.plot'))}</a>` : ''}</td>
        </tr>`,
    )
    .join('');
  const head = ctx.api ? t('plant.latestReading') : t('plant.unit');
  return `<div class="card"><div class="card-head"><h2>${esc(t('plant.signals'))}</h2></div>
      ${table({
        headers: [t('plant.signal'), head, { label: t('plant.plot'), srOnly: true }],
        rowsHtml: rows,
        stacks: true,
        class: 'reads',
      })}
      ${ctx.api ? `<p class="small soft">${esc(t('plant.linkHint'))}</p>` : ''}
    </div>`;
}

const list = (title: string, entries: string[]): string =>
  entries.length
    ? `<div class="card"><div class="card-head"><h2>${esc(title)}</h2></div><ul class="plant-list">${entries.join('')}</ul></div>`
    : '';

const item = (n: OntologyNode, extra = ''): string => `<li><span>${esc(n.label)}${extra}</span></li>`;

const placeItem = (n: OntologyNode): string =>
  HIERARCHY.includes(n.type)
    ? `<li><a href="${placeLink(n.id)}">${esc(n.label)}</a> <span class="small soft">${esc(typeName(n.type))}</span></li>`
    : item(n, ` <span class="small soft">${esc(typeName(n.type))}</span>`);

function machinePage(ctx: Context, graph: Graph, node: OntologyNode, items: FloorItem[] | null, now: number): string {
  const sheet = machineSheet(graph, node.id);
  const props = Object.entries(node.props);
  const facts = props.length
    ? `<dl class="plant-facts">${props.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join('')}</dl>`
    : '';
  // Each signal once, though two PLCs emit it or the machine also contains it.
  const signals = [
    ...new Map([...sheet.plcs.flatMap((p) => p.signals), ...sheet.signals].map((n) => [n.id, n])).values(),
  ];
  const prop = (n: OntologyNode, key: string) => {
    const v = n.props[key];
    return v === undefined ? '' : ` <span class="small soft">${esc(v)}</span>`;
  };
  const ids = new Set(signals.map((n) => n.id));
  const linked = linkedSignals(ctx).filter((s) => s.node_id !== null && ids.has(s.node_id));
  // What can be sized while it loads comes first, the card whose size can’t be told last.
  return `<div class="stack">${warningsCard(ctx, graph, items, node.id, isWatched(ctx, graph, node.id), now)}${lifeCard(ctx, node.id, true)}${timelineCard(ctx, node.id)}</div>
    <div class="plant-sheet">
      ${facts ? `<div class="card"><div class="card-head"><h2>${esc(t('plant.about'))}</h2></div>${facts}</div>` : ''}
      ${signalsCard(ctx, signals, now)}
      ${list(
        t('plant.controlledBy'),
        sheet.plcs.map((p) =>
          item(p.plc, `${prop(p.plc, 'protocol')} · ${esc(t('plant.plcSignals', { count: p.signals.length }))}`),
        ),
      )}
      ${list(
        t('plant.runs'),
        sheet.processes.map((p) =>
          item(
            p.process,
            p.materials.length
              ? ` <span class="small soft">${esc(t('plant.consumes', { materials: p.materials.map((m) => m.label).join(', ') }))}</span>`
              : '',
          ),
        ),
      )}
      ${list(
        t('plant.fedBy'),
        sheet.feedsFrom.map((n) => placeItem(n)),
      )}
      ${list(
        t('plant.feeds'),
        sheet.feedsTo.map((n) => placeItem(n)),
      )}
      ${list(
        t('plant.watchedBy'),
        sheet.models.map((n) => item(n, prop(n, 'version'))),
      )}
      ${list(
        t('plant.documents'),
        sheet.documents.map((n) => item(n)),
      )}
      ${list(
        t('plant.parts'),
        sheet.parts.map((n) => placeItem(n)),
      )}
    </div>
    <div class="stack mt-4">${recsCard(ctx, assetOf(node), linked)}${
      ctx.api && reaches(ctx, 'maintenance')
        ? `<p class="no-print">${linkButton(t('maintenance.ofMachine'), withQuery('#/maintenance', { asset: assetOf(node) }), { size: 'sm' })}</p>`
        : ''
    }</div>`;
}

function placePage(ctx: Context, graph: Graph, id: string, items: FloorItem[] | null, now: number): string {
  const inside = placesIn(graph, id);
  const on = machinesUnder(graph, id).map((m) => isWatched(ctx, graph, m));
  const watching = on.includes(true) || (on.includes(null) ? null : false);
  const cards = inside.length
    ? placeGrid(ctx, graph, inside, items)
    : card(
        emptyState({
          illustration: 'launch',
          compact: true,
          title: t('plant.emptyTitle'),
          body: t('plant.emptyBody'),
          action: reaches(ctx, 'ontology')
            ? linkButton(t('plant.openOntology'), nodeHref(id), { size: 'sm', icon: 'network' })
            : '',
        }),
      );
  // Where the plant opens and at its top: the machines in no place, and the open warnings no machine is
  // found for, which belong to no place either.
  const start = startPlace(graph);
  const top = id === start.id || parentPlace(graph, id) === null;
  const lost = items && top ? unplaced(items).warnings : [];
  return `${cards}${
    top && start.id
      ? looseCard(
          ctx,
          graph,
          start.loose.filter((m) => m !== id),
          items,
        )
      : ''
  }<div class="stack">${on.length ? warningsCard(ctx, graph, items, id, watching, now) : ''}${lostCard(ctx, lost, now, t(linksUnread(ctx) ? 'floor.notPlaced' : 'plant.unplaced'))}${ctx.api && inside.length ? coverageCard(ctx, id) + lifeCard(ctx, id) + templatesCard(ctx, id) : ''}</div>`;
}

const placeGrid = (ctx: Context, graph: Graph, ids: string[], items: FloorItem[] | null): string =>
  ids.length
    ? `<div class="place-grid">${ids.map((id) => placeCard(ctx, graph, graph.nodes[id] as OntologyNode, items)).join('')}</div>`
    : '';

const looseCard = (ctx: Context, graph: Graph, ids: string[], items: FloorItem[] | null): string =>
  ids.length
    ? card(`<div class="card-head"><h2>${esc(t('plant.loose'))}</h2></div>${placeGrid(ctx, graph, ids, items)}`, {
        class: 'mb-4',
        attrs: { 'data-loose': '' },
      })
    : '';

function searchResults(graph: Graph, query: string): string {
  if (!query.trim()) return '';
  const hits = findPlaces(graph, query);
  const rows = hits
    .map(
      (h) =>
        `<li><a href="${placeLink(h.id)}" data-place="${esc(h.id)}">${esc(h.label)}</a> <span class="small soft">${esc(typeName(h.type))}${h.path.length ? ` · ${esc(h.path.join(' › '))}` : ''}</span></li>`,
    )
    .join('');
  return `<div class="card" data-plant-results>${
    rows
      ? `<ul class="plant-list">${rows}</ul>`
      : emptyState({
          illustration: 'search',
          compact: true,
          title: t('plant.noMatch', { query: query.trim() }),
          body: t('plant.noMatchBody'),
        })
  }</div>`;
}

// The place the address names, or the one the page opens on.
const shownPlace = (ctx: Context): string | null => placeFromHash(location.hash) ?? startPlace(ctx.graph).id;

const view: View = {
  id: 'plant',
  get title() {
    return t('plant.title');
  },
  icon: 'factory',
  leaveSite: () => closeRecord('plant'),
  query: { read: () => undefined, write: plantQuery },
  crumbs: () => shownTrail,
  render(ctx) {
    own = !ctx.api;
    const ui = uiState(ctx);
    const graph = ctx.graph; // made afresh at each read: once for the whole page
    const start = startPlace(graph);
    // The place the URL names; with one site, the page opens on it. A plant that isn't here has none.
    const asked = placeFromHash(location.hash);
    const missing = ownMissing(ctx);
    const id = missing ? null : (asked ?? start.id);
    const node = id ? graph.nodes[id] : undefined;
    shownTrail = node ? trail(graph, node.id).map((n) => ({ label: n.label, href: placeLink(n.id) })) : [];
    const title = node?.label ?? t('plant.title');
    const kind = node ? typeName(node.type) : t('plant.hierarchy');
    const search = missing
      ? ''
      : `<form class="plant-search" data-plant-search role="search">
        <input name="q" type="search" placeholder="${esc(t('plant.searchPlaceholder'))}" aria-label="${esc(t('plant.searchLabel'))}" value="${esc(ui.query)}" autocomplete="off"${keyAttr('/')}>
      </form>`;
    const head = `${pageHead({
      eyebrow: t('plant.eyebrow', { kind }),
      title,
      actionsHtml: `<div class="row gap-2">${search}${ctx.api && !missing ? button(t('plant.refresh'), { attrs: { 'data-plant-refresh': true } }) : ''}</div>`,
    })}${plantSwitch(ctx, 'plant')}${missing || ctx.ontology.status === 'loading' ? '' : sampleNote(ctx)}`;
    if (ctx.api && ctx.ontology.status === 'loading')
      return `${head}<div class="card"${asked ? ' data-place-coming' : ''}>${skeleton.card(t('plant.loading'))}</div>`;
    if (ctx.api && ctx.ontology.status !== 'ready')
      return `${head}${isSample(ctx) ? sampleFailed() : apiUnreachable(ctx.ontology.error, { signIn: Boolean(ctx.auth.config?.enabled && !ctx.auth.signedIn) })}`;
    const note = notRead(ctx);
    const inCard = node && machinesUnder(graph, node.id).length > 0;
    const failed =
      note && !inCard
        ? card(
            errorState({
              title: t('ui.couldNotBeLoaded', { what: note.what }),
              body: note.body,
              retry: 'reconnect',
              compact: true,
              level: 2,
            }),
            { class: 'mb-4' },
          )
        : '';
    const results = `${searchResults(graph, ui.query)}${failed}`;
    if (missing || (own && asked && !node)) return `${head}${plantMissing('plant', own)}`;
    if (asked && !node) {
      const found = ctx.ontology.status === 'local' ? 'read' : looked?.id === asked ? looked.asked : 'not';
      return `${head}${results}${
        found === 'read'
          ? `<div class="card" role="alert"><p>${tHtml('plant.gone', { link: `<a href="#/plant">${esc(t('plant.startFromTop'))}</a>` })}</p></div>`
          : found === 'failed'
            ? card(
                errorState({
                  title: t('plant.placeFailed'),
                  body: t('errors.notRead'),
                  retry: 'place-retry',
                  level: 2,
                }),
              )
            : card(skeleton.card(t('plant.loading')))
      }`;
    }
    if (!start.tops.length && !start.loose.length)
      return `${head}${results}<div class="card"><p>${tHtml('plant.noPlaces', { link: `<a href="#/ontology">${esc(t('plant.ontology'))}</a>` })}</p></div>`;
    const items = floorItems(ctx, graph);
    const now = Date.now();
    if (!node) {
      const { tops, loose } = start;
      const cards = tops.length
        ? `${placeGrid(ctx, graph, tops, items)}${looseCard(ctx, graph, loose, items)}`
        : placeGrid(ctx, graph, loose, items);
      // Open warnings no machine is found for belong to no place: listed at the top, on their own.
      const lost = items ? unplaced(items).warnings : [];
      return `${head}${results}${cards}${lostCard(ctx, lost, now, t(linksUnread(ctx) ? 'floor.notPlaced' : 'plant.unplaced'))}`;
    }
    const body =
      node.type === 'Machine' ? machinePage(ctx, graph, node, items, now) : placePage(ctx, graph, node.id, items, now);
    // In a box of its own, or the page drawn in place would make its first card of the loading one, and move it.
    return `${head}${results}<div>${body}</div>`;
  },
  bind(root, ctx) {
    const ui = uiState(ctx);
    bindSwitch(root, ctx, 'plant');
    ensureFloor(ctx);
    if (ctx.api) loadCards(ctx);
    const asked = placeFromHash(location.hash);
    // A link from before the sample was here, to a place only this browser's plant has.
    if (asked && isSample(ctx) && ctx.ontology.status === 'ready' && !ctx.graph.nodes[asked] && !ownMissing(ctx)) {
      const { repo } = ctx.state;
      if (hasOwn(repo) && safeWorkingGraph(repo).graph.nodes[asked]) return location.replace(linkTo(asked, true));
    }
    if (asked && ctx.ontology.status === 'ready' && !ctx.graph.nodes[asked]) {
      if (looked?.id !== asked) looked = { id: asked, asked: 'not' };
      if (looked.asked === 'not') void lookAgain(ctx, looked, () => looked);
    }
    onAll(root, '[data-place-retry]', 'click', () => {
      looked = null;
      ctx.rerender();
    });
    onShown(() => cutOff(ctx) || refreshFloor(ctx));
    const form = root.querySelector<HTMLFormElement>('[data-plant-search]');
    const input = form?.querySelector<HTMLInputElement>('input');
    // The page renders again when the warnings or readings arrive: typing carries on in the new box.
    if (input && searching) {
      input.focus();
      input.setSelectionRange(input.value.length, input.value.length);
    }
    input?.addEventListener('focus', () => (searching = true), { signal: bound() });
    // A box taken away by a render keeps the search going; leaving it for elsewhere ends it.
    // (A render blurs the box while still taking it away: whether it went is known just after.)
    input?.addEventListener(
      'blur',
      () =>
        queueMicrotask(() => {
          if (input.isConnected) searching = false;
        }),
      { signal: bound() },
    );
    input?.addEventListener(
      'input',
      () => {
        ui.query = input.value; // kept at once, so any render shows what is typed
        clearTimeout(typing);
        typing = setTimeout(() => ctx.rerender(), 200);
      },
      { signal: bound() },
    );
    // Enter goes to the best match, without waiting for the list.
    form?.addEventListener(
      'submit',
      (e) => {
        e.preventDefault();
        clearTimeout(typing);
        const best = findPlaces(ctx.graph, input?.value ?? '', 1)[0];
        if (!best) return ctx.rerender();
        ui.query = '';
        searching = false;
        const to = placeLink(best.id);
        if (location.hash === to)
          ctx.rerender(); // already there: no hashchange to render it
        else location.hash = to;
      },
      { signal: bound() },
    );
    // Going to a place leaves the search behind.
    onAll(root, '[data-place]', 'click', () => {
      ui.query = '';
    });
    // The coverage of a place (not a machine), asked once per place.
    const place = root.querySelector<HTMLElement>('[data-coverage]') ? shownPlace(ctx) : null;
    onAll(root, '[data-coverage-all]', 'click', () => {
      const key = coverageKey(ctx, place ?? '');
      coverageWhole = coverageWhole === key ? '' : key;
      ctx.rerender();
      root.querySelector('[data-coverage-all]')?.scrollIntoView({ block: 'nearest' });
    });
    if (place && coverage?.key !== coverageKey(ctx, place)) void loadCoverage(ctx, place);
    if (place) cards?.bindTemplates(root, ctx, place, () => void loadCoverage(ctx, place, true));
    onAll(root, '[data-cards-retry]', 'click', () => {
      cardsAre = null;
      loadCards(ctx);
      ctx.rerender();
    });
    // Remaining life (T9.01): on a place and on a machine.
    const lifePlace = root.querySelector('[data-life]') ? shownPlace(ctx) : null;
    if (lifePlace && lifeWanted(ctx, lifePlace)) void loadLife(ctx, lifePlace);
    // The machine timeline (T10.01): on a machine.
    const machine = root.querySelector('[data-timeline]') ? shownPlace(ctx) : null;
    if (machine) bindTimeline(root, ctx, machine);
    // Setpoint recommendations (T11.02): on a machine.
    cards?.bindRecs(root, ctx);
    onAll(root, '[data-plant-refresh]', 'click', () => {
      refreshFloor(ctx);
      if (place) void loadCoverage(ctx, place, true);
      if (lifePlace) void loadLife(ctx, lifePlace, true);
      if (machine) void loadTimeline(ctx, machine, true);
    });
    onAll(root, '[data-all-warnings]', 'click', (el) => {
      const key = placeKey(ctx, el.dataset.allWarnings ?? '');
      if (!whole.delete(key)) whole.add(key);
      ctx.rerender();
    });
    onAll(root, '[data-open-warning]', 'click', (el) => openWarning(ctx, el.dataset.openWarning ?? ''));
  },
};

export default view;
