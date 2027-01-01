// The Work orders page's content (T9.02): what a person may do to a work order, how it is shown, a draft's
// form, and how early Tiles drafts them itself. Under the head js/views/work-orders.ts draws, and in a file
// of its own (js/page-work-orders.js), loaded when the page is opened (js/lib/pages.ts).
import type { WorkOrder, WorkOrderIn, WorkOrderStatus } from './api.ts';
import { onRetry, download, esc, escTag, onAction, onAll, onNavigate, onSubmit, routeOf } from './dom.ts';
import { dateTime, fromInput } from './format.ts';
import { machineByAsset } from './graph-index.ts';
import { t, tHtml, type MessageKey } from './i18n.ts';
import { confirmDialog } from './overlay.ts';
import { placeLink } from './plant.ts';
import { needsServer, partFailed } from './sample.ts';
import type { Graph } from './types.ts';
import {
  apiUnreachable,
  badge,
  button,
  card,
  emptyState,
  field,
  input,
  loadFailed,
  select,
  skeleton,
  table,
  tabs,
} from './ui.ts';
import { draftHere, drafting, newDraft, SHOWS, type Draft, type Show } from './work-orders.ts';
import type { Context } from '../views/types.ts';

const STATUS: Record<WorkOrderStatus, MessageKey> = {
  draft: 'workOrders.status.draft',
  approved: 'workOrders.status.approved',
  exported: 'workOrders.status.exported',
  done: 'workOrders.status.done',
  cancelled: 'workOrders.status.cancelled',
};
export const statusLabel = (s: WorkOrderStatus): string => t(STATUS[s]);

const PRIORITY: Record<WorkOrder['priority'], MessageKey> = {
  low: 'workOrders.priority.low',
  medium: 'workOrders.priority.medium',
  high: 'workOrders.priority.high',
};
export const priorityLabel = (p: WorkOrder['priority']): string => t(PRIORITY[p]);

export type Action = 'approve' | 'done' | 'not_needed' | 'cancel';

// What `role` may do to a work order now: engineers and admins act; a draft is approved by someone
// other than its drafter, admins included.
export function actionsFor(o: Pick<WorkOrder, 'status' | 'mine'>, role: string | null): Action[] {
  if (role !== 'engineer' && role !== 'admin') return [];
  if (o.status === 'draft') return [...(o.mine ? [] : (['approve'] as const)), 'cancel'];
  if (o.status === 'approved' || o.status === 'exported') return ['done', 'not_needed', 'cancel'];
  return [];
}

// Where it is and where it came from, each with its way there: the machine, the warning, the component's
// readings.
export function sourceHtml(o: WorkOrder, graph: Graph): string {
  const machine = o.asset && machineByAsset(graph, o.asset);
  // One that is gone has no page to go to.
  const link = (href: string, tag: string | null): string =>
    tag && id ? `<a href="${esc(href)}">${escTag(tag)}</a>` : escTag(tag ?? '');
  const id = encodeURIComponent((o.source === 'warning' ? o.warning_id : o.signal_id) ?? '');
  const from =
    o.source === 'warning'
      ? tHtml('workOrders.from.warning', { tag: link(`#/warnings?show=all&warning=${id}`, o.warning_tag) })
      : o.source === 'remaining_life'
        ? tHtml('workOrders.from.component', { tag: link(`#/explorer?signal=${id}`, o.signal_tag) })
        : esc(t('workOrders.from.manual'));
  const at = o.asset && (machine ? `<a href="${esc(placeLink(machine))}">${esc(o.asset)}</a>` : esc(o.asset));
  return [at, from].filter(Boolean).join(' · ');
}

// Each action's name for a screen reader, naming the work order it acts on.
export const ACTION_NAMED: Record<Action, MessageKey> = {
  approve: 'workOrders.action.approveNamed',
  done: 'workOrders.action.doneNamed',
  not_needed: 'workOrders.action.notNeededNamed',
  cancel: 'workOrders.action.cancelNamed',
};

interface Ui {
  show: Show;
}
const uiState = (ctx: Context) => ctx.ui<Ui>('work-orders', { show: 'open' });

let listing: { key: string; items: WorkOrder[] | null | 'failed' } | null = null;
let listed = false; // a list has been shown on this visit: what is below it waits, so as not to be moved by it
let asked = 0; // only the latest request's answer is shown
// The work order just acted on, and where it was in the list and on the screen: once the list is drawn again the
// focus goes to it, still there. `y` is null for one just drafted, which comes into view instead.
let acted: { number: number; at: number; y: number | null } | null = null;
let visit = 0; // an answer that comes after its page was left moves nothing on the next visit
// A row that has left the list fades out first, inert (js/lib/micro.ts): it isn't one to go to.
const rowOf = (root: ParentNode, number: number): HTMLElement | null =>
  root.querySelector<HTMLElement>(`[data-work-orders] tr[data-key="${number}"]:not([inert])`);
// Whether Tiles drafts work orders for components nearing their wear limit (per site).
let policy: { site: string; leadDays: number | null | undefined } | null = null;

const siteId = (ctx: Context): string | null => ctx.ontology.site?.id ?? null;
const listKey = (ctx: Context): string => `${siteId(ctx) ?? ''}|${uiState(ctx).show}`;
const canEdit = (ctx: Context): boolean => ctx.ontology.role === 'engineer' || ctx.ontology.role === 'admin';

// Others approve and close them meanwhile: each visit asks afresh.
onNavigate((hash) => {
  if (routeOf(hash) !== 'work-orders') {
    asked++; // an answer still on its way is for a page that has gone
    visit++;
    listing = null;
    listed = false;
    policy = null;
    acted = null;
  }
});

onRetry(() => {
  if (listing?.items === 'failed') listing = null;
});

async function load(ctx: Context): Promise<void> {
  const site = siteId(ctx);
  if (!ctx.api || !site) return;
  const key = listKey(ctx);
  const mine = ++asked;
  // Read again, what is there stays until the answer, so the page keeps its height and the reader their place.
  if (listing?.key !== key) listing = { key, items: null };
  let items: WorkOrder[] | 'failed';
  try {
    items = await ctx.api.workOrders.list(site, uiState(ctx).show);
  } catch {
    items = 'failed'; // the client showed why
  }
  if (mine !== asked) return;
  listing = { key, items };
  listed = true;
  ctx.rerender();
}

// Something changed on the list: shown at once, then read again, if this page is still open (else its next
// visit reads it).
function readAgain(ctx: Context): void {
  if (!listing) return;
  if (listing.key === listKey(ctx)) void load(ctx);
  ctx.rerender();
}

const OPEN: readonly WorkOrderStatus[] = ['draft', 'approved', 'exported'];
// A work order as it is now, in the list where it belongs there, and the focus on it, or on the next one when
// it has left.
function put(ctx: Context, o: WorkOrder): void {
  const items = listing?.key === listKey(ctx) ? listing.items : null;
  if (!listing || !Array.isArray(items)) return;
  const at = items.findIndex((x) => x.number === o.number);
  const { show } = uiState(ctx);
  const stays = show === 'all' || o.status === show || (show === 'open' && OPEN.includes(o.status));
  const now = stays ? [o] : [];
  listing = { ...listing, items: at < 0 ? [...now, ...items] : items.flatMap((x, i) => (i === at ? now : [x])) };
}

function focusActed(root: ParentNode, ctx: Context): void {
  if (!acted || listing?.key !== listKey(ctx) || !Array.isArray(listing.items)) return;
  const { number, at, y } = acted;
  acted = null;
  const rows = [...root.querySelectorAll<HTMLElement>('[data-work-orders] tbody tr:not([inert])')];
  const to =
    rowOf(root, number) ??
    rows[Math.min(at, rows.length - 1)] ??
    root.querySelector<HTMLElement>('[data-work-orders] h2');
  // Someone who has gone on elsewhere meanwhile stays there.
  const on = document.activeElement;
  if (y !== null && on && on !== document.body && !on.closest('[data-work-orders] tbody')) return;
  to?.focus({ preventScroll: true });
  if (y === null) to?.scrollIntoView({ block: 'nearest' });
  // Its new words can make the columns narrower, and every row above it taller. One fading out is soon gone.
  else if (to) {
    const going = to.previousElementSibling;
    const gone = going?.hasAttribute('inert') ? going.getBoundingClientRect().height : 0;
    scrollBy({ top: to.getBoundingClientRect().top - gone - y, behavior: 'instant' });
  }
}

const PRIORITIES = (): [WorkOrder['priority'], string][] =>
  (['high', 'medium', 'low'] as const).map((p) => [p, priorityLabel(p)]);

function draftCard(ctx: Context): string {
  const d = draftHere(siteId(ctx));
  if (!d) return '';
  if (!canEdit(ctx))
    return card(`<p class="small soft">${esc(t('workOrders.draft.readOnly'))}</p>`, { attrs: { 'data-draft': '' } });
  const from =
    d.from === 'warning'
      ? t('workOrders.draft.fromWarning')
      : d.from === 'component'
        ? t('workOrders.draft.fromComponent')
        : t('workOrders.draft.byHand');
  return card(
    `<div class="card-head"><h2>${esc(t('workOrders.draft.title'))}</h2></div>
    <p class="small soft">${esc(from)}</p>
    <form id="work-order-form" class="stack gap-3">
      ${field(t('workOrders.field.title'), input({ name: 'title', value: d.title, attrs: { required: true, maxlength: '200' } }))}
      ${field(t('workOrders.field.description'), `<textarea name="description" rows="3" maxlength="4000">${esc(d.description)}</textarea>`)}
      ${d.from === 'manual' ? field(t('workOrders.field.asset'), input({ name: 'asset', value: d.asset, attrs: { maxlength: '100' } }), { hint: t('workOrders.field.assetHint') }) : ''}
      <div class="row gap-3 wrap">
        ${field(t('workOrders.field.priority'), select('priority', PRIORITIES(), d.priority))}
        ${field(t('workOrders.field.due'), input({ name: 'due', type: 'datetime-local', value: d.due, attrs: { max: '9999-12-31T23:59', 'data-api': 'due_at' } }))}
      </div>
      <div class="row gap-2">
        ${button(t('workOrders.draft.submit'), { type: 'submit', variant: 'primary' })}
        ${button(t('workOrders.draft.discard'), { variant: 'ghost', attrs: { 'data-draft-discard': '' } })}
      </div>
    </form>`,
    { attrs: { 'data-draft': '' } },
  );
}

const ACTION_LABEL: Record<Action, () => string> = {
  approve: () => t('workOrders.action.approve'),
  done: () => t('workOrders.action.done'),
  not_needed: () => t('workOrders.action.notNeeded'),
  cancel: () => t('workOrders.action.cancel'),
};

function statusCell(o: WorkOrder, canEditNow: boolean): string {
  const who =
    o.status === 'draft'
      ? t('workOrders.by.drafted', { name: o.drafted_by, when: dateTime(o.drafted_at) })
      : o.status === 'approved'
        ? t('workOrders.by.approved', { name: o.approved_by ?? '', when: dateTime(o.approved_at ?? o.drafted_at) })
        : o.status === 'exported'
          ? t('workOrders.by.exported', { file: o.export_ref ?? '' })
          : o.outcome === 'not_needed'
            ? t('workOrders.by.notNeeded')
            : '';
  const tone = o.status === 'draft' ? 'warn' : o.status === 'cancelled' ? '' : 'good';
  const note = o.outcome_note ? ` <span class="small soft">${esc(o.outcome_note)}</span>` : '';
  const again =
    o.export_ref && o.status !== 'cancelled' && canEditNow
      ? `<div class="no-print">${button(t('workOrders.again'), { size: 'sm', variant: 'ghost', attrs: { 'data-work-orders-again': o.export_ref, 'aria-label': t('workOrders.againNamed', { file: o.export_ref }) } })}</div>`
      : '';
  return `${badge(statusLabel(o.status), tone)}${who ? `<div class="small soft">${esc(who)}</div>` : ''}${note}${again}`;
}

async function loadPolicy(ctx: Context): Promise<void> {
  const site = siteId(ctx);
  if (!ctx.api || !site) return;
  policy = { site, leadDays: undefined };
  let leadDays: number | null | undefined;
  try {
    leadDays = (await ctx.api.workOrders.policy(site)).lead_days;
  } catch {
    leadDays = undefined; // the client showed why; the card says nothing
  }
  if (policy?.site !== site) return;
  policy = { site, leadDays };
  ctx.rerender();
}

// Drafting by Tiles: admins set how many days before a component's predicted wear limit.
function policyCard(ctx: Context): string {
  const shown = policy?.site === siteId(ctx) ? policy.leadDays : undefined;
  if (shown === undefined) return '';
  const now = shown === null ? t('workOrders.auto.off') : t('workOrders.auto.on', { count: shown });
  if (ctx.ontology.role !== 'admin')
    return card(`<p class="small soft m-0">${esc(now)}</p>`, { attrs: { 'data-auto-drafts': '' } });
  return card(
    `<form id="auto-drafts" class="stack gap-1">
      <div class="auto-drafts">
      <label class="field" for="auto-lead">${esc(t('workOrders.auto.label'))}</label>
      ${input({ name: 'leadDays', type: 'number', value: shown === null ? '' : String(shown), attrs: { id: 'auto-lead', min: '1', max: '365', step: '1', 'aria-describedby': 'auto-lead-hint' } })}
      <span class="small soft" id="auto-lead-hint">${esc(t('workOrders.auto.hint'))}</span>
      ${button(t('workOrders.auto.save'), { type: 'submit', attrs: needsServer(ctx) })}
      </div>
      <p class="small soft m-0">${esc(now)}</p>
    </form>`,
    { attrs: { 'data-auto-drafts': '' } },
  );
}

function listCard(ctx: Context): string {
  const ui = uiState(ctx);
  const filter = tabs({
    label: t('workOrders.show'),
    items: SHOWS.map(
      (s) =>
        [
          s,
          s === 'open' ? t('workOrders.show.open') : s === 'all' ? t('workOrders.show.all') : statusLabel(s),
        ] as const,
    ),
    current: ui.show,
    data: 'work-orders-show',
  });
  const tools = canEdit(ctx)
    ? `<div class="row gap-2 wrap no-print">
        ${button(t('workOrders.byHand'), { size: 'sm', icon: 'plus', attrs: { 'data-draft-manual': '' } })}
        ${button(t('workOrders.export'), { size: 'sm', variant: 'primary', icon: 'download', attrs: { 'data-work-orders-export': '' } })}
      </div>`
    : '';
  const head = `<div class="card-head wrap gap-2"><h2 tabindex="-1">${esc(t('workOrders.list'))}</h2>${tools}</div>${filter}`;
  const shown = listing?.key === listKey(ctx) ? listing.items : null;
  if (shown === 'failed')
    return card(`${head}${loadFailed(t('workOrders.list'), 3, false, partFailed(ctx))}`, {
      attrs: { 'data-work-orders': '' },
    });
  if (!shown)
    return card(`${head}${skeleton.table(3, 5, t('workOrders.loading'))}`, { attrs: { 'data-work-orders': '' } });
  if (!shown.length)
    return card(
      `${head}${emptyState({ illustration: 'inbox', title: t('workOrders.empty.title'), body: t('workOrders.empty.body'), compact: true })}`,
      { attrs: { 'data-work-orders': '' } },
    );
  const role = ctx.ontology.role;
  const rows = shown
    .map((o) => {
      const actions = actionsFor(o, role)
        .map((a) =>
          button(ACTION_LABEL[a](), {
            size: 'sm',
            variant: a === 'approve' ? 'primary' : a === 'cancel' ? 'ghost' : undefined,
            attrs: {
              'data-work-order-act': a,
              'data-number': String(o.number),
              'aria-label': t(ACTION_NAMED[a], { number: o.number }),
            },
          }),
        )
        .join('');
      const own =
        o.status === 'draft' && o.mine && canEdit(ctx)
          ? `<div class="small soft">${esc(t('workOrders.ownDraft'))}</div>`
          : '';
      return `<tr data-key="${o.number}" tabindex="-1">
        <td class="mono">${o.number}</td>
        <td><b>${esc(o.title)}</b><div class="small soft order-source">${sourceHtml(o, ctx.graph)}</div>${o.description ? `<div class="small">${esc(o.description)}</div>` : ''}</td>
        <td>${esc(priorityLabel(o.priority))}</td>
        <td class="order-due">${o.due_at ? esc(dateTime(o.due_at)) : '–'}</td>
        <td>${statusCell(o, canEdit(ctx))}</td>
        <td class="no-print"><div class="row gap-1 wrap">${actions}</div>${own}</td>
      </tr>`;
    })
    .join('');
  return card(
    `${head}${table({
      headers: [
        t('workOrders.col.number'),
        t('workOrders.col.title'),
        t('workOrders.col.priority'),
        t('workOrders.col.due'),
        t('workOrders.col.status'),
        { label: t('workOrders.col.actions'), srOnly: true },
      ],
      rowsHtml: rows,
      stacks: { name: 1 }, // the title
    })}`,
    { attrs: { 'data-work-orders': '' } },
  );
}

function readDraft(form: HTMLFormElement, d: Draft): Draft {
  const data = new FormData(form);
  const text = (name: string): string => String(data.get(name) ?? '');
  return {
    ...d,
    title: text('title'),
    description: text('description'),
    priority: (text('priority') as WorkOrder['priority']) || 'medium',
    due: text('due'),
    asset: text('asset'),
  };
}

export function render(ctx: Context): string {
  const o = ctx.ontology;
  if (o.status === 'loading') return card(skeleton.table(3, 5));
  if (o.status !== 'ready')
    return apiUnreachable(o.error, { signIn: Boolean(ctx.auth.config?.enabled && !ctx.auth.signedIn) });
  return `<div class="stack gap-4">${draftCard(ctx)}${listCard(ctx)}${listed ? policyCard(ctx) : ''}</div>`;
}

export function bind(root: ParentNode, ctx: Context): void {
  if (!ctx.api || ctx.ontology.status !== 'ready') return;
  if (listing?.key !== listKey(ctx)) void load(ctx);
  focusActed(root, ctx);
  if (policy?.site !== siteId(ctx)) void loadPolicy(ctx);
  onSubmit(root, '#auto-drafts', (form) => {
    const site = siteId(ctx);
    if (!site || !ctx.api) return;
    const raw = String(new FormData(form).get('leadDays') ?? '').trim();
    const leadDays = raw === '' ? null : Number(raw);
    return ctx.api.workOrders.setPolicy(site, leadDays).then(
      (saved) => {
        if (policy?.site === site) policy = { site, leadDays: saved.lead_days };
        ctx.toast(t('workOrders.auto.saved'));
        ctx.rerender();
      },
      () => undefined, // the client showed why
    );
  });
  onAll(root, '[data-work-orders-show]', 'click', (el) => {
    uiState(ctx).show = (el.dataset.workOrdersShow as Show | undefined) ?? 'open';
    ctx.rerender();
  });
  onAll(root, '[data-draft-manual]', 'click', () => {
    drafting.now = newDraft(siteId(ctx), 'manual');
    ctx.rerender();
  });
  onAll(root, '[data-draft-discard]', 'click', () => {
    drafting.now = null;
    ctx.rerender();
  });
  onSubmit(root, '#work-order-form', (form) => {
    const site = siteId(ctx);
    const here = draftHere(siteId(ctx));
    if (!site || !ctx.api || !here) return;
    const d = (drafting.now = readDraft(form, here));
    const body: WorkOrderIn = {
      source: d.from === 'warning' ? 'warning' : d.from === 'component' ? 'remaining_life' : 'manual',
      warning_id: d.from === 'warning' ? d.id : null,
      signal_id: d.from === 'component' ? d.id : null,
      asset: d.from === 'manual' ? d.asset.trim() || null : null,
      title: d.title.trim(),
      description: d.description.trim(),
      priority: d.priority,
      due_at: d.due ? new Date(fromInput(d.due)).toISOString() : null,
    };
    const mine = visit;
    return ctx.api.workOrders.draft(site, body).then(
      (made) => {
        if (drafting.now === d) drafting.now = null; // not another begun since
        ctx.toast(t('workOrders.drafted', { number: made.number }));
        if (mine === visit) {
          uiState(ctx).show = 'open';
          put(ctx, made);
          acted = { number: made.number, at: 0, y: null };
        }
        readAgain(ctx);
      },
      () => undefined, // the client showed why
    );
  });
  onAction(root, '[data-work-order-act]', async (el) => {
    const site = siteId(ctx);
    const api = ctx.api;
    const n = Number(el.dataset.number);
    const act = el.dataset.workOrderAct as Action | undefined;
    if (!site || !api || !n || !act) return;
    if (act === 'cancel') {
      const sure = await confirmDialog({
        title: t('workOrders.cancel.title', { number: n }),
        body: t('workOrders.cancel.body'),
        confirm: t('workOrders.action.cancel'),
        cancel: t('workOrders.cancel.keep'),
        tone: 'danger',
      });
      if (!sure) return;
    }
    const mine = visit;
    const done =
      act === 'approve'
        ? api.workOrders.approve(site, n)
        : act === 'cancel'
          ? api.workOrders.cancel(site, n)
          : api.workOrders.outcome(site, n, act);
    return done.then(
      (o) => {
        ctx.toast(t('workOrders.changed', { number: o.number, status: statusLabel(o.status) }));
        const items = listing?.items;
        if (mine === visit)
          acted = {
            number: n,
            at: Array.isArray(items) ? items.findIndex((x) => x.number === n) : 0,
            y: rowOf(document, n)?.getBoundingClientRect().top ?? null,
          };
        put(ctx, o);
        readAgain(ctx);
      },
      () => undefined, // the client showed why
    );
  });
  onAction(root, '[data-work-orders-again]', (el) => {
    const site = siteId(ctx);
    const file = el.dataset.workOrdersAgain;
    if (!site || !ctx.api || !file) return;
    return ctx.api.workOrders.export(site, file).then(
      (out) => download(out.name, out.csv, 'text/csv'),
      () => undefined, // the client showed why
    );
  });
  onAction(root, '[data-work-orders-export]', (_el) => {
    const site = siteId(ctx);
    if (!site || !ctx.api) return;
    return ctx.api.workOrders.export(site).then(
      (out) => {
        download(out.name, out.csv, 'text/csv');
        ctx.toast(t('workOrders.exported', { count: out.numbers.length, file: out.name }));
        readAgain(ctx);
      },
      () => undefined, // the client showed why
    );
  });
}
