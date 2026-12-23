// The Import data page for a maintenance system's export (T13.06): which column holds what and what the
// import would do. In a file of its own (js/page-jobs.js, js/lib/pages.ts), loaded once a file reads as
// such an export or someone says it is one. The page itself (js/views/imports.ts) reads the file and
// sends the jobs.
import { esc, fmt } from './dom.ts';
import { setFieldError } from './forms.ts';
import { dateTime } from './format.ts';
import { t } from './i18n.ts';
import type { TimeFormat } from './importer.ts';
import {
  FIELDS,
  isHidden,
  JOB_FIELDS,
  jobProblems,
  looksLikeJobs,
  maintenanceJobs,
  suggestJobs,
  summarizeJobs,
  type JobField,
  type JobMapping,
} from './maintenance.ts';

export { jobProblems, looksLikeJobs, maintenanceJobs, suggestJobs, summarizeJobs };
export const isJobField = (name: string): boolean => JOB_FIELDS.includes(name as JobField);
import { field, fileTable, input, select } from './ui.ts';

const PREVIEW_ROWS = 5;

// The first rows, only the columns that are imported: no one's name is shown.
export function jobPreview(header: string[], rows: string[][], m: JobMapping): string {
  const shown = JOB_FIELDS.flatMap((f) => m.columns[f] ?? []);
  return fileTable(
    shown.map((i) => header[i] ?? ''),
    rows.slice(0, PREVIEW_ROWS).map((r) => shown.map((i) => r[i] ?? '')),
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
      ${field(t('imports.map.timeFormat'), select('timeFormat', formats, m.timeFormat))}
      ${field(t('imports.map.timeZone'), input({ name: 'timeZone', value: m.timeZone }))}
    </div>
    <label><input type="checkbox" name="decimalComma" ${m.decimalComma ? 'checked' : ''}> ${esc(t('imports.map.decimalComma'))}</label>`;
}

export function readJobForm(form: HTMLFormElement): JobMapping {
  const data = new FormData(form);
  const value = (name: string): string => String(data.get(name) ?? '');
  const columns: JobMapping['columns'] = {};
  for (const f of JOB_FIELDS) if (value(f) !== '') columns[f] = Number(value(f));
  return {
    columns,
    timeFormat: value('timeFormat') as TimeFormat,
    timeZone: value('timeZone').trim(),
    decimalComma: data.has('decimalComma'),
    currency: value('currency').trim().toUpperCase(),
  };
}

export function markJobFields(form: HTMLFormElement, m: JobMapping): void {
  const problems = jobProblems(m);
  for (const name of [...JOB_FIELDS, 'timeZone', 'currency']) {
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
