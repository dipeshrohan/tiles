// A machine's timeline (T10.01), drawn: the lanes over its readings and the list of what happened, newest
// first. In the Plant page's own file of cards; js/views/timeline.ts asks for it and draws its head and its
// shape until then.
import type { MachineTimeline } from './api.ts';
import { esc, escTag, fmt } from './dom.ts';
import { dateTime } from './format.ts';
import { t } from './i18n.ts';
import { gapFor, laneChart, TIME_CHART, timeChart, toFit, toPoints } from './svg.ts';
import { itemsOf, KIND_LABEL, lanesOf, leftOut } from './timeline.ts';
import { button, table } from './ui.ts';

const LATEST = 10; // rows of the list, until all are asked for

// A signal's name and its tag; the tag alone when it isn't linked, or not known yet.
function signalName(tag: string, label: string | undefined): string {
  const mono = `<span class="mono">${escTag(tag)}</span>`;
  return `<p class="small mt-3">${label && label !== tag ? `<b>${esc(label)}</b> <span class="soft">${mono}</span>` : mono}</p>`;
}

// `labelOf` gives what a signal is called on the plant model; `whole` shows every row of the list.
export function timelineBody(
  tl: MachineTimeline,
  whole: boolean,
  labelOf: (tag: string) => string | undefined,
): string {
  const from = Date.parse(tl.start);
  const to = Date.parse(tl.end);
  const items = itemsOf(tl);
  const cut = leftOut(tl);
  if (!items.length && !tl.signals.length && !cut.length) return `<p class="small soft">${esc(t('timeline.none'))}</p>`;
  const lanes = (width: number): string =>
    laneChart({ lanes: lanesOf(items, cut), from, to, width, title: t('timeline.lanesTitle', { machine: tl.label }) });
  const charts = (width: number): string =>
    tl.signals
      .map((s) => {
        const points = toPoints(s);
        const spans = tl.warnings
          .filter((w) => w.tag === s.tag)
          .map((w) => ({ from: Date.parse(w.started_at), to: w.ended_at ? Date.parse(w.ended_at) : to }));
        return `${signalName(s.tag, labelOf(s.tag))}${timeChart({
          points,
          from,
          to,
          gap: gapFor(s, points),
          yLabel: s.unit ?? '',
          title: s.tag,
          spans,
          width,
        })}`;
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
  return `${toFit('timeline', TIME_CHART.width, (width) => lanes(width) + charts(width))}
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
