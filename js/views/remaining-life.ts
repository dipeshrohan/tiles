// Remaining life on the Plant page (T9.01): each component at or under a place, its time to its
// wear limit with an interval, soonest first. Asked once per site and place, again on Refresh.
import type { ComponentLife, RemainingLife } from '../lib/api.ts';
import { onRetry, esc, onNavigate, routeOf, escTag } from '../lib/dom.ts';
import { dateTime, duration, number } from '../lib/format.ts';
import { t } from '../lib/i18n.ts';
import { isSample, needsServer, partFailed } from '../lib/sample.ts';
import { button, card, linkButton, loadFailed, table } from '../lib/ui.ts';
import { draftHref } from '../lib/work-orders.ts';
import { machineSignals, ownerOf } from '../lib/machine-signals.ts';
import { machinesUnder } from '../lib/plant.ts';
import { linkedSignals, linksUnread } from './floor-data.ts';
import type { Context } from './types.ts';

// `busy`: asked again, the last answer shown until the next.
let life: { key: string; data: RemainingLife | null | 'failed'; busy?: boolean } | null = null;
let asked = 0; // only the latest request's answer is shown
const keyOf = (ctx: Context, place: string): string => `${ctx.ontology.site?.id ?? ''}|${place}`;

// Readings come in all the time: coming back asks again.
onNavigate((hash) => {
  if (routeOf(hash) !== 'plant') life = null;
});

onRetry(() => {
  if (life?.data === 'failed') life = null;
});

export async function loadLife(ctx: Context, place: string, redraw = false): Promise<void> {
  const site = ctx.ontology.site?.id;
  if (!ctx.api || !site) return;
  const key = keyOf(ctx, place);
  const mine = ++asked;
  const last = life?.key === key && life.data !== 'failed' ? life.data : null;
  life = { key, data: last, busy: last !== null };
  if (redraw) ctx.rerender();
  let data: RemainingLife | 'failed';
  try {
    data = await ctx.api.remainingLife(site, place);
  } catch {
    data = 'failed'; // the client showed why
  }
  if (mine === asked && life?.key === key) {
    life = { key, data };
    ctx.rerender();
  }
}

// Asked when the card is drawn and nothing is known yet for this place.
export function lifeWanted(ctx: Context, place: string): boolean {
  return life?.key !== keyOf(ctx, place);
}

const HOUR = 3_600_000;
const value = (x: number | null, unit: string | null): string =>
  x === null ? '–' : unit ? `${number(x, 1)} ${unit}` : number(x, 1); // i18n-ok

const YEAR_HOURS = 365 * 24;
// Past a year a time is "over a year", whatever the slope's last digits make it (#574: each case is
// one whole message, never a phrase put into another).
const overYear = (hours: number): boolean => hours > YEAR_HOURS;
const span = (hours: number): string => duration(hours * HOUR);

// When it reaches its limit: now, in about some time (earliest to latest), maybe, or not at this pace.
// The earliest comes from the interval's fastest slope and is never after the estimate, which is
// never after the latest; no latest means the interval's slowest slope never gets there.
export function timeLeft(c: ComponentLife): string {
  if (c.verdict === 'not_enough_data') return t('plant.life.noData');
  const { hours_to_limit: at, hours_earliest: earliest, hours_latest: latest } = c;
  if (at === null) {
    if (earliest === null) return t('plant.life.never');
    return overYear(earliest) ? t('plant.life.maybeOverYear') : t('plant.life.maybe', { earliest: span(earliest) });
  }
  if (at === 0) return t('plant.life.now');
  if (earliest === null) return overYear(at) ? t('plant.life.inOverYear') : t('plant.life.in', { duration: span(at) });
  if (latest === null) {
    if (overYear(earliest)) return t('plant.life.inOverYearOrNever');
    return overYear(at)
      ? t('plant.life.inOverYearOrNeverFrom', { earliest: span(earliest) })
      : t('plant.life.inOrNever', { duration: span(at), earliest: span(earliest) });
  }
  if (overYear(earliest)) return t('plant.life.inOverYear');
  if (overYear(at)) return t('plant.life.inOverYearFrom', { earliest: span(earliest) });
  return overYear(latest)
    ? t('plant.life.inBetweenOverYear', { duration: span(at), earliest: span(earliest) })
    : t('plant.life.inBetween', { duration: span(at), earliest: span(earliest), latest: span(latest) });
}

// The next planned stop before the predicted limit (T9.03), or that there is none in time.
export function windowCell(c: ComponentLife): string {
  if (!c.window_needed) return `<td class="soft">–</td>`;
  if (!c.window) return `<td class="text-bad">${esc(t('plant.life.noWindow'))}</td>`;
  const when = dateTime(c.window.starts_at);
  const text = c.window.reason
    ? t('plant.life.windowReason', { reason: c.window.reason, when })
    : t('plant.life.window', { when });
  const late = c.window_safe === false ? ` <span class="badge warn">${esc(t('plant.life.windowLate'))}</span>` : '';
  return `<td>${esc(text)}${late}</td>`;
}

const componentName = (label: string, tag: string): string =>
  `${escTag(label)} <span class="small soft mono">${escTag(tag)}</span>`;

const MOST = 50; // components the API answers with (api_remaining_life.py)

// The components at or under a place: its machines' linked signals with a wear limit, each on the machine
// the API gives it. Null until the whole catalogue is read.
export function wearParts(ctx: Context, place: string) {
  const graph = ctx.graph; // made afresh at each read
  const under = new Set(machinesUnder(graph, place));
  if (![...under].some((m) => machineSignals(graph, m).length)) return [];
  if (linksUnread(ctx)) return null;
  return linkedSignals(ctx)
    .flatMap((s) => {
      const machine =
        s.wear_limit === null || s.node_id === null ? null : ownerOf(graph, s.node_id, s.asset, (m) => under.has(m));
      return machine === null
        ? []
        : [
            {
              id: s.id,
              tag: s.tag,
              unit: s.unit,
              limit: s.wear_limit,
              component: graph.nodes[s.node_id!]?.label ?? '',
              machine: graph.nodes[machine]?.label ?? '',
            },
          ];
    })
    .slice(0, MOST);
}

export function lifeCard(ctx: Context, place: string, onMachine = false): string {
  if (!ctx.api || !ctx.ontology.site) return '';
  const shown = life?.key === keyOf(ctx, place) ? life.data : null;
  const head = `<div class="card-head"><h2>${esc(t('plant.life.title'))}</h2></div>`;
  const attrs = { attrs: { 'data-life': '' } };
  const canEdit = ctx.ontology.role === 'engineer' || ctx.ontology.role === 'admin';
  const lead = `<p class="small soft">${esc(t('plant.life.lead'))}</p>`;
  const headers = [
    ...(onMachine ? [] : [t('plant.coverage.machine')]),
    t('plant.life.component'),
    t('plant.life.level'),
    t('plant.life.left'),
    t('plant.life.windowHead'),
    ...(canEdit ? [{ label: t('workOrders.col.actions'), srOnly: true }] : []),
  ];
  const stacks = { name: onMachine ? 0 : 1 }; // the component
  if (shown === 'failed') return card(`${head}${loadFailed(t('plant.life.title'), 3, true, partFailed(ctx))}`, attrs);
  if (!shown) {
    const parts = wearParts(ctx, place);
    if (parts?.length === 0) return card(`${head}<p class="small soft">${esc(t('plant.life.none'))}</p>`, attrs);
    // What the catalogue knows of each component, at once; what is worked out has its room held, by as
    // many words as it mostly takes, so that they wrap as it will.
    const words = (n: number) => Array(n).fill('<span class="skeleton"></span>').join(' ');
    // Before the catalogue is read, one component not yet known: most machines have one.
    const rows = (parts ?? [null])
      .map(
        (s) => `<tr data-key="${esc(s?.id ?? 'unknown')}">
          ${onMachine ? '' : `<td>${s ? esc(s.machine) : words(1)}</td>`}
          <td>${s ? componentName(s.component, s.tag) : words(3)}</td>
          <td>${words(1)} / ${s ? esc(value(s.limit, s.unit)) : words(1)}</td>
          <td>${words(7)}</td>
          <td>${words(9)}</td>
          ${canEdit ? `<td class="no-print"><span class="btn sm ghost">${words(1)}</span></td>` : ''}
        </tr>`,
      )
      .join('');
    return card(
      `${head}${lead}<div class="life-waiting" aria-busy="true"><span class="sr-only">${esc(t('plant.life.loading'))}</span>${table({ headers, rowsHtml: rows, stacks })}</div>`,
      attrs,
    );
  }
  if (!shown.components.length) return card(`${head}<p class="small soft">${esc(t('plant.life.none'))}</p>`, attrs);
  // Engineers draft a work order for a component heading for its limit (T9.02).
  const draftCell = (c: ComponentLife): string =>
    canEdit
      ? `<td class="no-print">${
          !c.window_needed
            ? ''
            : isSample(ctx)
              ? button(t('workOrders.draftLink'), { size: 'sm', variant: 'ghost', attrs: needsServer(ctx) })
              : linkButton(
                  t('workOrders.draftLink'),
                  draftHref(
                    'component',
                    c.signal_id,
                    t('workOrders.titleFor.component', { component: c.component, machine: c.machine_label }),
                  ),
                  {
                    size: 'sm',
                    variant: 'ghost',
                    attrs: { 'aria-label': t('workOrders.draftNamed', { component: c.component }) },
                  },
                )
        }</td>`
      : '';
  const rows = shown.components
    .map((c) => {
      const soon = c.hours_to_limit !== null && c.hours_to_limit <= 7 * 24;
      return `<tr data-key="${esc(c.signal_id)}">
          ${onMachine ? '' : `<td>${esc(c.machine_label)}</td>`}
          <td>${componentName(c.component, c.tag)}</td>
          <td>${esc(value(c.level, c.unit))} / ${esc(value(c.limit, c.unit))}</td>
          <td${soon ? ' class="text-bad"' : c.verdict === 'not_enough_data' ? ' class="soft"' : ''}>${esc(timeLeft(c))}</td>
          ${windowCell(c)}
          ${draftCell(c)}
        </tr>`;
    })
    .join('');
  return card(
    `${head}
      ${lead}
      <div${life?.busy ? ' aria-busy="true"' : ''}>${table({ headers, rowsHtml: rows, stacks })}</div>
      ${shown.more ? `<p class="small soft">${esc(t('plant.life.more'))}</p>` : ''}`,
    attrs,
  );
}
