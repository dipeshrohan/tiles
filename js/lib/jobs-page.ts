// The Import data page for a maintenance system's export (T13.06): which column holds what and what the
// import would do. In a file of its own (js/page-jobs.js, js/lib/pages.ts), loaded once a file reads as
// such an export or someone says it is one. The page itself (js/views/imports.ts) reads the file and
// sends the jobs.
import { esc, fmt } from './dom.ts';
import { setFieldError } from './forms.ts';
import { dateTime, upTo } from './format.ts';
import { t } from './i18n.ts';
import type { TimeFormat } from './importer.ts';
import {
  asNumber,
  currencyOf,
  decimalField,
  decimalsOf,
  FIELDS,
  isHidden,
  JOB_FIELDS,
  jobProblems,
  looksLikeJobs,
  maintenanceJobs,
  NUMBERS,
  readNumber,
  suggestJobs,
  summarizeJobs,
  type DecimalMark,
  type Decimals,
  type JobField,
  type JobMapping,
  type NumberField,
} from './maintenance.ts';

import { field, fileTable, input, select } from './ui.ts';

export { jobProblems, looksLikeJobs, maintenanceJobs, suggestJobs, summarizeJobs };

const PREVIEW_ROWS = 5;

// What changes the preview: a column, or how the numbers in it are written.
export const inPreview = (name: string): boolean =>
  JOB_FIELDS.includes(name as JobField) || NUMBERS.some((f) => decimalField(f) === name);

const isNumber = (f: JobField): f is NumberField => NUMBERS.includes(f as NumberField);

// A cell of hours or costs as the number Tiles reads in it; as the file has it until that is settled.
function asRead(cell: string, mark: DecimalMark | ''): string {
  if (!mark || !cell.trim()) return cell;
  const n = readNumber(cell, mark);
  if (n !== null) return upTo(n, 6);
  return t('importer.skip.example', { reason: t('importer.skip.notNumber'), detail: cell });
}

// The first rows, only the columns that are imported: no one's name is shown.
export function jobPreview(header: string[], rows: string[][], m: JobMapping): string {
  const shown = JOB_FIELDS.flatMap((f): [number, DecimalMark | '' | null][] => {
    const i = m.columns[f];
    return i === undefined ? [] : [[i, isNumber(f) ? (m.decimals[f]?.mark ?? '') : null]];
  });
  return fileTable(
    shown.map(([i]) => header[i] ?? ''),
    rows
      .slice(0, PREVIEW_ROWS)
      .map((r) => shown.map(([i, mark]) => (mark === null ? (r[i] ?? '') : asRead(r[i] ?? '', mark)))),
  );
}

// How a column of numbers writes decimals. Each choice names a cell it would read as three decimals, if
// there is one, so none is read so before a person has seen it and said yes.
function decimalChoice(f: NumberField, d: Decimals | undefined): string {
  const { mark = '', unclear = {} } = d ?? {};
  const option = (m: DecimalMark, plain: 'maintenance.map.point' | 'maintenance.map.comma'): [string, string] => {
    const cell = unclear[m] ?? unclear[m === '.' ? ',' : '.'];
    return [m, cell ? t('maintenance.map.readAs', { cell, number: asNumber(cell, m) }) : t(plain)];
  };
  return field(
    t('maintenance.map.decimal', { column: f }),
    select(
      decimalField(f),
      [
        ...(mark ? [] : [['', t('maintenance.map.decimalChoose')] as const]),
        option('.', 'maintenance.map.point'),
        option(',', 'maintenance.map.comma'),
      ],
      mark,
    ),
  );
}

export function jobForm(header: string[], m: JobMapping, formats: readonly (readonly [string, string])[]): string {
  const columns = header.flatMap((h, i): [string, string][] =>
    isHidden(h) ? [] : [[String(i), h || t('imports.columnN', { n: i + 1 })]],
  );
  return `<div class="row gap-3 wrap">${JOB_FIELDS.map((f) =>
    field(t(FIELDS[f].key), select(f, [['', t('maintenance.map.none')], ...columns], String(m.columns[f] ?? ''))),
  ).join('')}</div>
    <div class="row gap-3 wrap">
      ${field(t('maintenance.map.currency'), input({ name: 'currency', value: m.currency, attrs: { maxlength: '3', autocapitalize: 'characters' } }))}
      ${NUMBERS.map((f) => (m.columns[f] === undefined ? '' : decimalChoice(f, m.decimals[f]))).join('')}
      ${field(t('imports.map.timeFormat'), select('timeFormat', formats, m.timeFormat))}
      ${field(t('imports.map.timeZone'), input({ name: 'timeZone', value: m.timeZone }))}
    </div>`;
}

// The form's mapping. A column just `changed` is read from the file again, its decimals and currency: what
// was said of another column says nothing of this one.
export function readJobForm(
  form: HTMLFormElement,
  header: string[],
  rows: string[][],
  before: JobMapping,
  changed: string,
): JobMapping {
  const data = new FormData(form);
  const value = (name: string): string => String(data.get(name) ?? '');
  const columns: JobMapping['columns'] = {};
  for (const f of JOB_FIELDS) if (value(f) !== '') columns[f] = Number(value(f));
  const decimals = Object.fromEntries(
    NUMBERS.map((f) => [
      f,
      changed === f
        ? decimalsOf(rows, columns[f])
        : { ...before.decimals[f], mark: value(decimalField(f)) as Decimals['mark'] },
    ]),
  );
  return {
    columns,
    timeFormat: value('timeFormat') as TimeFormat,
    timeZone: value('timeZone').trim(),
    decimals,
    currency:
      changed === 'parts_cost' ? currencyOf(header, columns.parts_cost) : value('currency').trim().toUpperCase(),
  };
}

export function markJobFields(form: HTMLFormElement, m: JobMapping): void {
  const problems = jobProblems(m);
  for (const name of [...JOB_FIELDS, 'timeZone', 'currency', ...NUMBERS.map(decimalField)]) {
    const el = form.elements.namedItem(name);
    if (el instanceof HTMLInputElement || el instanceof HTMLSelectElement)
      setFieldError(el, problems.find((p) => p.name === name)?.message ?? null);
  }
}

// What the import would do, and what it leaves out.
export function jobSummary(header: string[], rows: string[][], m: JobMapping): string {
  if (jobProblems(m).length) return `<p class="small text-bad">${esc(t('imports.check.fields'))}</p>`;
  const s = summarizeJobs(rows, m);
  const used = new Set(Object.values(m.columns));
  const out = header.filter((_, i) => !used.has(i));
  const skipped = Object.entries(s.skipped).map(([reason, n]) => `${fmt(n, 0)} ${reason}`);
  const line = (text: string): string => `<p class="small soft">${esc(text)}</p>`;
  return `<p data-import-summary>${esc(
    s.first && s.last
      ? t('maintenance.check.jobs', { jobs: s.jobs, rows: s.rows, first: dateTime(s.first), last: dateTime(s.last) })
      : t('maintenance.check.none', { rows: s.rows }),
  )}${skipped.length ? ` ${esc(t('imports.stats.skipped', { list: skipped.join(', ') }))}` : ''}</p>
    ${s.examples.length ? `<ul class="small soft">${s.examples.map((e) => `<li>${esc(t('imports.check.line', { row: e.row, message: e.message }))}</li>`).join('')}</ul>` : ''}
    ${out.length ? line(t('maintenance.check.leftOut', { names: out.join(', ') })) : ''}
    <p><b>${esc(t('maintenance.check.replaces'))}</b></p>`;
}
