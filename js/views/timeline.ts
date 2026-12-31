// The machine timeline on the Plant page (T10.01): a machine's warnings, events, planned stops and
// changes as lanes over its readings, on one time axis, and the list of them, newest first. Asked
// once per site, machine and range, again on Refresh.
import type { MachineTimeline } from '../lib/api.ts';
import { onAll, onRetry, bound, esc, fmt, onNavigate, routeOf } from '../lib/dom.ts';
import { dateTime } from '../lib/format.ts';
import { t, type MessageKey } from '../lib/i18n.ts';
import { latestOf, partFailed } from '../lib/sample.ts';
import { gapFor, laneChart, timeChart, toPoints } from '../lib/svg.ts';
import { itemsOf, KIND_LABEL, lanesOf, leftOut, RANGES, rangeOf, type Range } from '../lib/timeline.ts';
import { machineSignals } from '../lib/machine-signals.ts';
import { button, card, loadFailed, skeleton, table, tabs } from '../lib/ui.ts';
import type { Context } from './types.ts';

const LATEST = 10; // rows of the list, until all are asked for
const RANGE_LABEL: Record<Range, MessageKey> = {
  day: 'timeline.range.day',
  week: 'timeline.range.week',
  month: 'timeline.range.month',
};

let shown: { key: string; data: MachineTimeline | null | 'failed' } | null = null;
let all: string | null = null; // the machine and range whose list is shown whole
let asked = 0; // only the latest request's answer is shown
// The range chosen is kept for the tab (U3.05), for every machine.
const uiState = (ctx: Context) => ctx.ui<{ range: Range }>('plant-timeline', { range: 'week' });
const keyOf = (ctx: Context, machine: string): string =>
  `${ctx.ontology.site?.id ?? ''}|${machine}|${uiState(ctx).range}`;

// Readings come in all the time: coming back asks again.
onNavigate((hash) => {
  if (routeOf(hash) !== 'plant') shown = null;
  all = null;
});

onRetry(() => {
  if (shown?.data === 'failed') shown = null;
});

export async function loadTimeline(ctx: Context, machine: string, redraw = false): Promise<void> {
  const site = ctx.ontology.site?.id;
  if (!ctx.api || !site) return;
  const key = keyOf(ctx, machine);
  const mine = ++asked;
  shown = { key, data: null };
  if (redraw) ctx.rerender();
  const { from, to } = rangeOf(uiState(ctx).range, latestOf(ctx));
  let data: MachineTimeline | 'failed';
  try {
    data = await ctx.api.timeline(site, machine, from, to);
  } catch {
    data = 'failed'; // the client showed why
  }
  if (mine === asked && shown?.key === key) {
    shown = { key, data };
    ctx.rerender();
  }
}

// Asked when the card is drawn and nothing is known yet for this machine and range.
export function timelineWanted(ctx: Context, machine: string): boolean {
  return shown?.key !== keyOf(ctx, machine);
}

function body(tl: MachineTimeline, whole: boolean): string {
  const from = Date.parse(tl.start);
  const to = Date.parse(tl.end);
  const items = itemsOf(tl);
  const cut = leftOut(tl);
  if (!items.length && !tl.signals.length && !cut.length) return `<p class="small soft">${esc(t('timeline.none'))}</p>`;
  const lanes = laneChart({
    lanes: lanesOf(items, cut),
    from,
    to,
    title: t('timeline.lanesTitle', { machine: tl.label }),
  });
  const charts = tl.signals
    .map((s) => {
      const points = toPoints(s);
      const spans = tl.warnings
        .filter((w) => w.tag === s.tag)
        .map((w) => ({ from: Date.parse(w.started_at), to: w.ended_at ? Date.parse(w.ended_at) : to }));
      return timeChart({ points, from, to, gap: gapFor(s, points), yLabel: s.unit ?? '', title: s.tag, spans });
    })
    .join('');
  const rows = [...items]
    .reverse()
    .slice(0, whole ? items.length : LATEST)
    .map((i) => {
      const when =
        i.to === undefined
          ? dateTime(i.at)
          : i.ongoing
            ? t('timeline.fromOngoing', { from: dateTime(i.at) })
            : t('timeline.fromTo', { from: dateTime(i.at), to: dateTime(i.to) });
      const what = i.warning
        ? `<a href="#/warnings?show=all&amp;warning=${encodeURIComponent(i.warning)}">${esc(i.what)}</a>`
        : esc(i.what);
      return `<tr><td class="nowrap">${esc(when)}</td><td>${esc(t(KIND_LABEL[i.kind]))}</td><td>${what} <span class="small soft">${esc(i.detail)}</span></td></tr>`;
    })
    .join('');
  return `${lanes}${charts}
    ${tl.more_signals ? `<p class="small soft">${esc(t('timeline.moreSignals', { count: tl.signals.length }))}</p>` : ''}
    ${
      items.length
        ? table({ headers: [t('timeline.when'), t('timeline.kind'), t('timeline.what')], rowsHtml: rows, stacks: true })
        : cut.length
          ? '' // what is left out is said below, so not that there is nothing
          : `<p class="small soft">${esc(t('timeline.nothing'))}</p>`
    }
    ${items.length > LATEST ? button(whole ? t('timeline.showLatest', { count: LATEST }) : tl.more ? t('timeline.showGiven', { count: fmt(items.length) }) : t('timeline.showAll', { count: items.length }), { size: 'sm', class: 'mt-2', attrs: { 'data-timeline-all': true, 'aria-expanded': String(whole) } }) : ''}
    ${cut.map((c) => `<p class="small soft" data-left-out>${esc(c.label)}</p>`).join('')}`;
}

export function timelineCard(ctx: Context, machine: string): string {
  if (!ctx.api || !ctx.ontology.site) return '';
  const data = shown?.key === keyOf(ctx, machine) ? shown.data : null;
  const choose = tabs({
    label: t('timeline.range'),
    items: RANGES.map((r) => [r, t(RANGE_LABEL[r])] as const),
    current: uiState(ctx).range,
    data: 'timeline-range',
  });
  const top = `<div class="card-head"><h2>${esc(t('timeline.title'))}</h2>${choose}</div>`;
  const head = `${top}<p class="small soft">${esc(t('timeline.lead'))}</p>`;
  const attrs = { attrs: { 'data-timeline': '' } };
  if (data === 'failed') return card(`${top}${loadFailed(t('timeline.title'), 3, true, partFailed(ctx))}`, attrs);
  // The lanes and what happened as a table, or also a signal's chart.
  const height = data || !machineSignals(ctx.graph, machine).length ? 400 : 480;
  if (!data) return card(`${head}${skeleton.chart(t('timeline.loading'), height)}`, attrs);
  return card(`${head}${body(data, all === keyOf(ctx, machine))}`, attrs);
}

export function bindTimeline(root: HTMLElement, ctx: Context, machine: string): void {
  if (!root.querySelector('[data-timeline]')) return;
  onAll(root, '[data-timeline-all]', 'click', () => {
    const key = keyOf(ctx, machine);
    all = all === key ? null : key;
    ctx.rerender();
  });
  if (timelineWanted(ctx, machine)) void loadTimeline(ctx, machine);
  root.querySelectorAll<HTMLButtonElement>('[data-timeline-range]').forEach((b) =>
    b.addEventListener(
      'click',
      () => {
        const chosen = b.dataset.timelineRange as Range | undefined;
        if (chosen && RANGES.includes(chosen)) uiState(ctx).range = chosen;
        void loadTimeline(ctx, machine, true);
      },
      { signal: bound() },
    ),
  );
}
