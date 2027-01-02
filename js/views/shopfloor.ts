import { announce, bound, esc, escTag, onAll, onNavigate, onShown, routeOf } from '../lib/dom.ts';
import type { WarningOutcome } from '../lib/api.ts';
import { OUTCOMES } from '../lib/warnings.ts';
import {
  CONTRAST_KEY,
  freshness,
  headline,
  floorBoard,
  outSince,
  subtitleOf,
  type BoardTile,
  type FloorItem,
} from '../lib/shopfloor.ts';
import { load, save } from '../lib/store.ts';
import { roughly, shortWhen } from '../lib/format.ts';
import { icon, type IconName } from '../lib/icons.ts';
import type { Graph } from '../lib/types.ts';
import {
  ensureFloor,
  fetchWarnings,
  floorItems,
  linksFailed,
  linksUnread,
  warningsAsOf,
  warningsUnread,
  listed,
  notKnown,
  pollFloor,
  PAGE,
  refreshFloor,
  STATE_LABEL,
  warningById,
  anyWatched,
  isWatched,
  isChecking,
  wasUnwatched,
  cutOff,
  detectorsUnread,
} from './floor-data.ts';
import type { Context, View } from './types.ts';
import { t, tHtml, type MessageKey } from '../lib/i18n.ts';
import { apiUnreachable, knownAt, errorState } from '../lib/ui.ts';
import { isSample, sampleFailed, sampleNote } from '../lib/sample.ts';
import { bindSwitch, ownMissing, plantMissing, plantQuery, plantSwitch } from '../lib/which-plant.ts';
import { openWarning } from './warnings.ts';
import { skeleton } from '../lib/ui.ts';

// The shopfloor view (T5.16): for a tablet on the line, read at arm's length and used with gloves.
// It shows the open warnings first, worst first, each with big buttons: take it, then resolve it
// with what it was. Then every machine of the site, coloured by its worst warning. It refreshes
// itself every 30 seconds. "Full view" hides the navigation for a tablet mounted on a machine.

interface Ui {
  resolving: string | null; // the warning whose outcome buttons are open
  taking: string | null; // the warning, someone else's, whose "take it from them?" is open
  full: boolean;
}

const uiState = (ctx: Context) => ctx.ui<Ui>('shopfloor', { resolving: null, taking: null, full: false });

const REFRESH_MS = 30_000;

let busy: string | null = null; // the warning a step is on its way for
// The headline shown, and the one screen readers were last told of: a change (a refresh) is announced.
let shownHeadline: { site: string | null; text: string } | null = null;
let toldHeadline: { site: string | null; text: string } | null = null;
let timer: ReturnType<typeof setInterval> | null = null;

const siteId = (ctx: Context): string | null => ctx.ontology.site?.id ?? null;

// The screen stays on while the page is shown (U5.08): a tablet on the line must not go dark
// between warnings. Asked again when the tab comes back (the browser lets it go when hidden).
let awake: WakeLockSentinel | null = null;
let waking = false; // asked, not answered: each render binds the page again
async function keepAwake(): Promise<void> {
  if (awake || waking || document.hidden || !('wakeLock' in navigator)) return;
  waking = true;
  try {
    const lock = await navigator.wakeLock.request('screen');
    awake = lock;
    lock.onrelease = () => {
      if (awake !== lock) return;
      awake = null;
      // Let go by the system while the page is still shown (a battery saver, say): ask again.
      if (routeOf(location.hash) === 'shopfloor') setTimeout(() => void keepAwake(), 1000);
    };
  } catch {
    awake = null; // not allowed (a low battery, a policy): the screen sleeps as usual
  } finally {
    waking = false;
  }
  // Left while it was asked for: let it go.
  if (awake && routeOf(location.hash) !== 'shopfloor') {
    void awake.release();
    awake = null;
  }
}

const contrast = (): boolean => load<boolean>(CONTRAST_KEY, false) === true;
// The system asks for more contrast: the page has it always, and no button to turn it off.
const systemContrast = (): boolean =>
  typeof matchMedia === 'function' && matchMedia('(prefers-contrast: more)').matches;

function stop(): void {
  if (timer !== null) clearInterval(timer);
  timer = null;
  document.body.classList.remove('floor-full', 'floor-contrast');
  void awake?.release();
  awake = null;
}

onNavigate((hash) => {
  if (routeOf(hash) !== 'shopfloor') {
    stop();
    shownHeadline = null;
    toldHeadline = null; // the next visit opens on its headline, unannounced
  }
});

function since(item: FloorItem, now: number): string {
  if (!item.startedAt) return '';
  return item.out
    ? esc(outSince(item.startedAt, now))
    : esc(
        t('shopfloor.backSince', {
          when: shortWhen(item.endedAt ?? item.startedAt, now),
          time: roughly(Math.max(0, Date.parse(item.endedAt ?? item.startedAt) - Date.parse(item.startedAt))),
        }),
      );
}

function actions(ctx: Context, item: FloorItem, ui: Ui): string {
  if (!ctx.api) return `<p class="small soft">${esc(t('shopfloor.noApi'))}</p>`;
  const role = ctx.ontology.role;
  if (role !== 'engineer' && role !== 'admin') return `<p class="small soft">${esc(t('shopfloor.viewer'))}</p>`;
  // Offline, a step can't be sent: its buttons wait (the line under the headline says why); Back
  // sends nothing, so it never waits for the network.
  const wait = busy !== null ? 'disabled' : '';
  const send = busy !== null || cutOff(ctx) ? 'disabled' : '';
  const label = (verb: MessageKey) =>
    t('shopfloor.actionLabel', { verb: t(verb), machine: item.machine, tag: item.tag });
  if (ui.resolving === item.id) {
    const outcome = (o: WarningOutcome, cls: string) =>
      `<button class="btn floor-btn ${cls}" data-outcome="${o}" data-id="${esc(item.id)}" ${send}>${OUTCOMES[o]}</button>`;
    return `<p class="floor-ask">${esc(t('shopfloor.whatWasIt'))}</p>
      <div class="floor-actions">
        ${outcome('true_alarm', 'danger')}${outcome('false_alarm', '')}${outcome('unknown', '')}
        <button class="btn floor-btn" data-cancel ${wait}>${esc(t('shopfloor.back'))}</button>
      </div>`;
  }
  // Taking a warning from a colleague asks first: a brushed button mustn't take it off them.
  if (ui.taking === item.id && item.assignee) {
    return `<p class="floor-ask">${esc(t('shopfloor.takeFrom', { name: item.assignee }))}</p>
      <div class="floor-actions">
        <button class="btn primary floor-btn" data-take="${esc(item.id)}" ${send}>${esc(t('shopfloor.yesTake'))}</button>
        <button class="btn floor-btn" data-cancel ${wait}>${esc(t('shopfloor.back'))}</button>
      </div>`;
  }
  const mine = item.assigneeId !== null && item.assigneeId === ctx.ontology.userId;
  const take =
    item.status === 'raised' && !item.assignee
      ? `<button class="btn primary floor-btn" data-take="${esc(item.id)}" aria-label="${esc(label('shopfloor.onIt'))}" ${send}>${esc(t('shopfloor.onIt'))}</button>`
      : mine
        ? ''
        : item.assignee
          ? `<button class="btn floor-btn" data-ask-take="${esc(item.id)}" aria-label="${esc(label('shopfloor.take'))}" ${send}>${esc(t('shopfloor.take'))}</button>`
          : `<button class="btn floor-btn" data-take="${esc(item.id)}" aria-label="${esc(label('shopfloor.take'))}" ${send}>${esc(t('shopfloor.take'))}</button>`;
  return `<div class="floor-actions">${take}
      <button class="btn floor-btn" data-resolve="${esc(item.id)}" aria-label="${esc(label('shopfloor.resolve'))}" ${send}>${esc(t('shopfloor.resolve'))}</button>
      <button class="btn floor-btn" data-open="${esc(item.id)}" aria-label="${esc(label('shopfloor.details'))}">${esc(t('shopfloor.details'))}</button>
    </div>`;
}

function card(ctx: Context, item: FloorItem, ui: Ui, now: number, unread: boolean): string {
  const [cls, label] = STATE_LABEL[item.state];
  // Where it is; a warning no machine is found for says so.
  const where = item.path.length
    ? esc(item.path.slice(-2).join(' › '))
    : item.machineId === null && !item.id.startsWith('demo-')
      ? esc(t(unread ? 'floor.notPlaced' : 'shopfloor.unplaced'))
      : '';
  // Its machine, then what is wrong; without a machine, what is wrong alone.
  const placed = item.machineId !== null || item.problem === null;
  const title = placed ? item.machine : item.problem;
  const sub = placed && item.problem === null ? subtitleOf(item) : item.tag;
  // Who has it, unless the badge already says nobody does.
  const who = item.assignee
    ? `<p>${tHtml('shopfloor.hasIt', { name: `<b>${esc(item.assignee)}</b>` })}</p>`
    : item.status === 'acknowledged'
      ? `<p>${esc(t('shopfloor.acknowledged'))}</p>`
      : item.state === 'out'
        ? `<p>${esc(t('shopfloor.nobody'))}</p>`
        : '';
  return `<article class="floor-card s-${item.state}" aria-label="${esc(`${item.machine}: ${label}`)}">
      <p class="floor-state"><span class="badge ${cls}">${label}</span> <span class="floor-where">${where}</span></p>
      <h2>${esc(title)}</h2>
      ${placed && item.problem ? `<p class="floor-what">${esc(item.problem)}</p>` : ''}
      <p>${since(item, now)}</p>
      ${who}
      <p class="floor-tag">${sub ? `<span class="mono">${escTag(sub)}</span> · ` : ''}${esc(item.detail)}</p>
      ${busy === item.id ? `<p class="small soft" role="status">${esc(t('shopfloor.sending'))}</p>` : ''}
      ${actions(ctx, item, ui)}
    </article>`;
}

function board(ctx: Context, graph: Graph, list: FloorItem[]): string {
  const unread = linksUnread(ctx);
  // While it checks, the line under the headline says from when: in the tiles it would take a line more.
  const known = notKnown(ctx, list);
  const doubt = known !== null && isChecking(ctx) ? '' : known;
  // Every machine, and the open warnings no machine is found for as a tile of their own, so the
  // board doesn't read as all clear while they are open; worst first.
  const tiles = floorBoard(graph, list);
  const none = tiles.every((tile) => tile.id === null);
  const onIt = (tile: BoardTile) => (tile.id === null ? true : isWatched(ctx, graph, tile.id));
  const isUnwatched = (tile: BoardTile) => tile.state === 'ok' && onIt(tile) === false;
  const draw = (some: BoardTile[]) =>
    some.length
      ? `<div class="floor-board">${some
          .map((tile) => {
            const [cls, label] = STATE_LABEL[tile.state];
            if (isUnwatched(tile))
              return `<div class="floor-tile" data-unwatched>
          <div class="floor-where">${esc(tile.path.join(' › '))}</div>
          <b>${esc(tile.label)}</b>
          <span><span class="badge">${esc(t('floor.state.unwatched'))}</span> <span class="small">${esc(t('floor.noDetector'))}</span></span>
        </div>`;
            if ((doubt !== null || onIt(tile) === null) && tile.state === 'ok')
              return `<div class="floor-tile">
          <div class="floor-where">${esc(tile.path.join(' › '))}</div>
          <b>${esc(tile.label)}</b>
          <span><span class="badge">${esc(t('floor.state.unknown'))}</span> <span class="small">${esc(doubt ?? '')}</span></span>
        </div>`;
            const count = esc(t('shopfloor.warnings', { count: tile.warnings }));
            const badge = `<span class="badge ${cls}">${esc(tile.state === 'ok' ? t('floor.state.ok') : label)}</span>`;
            return tile.id === null
              ? `<div class="floor-tile s-${tile.state}" data-floor-unplaced>
          <div class="floor-where">${esc(t(unread ? 'floor.notPlaced' : 'shopfloor.unplacedWhere'))}</div>
          <b>${esc(t(unread ? 'floor.state.unknown' : 'shopfloor.unplaced'))}</b>
          <span>${badge} <span class="small">${count}</span></span>
        </div>`
              : `<div class="floor-tile s-${tile.state}">
          <div class="floor-where">${esc(tile.path.join(' › '))}</div>
          <b>${esc(tile.label)}</b>
          <span>${badge} <span class="small">${count}</span></span>
        </div>`;
          })
          .join('')}</div>`
      : '';
  // The machines nothing watches fold away under those something does, so that these are found. They stay
  // folded while what is watched can't be read again, and the fold says so.
  const folds = (tile: BoardTile) => tile.state === 'ok' && tile.id !== null && wasUnwatched(ctx, graph, tile.id);
  const quiet = tiles.filter(folds);
  const rest = tiles.filter((tile) => !folds(tile));
  const still = quiet.every(isUnwatched);
  const html =
    quiet.length && rest.length
      ? `${draw(rest)}<details class="floor-quiet"><summary>${esc(t(still ? 'shopfloor.quiet' : 'shopfloor.quietBefore', { count: quiet.length }))}</summary>${draw(quiet)}</details>`
      : draw(tiles);
  return none ? `${html}<p class="small soft">${esc(t('shopfloor.noMachines'))}</p>` : html;
}

async function take(ctx: Context, id: string): Promise<void> {
  const site = siteId(ctx);
  const w = warningById(id);
  if (!ctx.api || !site || !w || busy) return;
  busy = id;
  ctx.rerender();
  try {
    if (w.status === 'raised') await ctx.api.warnings.acknowledge(site, id);
    const me = ctx.ontology.userId;
    if (me && w.assignee_id !== me) await ctx.api.warnings.assign(site, id, me);
    uiState(ctx).taking = null;
    // Without your user id (not known yet) it can only be acknowledged: say so.
    ctx.toast(t(me ? 'shopfloor.toast.yours' : 'shopfloor.toast.acknowledged', { tag: w.signal_tag }));
  } catch {
    // The client showed why; the list shows the warning as it is now.
  } finally {
    busy = null;
  }
  await fetchWarnings(ctx, true);
}

async function resolve(ctx: Context, id: string, outcome: WarningOutcome): Promise<void> {
  const site = siteId(ctx);
  if (!ctx.api || !site || busy) return;
  busy = id;
  ctx.rerender();
  try {
    await ctx.api.warnings.resolve(site, id, outcome);
    uiState(ctx).resolving = null;
    ctx.toast(t('warnings.done.resolvedAs', { outcome }));
  } catch {
    // The client showed why.
  } finally {
    busy = null;
  }
  await fetchWarnings(ctx, true);
}

const view: View = {
  id: 'shopfloor',
  get title() {
    return t('shopfloor.title');
  },
  icon: 'hard-hat',
  query: { read: () => undefined, write: plantQuery },
  render(ctx) {
    const ui = uiState(ctx);
    // A link's plant that isn't in this browser is nobody's here: the sample's name doesn't stand for it.
    const site = ownMissing(ctx) ? '' : (ctx.ontology.site?.name ?? (ctx.api ? '' : t('shopfloor.demoPlant')));
    const fullLabel = t(ui.full ? 'shopfloor.showNav' : 'shopfloor.fullView');
    // The icon over a short name: the headline needs the room.
    const tool = (name: IconName, label: string, attr: string, short = label) =>
      `<button class="btn floor-btn floor-tool" ${attr}${short === label ? '' : ` aria-label="${esc(label)}"`}>${icon(name, { size: 24 })}${esc(short)}</button>`;
    // What needs someone first; then whose floor it is and how fresh, with the sample's note; then the page's
    // own buttons, beside them where there is room. The note comes with the headline, which would push it down.
    const head = (status: string, note = true, line = '') => `<div class="floor-head">
        ${status}<div class="floor-line"><span class="soft">${esc(site)}</span>${line}${ownMissing(ctx) || !note ? '' : sampleNote(ctx)}</div>
        <div class="floor-tools">
          ${ctx.api ? tool('refresh-cw', t('shopfloor.refresh'), 'data-floor-refresh') : ''}
          ${systemContrast() ? '' : tool('contrast', t('shopfloor.contrast'), `data-floor-contrast aria-pressed="${contrast()}"`, t('shopfloor.contrastShort'))}
          ${tool(ui.full ? 'minimize' : 'maximize', fullLabel, `data-floor-full aria-pressed="${ui.full}"`, t(ui.full ? 'shopfloor.showNavShort' : 'shopfloor.fullView'))}
        </div>
      </div>${plantSwitch(ctx, 'shopfloor')}`;
    // The room of a headline of the usual length, so that the page doesn't move when it comes (#687).
    const roomy = (text: string) =>
      `<span>${esc(text)}</span><span class="floor-room" aria-hidden="true">${esc(t('shopfloor.headline.clear'))}</span>`;
    const coming = (text: string) => head(`<h1 class="floor-headline" tabindex="-1">${roomy(text)}</h1>`, false);
    if (ctx.api && ctx.ontology.status === 'loading')
      return `<div class="floor">${coming(t('shopfloor.loadingPage'))}</div>`;
    if (ctx.api && ctx.ontology.status !== 'ready')
      return `<div class="floor">${head(`<h1 tabindex="-1">${esc(t('shopfloor.title'))}</h1>`)}${isSample(ctx) ? sampleFailed() : apiUnreachable(ctx.ontology.error, { signIn: Boolean(ctx.auth.config?.enabled && !ctx.auth.signedIn), size: 'lg' })}</div>`;
    if (ownMissing(ctx))
      return `<div class="floor">${head(`<h1 tabindex="-1">${esc(t('shopfloor.title'))}</h1>`)}${plantMissing('shopfloor')}</div>`;
    // Never read: neither "all clear" nor machines marked OK (#587). It tries again by itself too.
    if (warningsUnread(ctx)) {
      const why = freshness({ ...listed(ctx), offline: cutOff(ctx) }, knownAt)?.text ?? '';
      return `<div class="floor">${head(`<h1 tabindex="-1">${esc(t('shopfloor.title'))}</h1>`)}<div class="card">${errorState({ title: t('ui.couldNotBeLoaded', { what: t('warnings.title') }), body: why, retry: 'reconnect', size: 'lg' })}</div></div>`;
    }
    const graph = ctx.graph; // made afresh at each read: once for the whole page
    const list = floorItems(ctx, graph);
    if (list === null)
      return `<div class="floor">${coming(t('shopfloor.title'))}<div class="card">${skeleton.list(3, t('shopfloor.loadingWarnings'))}</div></div>`;
    const now = Date.now();
    const watching = anyWatched(ctx, graph);
    const checking = isChecking(ctx);
    const { tone, text } = headline(list, warningsAsOf(ctx), watching, checking);
    const fresh =
      ctx.api && !isSample(ctx) ? freshness({ ...listed(ctx), offline: cutOff(ctx), checking }, knownAt) : null;
    // Read out when it turns old or offline (a live region there from the start), not every refresh.
    const alert = `<span class="sr-only" role="status" data-floor-alert>${fresh?.tone ? esc(fresh.text) : ''}</span>`;
    const updated = fresh
      ? `<div class="small ${fresh.tone ? 'floor-stale' : 'soft'}" data-floor-updated>${esc(fresh.text)}</div>${alert}`
      : ctx.api
        ? ''
        : `<div class="small soft">${esc(t('shopfloor.demoData'))}</div>`;
    // Not told while the detectors are on their way: the headline that follows is this visit's first. Nor that
    // it is checking, unless the page opened so (the heading read then): what it finds is news.
    if (checking ? !toldHeadline : watching !== null) shownHeadline = { site: siteId(ctx), text };
    // The room of what it will most likely say again, so that the page doesn't move when it does.
    const room = checking && !list.some((i) => i.state !== 'ok');
    const headlineHtml = room ? roomy(text) : esc(text);
    const status = `<h1 class="floor-headline ${tone}" tabindex="-1">${headlineHtml}</h1>`;
    const open = list.filter((i) => i.state !== 'ok');
    // A question about a warning that has left the floor (someone else resolved it) is dropped.
    if (ui.resolving && !open.some((i) => i.id === ui.resolving)) ui.resolving = null;
    if (ui.taking && !open.some((i) => i.id === ui.taking)) ui.taking = null;
    const more = listed(ctx).more ? `<p class="small soft">${esc(t('shopfloor.more', { count: PAGE }))}</p>` : '';
    const unread = linksUnread(ctx);
    const notice = (what: string, body: string) =>
      `<div class="card mb-4">${errorState({ title: t('ui.couldNotBeLoaded', { what }), body, retry: 'reconnect', compact: true, size: 'lg' })}</div>`;
    const failed = linksFailed(ctx)
      ? notice(t('floor.links'), t('floor.linksBody'))
      : detectorsUnread(ctx)
        ? notice(t('floor.detectors'), t('floor.detectorsBody'))
        : '';
    const cards = open.length
      ? `<div class="floor-cards">${open.map((i) => card(ctx, i, ui, now, unread)).join('')}</div>${more}`
      : '';
    return `<div class="floor">${head(status, true, updated)}${cards}
        <h2 class="floor-section">${esc(t('shopfloor.machines'))}</h2>${failed}${board(ctx, graph, list)}</div>`;
  },
  bind(root, ctx) {
    const ui = uiState(ctx);
    bindSwitch(root, ctx, 'shopfloor');
    document.body.classList.toggle('floor-full', ui.full);
    document.body.classList.toggle('floor-contrast', contrast() || systemContrast());
    void keepAwake();
    document.addEventListener('visibilitychange', () => void keepAwake(), { signal: bound() });
    onAll(root, '[data-floor-contrast]', 'click', () => {
      save(CONTRAST_KEY, !contrast());
      ctx.rerender();
    });
    // The first headline is the page's heading, read as the page opens; later ones are news.
    if (shownHeadline && shownHeadline.text !== toldHeadline?.text) {
      if (toldHeadline && toldHeadline.site === shownHeadline.site) announce(shownHeadline.text);
      toldHeadline = shownHeadline;
    }
    onAll(root, '[data-floor-full]', 'click', () => {
      ui.full = !ui.full;
      ctx.rerender();
    });
    if (!ctx.api) return;
    // Polls while the page is shown. An open question survives the refresh (it is UI state), unless
    // its warning has gone.
    const refresh = () => {
      if (routeOf(location.hash) !== 'shopfloor') return stop();
      if (busy || document.hidden || cutOff(ctx)) return;
      if (ctx.ontology.status === 'ready') pollFloor(ctx);
      // Started while the API was down (#587): the tablet comes up by itself, unless someone must sign in.
      else if (ctx.ontology.status === 'error' && !(ctx.auth.config?.enabled && !ctx.auth.signedIn))
        ctx.ontology.reconnect();
    };
    timer ??= setInterval(refresh, REFRESH_MS);
    onShown(refresh); // hidden, it wasn't polled
    if (ctx.ontology.status !== 'ready') return;
    ensureFloor(ctx);

    onAll(root, '[data-floor-refresh]', 'click', () => refreshFloor(ctx));
    onAll(root, '[data-take]', 'click', (el) => void take(ctx, el.dataset.take ?? ''));
    onAll(root, '[data-ask-take]', 'click', (el) => {
      Object.assign(ui, { taking: el.dataset.askTake ?? null, resolving: null });
      ctx.rerender();
    });
    onAll(root, '[data-resolve]', 'click', (el) => {
      Object.assign(ui, { resolving: el.dataset.resolve ?? null, taking: null });
      ctx.rerender();
    });
    onAll(root, '[data-cancel]', 'click', () => {
      Object.assign(ui, { resolving: null, taking: null });
      ctx.rerender();
    });
    onAll(root, '[data-outcome]', 'click', (el) => {
      const id = el.dataset.id;
      const outcome = el.dataset.outcome as WarningOutcome | undefined;
      if (id && outcome) void resolve(ctx, id, outcome);
    });
    onAll(root, '[data-open]', 'click', (el) => openWarning(ctx, el.dataset.open ?? ''));
  },
};

export default view;
