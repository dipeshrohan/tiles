// Minimal SVG charts. Colors come from CSS variables so charts follow the theme.

import type { SignalSeries } from './api.ts';
import { esc, fmt } from './dom.ts';
import { hiddenParts, registerChart, type ChartData } from './chart-data.ts';
import { t } from './i18n.ts';
import {
  clockOf,
  dateTime,
  dayMonth,
  month,
  significant,
  time,
  upTo,
  year,
  zonedParts,
  zonedTime,
  zoneOffset,
} from './format.ts';

export interface Series {
  values: (number | null)[];
  color: string;
  label?: string;
  width?: number;
  dash?: string;
}

export interface Band {
  from: number;
  to: number;
  color: string;
}

export interface Marker {
  x: number;
  label: string;
  color: string;
  width?: number;
  bottom?: boolean;
}

export interface LineChartOptions {
  series: Series[];
  width?: number;
  height?: number;
  bands?: Band[];
  markers?: Marker[];
  xLabel?: string;
  yLabel?: string;
  xFormat?: (i: number) => string | number;
  yMin?: number;
  yMax?: number;
  title?: string; // what the chart shows, for screen readers (default: the y label)
}

export interface DumbbellRow {
  label: string;
  sub?: string;
  a: number;
  b: number;
}

export interface BarItem {
  label: string;
  value: number;
  color?: string;
}

export interface HeatmapOptions {
  xs: number[];
  ys: number[];
  grid: number[][];
  min: number;
  max: number;
  xLabel: string;
  yLabel: string;
  width?: number;
  height?: number;
  format?: (v: number) => string;
}

const PAD = { l: 52, r: 16, t: 24, b: 30 };
// Kept free above the highest and below the lowest value (#653): a peak doesn't touch the edge, and a
// level's label below its line stays above the times.
const ROOM = 12;

// The width to draw a chart at before its box is on the page: the content's, at least the chart's
// design width and at most three times it. Outside a browser it is the design width.
export function fitWidth(design: number): number {
  const main = typeof document === 'undefined' ? null : document.querySelector('main');
  if (!main) return design;
  const available = main.clientWidth - 48 - 40; // the page's and a card's padding
  return Math.round(Math.min(design * 3, Math.max(design, available)));
}

// The width to draw a chart at inside `box` (the card it fills), so that it is shown at the size it
// is drawn and its text keeps its size (review H-07: a record's chart beside a list): the box's content
// width, at least MIN_CHART (a narrower box scales it down) and at most three times its design width.
// Before the box is on the page, fitWidth's.
export const MIN_CHART = 240;
export function fitBox(box: Element | null, design: number): number {
  if (!box || typeof getComputedStyle === 'undefined') return fitWidth(design);
  const style = getComputedStyle(box);
  const inner = box.clientWidth - (parseFloat(style.paddingLeft) || 0) - (parseFloat(style.paddingRight) || 0);
  if (!(inner > 0)) return fitWidth(design);
  return Math.round(Math.min(design * 3, Math.max(MIN_CHART, inner)));
}

// Charts in a page's HTML, drawn at the width of the place they are given (#653): `draw` is called with
// the width `id`'s place had last (at first a guess), and app.ts draws those whose place has another
// width again before they are seen (fitDrawn in charts.ts).
export const fitted = new Map<string, { design: number; width: number; draw: (width: number) => string }>();
export function toFit(id: string, design: number, draw: (width: number) => string): string {
  const width = fitted.get(id)?.width ?? fitWidth(design);
  fitted.set(id, { design, width, draw });
  return `<div data-fit="${esc(id)}">${draw(width)}</div>`;
}

// The decimals that tick values need to be written exactly ("10", "12.5"), none beyond (review H-07:
// "10.00" to "15.00"); at most `max`.
export function tickDigits(values: readonly number[], max = 3): number {
  for (let d = 0; d < max; d++) {
    const f = 10 ** d;
    if (values.every((v) => Math.abs(Math.round(v * f) / f - v) <= 1e-9 * Math.max(1, Math.abs(v)))) return d;
  }
  return max;
}

// A value beside its line, squeezed when it is longer than the space there (-1,000,000).
const Y_DIGITS = 7;
function yTick(v: number, y: number, digits: number): string {
  const text = fmt(Number(v.toFixed(digits)) || 0, digits);
  const room = PAD.l - 6;
  return `<text class="tick" x="${room}" y="${y + 4}" text-anchor="end"${text.length > 7 ? ` textLength="${room}" lengthAdjust="spacingAndGlyphs"` : ''}>${text}</text>`;
}
// Words under their place on the axis, moved in where they would leave the chart, squeezed when they
// are longer than it: a letter is up to 7 wide.
function xTick(text: string, x: number, y: number, width: number, cls = 'tick'): string {
  const half = Math.min(width / 2, text.length * 3.5);
  const long = text.length * 6 > width ? ` textLength="${width}" lengthAdjust="spacingAndGlyphs"` : '';
  return `<text class="${cls}" x="${Math.max(half, Math.min(width - half, x))}" y="${y}" text-anchor="middle"${long}>${esc(text)}</text>`;
}

function scale(d0: number, d1: number, r0: number, r1: number): (v: number) => number {
  const span = d1 - d0 || 1;
  return (v: number) => r0 + ((v - d0) / span) * (r1 - r0);
}

function ticks(lo: number, hi: number, n = 5): number[] {
  const step = niceStep((hi - lo) / n);
  const out: number[] = [];
  for (let v = Math.ceil(lo / step) * step; v <= hi + 1e-9; v += step) out.push(v);
  return out;
}

function niceStep(raw: number): number {
  const p = 10 ** Math.floor(Math.log10(raw || 1));
  const m = raw / p;
  return (m < 1.5 ? 1 : m < 3 ? 2 : m < 7 ? 5 : 10) * p;
}

// The opening of a chart: an image to screen readers, named by its title and a short summary of what
// it shows (the numbers a sighted reader takes from it). In aria-label only: a <title> as well would
// be read twice, and show as a tooltip over the whole chart.
// A chart that can be read point by point (U5.03) is also focusable, says how, and carries its data's
// id (js/lib/chart-data.ts) and the parts its legend hid.
function open(width: number, height: number, title: string, summary: string, cls = 'chart', id?: string): string {
  const name = [title, summary, id ? t('svg.readHint') : ''].filter(Boolean).join('. ');
  const read = id ? ` data-chart="${id}" tabindex="0"` : '';
  return `<svg class="${cls}" viewBox="0 0 ${width} ${height}" style="max-width:${width * 1.5}px" role="img" aria-label="${esc(name)}"${read}>`;
}

// Row labels at their real width (#607): the space a chart keeps for them suits Inter, and a computer
// without it draws them in a wider font. `room` is the space they need, at least what the chart
// keeps; a label wider than `most` takes more lines, broken after a space or a mark such as "_", or
// within a word that is itself too long. Outside a browser there is nothing to measure.
export const LABEL_LINE = 14;
export function rowLabels(
  texts: readonly string[],
  cls: 'label' | 'tick' | 'axis',
  room: number,
  most: number,
): { room: number; lines: string[][] } {
  // As SVG draws them, so that a place in the text is a place in what was measured.
  const said = texts.map((s) => s.replace(/\s+/g, ' ').trim());
  if (typeof document === 'undefined') return { room, lines: said.map((s) => [s]) };
  const probe = document.createElement('div');
  probe.innerHTML = `<svg class="chart">${said.map((s) => `<text class="${cls}">${esc(s)}</text>`).join('')}</svg>`;
  document.body.append(probe);
  const drawn = probe.querySelectorAll('text');
  let widest = room;
  const lines = said.map((s, k) => {
    const wide = (from: number, to: number) => (to > from ? drawn[k]!.getSubStringLength(from, to - from) : 0);
    const out: string[] = [];
    let from = 0;
    do {
      let end = s.length;
      if (wide(from, end) > most) {
        let word = 0; // the last place to break that fits, and the last letter that does
        let letter = from + 1;
        for (let i = from + 1; i < s.length && wide(from, i) <= most; i++) {
          if (/[\uD800-\uDBFF]/.test(s[i - 1]!)) continue; // half of a character
          letter = i;
          if (/[\s_.·/-]/.test(s[i - 1]!)) word = i;
        }
        end = word || letter;
      }
      widest = Math.max(widest, Math.ceil(wide(from, end)));
      out.push(s.slice(from, end).trim());
      from = end;
    } while (from < s.length);
    return out;
  });
  probe.remove();
  return { room: widest, lines };
}

// A row's label, ending at `x`, its lines around `y`.
export function rowLabel(
  lines: readonly string[],
  cls: 'label' | 'tick',
  x: number,
  y: number,
  anchor: 'end' | 'start' = 'end',
): string {
  const text =
    lines.length > 1
      ? lines.map((s, i) => `<tspan x="${x}"${i ? ` dy="${LABEL_LINE}"` : ''}>${esc(s)}</tspan>`).join('')
      : esc(lines[0]);
  return `<text class="${cls}" x="${x}" y="${y - ((lines.length - 1) * LABEL_LINE) / 2}" text-anchor="${anchor}">${text}</text>`;
}

// Where each row starts, and after them where the last ends: a row grows by its label's extra lines.
export function rowTops(lines: readonly (readonly string[])[], rowH: number): number[] {
  const tops = [0];
  for (const l of lines) tops.push(tops.at(-1)! + rowH + (l.length - 1) * LABEL_LINE);
  return tops;
}

export interface LegendItem {
  part: string; // what it shows and hides: "line", "band", "levels", "spans", "s0"…
  label: string;
  color: string;
}

// The chart with its tools above it (U5.03): a legend whose items show and hide their part (when
// there is more than one), and the chart saved as PNG or its data as CSV.
function chartBox(id: string, title: string, chart: string, legend: LegendItem[]): string {
  // What the legend hid stays hidden by what the chart is, whatever its data (panned, zoomed).
  const key = `${title}|${legend.map((l) => l.part).join(',')}`;
  const off = hiddenParts(key);
  const svg = chart
    .replace('<svg ', `<svg data-chart-key="${esc(key)}" data-hidden="${esc([...off].join(' '))}" `)
    .replace(/data-part="([\w-]+)"/g, (m: string, part: string) => (off.has(part) ? `${m} display="none"` : m));
  const keys =
    legend.length > 1
      ? `<span class="chart-legend" role="group" aria-label="${esc(t('svg.showOrHide'))}">${legend
          .map(
            (l) =>
              `<button class="chart-key" type="button" data-chart-toggle="${esc(l.part)}" aria-pressed="${!off.has(l.part)}"><span class="chart-swatch" style="--swatch:${l.color}"></span>${esc(l.label)}</button>`,
          )
          .join('')}</span>`
      : '<span></span>';
  const named = title || t('svg.theChart');
  return `<div class="chart-box"><div class="chart-tools" data-chart-for="${id}">${keys}<span class="chart-actions"><button class="btn ghost sm" type="button" data-chart-png aria-label="${esc(t('svg.savePng', { title: named }))}">${esc(t('svg.png'))}</button><button class="btn ghost sm" type="button" data-chart-csv aria-label="${esc(t('svg.exportCsv', { title: named }))}">${esc(t('svg.csv'))}</button></span></div>${svg}</div>`;
}

// "a, b and c"; with more than `max`, the first ones and how many more.
export function listed(items: string[], max = 8): string {
  const shown = items.length > max ? [...items.slice(0, max), t('svg.more', { count: items.length - max })] : items;
  return shown.length < 2
    ? (shown[0] ?? '')
    : t('svg.and', { list: shown.slice(0, -1).join(', '), last: shown.at(-1) ?? '' });
}

// A number as a summary reads it: as many digits as its size needs, no trailing zeros.
// Below 1, three significant digits (0.000234, not 0).
// The formatters are made once: toLocaleString makes one for every call, and a chart reads out
// thousands of points (U5.03).
// format.ts keeps one formatter per language and options.
export const num = (x: number): string => {
  const abs = Math.abs(x);
  if (abs > 0 && abs < 1) return significant(x, 3);
  return upTo(x, abs >= 100 ? 0 : abs >= 10 ? 1 : 2);
};

// The lowest and highest of some values, in one pass (no spreading: there may be many).
function extent(values: Iterable<number>): [number, number] {
  let lo = Infinity;
  let hi = -Infinity;
  for (const v of values) {
    if (v < lo) lo = v;
    if (v > hi) hi = v;
  }
  return [lo, hi];
}

// "lo to hi", or one number when they read the same.
const span = ([lo, hi]: [number, number], format = num): string => {
  if (!Number.isFinite(lo)) return t('svg.noValues');
  return format(lo) === format(hi) ? format(lo) : t('svg.span', { lo: format(lo), hi: format(hi) });
};
const range = (values: number[], format = num): string => span(extent(values), format);

// A time as a chart's summary gives it: UTC, to the minute.
const at = (t: number): string => `${new Date(t).toISOString().slice(0, 16).replace('T', ' ')} UTC`;

// series: [{ values: number[] (null = gap), color, label, width }]
// bands: [{ from, to, color }] in x index units; markers: [{ x, label, color }]
export function lineChart({
  series,
  width = 760,
  height = 260,
  bands = [],
  markers = [],
  xLabel = '',
  yLabel = '',
  xFormat = (i) => i,
  yMin,
  yMax,
  title = yLabel,
}: LineChartOptions): string {
  const n = Math.max(...series.map((s) => s.values.length));
  const all = series.flatMap((s) => s.values.filter((v): v is number => v !== null && Number.isFinite(v)));
  const lo = yMin ?? Math.min(...all);
  const hi = yMax ?? Math.max(...all);
  const x = scale(0, n - 1, PAD.l, width - PAD.r);
  // An end the page sets is the chart's edge.
  const y = scale(lo, hi, height - PAD.b - (yMin === undefined ? ROOM : 0), PAD.t + (yMax === undefined ? ROOM : 0));
  const yt = ticks(lo, hi, 4);
  const yDigits = tickDigits(yt, Y_DIGITS); // only the digits the ticks need (review H-07)
  // As many of the ticks as their labels have room for, side by side: a character is about 6 wide.
  const every = ticks(0, n - 1, 6);
  const longest = Math.max(0, ...every.map((i) => String(xFormat(i)).length)) * 6 + 8;
  const apart = Math.abs(x(every[1] ?? n) - x(every[0] ?? 0));
  const step = Math.max(1, Math.ceil(longest / apart));
  const xt = every.filter((_, i) => i % step === 0);
  // The axis' name stands under the ticks, at the right: a little lower where the last one's label is above it.
  const last = xt.at(-1);
  const crowded =
    xLabel !== '' && last !== undefined && x(last) + (longest - 8) / 2 > width - PAD.r - xLabel.length * 6 - 8;
  const foot = crowded ? 8 : 0;
  const paths = series.map((s, k) => {
    let d = '';
    let dots = '';
    let pen = false;
    s.values.forEach((v, i) => {
      if (v === null || !Number.isFinite(v)) {
        pen = false;
        return;
      }
      const next = s.values[i + 1];
      // A value alone between gaps joins to nothing: a dot, or it wouldn't show.
      if (!pen && (next === null || next === undefined || !Number.isFinite(next)))
        dots += `<circle data-part="s${k}" cx="${x(i).toFixed(1)}" cy="${y(v).toFixed(1)}" r="2" fill="${s.color}"/>`;
      d += `${pen ? 'L' : 'M'}${x(i).toFixed(1)},${y(v).toFixed(1)}`;
      pen = true;
    });
    return `<path data-part="s${k}" d="${d}" fill="none" stroke="${s.color}" stroke-width="${s.width ?? 1.5}" ${s.dash ? `stroke-dasharray="${s.dash}"` : ''} stroke-linejoin="round"/>${dots}`;
  });
  // A marker's name beside its line, on its other side where the chart ends, and a line lower than one
  // it would meet.
  const said: { x: number; end: number; line: number; left: boolean }[] = [];
  for (const m of markers) {
    const long = m.label.length * 7;
    const left = x(m.x) + 4 + long > width;
    const start = left ? x(m.x) - 4 - long : x(m.x) + 4;
    const meets = m.bottom ? [] : said.filter((o) => o.x < start + long && start < o.end).map((o) => o.line);
    let line = 0;
    while (meets.includes(line)) line++;
    said.push({ x: start, end: m.bottom ? -1 : start + long, line, left });
  }
  const names = series.map(
    (s, i) => s.label ?? (series.length > 1 ? t('svg.lineN', { n: i + 1 }) : yLabel || t('svg.value')),
  );
  const xText = (i: number) => `${xLabel ? `${xLabel} ` : ''}${xFormat(i)}`;
  const unit = yLabel ? ` ${yLabel}` : '';
  const ok = (v: number | null | undefined): v is number => v !== null && v !== undefined && Number.isFinite(v);
  const data: ChartData = {
    title,
    xs: Array.from({ length: n }, (_, i) => x(i)),
    labels: Array.from({ length: n }, (_, i) => xText(i)),
    series: series.map((s, k) => ({
      name: names[k] ?? '',
      ys: Array.from({ length: n }, (_, i) => (ok(s.values[i]) ? y(s.values[i]!) : null)),
      text: Array.from({ length: n }, (_, i) => (ok(s.values[i]) ? `${num(s.values[i]!)}${unit}` : '')),
    })),
    top: PAD.t,
    bottom: height - PAD.b,
    csv: {
      head: [xLabel || 'x', ...names],
      rows: Array.from({ length: n }, (_, i) => [
        String(xFormat(i)),
        ...series.map((s) => (ok(s.values[i]) ? s.values[i]! : '')),
      ]),
    },
  };
  const id = registerChart(data);
  const summary = [
    xLabel ? t('svg.pointsAlong', { count: n, axis: xLabel }) : t('svg.points', { count: n }),
    ...series.map(
      (s, i) =>
        `${s.label ?? (series.length > 1 ? t('svg.lineLower', { n: i + 1 }) : t('svg.values'))} ${range(s.values.filter((v): v is number => v !== null && Number.isFinite(v)))}`,
    ),
    bands.length ? t('svg.shadedWindows', { count: bands.length }) : '',
    markers.length ? t('svg.marked', { list: listed(markers.map((m) => m.label)) }) : '',
  ].filter(Boolean);
  const svg = `${open(width, height + foot, title, summary.join('; '), 'chart', id)}
    ${bands.map((b) => `<rect class="shade" x="${x(b.from)}" y="${PAD.t}" width="${Math.max(2, x(b.to) - x(b.from))}" height="${height - PAD.t - PAD.b}" fill="${b.color}"/>`).join('')}
    ${yt.map((t) => `<line class="grid" x1="${PAD.l}" x2="${width - PAD.r}" y1="${y(t)}" y2="${y(t)}"/>${yTick(t, y(t), yDigits)}`).join('')}
    ${xt.map((t) => xTick(String(xFormat(t)), x(t), height - PAD.b + 16, width)).join('')}
    ${paths.join('')}
    ${markers.map((m, i) => `<line class="marker" x1="${x(m.x)}" x2="${x(m.x)}" y1="${PAD.t}" y2="${height - PAD.b}" stroke="${m.color}" stroke-width="${m.width ?? 2}"/><text class="tick strong" ${said[i]!.left ? `x="${x(m.x) - 4}" text-anchor="end"` : `x="${x(m.x) + 4}"`} y="${m.bottom ? height - PAD.b - 6 : PAD.t + 10 + said[i]!.line * LABEL_LINE}" fill="${m.color}">${esc(m.label)}</text>`).join('')}
    ${xLabel ? `<text class="axis" x="${width - PAD.r}" y="${height + foot - 2}" text-anchor="end">${esc(xLabel)}</text>` : ''}
    ${yLabel ? `<text class="axis" x="4" y="${PAD.t - 10}">${esc(yLabel)}</text>` : ''}
  </svg>`;
  return chartBox(
    id,
    title,
    svg,
    series.map((s, k) => ({ part: `s${k}`, label: names[k] ?? '', color: s.color })),
  );
}

// rows: [{ label, sub, a, b, aLabel, bLabel }] — dot "a" (failed) vs "b" (target).
export function dumbbell({
  rows,
  width = 620,
  rowH = 64,
  domain,
  xLabel = '',
  left = 240,
}: {
  rows: DumbbellRow[];
  width?: number;
  rowH?: number;
  domain: [number, number];
  xLabel?: string;
  left?: number;
}): string {
  // Room for the longest label or the line under it (#607); on a narrow chart they stand above.
  const narrow = width < NARROW;
  const names = rowLabels(
    rows.map((r) => r.label),
    'label',
    left - 14,
    narrow ? width : width / 2,
  );
  const subs = rowLabels(
    rows.map((r) => r.sub ?? ''),
    'tick',
    names.room,
    narrow ? width : width / 2,
  );
  left = narrow ? 20 : subs.room + 14;
  const tops = rowTops(
    names.lines.map((l, i) => [...l, ...subs.lines[i]!.slice(1)]),
    rowH + (narrow ? 24 : 0),
  );
  const height = tops.at(-1)! + 44;
  const summary = listed(rows.map((r) => t('svg.against', { label: r.label, a: fmt(r.a), b: fmt(r.b) })));
  const x = scale(domain[0], domain[1], left, width - 20);
  const xt = ticks(domain[0], domain[1], Math.min(6, Math.floor((width - left) / 60)));
  return `${open(width, height, xLabel, summary)}
    ${xt.map((t) => `<line class="grid" x1="${x(t)}" x2="${x(t)}" y1="8" y2="${height - 30}"/><text class="tick" x="${x(t)}" y="${height - 16}" text-anchor="middle">${fmt(t)}</text>`).join('')}
    ${rows
      .map((r, i) => {
        // The label's lines, then the line under it, downwards from the row's; narrow, from its top.
        const more = (names.lines[i]!.length - 1) * LABEL_LINE;
        const below = (subs.lines[i]!.length - 1) * LABEL_LINE;
        const cy = tops[i]! + (narrow ? 64 + more + below : 30);
        const top = narrow ? tops[i]! + 14 : cy + 4;
        const at = narrow ? 0 : left - 14;
        const side = narrow ? 'start' : 'end';
        // The two values, 6 apart at least where the dots are close.
        const far = Math.abs(x(r.a) - x(r.b));
        const over = Math.min(8, (far - 6) / 2);
        const beside = (v: number, first: boolean): string =>
          far < 44
            ? `x="${x(v) + (first ? over : -over)}" text-anchor="${first ? 'end' : 'start'}"`
            : `x="${x(v)}" text-anchor="middle"`;
        return `${rowLabel(names.lines[i]!, 'label', at, top + more / 2, side)}
        ${rowLabel(subs.lines[i]!, 'tick', at, top + 16 + more + below / 2, side)}
        <line x1="${x(r.a)}" x2="${x(r.b)}" y1="${cy}" y2="${cy}" stroke="var(--line-strong)" stroke-width="5" stroke-linecap="round"/>
        <circle cx="${x(r.b)}" cy="${cy}" r="8" fill="var(--muted)"/>
        <circle cx="${x(r.a)}" cy="${cy}" r="8" fill="var(--bad)"/>
        <text class="tick strong" ${beside(r.a, r.a <= r.b)} y="${cy - 14}" fill="var(--bad)">${fmt(r.a)}</text>
        <text class="tick" ${beside(r.b, r.b < r.a)} y="${cy - 14}">${fmt(r.b)}</text>`;
      })
      .join('')}
    ${xTick(xLabel, (left + width) / 2, height - 2, width, 'axis')}
  </svg>`;
}

// items: [{ label, value, color }] — horizontal bars from zero (supports negatives).
export function hbars({
  items,
  width = 520,
  rowH = 28,
  format = (v: number) => fmt(v, 2),
  left = 190,
  title = t('svg.barChart'),
}: {
  items: BarItem[];
  width?: number;
  rowH?: number;
  format?: (v: number) => string;
  left?: number;
  title?: string;
}): string {
  // Room for the longest label, at most half the chart; a longer one takes two lines (#607).
  const names = rowLabels(
    items.map((it) => it.label),
    'label',
    Math.min(left - 10, width * 0.4),
    width * 0.42,
  );
  left = names.room + 10;
  const tops = rowTops(names.lines, rowH);
  const height = tops.at(-1)! + 10;
  const maxAbs = Math.max(...items.map((i) => Math.abs(i.value)), 1e-9);
  const hasNeg = items.some((i) => i.value < 0);
  const x = scale(hasNeg ? -maxAbs : 0, maxAbs, left, width - 60);
  const zero = x(0);
  return `${open(width, height, title, listed(items.map((it) => `${it.label} ${format(it.value)}`)))}
    <line class="grid" x1="${zero}" x2="${zero}" y1="0" y2="${height}"/>
    ${items
      .map((it, i) => {
        const cy = 6 + (tops[i]! + tops[i + 1]! - rowH) / 2;
        const x1 = Math.min(zero, x(it.value));
        const w = Math.abs(x(it.value) - zero);
        return `${rowLabel(names.lines[i]!, 'label', left - 10, cy + 15)}
        <rect x="${x1}" y="${cy + 3}" width="${Math.max(1, w)}" height="${rowH - 10}" rx="3" fill="${it.color ?? 'var(--accent)'}"/>
        <text class="tick" x="${Math.max(x(it.value), zero) + 6}" y="${cy + 15}">${esc(format(it.value))}</text>`;
      })
      .join('')}
  </svg>`;
}

// Sequential heatmap for a 2D sweep; low = light, high = accent.
export function heatmap({
  xs,
  ys,
  grid,
  min,
  max,
  xLabel,
  yLabel,
  width = 480,
  height = Math.min(420, Math.round(width * 0.75)),
  format = (v: number) => fmt(v, 2),
}: HeatmapOptions): string {
  const left = 56;
  const bottom = 40;
  const cw = (width - left - 10) / xs.length;
  const ch = (height - bottom - 10) / ys.length;
  const share = (v: number) => (v - min) / (max - min || 1);
  const cells: string[] = [];
  ys.forEach((yv, j) => {
    xs.forEach((xv, i) => {
      const v = grid[j]?.[i] ?? NaN;
      cells.push(
        `<rect x="${left + i * cw}" y="${10 + (ys.length - 1 - j) * ch}" width="${cw + 0.5}" height="${ch + 0.5}" fill="var(--accent)" fill-opacity="${(0.08 + 0.92 * share(v)).toFixed(3)}"><title>${esc(xLabel)} ${fmt(xv, 1)}, ${esc(yLabel)} ${fmt(yv, 1)} → ${format(v)}</title></rect>`,
      );
    });
  });
  const xi = [0, Math.floor(xs.length / 2), xs.length - 1];
  const yi = [0, Math.floor(ys.length / 2), ys.length - 1];
  // The lowest and highest cells, as a reader would look for them.
  let lowest = { v: Infinity, x: NaN, y: NaN };
  let highest = { v: -Infinity, x: NaN, y: NaN };
  ys.forEach((yv, j) =>
    xs.forEach((xv, i) => {
      const v = grid[j]?.[i] ?? NaN;
      if (v < lowest.v) lowest = { v, x: xv, y: yv };
      if (v > highest.v) highest = { v, x: xv, y: yv };
    }),
  );
  const cell = (c: typeof lowest) =>
    t('svg.cellAt', { value: format(c.v), x: xLabel, xv: fmt(c.x, 1), y: yLabel, yv: fmt(c.y, 1) });
  const summary = Number.isFinite(lowest.v)
    ? t('svg.grid', {
        cols: xs.length,
        rows: ys.length,
        x: xLabel,
        y: yLabel,
        lowest: cell(lowest),
        highest: cell(highest),
      })
    : t('svg.noValues');
  return `${open(width, height, t('svg.sweep'), summary)}
    ${cells.join('')}
    ${xi.map((i) => `<text class="tick" x="${left + (i + 0.5) * cw}" y="${height - bottom + 16}" text-anchor="middle">${fmt(xs[i] ?? NaN, 1)}</text>`).join('')}
    ${yi.map((j) => `<text class="tick" x="${left - 6}" y="${10 + (ys.length - 1 - j + 0.5) * ch + 4}" text-anchor="end">${fmt(ys[j] ?? NaN, 1)}</text>`).join('')}
    ${xTick(xLabel, (left + width) / 2, height - 6, width, 'axis')}
    <text class="axis" x="12" y="${10 + (height - bottom) / 2}" transform="rotate(-90 12 ${10 + (height - bottom) / 2})" text-anchor="middle">${esc(yLabel)}</text>
  </svg>`;
}

// ---- time series (Data Explorer) ------------------------------------------

// A point at time `t` (ms since 1970); `lo`/`hi` are a bucket's minimum and maximum.
export interface TimePoint {
  t: number;
  v: number;
  lo: number;
  hi: number;
}

export interface TimeChartOptions {
  points: TimePoint[];
  from: number; // the x axis, ms since 1970
  to: number;
  gap: number; // points further apart than this (ms) are not joined
  color?: string;
  width?: number;
  height?: number;
  yLabel?: string;
  levels?: { v: number; label: string }[]; // reference lines (a threshold, a baseline), kept in view
  spans?: { from: number; to: number }[]; // stretches of time to shade (a warning)
  title?: string; // what the chart shows, for screen readers (default: the y label)
}

export const TIME_CHART = { width: 900, height: 220, pad: PAD };

// The numeric points to plot (text readings are listed, not plotted).
export function toPoints(series: SignalSeries): TimePoint[] {
  return series.points
    .filter((p) => p.value !== null)
    .map((p) => ({ t: Date.parse(p.at), v: p.value!, lo: p.min ?? p.value!, hi: p.max ?? p.value! }));
}

// How far apart two points may be and still be joined: one and a half buckets, or five of the usual steps.
export function gapFor(series: SignalSeries, points: TimePoint[]): number {
  if (series.bucket_s !== null) return series.bucket_s * 1500;
  const steps = points
    .slice(1)
    .map((p, i) => p.t - points[i]!.t)
    .sort((a, b) => a - b);
  const median = steps[Math.floor((steps.length - 1) / 2)];
  return median === undefined ? Infinity : Math.max(1, median * 5);
}

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const STEPS = [
  SECOND,
  5 * SECOND,
  15 * SECOND,
  30 * SECOND,
  MINUTE,
  5 * MINUTE,
  15 * MINUTE,
  30 * MINUTE,
  HOUR,
  3 * HOUR,
  6 * HOUR,
  12 * HOUR,
  DAY,
  2 * DAY,
  3 * DAY, // a week on a narrow phone has two dates at least
  7 * DAY,
  14 * DAY,
  30 * DAY,
  91 * DAY,
  182 * DAY,
  365 * DAY,
];

// About `n` tick times between from and to, on round times of the site's clock (whole minutes,
// hours, days; format.ts's zone, U6.02).
export function timeTicks(from: number, to: number, n = 6): { step: number; ticks: number[] } {
  const step = STEPS.find((s) => (to - from) / s <= n) ?? STEPS[STEPS.length - 1]!;
  const ticks: number[] = [];
  if (step >= 30 * DAY) {
    // Months, quarters, half-years and years start on the 1st of a calendar month.
    const months = Math.round(step / (30.4 * DAY));
    const d = zonedParts(from);
    const firstMonth = d.month - (d.month % months);
    for (let i = 0; ; i += months) {
      const t = zonedTime(d.year, firstMonth + i, 1);
      if (t > to) break;
      if (t >= from) ticks.push(t);
    }
    return { step, ticks };
  }
  // Align to the site's clock, so hour and day ticks fall on the hour and at midnight, also after a
  // daylight-saving change within the range (each tick moves by the change in offset since `from`).
  const offset = -zoneOffset(from) * MINUTE;
  for (let t = Math.ceil((from - offset) / step) * step + offset; t <= to; t += step) {
    const shifted = step >= HOUR ? t - zoneOffset(t) * MINUTE - offset : t;
    if (shifted >= from && shifted <= to) ticks.push(shifted);
  }
  return { step, ticks };
}

// How many times have room side by side.
const timesIn = (room: number): number => Math.max(2, Math.min(6, Math.floor(room / 45)));

export function tickLabel(t: number, step: number): string {
  // In the site's zone (format.ts, U6.02).
  if (step >= 365 * DAY) return year(t);
  if (step >= 30 * DAY) return month(t);
  const date = dayMonth(t);
  if (step >= DAY) return date;
  const c = clockOf(t);
  return c.hour === 0 && c.minute === 0 && c.second === 0 ? date : time(t, { seconds: step < MINUTE });
}

// The time under x (in chart units), kept within the axis.
export function timeAt(x: number, from: number, to: number, width = TIME_CHART.width): number {
  const left = PAD.l;
  const right = width - PAD.r;
  const share = Math.min(1, Math.max(0, (x - left) / (right - left)));
  return from + share * (to - from);
}

// The space the levels' names need beside a plot, measured in the font they are drawn in.
const LEVEL_GAP = 6;
export const NARROW = 480; // below it, names stand above their row, or in a key under the plot
const KEY_LINE = 24;
const KEY_ROW = 16;
const levelRoom = (names: readonly string[]): number =>
  !names.length
    ? 0
    : LEVEL_GAP +
      2 +
      (typeof document === 'undefined'
        ? 7 * Math.max(...names.map((n) => n.length))
        : 1.08 * rowLabels(names, 'axis', 0, Infinity).room); // a chart scaled down rounds its letters up

export function timeChart({
  points,
  from,
  to,
  gap,
  color = 'var(--accent)',
  width = TIME_CHART.width,
  height = TIME_CHART.height,
  yLabel = '',
  levels = [],
  spans = [],
  title = yLabel,
}: TimeChartOptions): string {
  const shown = points.filter((p) => p.t >= from && p.t <= to);
  const when = t('svg.fromTo', { from: at(from), to: at(to) });
  if (!shown.length)
    return `${open(width, height, title, t('svg.noReadings', { when }))}<text class="axis" x="${width / 2}" y="${height / 2}" text-anchor="middle">${esc(t('svg.noReadingsRange'))}</text></svg>`;
  const marks = levels.filter((l) => Number.isFinite(l.v)).map((l) => l.v);
  const [dataLo] = extent(shown.map((p) => p.lo));
  const [, dataHi] = extent(shown.map((p) => p.hi));
  let lo = Math.min(dataLo, ...marks);
  let hi = Math.max(dataHi, ...marks);
  if (lo === hi) [lo, hi] = [lo - 1, hi + 1];
  // The levels' names stand beside the plot, clear of the lines, the readings and the shading (#653).
  // On a narrow chart that room is the readings': they are in a key below the times, with their values.
  const named = levels.flatMap((l, i) => (Number.isFinite(l.v) ? [{ ...l, dash: i % 3 }] : []));
  const narrow = width < NARROW;
  const right = width - Math.max(PAD.r, narrow ? 0 : levelRoom(named.map((l) => l.label)));
  // A level's value as finely as the chart can show it: 100.5 beside 97.8, not 101.
  const fine = Math.min(6, Math.max(0, 2 - Math.floor(Math.log10(hi - lo))));
  // One that would read 0 without being it, in its own digits.
  const levelText = (l: { v: number; label: string }): string =>
    `${l.label} ${l.v && !Number(l.v.toFixed(fine)) ? num(l.v) : upTo(l.v || 0, fine)}`; /* never -0 */
  const keyed = named.map(levelText);
  const keyWidth = narrow ? KEY_LINE + LEVEL_GAP + levelRoom(keyed) : 0;
  const keysInRow = Math.max(1, Math.floor((width - PAD.l) / (keyWidth || width)));
  const base = height - PAD.b - (narrow ? Math.ceil(named.length / keysInRow) * KEY_ROW : 0); // the plot's foot
  const x = scale(from, to, PAD.l, right);
  const y = scale(lo, hi, base - ROOM, PAD.t + ROOM);
  // Runs of points close enough to join.
  const runs: TimePoint[][] = [];
  shown.forEach((p, i) => {
    const prev = shown[i - 1];
    if (!prev || p.t - prev.t > gap) runs.push([p]);
    else runs[runs.length - 1]!.push(p);
  });
  const xy = (t: number, v: number) => `${x(t).toFixed(1)},${y(v).toFixed(1)}`;
  const band = runs
    .filter((r) => r.some((p) => p.hi > p.lo))
    .map(
      (r) =>
        `<path data-part="band" d="M${r.map((p) => xy(p.t, p.hi)).join('L')}L${[...r]
          .reverse()
          .map((p) => xy(p.t, p.lo))
          .join('L')}Z" fill="${color}" fill-opacity="0.18" stroke="none"/>`,
    )
    .join('');
  const lines = runs
    .map((r) =>
      r.length === 1
        ? `<circle data-part="line" cx="${x(r[0]!.t).toFixed(1)}" cy="${y(r[0]!.v).toFixed(1)}" r="2" fill="${color}"/>`
        : `<path data-part="line" d="M${r.map((p) => xy(p.t, p.v)).join('L')}" fill="none" stroke="${color}" stroke-width="1.5" stroke-linejoin="round"/>`,
    )
    .join('');
  const yt = ticks(lo, hi, 4);
  const digits = tickDigits(yt, Y_DIGITS);
  const { step, ticks: xt } = timeTicks(from, to, timesIn(right - PAD.l));
  const shade = spans
    .map((s) => [Math.max(s.from, from), Math.min(s.to, to)] as const)
    .filter(([a, b]) => b >= a)
    .map(([a, b]) => {
      const w = Math.max(2, x(b) - x(a));
      return `<rect class="span" x="${x(a).toFixed(1)}" y="${PAD.t}" width="${w.toFixed(1)}" height="${base - PAD.t}" data-part="spans"/>`;
    })
    .join('');
  // Each name at its line's end; those of lines close together make room for each other.
  const marked = named.map((l) => ({ ...l, at: y(l.v) })).sort((a, b) => a.at - b.at);
  const places = marked.map((l) => l.at + 4);
  places.forEach((p, i) => i && (places[i] = Math.max(p, places[i - 1]! + LABEL_LINE)));
  for (let i = places.length - 1, most = base; i >= 0; i--, most = places[i + 1]! - LABEL_LINE)
    places[i] = Math.min(places[i]!, most);
  const refs = marked
    .map((l, i) => {
      const line = (x1: number, x2: number, at: number): string =>
        `<line class="level l${l.dash}" x1="${x1}" x2="${x2}" y1="${at.toFixed(1)}" y2="${at.toFixed(1)}"/>`;
      const keyX = PAD.l + (i % keysInRow) * keyWidth;
      const keyY = base + PAD.b + Math.floor(i / keysInRow) * KEY_ROW + 4;
      const name = narrow
        ? `${line(keyX, keyX + KEY_LINE, keyY)}<text class="axis" x="${keyX + KEY_LINE + LEVEL_GAP}" y="${keyY + 4}">${esc(levelText(l))}</text>`
        : `<text class="axis" x="${right + LEVEL_GAP}" y="${places[i]!.toFixed(1)}">${esc(l.label)}</text>`;
      return `<g data-part="levels">${line(PAD.l, right, l.at)}${name}</g>`;
    })
    .join('');
  const last = shown[shown.length - 1]!;
  const summary = [
    t('svg.readings', { count: shown.length, when }),
    t('svg.valuesRange', { range: span([dataLo, dataHi]) }),
    t('svg.latest', { value: num(last.v), time: at(last.t) }),
    ...named.map(levelText),
    spans.length ? t('svg.shadedStretches', { count: spans.length }) : '',
  ].filter(Boolean);
  // What each reading reads out as, and the data behind the chart (U5.03).
  const unit = yLabel ? ` ${yLabel}` : '';
  const ranged = shown.some((p) => p.hi > p.lo);
  const data: ChartData = {
    title,
    xs: shown.map((p) => x(p.t)),
    labels: shown.map((p) => readTime(p.t, to - from)),
    series: [
      {
        name: ranged ? t('svg.average') : t('svg.reading'),
        ys: shown.map((p) => y(p.v)),
        text: shown.map((p) =>
          p.hi > p.lo
            ? t('svg.minMax', { value: `${num(p.v)}${unit}`, lo: num(p.lo), hi: num(p.hi) })
            : `${num(p.v)}${unit}`,
        ),
      },
    ],
    top: PAD.t,
    bottom: base,
    csv: {
      head: ranged ? ['time', 'average', 'min', 'max'] : ['time', 'value'],
      rows: shown.map((p) =>
        ranged ? [new Date(p.t).toISOString(), p.v, p.lo, p.hi] : [new Date(p.t).toISOString(), p.v],
      ),
    },
  };
  const id = registerChart(data);
  const legend: LegendItem[] = [
    { part: 'line', label: ranged ? t('svg.average') : t('svg.readingsLabel'), color },
    ...(ranged ? [{ part: 'band', label: t('svg.minToMax'), color }] : []),
    ...(refs
      ? [
          {
            part: 'levels',
            label: levels.length === 1 ? (levels[0]?.label ?? t('svg.level')) : t('svg.levels'),
            color: 'var(--soft)',
          },
        ]
      : []),
    ...(shade ? [{ part: 'spans', label: t('svg.shaded'), color: 'var(--bad)' }] : []),
  ];
  const svg = `${open(width, height, title, summary.join('; '), 'chart', id)}
    ${yt.map((t) => `<line class="grid" x1="${PAD.l}" x2="${right}" y1="${y(t)}" y2="${y(t)}"/>${yTick(t, y(t), digits)}`).join('')}
    ${xt.map((t) => xTick(tickLabel(t, step), x(t), base + 16, width)).join('')}
    ${shade}${band}${lines}${refs}
    ${yLabel ? `<text class="axis" x="4" y="${PAD.t - 10}">${esc(yLabel)}</text>` : ''}
  </svg>`;
  return chartBox(id, title, svg, legend);
}

// A reading's time as read out: to the second for short ranges, the minute otherwise; on the site's
// clock, its zone named (format.ts, U6.02).
function readTime(t: number, span: number): string {
  return dateTime(t, { seconds: span < 6 * HOUR });
}

// Lanes of marks on a time axis (the machine timeline, T10.01): each lane a row of stretches (from
// and to) and instants (from alone), on the same axis as a timeChart of the same width and range,
// so the charts drawn under it line up with it. Each mark's label is its tooltip; the lanes' counts
// are the summary, and the page lists the marks themselves.
export interface Lane {
  label: string;
  color: string;
  marks: { from: number; to?: number; label: string }[];
  since?: { at: number; label: string }; // what is before it isn't given, and the words that say so
}

const LANE = 30;

export function laneChart({
  lanes,
  from,
  to,
  width = TIME_CHART.width,
  title,
}: {
  lanes: Lane[];
  from: number;
  to: number;
  width?: number;
  title: string;
}): string {
  const height = PAD.t + lanes.length * LANE + PAD.b - 12;
  const x = scale(from, to, PAD.l, width - PAD.r);
  const clip = (v: number) => Math.min(width - PAD.r, Math.max(PAD.l, x(v)));
  const { step, ticks: xt } = timeTicks(from, to, timesIn(width - PAD.l - PAD.r));
  const rows = lanes
    .map((lane, i) => {
      const top = PAD.t - 12 + i * LANE;
      const marks = lane.marks
        .filter((m) => (m.to ?? m.from) >= from && m.from <= to)
        .map((m) => {
          const tip = `<title>${esc(m.label)}</title>`;
          if (m.to === undefined)
            return `<circle cx="${clip(m.from).toFixed(1)}" cy="${top + 20}" r="4" fill="${lane.color}">${tip}</circle>`;
          const a = clip(m.from);
          const w = Math.max(3, clip(m.to) - a);
          return `<rect x="${a.toFixed(1)}" y="${top + 14}" width="${w.toFixed(1)}" height="12" rx="2" fill="${lane.color}" fill-opacity="0.7">${tip}</rect>`;
        })
        .join('');
      const cut = lane.since
        ? `<rect class="lane-cut" x="${PAD.l}" y="${top + 13}" width="${(clip(lane.since.at) - PAD.l).toFixed(1)}" height="14"><title>${esc(lane.since.label)}</title></rect>`
        : '';
      return `<line class="grid" x1="${PAD.l}" x2="${width - PAD.r}" y1="${top + 20}" y2="${top + 20}"/><text class="tick strong" x="${PAD.l}" y="${top + 9}">${esc(lane.label)}</text>${cut}${marks}`;
    })
    .join('');
  const summary = [
    t('svg.fromTo', { from: at(from), to: at(to) }),
    ...lanes.map((l) => t('svg.laneCount', { lane: l.label, count: fmt(l.marks.length, 0) })),
    ...new Set(lanes.flatMap((l) => (l.since ? [l.since.label] : []))),
  ].join('; ');
  return `${open(width, height, title, summary, 'chart lanes')}
    ${xt.map((v) => `<line class="grid" x1="${x(v)}" x2="${x(v)}" y1="${PAD.t - 12}" y2="${height - PAD.b + 4}"/>${xTick(tickLabel(v, step), x(v), height - PAD.b + 18, width)}`).join('')}
    ${rows}
  </svg>`;
}
