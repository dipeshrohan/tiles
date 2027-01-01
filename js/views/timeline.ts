// The machine timeline on the Plant page (T10.01): a machine's warnings, events, planned stops and
// changes as lanes over its readings, on one time axis, and the list of them, newest first. Asked
// once per site, machine and range, again on Refresh.
import type { MachineTimeline } from '../lib/api.ts';
import { onAll, onRetry, bound, esc, onNavigate, routeOf } from '../lib/dom.ts';
import { t, type MessageKey } from '../lib/i18n.ts';
import { latestOf, partFailed } from '../lib/sample.ts';
import type { timelineBody } from '../lib/timeline-card.ts';
import { RANGES, rangeOf, type Range } from '../lib/timeline-range.ts';
import { machineSignals } from '../lib/machine-signals.ts';
import { card, loadFailed, skeleton, tabs } from '../lib/ui.ts';
import { linkedSignals } from './floor-data.ts';
import type { Context } from './types.ts';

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

// What a signal is called on the plant model, if it is linked and the links are known.
const labelOf =
  (ctx: Context) =>
  (tag: string): string | undefined => {
    const node = linkedSignals(ctx).find((s) => s.tag === tag)?.node_id;
    return node ? ctx.graph.nodes[node]?.label : undefined;
  };

// Its content is drawn by the page's file of cards (`draw`, null until it is here); `noFile` says that
// it couldn't be loaded.
export function timelineCard(
  ctx: Context,
  machine: string,
  draw: typeof timelineBody | null,
  noFile: string | null,
): string {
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
  if (noFile) return card(`${top}${noFile}`, attrs);
  // The lanes and what happened as a table, or also a signal's chart.
  // One nothing is connected to has a line that says so.
  const bare = !data && !Object.values(ctx.graph.edges).some((e) => e.from === machine);
  const height = bare ? 20 : data || !machineSignals(ctx.graph, machine).length ? 400 : 480;
  if (!data || !draw) return card(`${head}${skeleton.chart(t('timeline.loading'), height)}`, attrs);
  return card(`${head}${draw(data, all === keyOf(ctx, machine), labelOf(ctx))}`, attrs);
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
