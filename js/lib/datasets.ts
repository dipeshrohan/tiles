// The correlation finder page's logic (T3.11), apart from the page: a CSV read into a typed batch
// table, the failed values typed in, and the forest plot of the effects.

import type { CorrelationFinding, CorrelationResult, DatasetColumn, DatasetValue } from './api.ts';
import { esc } from './dom.ts';
import { signedNumber } from './format.ts';
import { parseNumber } from './importer.ts';
import { LABEL_LINE, NARROW, rowLabel, rowLabels, rowTops } from './svg.ts';
import { t } from './i18n.ts';

const TRUE = new Set(['true', 'yes']);
const FALSE = new Set(['false', 'no']);

// The name to suggest for a new batch table (review H-10): `base` if no table has it, else the
// first of "base (2)", "base (3)"… that is free, within the API's 200 characters.
export function freeName(base: string, taken: readonly string[], most = 200): string {
  const used = new Set(taken);
  if (!base || !used.has(base)) return base;
  for (let n = 2; ; n++) {
    const suffix = ` (${n})`; // i18n-ok: a number, not words
    const name = `${base.slice(0, most - suffix.length).trimEnd()}${suffix}`;
    if (!used.has(name)) return name;
  }
}

// Each column's kind, from its cells: numbers if every filled one is a number, true/false if every
// one is true/false or yes/no, otherwise text. Names are trimmed, and made unique.
export function inferColumns(header: string[], rows: string[][]): DatasetColumn[] {
  const used = new Set<string>();
  return header.map((raw, i) => {
    const base = (raw.trim() || `column ${i + 1}`).slice(0, 90).trim();
    let name = base;
    for (let n = 2; used.has(name); n++) name = `${base} (${n})`;
    used.add(name);
    const cells = rows.map((r) => (r[i] ?? '').trim()).filter(Boolean);
    const kind: DatasetColumn['kind'] =
      cells.length && cells.every((c) => parseNumber(c, false) !== null)
        ? 'number'
        : cells.length && cells.every((c) => TRUE.has(c.toLowerCase()) || FALSE.has(c.toLowerCase()))
          ? 'bool'
          : 'text';
    return { name, kind };
  });
}

// The rows as the API takes them: each cell as its column's kind, empty ones null.
export function typedRows(rows: string[][], columns: DatasetColumn[]): Record<string, DatasetValue>[] {
  return rows.map((r) =>
    Object.fromEntries(
      columns.map((c, i) => {
        const cell = (r[i] ?? '').trim();
        if (!cell) return [c.name, null];
        if (c.kind === 'number') return [c.name, parseNumber(cell, false)];
        if (c.kind === 'bool') return [c.name, TRUE.has(cell.toLowerCase())];
        return [c.name, cell.slice(0, 1000)];
      }),
    ),
  );
}

// The values typed in that mean a failed batch, as the outcome column's kind; a string says why not.
export function parseNgValues(text: string, kind: DatasetColumn['kind']): DatasetValue[] | string {
  const parts = text
    .split(',')
    .map((p) => p.trim())
    .filter(Boolean);
  if (!parts.length) return kind === 'bool' ? [true] : t('datasets.ngEmpty');
  if (kind === 'number') {
    const numbers = parts.map((p) => parseNumber(p, false));
    return numbers.every((n) => n !== null) ? (numbers as number[]) : t('datasets.ngNumbers');
  }
  if (kind === 'bool') {
    if (!parts.every((p) => TRUE.has(p.toLowerCase()) || FALSE.has(p.toLowerCase()))) return t('datasets.ngBools');
    return parts.map((p) => TRUE.has(p.toLowerCase()));
  }
  return parts;
}

// A split's segment in words: rows with nothing in that column have an empty one.
export const segmentName = (segment: string): string => segment.trim() || t('correlate.noSegment');
// What the API says of an effect, which starts with its segment's name.
export const saidOf = ({ segment, text }: CorrelationResult['explanations'][number]): string =>
  segment.trim() ? text : text.replace(/^\s*:/, `${segmentName(segment)}:`);

// Each effect with its 95% interval on one scale, 0 marked: those whose interval misses 0 stand out.
export function forestPlot(findings: CorrelationFinding[], split: boolean, width = 760): string {
  const shown = findings.filter((f) => f.ci_low !== null && f.ci_high !== null).slice(0, 24);
  if (!shown.length) return `<p class="small soft">${esc(t('datasets.noEffect'))}</p>`;
  const title = (f: CorrelationFinding) => (split ? `${segmentName(f.segment)} · ${f.variable}` : f.variable);
  // Column names come from a file: room for the longest, at most half the plot, then more lines (#607).
  // On a narrow chart they stand above their effects, which keep its whole width (#653).
  const narrow = width < NARROW;
  const names = rowLabels(shown.map(title), 'tick', Math.min(220, width * 0.3), narrow ? width : width / 2);
  const { lines } = names;
  const label = narrow ? 0 : names.room;
  const pad = 16;
  const tops = rowTops(lines, narrow ? 40 : 24);
  // The words at both ends beside the 0, or together under it, or each on its own line (a letter is up to 7 wide).
  const [lower, higher] = [t('datasets.ranLower'), t('datasets.ranHigher')];
  const plot = (width - label - 2 * pad) / 7;
  const under =
    2 * Math.max(lower.length, higher.length) + 3 <= plot ? 0 : lower.length + higher.length + 2 <= plot ? 1 : 2;
  const foot = tops.at(-1)! + 26; // where the 0 is written
  const height = foot + 4 + under * LABEL_LINE;
  const reach = Math.max(1, ...shown.flatMap((f) => [Math.abs(f.ci_low!), Math.abs(f.ci_high!)]));
  const x = (d: number) => label + pad + ((d + reach) / (2 * reach)) * (width - label - 2 * pad);
  const rows = shown
    .map((f, i) => {
      const y = narrow ? tops[i + 1]! : 20 + (tops[i]! + tops[i + 1]!) / 2;
      const more = (lines[i]!.length - 1) * LABEL_LINE;
      const cls = f.clear ? (f.effect > 0 ? 'bad' : 'good') : 'muted';
      return `${narrow ? rowLabel(lines[i]!, 'tick', 0, y - 14 - more / 2, 'start') : rowLabel(lines[i]!, 'tick', label, y + 4)}
        <line class="ci ${cls}" x1="${x(f.ci_low!).toFixed(1)}" x2="${x(f.ci_high!).toFixed(1)}" y1="${y}" y2="${y}"/>
        <circle class="ci ${cls}" cx="${x(f.effect).toFixed(1)}" cy="${y}" r="4"><title>${esc(t('datasets.pointTitle', { d: signedNumber(f.effect, 2), low: signedNumber(f.ci_low!, 2), high: signedNumber(f.ci_high!, 2) }))}</title></circle>`;
    })
    .join('');
  // For screen readers: the effects whose interval misses 0, as the plot makes them stand out.
  const clear = shown.filter((f) => f.clear);
  const detail = clear.length
    ? t('datasets.clearEffects', {
        list: clear
          .map((f) =>
            t('datasets.clearEffect', {
              name: title(f),
              d: signedNumber(f.effect, 2),
              low: signedNumber(f.ci_low!, 2),
              high: signedNumber(f.ci_high!, 2),
            }),
          )
          .join('; '),
      })
    : t('datasets.noClear');
  const summary = t('datasets.summary', { count: shown.length, detail });
  return `<svg class="chart forest" viewBox="0 0 ${width} ${height}" style="max-width:${width * 1.5}px" role="img" aria-label="${esc(summary)}"><title>${esc(summary)}</title>
    <line class="grid" x1="${x(0)}" x2="${x(0)}" y1="12" y2="${foot - 14}"/>
    <text class="tick" x="${x(0)}" y="${foot}" text-anchor="middle">0</text>
    <text class="tick" x="${x(-reach)}" y="${foot + Math.min(1, under) * LABEL_LINE}">${esc(lower)}</text>
    <text class="tick" x="${x(reach)}" y="${foot + under * LABEL_LINE}" text-anchor="end">${esc(higher)}</text>
    ${rows}
  </svg>`;
}
