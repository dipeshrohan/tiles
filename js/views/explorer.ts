import { ux } from '../lib/analytics.ts';
import { esc, field, fmt, onAll, onSubmit, bound } from '../lib/dom.ts';
import type { SignalInfo, SignalSeries, WarningInfo } from '../lib/api.ts';
import { fitBox, gapFor, lineChart, num, TIME_CHART, timeAt, timeChart, toPoints } from '../lib/svg.ts';
import {
  AGAINST,
  align,
  bucketsFor,
  offsetLabel,
  otherRange,
  overlap,
  summarise,
  type Against,
  type Summary,
} from '../lib/compare.ts';
import { morph } from '../lib/morph.ts';
import { bindDraft, draftForm, insightLink, readDraft, seriesDraft, when, type DraftText } from '../lib/insights.ts';
import { parseLimit, wearBlock, wearPlan } from '../lib/wear.ts';
import type { WearCheckResult } from '../lib/api.ts';
import { catalogue } from './signals.ts';
import type { Context, View } from './types.ts';
import {
  apiUnreachable,
  button,
  card,
  field as labelled,
  needsApi,
  pageHead,
  select,
  skeleton,
  loadFailed,
  tabs,
} from '../lib/ui.ts';
import { keyAttr } from '../lib/shortcuts.ts';
import { t, tHtml } from '../lib/i18n.ts';
import {
  date,
  dateTime,
  duration as lengthOfTime,
  fromInput,
  inputValue,
  zonedParts,
  zonedTime,
  upTo,
} from '../lib/format.ts';
import { isSample, latestOf, rangeRefused, sampleFailed, sampleNote, sampleWeeks, sinceLink } from '../lib/sample.ts';
import { bindReadsAs, datedField, datedInput, readsAsOutput } from '../lib/date-fields.ts';

// Data Explorer (T2.10): plot any of the site's signals over a time range. The API downsamples
// long ranges into buckets (average, minimum and maximum), so a year plots as fast as an hour;
// drag across a chart to zoom in.

const MAX_SIGNALS = 8;
const POINTS = 900; // about one per pixel of a chart
const HOUR = 3_600_000;
const PRESETS = { '1h': HOUR, '24h': 24 * HOUR, '7d': 7 * 24 * HOUR, '30d': 30 * 24 * HOUR } as const;
type Preset = keyof typeof PRESETS | 'data';

export interface Picked {
  id: string;
  tag: string;
  unit: string | null;
  last_at: string | null;
}

export interface Range {
  from: string; // ISO times; `to` is excluded
  to: string;
}

// Compare mode (U5.09): one signal against another range of itself, or two signals.
export interface Compare {
  mode: 'off' | 'ranges' | 'signals';
  signal: string | null; // ranges: the signal
  against: Against;
  start: string | null; // ranges, custom: where the other range starts
  a: string | null; // signals: the two compared
  b: string | null;
}
const NO_COMPARE: Compare = { mode: 'off', signal: null, against: 'week', start: null, a: null, b: null };
const AGAINSTS = Object.keys(AGAINST) as Against[];

interface Ui {
  picked: Picked[];
  range: Range | null;
  compare?: Compare;
  weeks?: number | null; // the sample's: how far its times were moved on when the range was set
  zoomedFrom?: Range | null; // the range before dragging to zoom in (U5.03): Reset zoom goes back
  catalogue: string; // the catalogue `picked` belongs to
}

const ui = (ctx: Context): Ui =>
  // Every field named: a reload brings back those only.
  ctx.ui<Ui>('explorer', {
    picked: [],
    range: null,
    zoomedFrom: null,
    compare: { ...NO_COMPARE },
    catalogue: '',
    weeks: null,
  });

let latestLoad = 0; // charts from an earlier load are dropped
let latestFind = 0;
let findTimer: ReturnType<typeof setTimeout> | undefined;
let searchText = '';
let saving: { key: string; text: DraftText } | null = null; // the insight being saved from the charts
let savingBusy = false; // its POST is on its way
// Each picked chart's wear check (T3.13): the choices typed, and the result for the range and
// choices it ran with. Running one redraws only its own section, not the charts.
interface WearState {
  direction: 'either' | 'up' | 'down';
  limit: string;
  busy: boolean;
  refused: { key: string; html: string } | null; // the sample's: why not over this range
  result: { key: string; data: WearCheckResult; limit: number | null } | null;
}
const wearStates = new Map<string, WearState>();
const wearOf = (id: string): WearState => {
  let w = wearStates.get(id);
  if (!w) wearStates.set(id, (w = { direction: 'either', limit: '', busy: false, refused: null, result: null }));
  return w;
};
const wearKey = (id: string, range: Range | null, w: WearState): string =>
  JSON.stringify([id, range, w.direction, w.limit.trim()]);

function wearForm(id: string): string {
  const w = wearOf(id);
  const option = (v: WearState['direction'], text: string) =>
    `<option value="${v}" ${w.direction === v ? 'selected' : ''}>${text}</option>`;
  return `<form class="row gap-2 wrap items-end" data-wear-form="${esc(id)}">
      <label class="field">${esc(t('explorer.wear.moves'))}<select name="direction">${option('either', t('explorer.wear.either'))}${option('up', t('explorer.wear.up'))}${option('down', t('explorer.wear.down'))}</select></label>
      <label class="field">${esc(t('explorer.wear.limit'))}<input type="text" name="limit" inputmode="decimal" value="${esc(w.limit)}" placeholder="${esc(t('explorer.wear.optional'))}" class="w-8em"></label>
      <button class="btn sm" type="submit">${esc(t('explorer.wear.check'))}</button>
    </form>
    <div data-wear-out></div>`;
}

// The answer to the question the form asks now, if there is one, and whether one is on its way.
function showWear(box: HTMLElement, ctx: Context): void {
  const w = wearOf(box.dataset.wear ?? '');
  const key = wearKey(box.dataset.wear ?? '', ui(ctx).range, w);
  const r = w.result?.key === key ? w.result : null;
  const out = box.querySelector<HTMLElement>('[data-wear-out]');
  const html = r
    ? wearBlock(r.data, r.limit, fitBox(out, TIME_CHART.width))
    : w.refused?.key === key
      ? w.refused.html
      : '';
  if (out) out.innerHTML = html && `<div class="mt-2">${html}</div>`;
  const button = box.querySelector<HTMLButtonElement>('button[type=submit]');
  if (button) button.disabled = w.busy;
}

// The form is drawn once per render; choosing and checking only redraw the answer under it.
function drawWear(box: HTMLElement, ctx: Context): void {
  const id = box.dataset.wear ?? '';
  box.innerHTML = wearForm(id);
  const form = box.querySelector<HTMLFormElement>('form');
  if (!form) return;
  const w = wearOf(id);
  form.addEventListener(
    'input',
    () => {
      w.limit = field(form, 'limit');
    },
    { signal: bound() },
  );
  form.addEventListener(
    'change',
    () => {
      w.direction = field(form, 'direction') as WearState['direction'];
      w.limit = field(form, 'limit');
      showWear(box, ctx); // an answer to another question goes, or comes back
    },
    { signal: bound() },
  );
  onSubmit(box, 'form', () => checkWear(ctx, box));
  showWear(box, ctx);
}

async function checkWear(ctx: Context, box: HTMLElement): Promise<void> {
  const site = ctx.ontology.site;
  const { range } = ui(ctx);
  const id = box.dataset.wear ?? '';
  const w = wearOf(id);
  if (w.busy) return;
  if (!ctx.api || !site || !range) return void ctx.toast(t('explorer.chooseRange'));
  const plan = wearPlan(range);
  if (typeof plan === 'string') return void ctx.toast(plan);
  const limit = parseLimit(w.limit);
  if (typeof limit === 'string') return void ctx.toast(limit);
  const key = wearKey(id, range, w);
  const query = { ...plan, direction: w.direction, limit };
  w.busy = true; // onSubmit holds the button meanwhile, and gives it back as it was
  try {
    w.result = { key, data: await ctx.api.signals.wearCheck(site.id, id, query), limit };
  } catch (e) {
    const html = refusedHtml(e); // else the client showed why
    w.refused = html ? { key, html } : null;
  } finally {
    w.busy = false;
    if (box.isConnected) showWear(box, ctx);
  }
}

const iso = (t: number) => new Date(t).toISOString();

// On the sample site: why it has no answer over this range, and the way to one over which it has. Null
// for any other failure.
function refusedHtml(e: unknown): string | null {
  const r = rangeRefused(e);
  if (!r) return null;
  const go =
    r.from && r.to
      ? button(t('sample.showRange'), { size: 'sm', attrs: { 'data-show-from': r.from, 'data-show-to': r.to } })
      : '';
  return `<div class="stack gap-2 items-start" data-refused><p class="small">${esc(r.why)}</p>${go}</div>`;
}

// A preset range: the last hour, day, week or month, or the day up to the latest reading picked.
export function presetRange(preset: Preset, picked: Picked[], now: number): Range {
  if (preset !== 'data') return { from: iso(now - PRESETS[preset]), to: iso(now) };
  const last = Math.max(...picked.map((p) => (p.last_at ? Date.parse(p.last_at) : -Infinity)));
  const end = Number.isFinite(last) ? last + 1 : now; // `to` is excluded
  return { from: iso(end - PRESETS['24h']), to: iso(end) };
}

// The longest range the API serves (as long as samples are kept).
export const MAX_SPAN = 5 * 366 * 24 * HOUR;

// Twice as long, around the same middle; at most MAX_SPAN.
export function zoomOut(range: Range): Range {
  const from = Date.parse(range.from);
  const to = Date.parse(range.to);
  const grow = Math.min(to - from, MAX_SPAN - (to - from)) / 2;
  return { from: iso(from - grow), to: iso(to + grow) };
}

// Half a range earlier (-1) or later (+1).
export function pan(range: Range, direction: -1 | 1): Range {
  const from = Date.parse(range.from);
  const to = Date.parse(range.to);
  const shift = ((to - from) / 2) * direction;
  return { from: iso(from + shift), to: iso(to + shift) };
}

const duration = (seconds: number): string => lengthOfTime(seconds * 1000);

export function describe(series: SignalSeries): string {
  const readings = series.points.reduce((n, p) => n + p.n, 0);
  if (!readings) return t('explorer.noReadings');
  return series.bucket_s === null
    ? t('explorer.readings', { count: readings, readings: fmt(readings, 0) })
    : t('explorer.averages', {
        readings,
        averages: series.points.length,
        bucket: duration(series.bucket_s),
      });
}

function textReadings(series: SignalSeries): string {
  const texts = series.points.filter((p) => p.text !== null).slice(-20);
  if (!texts.length) return '';
  return `<div class="table-wrap"><table><thead><tr><th>${esc(t('explorer.text.time'))}</th><th>${esc(t('explorer.text.value'))}</th></tr></thead><tbody>${texts
    .map((p) => `<tr><td>${esc(dateTime(p.at, { seconds: true }))}</td><td>${esc(p.text ?? '')}</td></tr>`)
    .join(
      '',
    )}</tbody></table></div><p class="small soft">${esc(t('explorer.text.latest', { count: texts.length }))}</p>`;
}

// The sample's averages are of whole hours: which it shows, when they aren't all of the range.
const wholeHoursNote = (series: Pick<SignalSeries, 'start' | 'end'>, range: { from: string; to: string }): string =>
  Date.parse(series.start) === Date.parse(range.from) && Date.parse(series.end) === Date.parse(range.to)
    ? ''
    : `<p class="small soft" data-whole-hours>${esc(t('sample.wholeHours', { from: when(series.start), to: when(series.end) }))}</p>`;

function chartFor(series: SignalSeries, range: Range, width: number): string {
  const points = toPoints(series);
  const from = Date.parse(range.from);
  const to = Date.parse(range.to);
  const chart =
    points.length || !series.points.length
      ? timeChart({
          points,
          from,
          to,
          gap: gapFor(series, points),
          yLabel: series.unit ?? '',
          title: series.unit ? `${series.tag} (${series.unit})` : series.tag,
          width,
        })
      : '';
  return `<div class="explorer-chart" data-zoom>${chart}<div class="zoom-box" hidden></div></div>
    ${textReadings(series)}
    <p class="small soft" data-series-note>${esc(describe(series))}${
      series.points.length ? '' : esc(t('explorer.noReadingsHint'))
    }</p>${wholeHoursNote(series, range)}`;
}

// The range's inputs are on the site's clock, like its charts (format.ts, U6.02).
const localInput = (isoTime: string): string => inputValue(isoTime);

// A new range. `drag`: dragged across a chart to zoom in, so Reset zoom can go back to the range it
// started from; `move`: panned or zoomed out from there, which keeps that; `new`: another range
// altogether (a preset, From and To, a link), after which there is nothing to reset.
function setRange(ctx: Context, range: Range, how: 'drag' | 'move' | 'new' = 'new'): void {
  const u = ui(ctx);
  if (how === 'drag') u.zoomedFrom ??= u.range;
  else if (how === 'new') u.zoomedFrom = null;
  u.range = range;
  ctx.rerender();
}

function add(ctx: Context, s: Pick<SignalInfo, 'id' | 'tag' | 'unit' | 'last_at'>, range?: Range): void {
  const u = ui(ctx);
  if (u.picked.some((p) => p.id === s.id)) return;
  if (u.picked.length >= MAX_SIGNALS) {
    ctx.toast(t('explorer.atMost', { max: MAX_SIGNALS }));
    return;
  }
  u.picked = [...u.picked, { id: s.id, tag: s.tag, unit: s.unit, last_at: s.last_at }];
  ux('task', 'signal.plotted');
  // A signal whose readings are all outside the range shown brings the day up to its latest reading.
  const last = s.last_at ? Date.parse(s.last_at) : null;
  const outside = u.range && last !== null && (last < Date.parse(u.range.from) || last >= Date.parse(u.range.to));
  if (range) Object.assign(u, { range, zoomedFrom: null });
  else if (!u.range || outside)
    Object.assign(u, { range: presetRange('data', [{ ...s }], latestOf(ctx)), zoomedFrom: null });
  ctx.rerender();
}

// Why a file of the sample site didn't load; on a connected site the client showed why.
const whyFailed = (ctx: Context, e: unknown): string | undefined =>
  isSample(ctx) && e instanceof Error ? e.message : undefined;

function loadCharts(root: HTMLElement, ctx: Context): void {
  const site = ctx.ontology.site;
  const { picked, range } = ui(ctx);
  if (!ctx.api || !site || !range) return;
  const mine = ++latestLoad;
  for (const p of picked) {
    const box = root.querySelector<HTMLElement>(`[data-plot="${CSS.escape(p.id)}"]`);
    ctx.api.signals.series(site.id, p.id, range.from, range.to, POINTS).then(
      (series) => {
        if (mine !== latestLoad || !box?.isConnected) return;
        box.innerHTML = chartFor(series, range, fitBox(box, TIME_CHART.width));
        bindZoom(box, ctx, range);
        if (almostNone(series.points)) void offerBusyDay(box, ctx, p);
      },
      (e: unknown) => {
        if (mine === latestLoad && box?.isConnected)
          box.innerHTML = refusedHtml(e) ?? loadFailed(t('explorer.readingsFailed'), 3, false, whyFailed(ctx, e));
      },
    );
  }
}

// So few readings that the chart shows a dot or two (an idle Sunday): the latest day with more, from the
// signal's last week with readings.
const FEW = 2;
const BUSY = 10;
// Counted in readings, not points: two averages of an hour may hold thousands. A text signal's few values
// are listed as they are.
export const almostNone = (points: readonly { n: number; text: string | null }[]): boolean =>
  points.every((p) => p.text === null) && points.reduce((n, p) => n + p.n, 0) <= FEW;
export function busyDay(points: readonly { at: string; n: number }[]): Range | null {
  const days = new Map<number, number>();
  for (const p of points) {
    const { year, month, day } = zonedParts(p.at);
    const start = zonedTime(year, month, day);
    days.set(start, (days.get(start) ?? 0) + p.n);
  }
  const latest = Math.max(...[...days].filter(([, n]) => n >= BUSY).map(([start]) => start));
  if (!Number.isFinite(latest)) return null;
  const { year, month, day } = zonedParts(latest);
  return { from: iso(latest), to: iso(zonedTime(year, month, day + 1)) };
}

async function offerBusyDay(box: HTMLElement, ctx: Context, p: Picked): Promise<void> {
  const site = ctx.ontology.site;
  if (!ctx.api || !site || !p.last_at) return;
  const mine = latestLoad;
  const { year, month, day } = zonedParts(p.last_at);
  const end = zonedTime(year, month, day + 1);
  const week = await ctx.api.signals
    .series(site.id, p.id, iso(end - PRESETS['7d']), iso(end), 7 * 24)
    .catch(() => null); // the chart stands without it
  const busy = week && busyDay(week.points);
  if (!busy || mine !== latestLoad || !box.isConnected) return;
  const go = button(t('explorer.busyDay.show', { date: date(busy.from) }), {
    size: 'sm',
    attrs: { 'data-show-from': busy.from, 'data-show-to': busy.to },
  });
  box.insertAdjacentHTML(
    'afterbegin',
    `<p class="row gap-2 wrap small" data-busy-day>${esc(t('explorer.busyDay.why'))} ${go}</p>`,
  );
}

// Drag across a chart to zoom into that stretch of time.
function bindZoom(box: HTMLElement, ctx: Context, range: Range): void {
  const area = box.querySelector<HTMLElement>('[data-zoom]');
  const svg = area?.querySelector('svg');
  const marker = area?.querySelector<HTMLElement>('.zoom-box');
  if (!area || !svg || !marker) return;
  const from = Date.parse(range.from);
  const to = Date.parse(range.to);
  const width = svg.viewBox.baseVal.width; // the chart is drawn to the page's width (fitWidth)
  const units = (clientX: number) => {
    const rect = svg.getBoundingClientRect();
    return ((clientX - rect.left) / rect.width) * width;
  };
  let start: number | null = null;
  const cancel = () => {
    start = null;
    marker.hidden = true;
  };
  area.addEventListener(
    'pointerdown',
    (e) => {
      if (e.button !== 0) return; // the main button only
      // On the chart itself: its tools (legend, PNG, CSV) are buttons, not the start of a drag.
      if (!(e.target instanceof Element) || !e.target.closest('svg[data-chart]')) return;
      start = e.clientX;
      area.setPointerCapture(e.pointerId);
    },
    { signal: bound() },
  );
  area.addEventListener('pointercancel', cancel, { signal: bound() });
  area.addEventListener(
    'lostpointercapture',
    () => {
      if (start !== null) cancel(); // e.g. a context menu took the pointer
    },
    { signal: bound() },
  );
  area.addEventListener(
    'pointermove',
    (e) => {
      if (start === null) return;
      const rect = area.getBoundingClientRect();
      marker.hidden = false;
      marker.style.left = `${Math.min(start, e.clientX) - rect.left}px`;
      marker.style.width = `${Math.abs(e.clientX - start)}px`;
    },
    { signal: bound() },
  );
  area.addEventListener(
    'pointerup',
    (e) => {
      if (start === null) return;
      const [a, b] = [units(start), units(e.clientX)].sort((p, q) => p - q) as [number, number];
      cancel();
      if (b - a < 8) return; // a click, not a drag
      const t0 = timeAt(a, from, to, width);
      const t1 = timeAt(b, from, to, width);
      if (t1 - t0 >= 1) setRange(ctx, { from: iso(t0), to: iso(t1) }, 'drag');
    },
    { signal: bound() },
  );
}

// The sample's latest warning: a signal worth a look, for whoever opens the page with nothing picked.
const warned = (ctx: Context, site: string): Promise<WarningInfo | null> =>
  (ctx.api?.warnings.list(site, { limit: 1 }) ?? Promise.resolve([])).then(
    (w) => w[0] ?? null,
    () => null, // the client showed why
  );

function bindSearch(root: HTMLElement, ctx: Context): void {
  const input = root.querySelector<HTMLInputElement>('#explorer-search [name=q]');
  const list = root.querySelector<HTMLElement>('[data-explorer-found]');
  if (!input || !list) return;
  const find = async () => {
    const site = ctx.ontology.site;
    if (!ctx.api || !site || !root.querySelector('#explorer-search')) return; // the page was left
    const mine = ++latestFind;
    let found: SignalInfo[] | null = null;
    const start = isSample(ctx) && !ui(ctx).picked.length && !input.value ? warned(ctx, site.id) : null;
    try {
      found = (await ctx.api.signals.list(site.id, { q: input.value, limit: 8 })).signals;
    } catch {
      // the client showed why
    }
    if (mine !== latestFind || !list.isConnected) return;
    if (!found) {
      list.innerHTML = loadFailed(t('signals.loadFailed'), 2); // not "no match" (#587)
      return;
    }
    const first = await start;
    if (mine !== latestFind || !list.isConnected) return;
    const picked = new Set(ui(ctx).picked.map((p) => p.id));
    const choices = found.filter((s) => !picked.has(s.id));
    const begin = first
      ? `<p class="row gap-2 wrap basis-full small" data-start>${esc(t('sample.start', { tag: first.signal_tag, date: when(first.started_at) }))} ${button(t('sample.plot'), { variant: 'primary', size: 'sm' })}</p>`
      : '';
    list.innerHTML = `${begin}${
      choices.length
        ? choices
            .map(
              (s) =>
                `<button class="btn sm break-anywhere" type="button" data-add="${esc(s.id)}">+ ${esc(s.tag)}${s.unit ? ` <span class="soft">${esc(s.unit)}</span>` : ''}</button>`,
            )
            .join('')
        : `<span class="small soft">${esc(t('explorer.noMatch'))}</span>`
    }`;
    onAll(list, '[data-start] button', 'click', () => {
      if (!first) return;
      const end = latestOf(ctx);
      ctx.api?.signals.get(site.id, first.signal_id).then(
        (s) => add(ctx, s, { from: iso(end - PRESETS['7d']), to: iso(end) }),
        () => undefined, // the client showed why
      );
    });
    onAll(list, '[data-add]', 'click', (el) => {
      const s = choices.find((c) => c.id === el.dataset.add);
      if (s) add(ctx, s);
    });
  };
  input.value = searchText; // kept across re-renders (adding a signal re-renders the page)
  input.addEventListener(
    'input',
    () => {
      searchText = input.value;
      clearTimeout(findTimer);
      findTimer = setTimeout(() => void find(), 250);
    },
    { signal: bound() },
  );
  root.querySelector('#explorer-search')?.addEventListener(
    'submit',
    (e) => {
      e.preventDefault();
      void find();
    },
    { signal: bound() },
  );
  void find();
}

// The charts shown, as a key: a saved-insight draft belongs to them.
const chartsKey = (u: Ui): string => JSON.stringify([u.picked.map((p) => p.id), u.range]);

// A link's range, if it is one the API serves.
export function linkRange(params: URLSearchParams): Range | null {
  const from = Date.parse(params.get('from') ?? '');
  const to = Date.parse(params.get('to') ?? '');
  if (!(Number.isFinite(from) && Number.isFinite(to) && to > from && to - from <= MAX_SPAN)) return null;
  return { from: iso(from), to: iso(to) };
}

// `#/explorer?signal=<id>` (the Signals page links here) adds that signal;
// `#/explorer?signals=<id>,<id>&from=…&to=…` (a saved insight links here) shows those over that range;
// `#/explorer?tag=<tag>` (the copilot's evidence links) adds the signal with that tag.
// The page's own address is the last (U3.05): a reload or a copied link shows the same charts.
// A link's query, read before the page is drawn (`query.read`), waits here for the site.
let linkParams: URLSearchParams | null = null;
const linkIds = (params: URLSearchParams): string[] =>
  (params.get('signals') ?? '').split(',').filter(Boolean).slice(0, MAX_SIGNALS);

function addFromLink(ctx: Context): void {
  const site = ctx.ontology.site;
  const api = ctx.api;
  if (!linkParams || !api || !site) return;
  const params = linkParams;
  linkParams = null;
  const id = params.get('signal');
  const tag = params.get('tag');
  const ids = linkIds(params);
  if (tag) {
    api.signals.list(site.id, { q: tag, limit: 500 }).then(
      (page) => {
        const s =
          page.signals.find((x) => x.tag === tag) ??
          page.signals.find((x) => x.tag.toLowerCase() === tag.toLowerCase());
        if (s) add(ctx, s);
        else ctx.toast(t('explorer.noTag', { tag }));
      },
      () => undefined, // the client showed why
    );
    return;
  }
  if (id) {
    api.signals.get(site.id, id).then(
      (s) => add(ctx, s),
      () => undefined, // the client showed why
    );
    return;
  }
  // A link to the sample from before its times moved on shows the readings it showed.
  const since = sinceLink(ctx, params.get('sample'));
  const linked = linkRange(params);
  const range = linked && { from: iso(since(Date.parse(linked.from))), to: iso(since(Date.parse(linked.to))) };
  const compare = ui(ctx).compare;
  if (compare?.start) compare.start = iso(since(Date.parse(compare.start)));
  void Promise.allSettled(ids.map((i) => api.signals.get(site.id, i))).then((got) => {
    const picked = got.flatMap((r) =>
      r.status === 'fulfilled'
        ? [{ id: r.value.id, tag: r.value.tag, unit: r.value.unit, last_at: r.value.last_at }]
        : [],
    );
    if (!picked.length) return;
    Object.assign(ui(ctx), { picked, range: range ?? presetRange('data', picked, latestOf(ctx)), zoomedFrom: null });
    ctx.rerender();
  });
}

async function saveInsight(ctx: Context): Promise<void> {
  const site = ctx.ontology.site;
  const u = ui(ctx);
  if (!ctx.api || !site || !u.range || !saving || saving.key !== chartsKey(u) || savingBusy) return;
  const draft = readDraft(saving.text);
  if (typeof draft === 'string') return void ctx.toast(draft);
  const source = {
    kind: 'series' as const,
    signals: u.picked.map((p) => p.id),
    start: u.range.from,
    end: u.range.to,
    points: POINTS, // as the charts were drawn
  };
  savingBusy = true;
  ctx.rerender();
  try {
    const saved = await ctx.api.insights.create(site.id, draft, source);
    saving = null;
    ctx.toast(isSample(ctx) ? t('insights.toast.saved') : t('explorer.saved', { number: saved.number }));
    location.hash = insightLink(saved.number);
  } catch (e) {
    const refused = rangeRefused(e); // the sample's: else the client showed why
    if (refused) ctx.toast(refused.why, { type: 'error' });
  } finally {
    savingBusy = false;
    ctx.rerender();
  }
}

// ---- compare mode (U5.09) -----------------------------------------------------------------------

const COMPARE_BUCKETS = 240;
let latestCompare = 0;
// The comparison last drawn, by what it compares: a page drawn again for something else shows it as
// it was, without asking for its readings again.
let compareDrawn: { key: string; html: string } | null = null;

// The comparison asked for, its signals checked against those plotted.
function compareOf(u: Ui): Compare {
  const c = { ...NO_COMPARE, ...u.compare };
  const ids = u.picked.map((p) => p.id);
  const pick = (id: string | null, fallback: number) => (id && ids.includes(id) ? id : (ids[fallback] ?? null));
  if (c.mode === 'signals' && ids.length < 2) c.mode = 'off';
  return { ...c, signal: pick(c.signal, 0), a: pick(c.a, 0), b: pick(c.b, ids.length > 1 ? 1 : 0) };
}

// In the address: `compare=ranges&cs=<id>&against=week[&cstart=…]` or `compare=signals&ca=…&cb=…`.
export function compareQuery(c: Compare): Record<string, string | null> {
  const none = { compare: null, cs: null, against: null, cstart: null, ca: null, cb: null };
  if (c.mode === 'ranges')
    return {
      ...none,
      compare: 'ranges',
      cs: c.signal,
      against: c.against,
      cstart: c.against === 'custom' ? c.start : null,
    };
  if (c.mode === 'signals') return { ...none, compare: 'signals', ca: c.a, cb: c.b };
  return none;
}
export function compareFromQuery(params: URLSearchParams): Compare | null {
  const mode = params.get('compare');
  if (mode !== 'ranges' && mode !== 'signals') return null;
  const against = params.get('against');
  const start = params.get('cstart');
  return {
    mode,
    signal: params.get('cs'),
    against: AGAINSTS.includes(against as Against) ? (against as Against) : 'week',
    start: start && Number.isFinite(Date.parse(start)) ? start : null,
    a: params.get('ca'),
    b: params.get('cb'),
  };
}

const spanText = (span: { from: number; to: number }): string =>
  t('explorer.span', { from: when(new Date(span.from).toISOString()), to: when(new Date(span.to).toISOString()) });

function compareForm(u: Ui, c: Compare): string {
  const signals = u.picked.map((p) => [p.id, p.tag] as const);
  if (c.mode === 'ranges')
    return `${labelled(t('explorer.compare.signal'), select('signal', signals, c.signal ?? ''))}
      ${labelled(
        t('explorer.compare.against'),
        select(
          'against',
          AGAINSTS.map((a) => [a, t(AGAINST[a])] as const),
          c.against,
        ),
      )}
      ${c.against === 'custom' ? datedField(t('explorer.compare.start'), { name: 'start', kind: 'datetime-local', value: c.start ? localInput(c.start) : '' }) : ''}`;
  if (c.mode === 'signals')
    return `${labelled(t('explorer.compare.first'), select('a', signals, c.a ?? ''))}${labelled(t('explorer.compare.second'), select('b', signals, c.b ?? ''))}`;
  return '';
}

function compareCard(u: Ui): string {
  const c = compareOf(u);
  const modes = tabs({
    label: t('explorer.compare.title'),
    items: [
      ['off', t('explorer.compare.off')],
      ['ranges', t('explorer.compare.ranges')],
      ...(u.picked.length > 1 ? ([['signals', t('explorer.compare.signals')]] as const) : []),
    ],
    current: c.mode,
    data: 'compare-mode',
  });
  const form = compareForm(u, c);
  const key = compareKey(u);
  const result =
    c.mode === 'off'
      ? ''
      : `<div data-compare-result>${compareDrawn?.key === key ? compareDrawn.html : skeleton.chart(t('explorer.compare.loading'), TIME_CHART.height)}</div>`;
  return card(
    `<div class="row justify-between wrap gap-2"><div><h2>${esc(t('explorer.compare.title'))}</h2><p class="small soft">${esc(t('explorer.compare.hint'))}</p></div>${modes}</div>
      ${form ? `<form class="row gap-2 wrap items-end" id="compare-form">${form}</form>` : ''}
      ${result}`,
    { class: 'stack gap-2_5', attrs: { 'data-compare': true } },
  );
}

const compareKey = (u: Ui): string => JSON.stringify([compareOf(u), u.range, u.picked.map((p) => [p.id, p.unit])]);

export function summaryText(s: Summary, names: [string, string], unit: string): string {
  if (s.meanA === null || s.meanB === null || s.diff === null)
    return t('explorer.summary.none', { a: names[0], b: names[1] });
  // Both means as finely as their difference needs: 160.24 against 160.72, not 160 against 160.
  const digits = s.diff ? Math.min(12, Math.max(0, 1 - Math.floor(Math.log10(Math.abs(s.diff))))) : 0;
  const mean = (x: number): string => {
    const fine = upTo(x, digits);
    return fine.length > num(x).length ? fine : num(x);
  };
  const params = {
    b: names[1],
    unit: unit ? ` ${unit}` : '',
    meanA: mean(s.meanA),
    meanB: mean(s.meanB),
    count: s.shared,
    shared: s.shared,
    way: s.diff > 0 ? 'higher' : 'lower',
    diff: num(Math.abs(s.diff)),
  };
  if (s.diff === 0) return t('explorer.summary.same', params);
  if (s.pct === null) return t('explorer.summary.diff', params);
  return t('explorer.summary.diffPct', { ...params, pct: num(Math.abs(s.pct)) });
}

// Draws the comparison into its card, from the readings of both (or what was drawn last for it).
function loadCompare(root: HTMLElement, ctx: Context): void {
  const mine = ++latestCompare; // whatever it comes to: an answer still on its way is for an earlier choice
  const site = ctx.ontology.site;
  const u = ui(ctx);
  const c = compareOf(u);
  const box = root.querySelector<HTMLElement>('[data-compare-result]');
  if (!ctx.api || !site || !u.range || !box || c.mode === 'off') return;
  const key = compareKey(u);
  if (compareDrawn?.key === key) return; // drawn already, as it is now
  const show = (html: string) => {
    compareDrawn = { key, html };
    if (box.isConnected) box.innerHTML = html;
  };
  let range = { from: Date.parse(u.range.from), to: Date.parse(u.range.to) };
  if (c.mode === 'ranges' && c.against === 'custom' && !c.start)
    return show(`<p class="small soft">${esc(t('explorer.compare.pickStart'))}</p>`);
  let other = c.mode === 'ranges' ? otherRange(range, c.against, c.start ? Date.parse(c.start) : null) : range;
  if (c.mode === 'ranges' && overlap(range, other))
    return show(`<p class="small soft">${esc(t('explorer.compare.overlap', { span: spanText(other) }))}</p>`);
  const tagOf = (id: string | null) => u.picked.find((p) => p.id === id);
  const one = tagOf(c.mode === 'ranges' ? c.signal : c.a);
  const two = tagOf(c.mode === 'ranges' ? c.signal : c.b);
  if (!one || !two) return;
  const api = ctx.api;
  const get = (id: string, span: { from: number; to: number }, points = POINTS) =>
    api.signals.series(site.id, id, new Date(span.from).toISOString(), new Date(span.to).toISOString(), points);
  // Averages longer than a bucket of the comparison (the sample's by the hour): both in averages as long.
  const both = async (): Promise<[SignalSeries, SignalSeries, number]> => {
    const read = (points?: number) => Promise.all([get(one.id, other, points), get(two.id, range, points)]);
    let [sa, sb] = await read();
    // The sample's whole hours, less than was asked for: the same stretch of both.
    const cutBy = (s: SignalSeries, of: { from: number; to: number }) =>
      [Date.parse(s.start) - of.from, of.to - Date.parse(s.end)] as const;
    const [[a0, a1], [b0, b1]] = [cutBy(sa, other), cutBy(sb, range)];
    const [first, rest] = [Math.max(a0, b0), Math.max(a1, b1)];
    if ((first > 0 || rest > 0) && first + rest < range.to - range.from) {
      other = { from: other.from + first, to: other.to - rest };
      range = { from: range.from + first, to: range.to - rest };
      [sa, sb] = await read();
      // Their hours begin at other minutes: each from its own first whole hour.
      if (cutBy(sa, other).some(Boolean) || cutBy(sb, range).some(Boolean)) {
        const [fromA, fromB] = [Date.parse(sa.start), Date.parse(sb.start)];
        const length = Math.min(Date.parse(sa.end) - fromA, Date.parse(sb.end) - fromB);
        other = { from: fromA, to: fromA + length };
        range = { from: fromB, to: fromB + length };
        [sa, sb] = await read();
      }
    }
    const longest = Math.max(sa.bucket_s ?? 0, sb.bucket_s ?? 0) * 1000;
    const buckets = Math.floor((range.to - range.from) / longest);
    if (longest)
      return buckets >= 1 && buckets < COMPARE_BUCKETS
        ? [...(await read(buckets)), buckets]
        : [sa, sb, COMPARE_BUCKETS];
    // Readings further apart than a bucket (one an hour): buckets that each have one, so that they join to a line.
    return [sa, sb, bucketsFor([toPoints(sa), toPoints(sb)], range.to - range.from, COMPARE_BUCKETS)];
  };
  // A: the other range (or the first signal); B: this range (or the second signal).
  both().then(
    ([sa, sb, buckets]) => {
      if (mine !== latestCompare) return;
      const read = (r: SignalSeries) => toPoints(r).map((p) => ({ t: p.t, v: p.v }));
      const x = align(read(sa), other, read(sb), range, buckets);
      const ranges = c.mode === 'ranges';
      const legend: [string, string] = ranges
        ? [t('explorer.compare.otherRange'), t('explorer.compare.thisRange')]
        : [one.tag, two.tag];
      const said: [string, string] = ranges
        ? [t('explorer.compare.theOtherRange'), t('explorer.compare.thisRangeSaid')]
        : [one.tag, two.tag];
      const unitsDiffer = !ranges && (one.unit ?? '') !== (two.unit ?? '');
      const unit = unitsDiffer ? '' : (one.unit ?? '');
      const xFormat = ranges
        ? (i: number) => offsetLabel(i * x.width)
        : (i: number) => when(new Date(range.from + i * x.width).toISOString());
      const width = fitBox(box, TIME_CHART.width);
      // A chart of fewer than two values shows only its axes: then the sentence alone.
      const many = (values: (number | null)[]): boolean => values.filter((v) => v !== null).length > 1;
      const sum = summarise(x);
      const lines =
        many(x.a) || many(x.b)
          ? lineChart({
              series: [
                { values: x.a, color: 'var(--soft)', label: legend[0], dash: '5 3' },
                { values: x.b, color: 'var(--accent)', label: legend[1] },
              ],
              xFormat,
              xLabel: ranges ? t('explorer.compare.sinceStart') : '',
              yLabel: unit,
              title: ranges
                ? t('explorer.compare.rangesTitle', { tag: one.tag, against: c.against })
                : t('explorer.compare.signalsTitle', { a: one.tag, b: two.tag }),
              width,
              height: TIME_CHART.height,
            })
          : '';
      const difference = many(x.diff)
        ? lineChart({
            series: [
              {
                values: x.diff,
                color: 'var(--warm)',
                label: t('explorer.compare.diffLabel', { a: legend[0], b: legend[1] }),
              },
            ],
            xFormat,
            yLabel: unit,
            title: unit
              ? t('explorer.compare.diffTitleUnit', { a: said[0], b: said[1], unit })
              : t('explorer.compare.diffTitle', { a: said[0], b: said[1] }),
            width,
            height: 160,
          })
        : '';
      const words = ranges && !sum.shared ? t('explorer.summary.noneRanges') : summaryText(sum, said, unit);
      show(`${lines}${difference}<p class="small" data-compare-summary>${esc(words)}</p>
      ${ranges ? `<p class="small soft">${esc(t('explorer.compare.otherSpan', { span: spanText(other) }))}</p>` : ''}
      ${u.range ? wholeHoursNote({ start: iso(range.from), end: iso(range.to) }, u.range) : ''}
      ${unitsDiffer ? `<p class="small text-warn">${esc(t('explorer.compare.unitsDiffer', { a: one.unit ?? t('explorer.compare.noUnit'), b: two.unit ?? t('explorer.compare.noUnit') }))}</p>` : ''}`);
      ux('task', 'signal.compared');
    },
    (e: unknown) => {
      if (mine === latestCompare && box.isConnected)
        box.innerHTML = rangeRefused(e)
          ? `<p class="small" data-refused>${esc(c.mode === 'ranges' ? t('sample.compareKept', { span: spanText(other) }) : (e as Error).message)}</p>`
          : loadFailed(t('explorer.compare.failed'), 3, false, whyFailed(ctx, e));
    },
  );
}

// A change to the comparison draws its card alone (the charts above stay as they are).
function redrawCompare(root: HTMLElement, ctx: Context): void {
  const wrap = root.querySelector<HTMLElement>('[data-compare-wrap]');
  if (!wrap) return;
  morph(wrap, compareCard(ui(ctx)));
  ctx.address();
  loadCompare(root, ctx);
}

function bindCompare(root: HTMLElement, ctx: Context): void {
  const wrap = root.querySelector<HTMLElement>('[data-compare-wrap]');
  if (!wrap) return;
  wrap.addEventListener(
    'click',
    (e) => {
      const mode = (e.target instanceof Element ? e.target.closest<HTMLElement>('[data-compare-mode]') : null)?.dataset
        .compareMode;
      if (mode !== 'off' && mode !== 'ranges' && mode !== 'signals') return;
      const u = ui(ctx);
      u.compare = { ...compareOf(u), mode };
      redrawCompare(root, ctx);
    },
    { signal: bound() },
  );
  wrap.addEventListener(
    'change',
    (e) => {
      const form = e.target instanceof Element ? e.target.closest<HTMLFormElement>('#compare-form') : null;
      if (!form) return;
      const u = ui(ctx);
      const c = compareOf(u);
      const read = (name: string) => form.querySelector<HTMLSelectElement | HTMLInputElement>(`[name=${name}]`)?.value;
      const against = read('against');
      const start = read('start');
      u.compare = {
        ...c,
        signal: read('signal') ?? c.signal,
        against: AGAINSTS.includes(against as Against) ? (against as Against) : c.against,
        // Cleared, it is cleared (the card then asks for one).
        start:
          start === undefined
            ? c.start
            : start && Number.isFinite(fromInput(start))
              ? new Date(fromInput(start)).toISOString()
              : null,
        a: read('a') ?? c.a,
        b: read('b') ?? c.b,
      };
      redrawCompare(root, ctx);
    },
    { signal: bound() },
  );
  wrap.addEventListener('submit', (e) => e.preventDefault(), { signal: bound() });
  loadCompare(root, ctx);
}

const view: View = {
  id: 'explorer',
  needsApi: true,
  get title() {
    return t('explorer.title');
  },
  icon: 'chart-line',
  // The signals plotted and the range, in the address (U3.05): `?signals=<id>,<id>&from=…&to=…`.
  query: {
    read(params, ctx) {
      const u = ui(ctx);
      u.compare = compareFromQuery(params) ?? { ...NO_COMPARE };
      if (params.get('signal') || params.get('tag')) linkParams = params;
      else if (linkIds(params).length) {
        const same =
          linkIds(params).join() === u.picked.map((p) => p.id).join() &&
          JSON.stringify(linkRange(params)) === JSON.stringify(u.range) &&
          [null, String(sampleWeeks(ctx))].includes(params.get('sample'));
        if (!same) linkParams = params;
      }
    },
    write(ctx) {
      // A link not yet followed (the site still loading) stays in the address as it came.
      if (linkParams)
        return Object.fromEntries(
          ['signal', 'tag', 'signals', 'from', 'to', 'sample'].map((k) => [k, linkParams?.get(k)]),
        );
      const u = ui(ctx);
      const ids = u.picked.map((p) => p.id).join(',');
      return {
        signals: ids || null,
        from: ids ? u.range?.from : null,
        to: ids ? u.range?.to : null,
        sample: ids && u.range ? sampleWeeks(ctx)?.toString() : null,
        ...compareQuery(ids && u.range ? compareOf(u) : NO_COMPARE),
      };
    },
  },
  render(ctx) {
    const head = `${pageHead({
      eyebrow: t('explorer.eyebrow'),
      title: t('explorer.title'),
      lead: t('explorer.lead'),
    })}${sampleNote(ctx)}`;
    // The search, then what is picked (or the hint), then the signals found: those found come last,
    // so however many arrive they push nothing in the card down (U2.04).
    const search = (between: string, off = '') =>
      `<form id="explorer-search" class="row gap-3 wrap" role="search" data-tour="explorer-search">
          <label class="field grow min-w-field">${esc(t('explorer.search.label'))}<input type="search" name="q" placeholder="${esc(t('explorer.search.placeholder'))}" autocomplete="off"${keyAttr('/')}${off}></label>
        </form>
        ${between}
        <div class="row gap-1_5 wrap" data-explorer-found></div>`;
    const hint = `<p class="small soft">${esc(t('explorer.pickHint'))}</p>`;
    // While the site loads, the search card as it will be, not usable yet (U2.04).
    if (ctx.api && !ctx.ontology.site && ctx.ontology.status === 'loading')
      return `${head}<div class="card stack gap-3">${search(hint, ' disabled')}</div>`;
    if (!ctx.api) return `${head}<div class="card">${needsApi(t('explorer.needsApi'))}</div>`;
    if (!ctx.ontology.site)
      return `${head}${isSample(ctx) ? sampleFailed() : apiUnreachable(ctx.ontology.error, { signIn: Boolean(ctx.auth.config?.enabled && !ctx.auth.signedIn) })}`;
    const u = ui(ctx);
    const ends = isSample(ctx)
      ? `<p class="small soft" data-sample-ends>${esc(t('sample.endsAt', { end: when(iso(latestOf(ctx))) }))}</p>`
      : '';
    if (u.catalogue !== catalogue(ctx))
      Object.assign(u, {
        picked: [],
        range: null,
        zoomedFrom: null,
        // A link's, opened here for the first time, waits for its signals.
        compare: linkParams && u.compare ? u.compare : { ...NO_COMPARE },
        catalogue: catalogue(ctx),
        weeks: null,
      });
    // Kept in this tab from before the sample's times moved on: the same readings, where they are now.
    if (u.weeks !== sampleWeeks(ctx)) {
      const since = sinceLink(ctx, u.weeks?.toString() ?? null);
      const moved = (r: Range | null): Range | null =>
        r && { from: iso(since(Date.parse(r.from))), to: iso(since(Date.parse(r.to))) };
      const start = u.compare?.start;
      if (start && !linkParams) u.compare = { ...compareOf(u), start: iso(since(Date.parse(start))) };
      u.picked = u.picked.map((p) => ({ ...p, last_at: p.last_at && iso(since(Date.parse(p.last_at))) }));
      Object.assign(u, { range: moved(u.range), zoomedFrom: moved(u.zoomedFrom ?? null), weeks: sampleWeeks(ctx) });
    }
    for (const id of wearStates.keys()) if (!u.picked.some((p) => p.id === id)) wearStates.delete(id);
    const { picked, range } = u;
    const canSave = ctx.ontology.role === 'engineer' || ctx.ontology.role === 'admin';
    const chips = picked
      .map(
        (p) =>
          `<span class="badge break-anywhere">${esc(p.tag)} <button class="btn-link" type="button" data-remove="${esc(p.id)}" aria-label="${esc(t('explorer.remove', { tag: p.tag }))}">×</button></span>`,
      )
      .join(' ');
    const rangeBar = range
      ? `<form id="explorer-range" class="row gap-2 wrap items-end" data-tour="explorer-range">
          ${(['1h', '24h', '7d', '30d'] as const).map((p) => `<button class="btn sm" type="button" data-preset="${p}">${esc(t('explorer.range.last', { period: lengthOfTime(PRESETS[p]) }))}</button>`).join('')}
          <button class="btn sm" type="button" data-preset="data" title="${esc(t('explorer.range.latestHint'))}">${esc(t('explorer.range.latest'))}</button>
          <label class="field">${esc(t('explorer.range.from'))}${datedInput({ name: 'from', kind: 'datetime-local', value: localInput(range.from) })}</label>
          <label class="field">${esc(t('explorer.range.to'))}${datedInput({ name: 'to', kind: 'datetime-local', value: localInput(range.to) })}</label>
          <button class="btn sm" type="submit">${esc(t('explorer.range.show'))}</button>
          <button class="btn sm" type="button" data-pan="-1" aria-label="${esc(t('explorer.range.earlier'))}">←</button>
          <button class="btn sm" type="button" data-zoom-out>${esc(t('explorer.range.zoomOut'))}</button>
          ${u.zoomedFrom ? `<button class="btn sm" type="button" data-zoom-reset>${esc(t('explorer.range.reset'))}</button>` : ''}
          <button class="btn sm" type="button" data-pan="1" aria-label="${esc(t('explorer.range.later'))}">→</button>
          ${canSave && saving?.key !== chartsKey(u) ? button(t('explorer.range.save'), { size: 'sm', attrs: { 'data-save-insight': true } }) : ''}
        </form>
        <p class="small soft" data-range-reads-as>${tHtml('explorer.range.readsAs', { from: readsAsOutput('from', localInput(range.from), 'datetime-local'), to: readsAsOutput('to', localInput(range.to), 'datetime-local') })}</p>${ends}
        ${canSave && saving?.key === chartsKey(u) ? `<div class="stack gap-1_5"><h3>${esc(t('explorer.save.title'))}</h3><p class="small soft">${esc(t('explorer.save.hint'))}</p>${draftForm('insight-save', saving.text, savingBusy)}</div>` : ''}`
      : '';
    const charts = picked
      .map(
        (p) => `<div class="card stack gap-1_5">
          <div class="row justify-between"><strong><code class="break-anywhere">${esc(p.tag)}</code></strong><span class="small soft">${esc(p.unit ?? '')}</span></div>
          <div data-plot="${esc(p.id)}">${skeleton.chart(t('explorer.loadingReadings'), TIME_CHART.height)}</div>
          <div data-wear="${esc(p.id)}"></div>
        </div>`,
      )
      .join('');
    return `${head}<div class="card stack gap-3">
        ${search(picked.length ? `<div class="row gap-1_5 wrap" data-picked>${chips}</div>` : hint)}
        ${rangeBar}
      </div>
      <div class="stack gap-3 mt-3" data-charts data-tour="explorer-charts">${charts}</div>
      ${picked.length && range ? `<div class="mt-3" data-compare-wrap>${compareCard(u)}</div>` : ''}`;
  },
  bind(root, ctx) {
    bindReadsAs(root);
    clearTimeout(findTimer);
    addFromLink(ctx);
    bindSearch(root, ctx);
    onAll(root, '[data-remove]', 'click', (el) => {
      const u = ui(ctx);
      u.picked = u.picked.filter((p) => p.id !== el.dataset.remove);
      if (!u.picked.length) Object.assign(u, { range: null, zoomedFrom: null });
      ctx.rerender();
    });
    const form = root.querySelector<HTMLFormElement>('#explorer-range');
    const range = ui(ctx).range;
    if (form && range) {
      onAll(form, '[data-preset]', 'click', (el) =>
        setRange(ctx, presetRange(el.dataset.preset as Preset, ui(ctx).picked, latestOf(ctx))),
      );
      onAll(form, '[data-pan]', 'click', (el) => setRange(ctx, pan(range, el.dataset.pan === '-1' ? -1 : 1), 'move'));
      onAll(form, '[data-zoom-out]', 'click', () => setRange(ctx, zoomOut(range), 'move'));
      onAll(form, '[data-zoom-reset]', 'click', () => {
        const back = ui(ctx).zoomedFrom;
        if (back) setRange(ctx, back);
      });
      form.addEventListener(
        'submit',
        (e) => {
          e.preventDefault();
          // The inputs show whole minutes: one left as shown keeps its exact time.
          const read = (name: 'from' | 'to') => {
            const typed = field(form, name);
            return typed === localInput(range[name]) ? Date.parse(range[name]) : fromInput(typed);
          };
          const from = read('from');
          const to = read('to');
          if (!(Number.isFinite(from) && Number.isFinite(to) && to > from)) {
            ctx.toast(t('explorer.startBeforeEnd'));
            return;
          }
          if (to - from > MAX_SPAN) {
            ctx.toast(t('explorer.atMostFiveYears'));
            return;
          }
          setRange(ctx, { from: iso(from), to: iso(to) });
        },
        { signal: bound() },
      );
    }
    onAll(root, '[data-save-insight]', 'click', () => {
      const u = ui(ctx);
      if (!u.range) return;
      saving = {
        key: chartsKey(u),
        // The sample's readings move on, which words people keep don't: the insight says its range itself.
        text: seriesDraft(
          u.picked.map((p) => p.tag),
          isSample(ctx) ? null : u.range,
        ),
      };
      ctx.rerender();
    });
    const saveForm = root.querySelector<HTMLFormElement>('#insight-save');
    if (saveForm && saving) {
      bindDraft(saveForm, saving.text);
      onAll(saveForm, '[data-cancel]', 'click', () => {
        saving = null;
        ctx.rerender();
      });
      onSubmit(root, '#insight-save', () => saveInsight(ctx));
    }
    root.addEventListener(
      'click',
      (e) => {
        const to = e.target instanceof Element ? e.target.closest<HTMLElement>('[data-show-from]') : null;
        if (to) setRange(ctx, { from: to.dataset.showFrom ?? '', to: to.dataset.showTo ?? '' });
      },
      { signal: bound() },
    );
    root.querySelectorAll<HTMLElement>('[data-wear]').forEach((box) => drawWear(box, ctx));
    loadCharts(root, ctx);
    bindCompare(root, ctx);
  },
};

export default view;
