import { ux } from '../lib/analytics.ts';
import { esc, escTag, field, fmt, need, onAll, bound } from '../lib/dom.ts';
import { decodeText, detectDelimiter, parseCsv } from '../lib/csv.ts';
import {
  inBatches,
  mappingFieldProblems,
  mappingProblems,
  MAX_UNIT,
  readings,
  slugTag,
  statedUnits,
  suggestMapping,
  summarize,
  type ImportMapping,
  type ImportStats,
  type TimeFormat,
} from '../lib/importer.ts';
import type { ImportRun, MaintenanceJobIn } from '../lib/api.ts';
import type { JobMapping } from '../lib/maintenance.ts';
import { fileOnDemand } from '../lib/pages.ts';
import type { Context, View } from './types.ts';
import { t, tHtml, type MessageKey } from '../lib/i18n.ts';
import { setFieldError } from '../lib/forms.ts';
import { apiUnreachable, emptyState, pageHead, skeleton, loadFailed, fileTable } from '../lib/ui.ts';
import { dateTime } from '../lib/format.ts';

// Bulk import (T2.07): backfill readings from a CSV file or historian export. The file is
// read here, in the browser, and sent to the Tiles API in batches; nothing is uploaded
// until the mapping has been checked. A file is readings, or a maintenance system's past jobs (T13.06,
// js/lib/jobs-page.ts, loaded when it is needed).

const BATCH = 5000;
const UNITS_BATCH = 1000;
const JOBS_BATCH = 1000;
const PREVIEW_ROWS = 5;

interface Loaded {
  fileName: string;
  header: string[];
  rows: string[][];
  mapping: ImportMapping;
  assumed?: boolean; // not UTF-8: read as Windows-1252, for a person to check
  jobs: JobMapping | null; // set: the file is a maintenance system's past jobs, not readings
  jobsSite?: string | undefined; // whose clock and columns those were read for
}

interface Running {
  importId: string;
  sent: number;
  stored: number;
  updated: number; // jobs only
  jobs: boolean;
  total: number;
  cancelled: boolean;
  site: { id: string; name: string };
}

// How the last import went: past jobs are on their site's page of them.
interface Result {
  text: string;
  jobs: boolean;
  site: Running['site'];
}

// The file being imported stays in memory while you move around the app, not in saved state.
let loaded: Loaded | null = null;
let running: Running | null = null;
let lastResult: Result | null = null;

type JobTools = typeof import('../lib/jobs-page.ts');
const askJobTools = fileOnDemand<JobTools>('jobs');
let tools: JobTools | null = null; // here whenever a file is read as jobs
// Files picked and kinds chosen so far: only the latest one's answer counts (reading a file and loading
// the tools take time).
let picks = 0;
let kinds = 0;
let waiting = false; // for the tools, since past jobs were chosen: nothing may be imported as readings meanwhile

// Whether a file has a column of order numbers, as a maintenance system's export does: worth loading
// what tells for sure.
export const mayBeJobs = (header: string[]): boolean => header.some((h) => /order|auftrag|^\s*wo([\s_.-]|$)/i.test(h));

// How the file reads as past jobs, once what that takes is here. Null when that can't be loaded (said,
// while it is still `wanted`). Times without an offset are on the site's clock: the export is the plant's,
// wherever it is imported from.
async function asJobs(ctx: Context, l: Loaded, wanted: () => boolean): Promise<JobMapping | null> {
  const fail = (title: MessageKey, description: MessageKey): null => {
    if (wanted()) ctx.toast(t(title), { type: 'error', description: t(description) });
    return null;
  };
  try {
    tools ??= await askJobTools();
    if (!tools) return fail('pages.outdated', 'pages.outdatedBody');
  } catch {
    return fail('imports.jobsFailed', 'pages.failedBody');
  }
  l.jobsSite = ctx.ontology.site?.id;
  return tools.suggestJobs(l.header, l.rows, ctx.ontology.site?.timezone ?? browserZone());
}

const FORMATS: [TimeFormat, MessageKey][] = [
  ['iso', 'imports.format.iso'],
  ['dmy', 'imports.format.dmy'],
  ['mdy', 'imports.format.mdy'],
  ['epoch-s', 'imports.format.epochS'],
  ['epoch-ms', 'imports.format.epochMs'],
];

function browserZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
}

export function load(fileName: string, text: string, zone = browserZone()): Loaded | string {
  const table = parseCsv(text, detectDelimiter(text));
  const [header, ...rows] = table;
  if (!header || header.length < 2 || !rows.length) return t('imports.loadError', { name: fileName });
  return { fileName, header, rows, mapping: suggestMapping(header, rows, zone), jobs: null };
}

function options(header: string[], selected: number, skip: number[] = []): string {
  return header
    .map((h, i) =>
      skip.includes(i)
        ? ''
        : `<option value="${i}" ${i === selected ? 'selected' : ''}>${esc(h || t('imports.columnN', { n: i + 1 }))}</option>`,
    )
    .join('');
}

const formats = (): [string, string][] => FORMATS.map(([f, label]) => [f, t(label)]);

// What the file holds: guessed from its columns, and the person's to change.
function kindForm(l: Loaded): string {
  const kind = (value: string, label: MessageKey, on: boolean): string =>
    `<label><input type="radio" name="kind" value="${value}" ${on ? 'checked' : ''}> ${esc(t(label))}</label>`;
  return `<fieldset class="row gap-4 wrap border-0 p-0">${kind('readings', 'imports.history.readings', !l.jobs)}${kind('maintenance', 'maintenance.kind', Boolean(l.jobs))}</fieldset>`;
}

function mappingForm(l: Loaded): string {
  if (l.jobs && tools)
    return `<form id="import-mapping" class="stack gap-3">${kindForm(l)}${tools.jobForm(l.header, l.jobs, formats())}</form>`;
  const m = l.mapping;
  const long = m.long !== null;
  const columns = long
    ? `<div class="row gap-3 wrap">
        <label class="field">${esc(t('imports.map.tagColumn'))}<select name="tagColumn">${options(l.header, m.long?.tagColumn ?? -1, [m.timeColumn])}</select></label>
        <label class="field">${esc(t('imports.map.valueColumn'))}<select name="valueColumn">${options(l.header, m.long?.valueColumn ?? -1, [m.timeColumn])}</select></label>
        <label class="field">${esc(t('imports.map.unitColumn'))}<select name="unitColumn"><option value="">${esc(t('imports.map.noUnitColumn'))}</option>${options(l.header, m.long?.unitColumn ?? -1, [m.timeColumn])}</select></label>
      </div>
      <p class="small soft">${esc(t('imports.map.longHint'))}</p>`
    : `<div class="table-wrap"><table><thead><tr><th>${esc(t('imports.map.import'))}</th><th>${esc(t('imports.map.column'))}</th><th>${esc(t('imports.map.signal'))}</th><th>${esc(t('signals.edit.unit'))}</th></tr></thead><tbody>${l.header
        .map((h, i) =>
          i === m.timeColumn
            ? ''
            : `<tr><td><input type="checkbox" name="use-${i}" ${m.columns[i] ? 'checked' : ''} aria-label="${esc(t('imports.map.importColumn', { name: h }))}"></td><td>${escTag(h)}</td>
               <td><input type="text" name="tag-${i}" value="${esc(m.columns[i] ?? slugTag(h) ?? '')}" aria-label="${esc(t('imports.map.signalFor', { name: h }))}" class="w-full min-w-field no-print"><span class="on-paper">${escTag(m.columns[i] ?? slugTag(h) ?? '')}</span></td>
               <td><input type="text" name="unit-${i}" value="${esc(m.units[i] ?? '')}" maxlength="${MAX_UNIT}" aria-label="${esc(t('imports.map.unitFor', { name: h }))}" class="w-7em no-print"><span class="on-paper">${escTag(m.units[i] ?? '')}</span></td></tr>`,
        )
        .join('')}</tbody></table></div>`;
  return `<form id="import-mapping" class="stack gap-3">
      ${kindForm(l)}
      <fieldset class="row gap-4 border-0 p-0">
        <label><input type="radio" name="shape" value="wide" ${long ? '' : 'checked'}> ${esc(t('imports.map.wide'))}</label>
        <label><input type="radio" name="shape" value="long" ${long ? 'checked' : ''}> ${esc(t('imports.map.long'))}</label>
      </fieldset>
      <div class="row gap-3 wrap">
        <label class="field">${esc(t('imports.map.timeColumn'))}<select name="timeColumn">${options(l.header, m.timeColumn)}</select></label>
        <label class="field">${esc(t('imports.map.timeFormat'))}<select name="timeFormat">${FORMATS.map(([f, label]) => `<option value="${f}" ${f === m.timeFormat ? 'selected' : ''}>${esc(t(label))}</option>`).join('')}</select></label>
        <label class="field">${esc(t('imports.map.timeZone'))}<input type="text" name="timeZone" value="${esc(m.timeZone)}"></label>
      </div>
      <div class="row gap-4 wrap">
        <label><input type="checkbox" name="decimalComma" ${m.decimalComma ? 'checked' : ''}> ${esc(t('imports.map.decimalComma'))}</label>
        <label><input type="checkbox" name="keepText" ${m.keepText ? 'checked' : ''}> ${esc(t('imports.map.keepText'))}</label>
      </div>
      ${columns}
    </form>`;
}

function pickUnit(form: HTMLFormElement): number | null {
  const v = field(form, 'unitColumn');
  return v === '' ? null : Number(v);
}

export function readMapping(form: HTMLFormElement, header: string[], before: ImportMapping): ImportMapping {
  const timeColumn = Number(field(form, 'timeColumn'));
  const base = {
    timeColumn,
    timeFormat: field(form, 'timeFormat') as TimeFormat,
    timeZone: field(form, 'timeZone').trim(),
    decimalComma: (form.elements.namedItem('decimalComma') as HTMLInputElement | null)?.checked ?? false,
    keepText: (form.elements.namedItem('keepText') as HTMLInputElement | null)?.checked ?? false,
  };
  const shape = (form.querySelector('input[name="shape"]:checked') as HTMLInputElement | null)?.value ?? 'wide';
  if (shape === 'long') {
    const pick = (name: string, fallback: number) => {
      const v = form.elements.namedItem(name);
      return v instanceof HTMLSelectElement && v.value !== '' ? Number(v.value) : fallback;
    };
    const others = header.map((_, i) => i).filter((i) => i !== timeColumn);
    return {
      ...base,
      columns: {},
      units: {},
      long: {
        tagColumn: pick('tagColumn', before.long?.tagColumn ?? others[0] ?? -1),
        valueColumn: pick('valueColumn', before.long?.valueColumn ?? others[1] ?? -1),
        unitColumn: form.elements.namedItem('unitColumn') ? pickUnit(form) : (before.long?.unitColumn ?? null),
      },
    };
  }
  const columns: Record<number, string> = {};
  const units: Record<number, string> = {};
  header.forEach((h, i) => {
    if (i === timeColumn) return;
    const unit = form.elements.namedItem(`unit-${i}`);
    const stated = unit instanceof HTMLInputElement ? unit.value.trim() : before.units[i];
    if (stated) units[i] = stated;
    const use = form.elements.namedItem(`use-${i}`);
    const tag = form.elements.namedItem(`tag-${i}`);
    // Switching from the long shape: suggest the numeric columns again.
    if (!(use instanceof HTMLInputElement)) {
      if (before.long === null && before.columns[i]) columns[i] = before.columns[i] ?? '';
      return;
    }
    if (use.checked) columns[i] = tag instanceof HTMLInputElement ? tag.value.trim() : (slugTag(h) ?? '');
  });
  return { ...base, columns, units, long: null };
}

export function describeStats(s: ImportStats): string {
  const skipped = Object.entries(s.skipped)
    .map(([reason, n]) => `${fmt(n, 0)} ${reason}`)
    .join(', ');
  const counts = { readings: s.readings, count: s.signals.size, rows: s.rows };
  const main =
    s.first && s.last
      ? t('imports.stats.range', {
          ...counts,
          first: s.first.replace('T', ' ').slice(0, 19),
          last: s.last.replace('T', ' ').slice(0, 19),
        })
      : t('imports.stats.all', counts);
  return skipped ? `${main} ${t('imports.stats.skipped', { list: skipped })}` : main;
}

// The mapping's own fields that are wrong, marked where they are (the rest is in the check below).
function markFields(form: HTMLFormElement, l: Loaded): void {
  if (l.jobs) return tools?.markJobFields(form, l.jobs);
  const problems = mappingFieldProblems(l.header, l.mapping);
  for (const name of ['timeColumn', 'timeZone']) {
    const el = form.elements.namedItem(name);
    if (el instanceof HTMLInputElement || el instanceof HTMLSelectElement)
      setFieldError(el, problems.find((p) => p.name === name)?.message ?? null);
  }
}

const blocked = (l: Loaded): boolean =>
  (l.jobs && tools ? tools.jobProblems(l.jobs) : mappingProblems(l.header, l.mapping)).length > 0;

function summaryBox(l: Loaded): string {
  if (l.jobs && tools) return tools.jobSummary(l.header, l.rows, l.jobs);
  // A field's own problem is said under it; here, that there is one, and the rest.
  const fields = mappingFieldProblems(l.header, l.mapping).map((p) => p.message);
  const problems = mappingProblems(l.header, l.mapping).filter((p) => !fields.includes(p));
  if (fields.length) problems.unshift(t('imports.check.fields'));
  if (problems.length)
    return `<div class="stack gap-1">${problems.map((p) => `<p class="small text-bad">${esc(p)}</p>`).join('')}</div>`;
  const stats = summarize(l.rows, l.mapping);
  const examples = stats.examples.length
    ? `<ul class="small soft">${stats.examples.map((e) => `<li>${esc(t('imports.check.line', { row: e.row, message: e.message }))}</li>`).join('')}</ul>`
    : '';
  const signals = [...stats.signals]
    .slice(0, 12)
    .map((tag) => `<span class="badge">${esc([tag, stats.units.get(tag)].filter(Boolean).join(' · '))}</span>`)
    .join(' ');
  const several = [...stats.units].filter(([, unit]) => unit === null).map(([tag]) => tag);
  return `<p data-import-summary>${esc(describeStats(stats))}</p>
    ${signals ? `<p>${signals}${stats.signals.size > 12 ? ' …' : ''}</p>` : ''}${several.length ? `<p class="small text-warn">${esc(t('imports.check.severalUnits', { count: several.length, names: several.slice(0, 5).join(', ') }))}</p>` : ''}${examples}`;
}

const preview = (l: Loaded): string =>
  l.jobs && tools ? tools.jobPreview(l.header, l.rows, l.jobs) : fileTable(l.header, l.rows.slice(0, PREVIEW_ROWS));

function importCard(ctx: Context): string {
  // While the site loads, the form's shape with nothing to pick yet (U2.04): it doesn't jump in.
  if (!ctx.api)
    return `<div class="card stack gap-2"><h2>${esc(t('imports.card.title'))}</h2><p class="small soft">${tHtml('imports.card.noApi', { link: `<a href="#/settings">${esc(t('imports.card.settings'))}</a>` })}</p></div>`;
  const top = `<div class="card stack gap-3" id="import-card"><h2>${esc(t('imports.card.title'))}</h2><p class="small soft">${esc(t('imports.card.lead'))}</p>`;
  // A viewer's card as tall as the form drawn while the site loaded (U2.04): its note in the file's place.
  if (ctx.ontology.role === 'viewer')
    return `${top}<p class="small soft import-slot">${esc(t('imports.card.viewer'))}</p></div>`;
  const l = loaded;
  const busy = running !== null;
  return `${top}
      <label class="field">${esc(t('imports.card.file'))}<input type="file" accept=".csv,.tsv,.txt,text/csv" data-import-file ${busy || !ctx.ontology.site ? 'disabled' : ''}></label>
      ${
        l
          ? `<p class="small">${tHtml('imports.card.loaded', { name: `<b>${esc(l.fileName)}</b>`, rows: l.rows.length, columns: l.header.length })}</p>
             ${l.assumed ? `<p class="small text-warn">${esc(t('imports.card.assumed'))}</p>` : ''}
             ${preview(l)}
             ${mappingForm(l)}
             <div data-import-check aria-live="polite">${summaryBox(l)}</div>
             <div class="row gap-2">
               <button class="btn primary" type="button" data-import-run ${busy || waiting || blocked(l) ? 'disabled' : ''}>${esc(t('imports.map.import'))}</button>
               ${busy ? `<button class="btn" type="button" data-import-cancel>${esc(t('imports.stop'))}</button>` : ''}
             </div>`
          : ''
      }
      <div data-import-progress aria-live="polite">${running ? progress(ctx, running) : lastResult ? resultLine(ctx, lastResult) : ''}</div>
    </div>`;
}

// What an import says of another site than the one open names it.
const elsewhere = (ctx: Context, site: Running['site']): boolean => ctx.ontology.site?.id !== site.id;
const ofSite = (ctx: Context, site: Running['site'], text: string): string =>
  elsewhere(ctx, site) ? t('imports.ofSite', { site: site.name, text }) : text;

const resultLine = (ctx: Context, r: Result): string =>
  `<p>${esc(ofSite(ctx, r.site, r.text))}${r.jobs && !elsewhere(ctx, r.site) ? ` <a href="#/maintenance">${esc(t('maintenance.title'))}</a>` : ''}</p>`;

function progress(ctx: Context, r: Running): string {
  const pct = r.total ? Math.round((100 * r.sent) / r.total) : 0;
  return `<p>${esc(ofSite(ctx, r.site, t('imports.progress', { kind: r.jobs ? 'maintenance' : 'readings', sent: fmt(r.sent, 0), total: fmt(r.total, 0), pct, stored: fmt(r.stored, 0) })))}</p>
    <progress max="${r.total}" value="${r.sent}" class="w-full"></progress>`;
}

function historyCard(): string {
  return `<div class="card stack gap-3"><h2>${esc(t('imports.history.title'))}</h2><div data-import-history aria-live="polite">${skeleton.table(3, 5, t('imports.history.loading'))}</div></div>`;
}

export function historyTable(runs: ImportRun[]): string {
  if (!runs.length)
    return emptyState({
      illustration: 'inbox',
      compact: true,
      level: 3,
      title: t('imports.history.emptyTitle'),
      body: t('imports.history.emptyBody'),
    });
  return `<div class="table-wrap"><table><thead><tr><th>${esc(t('imports.card.file'))}</th><th>${esc(t('imports.history.by'))}</th><th>${esc(t('imports.history.started'))}</th><th>${esc(t('imports.history.sent'))}</th><th>${esc(t('imports.history.new'))}</th><th>${esc(t('imports.history.status'))}</th></tr></thead><tbody>${runs
    .map(
      (r) =>
        `<tr><td>${escTag(r.name)}</td><td>${escTag(r.created_by ?? '—')}</td><td>${esc(dateTime(r.created_at))}</td><td>${esc(t('imports.history.what', { kind: r.kind, count: r.received }))}</td><td>${esc(r.updated ? t('imports.history.changed', { stored: fmt(r.stored, 0), changed: fmt(r.updated, 0) }) : fmt(r.stored, 0))}</td><td>${r.finished_at ? `<span class="badge good">${esc(t('imports.history.finished'))}</span>` : `<span class="badge warn">${esc(t('imports.history.notFinished'))}</span>`}</td></tr>`,
    )
    .join('')}</tbody></table></div>`;
}

async function fillHistory(root: HTMLElement, ctx: Context): Promise<void> {
  const box = root.querySelector('[data-import-history]');
  const site = ctx.ontology.site;
  if (!box) return;
  if (!ctx.api || !site) {
    box.innerHTML = `<p class="small soft">${esc(t('imports.history.noApi'))}</p>`;
    return;
  }
  try {
    box.innerHTML = historyTable(await ctx.api.imports.list(site.id));
  } catch {
    box.innerHTML = loadFailed(t('imports.history.name'));
  }
}

async function runImport(ctx: Context): Promise<void> {
  const l = loaded;
  const site = ctx.ontology.site;
  const api = ctx.api;
  if (!l || !site || !api || running || waiting) return;
  const jobs = l.jobs;
  const planned = jobs ? null : summarize(l.rows, l.mapping);
  const total = jobs && tools ? tools.summarizeJobs(l.rows, jobs).jobs : (planned?.readings ?? 0);
  let run: ImportRun;
  try {
    run = await api.imports.start(site.id, l.fileName, jobs ? 'maintenance' : 'readings');
  } catch {
    return; // the client already showed why
  }
  running = { importId: run.id, sent: 0, stored: 0, updated: 0, jobs: Boolean(jobs), total, cancelled: false, site };
  lastResult = null;
  ctx.rerender();
  const state = running;
  let failure: string | null = null;
  let stopped = false; // Stop left something unsent; pressed when all of it was on its way, it didn't
  const currency = jobs?.columns.parts_cost === undefined ? null : jobs.currency;
  const send = function* (): Generator<() => Promise<{ received: number; stored: number; updated?: number }>> {
    if (jobs && tools)
      for (const b of inBatches<MaintenanceJobIn>(tools.maintenanceJobs(l.rows, jobs), JOBS_BATCH))
        yield () => api.imports.jobs(site.id, run.id, b, currency);
    else
      for (const b of inBatches(readings(l.rows, l.mapping), BATCH)) yield () => api.imports.send(site.id, run.id, b);
  };
  for (const batch of send()) {
    if (state.cancelled) {
      stopped = true;
      break;
    }
    try {
      const answer = await batch();
      state.sent += answer.received;
      state.stored += answer.stored;
      state.updated += answer.updated ?? 0;
    } catch (e) {
      failure = e instanceof Error ? e.message : String(e);
      break;
    }
    const box = document.querySelector('[data-import-progress]');
    if (box) box.innerHTML = progress(ctx, state);
  }
  // The units go after the readings, which is when Tiles has the signals. Without them the import still stands.
  // Nothing starts after Stop, so they go only once every reading was accepted (#616).
  let noUnits: string | null = null;
  let unitsSent = 0;
  const units = failure || !planned ? [] : Object.entries(statedUnits(planned));
  try {
    for (const part of inBatches(units.values(), UNITS_BATCH)) {
      if (state.cancelled) {
        stopped = true;
        break;
      }
      await api.imports.units(site.id, run.id, Object.fromEntries(part));
      unitsSent += part.length;
    }
  } catch (e) {
    noUnits = e instanceof Error ? e.message : String(e);
    stopped = state.cancelled && unitsSent + UNITS_BATCH < units.length; // batches Stop held back
  }
  let unfinished: string | null = null;
  try {
    await api.imports.finish(site.id, run.id);
    ux('task', 'import.finished');
  } catch (e) {
    // The readings sent are stored, but the import stays open: say so rather than "done".
    unfinished = e instanceof Error ? e.message : String(e);
  }
  running = null;
  const kind = jobs ? 'maintenance' : 'readings';
  const what = jobs
    ? t('maintenance.result', {
        stored: state.stored,
        changed: state.updated,
        same: state.sent - state.stored - state.updated,
      })
    : t('imports.result.what', { stored: state.stored, sent: fmt(state.sent, 0) });
  const open = unfinished ? ` ${t('imports.result.unfinished', { why: unfinished })}` : '';
  let text = failure
    ? `${t('imports.result.failed', { kind, sent: state.sent, why: failure })} ${what}${open}`
    : stopped
      ? `${t('imports.result.stopped')} ${what}${open}`
      : unfinished
        ? `${t('imports.result.notFinished', { kind })} ${what}${open}`
        : `${t('imports.result.done')} ${what}`;
  if (unitsSent ? unitsSent < units.length : stopped && units.length && !noUnits)
    text += ` ${t('imports.result.someUnits', { sent: unitsSent, count: fmt(units.length, 0) })}`;
  if (noUnits) text += ` ${t(unitsSent ? 'imports.result.restUnits' : 'imports.result.noUnits', { why: noUnits })}`;
  lastResult = { text, jobs: Boolean(jobs), site };
  // Past jobs read for a site left while this ran, whatever it was an import of.
  if (loaded?.jobs && loaded.jobsSite !== ctx.ontology.site?.id) loaded = null;
  ctx.toast(
    failure || unfinished
      ? t('imports.toast.error')
      : stopped
        ? t('imports.toast.stopped')
        : t('imports.toast.done', { name: l.fileName }),
  );
  ctx.rerender();
}

const view: View = {
  id: 'import',
  needsApi: true,
  get title() {
    return t('imports.title');
  },
  icon: 'upload',
  render(ctx) {
    const head = pageHead({ eyebrow: t('imports.eyebrow'), title: t('imports.title'), lead: t('imports.lead') });
    if (ctx.ontology.status === 'error')
      return `${head}${apiUnreachable(ctx.ontology.error, { signIn: Boolean(ctx.auth.config?.enabled && !ctx.auth.signedIn) })}`;
    return `${head}
      <div class="stack gap-4">${importCard(ctx)}${historyCard()}</div>`;
  },
  // Past jobs were read on the site's clock: the file isn't the next one's (once its import is through).
  leaveSite() {
    picks++;
    if (running || !(loaded?.jobs || waiting)) return;
    loaded = null;
    waiting = false;
  },
  bind(root, ctx) {
    void fillHistory(root, ctx);
    const input = root.querySelector<HTMLInputElement>('[data-import-file]');
    input?.addEventListener(
      'change',
      () => {
        const file = input.files?.[0];
        if (!file) return;
        const mine = ++picks;
        const latest = (): boolean => mine === picks;
        void file.arrayBuffer().then(async (bytes) => {
          if (!latest()) return;
          const { text, assumed } = decodeText(bytes);
          const result = load(file.name, text);
          if (typeof result === 'string') {
            ctx.toast(result);
            return;
          }
          if (mayBeJobs(result.header)) {
            const jobs = await asJobs(ctx, result, latest);
            if (!latest()) return;
            if (jobs && tools?.looksLikeJobs(result.header)) result.jobs = jobs;
          }
          result.assumed = assumed;
          loaded = result;
          waiting = false;
          lastResult = null;
          ctx.rerender();
        });
      },
      { signal: bound() },
    );
    const form = root.querySelector<HTMLFormElement>('#import-mapping');
    if (form && loaded) markFields(form, loaded);
    // Paper shows a signal's name whole, beside the field that would cut it, as it is typed.
    form?.addEventListener(
      'input',
      (e) => {
        const name = (e.target as HTMLInputElement | null)?.name ?? '';
        if (/^(tag|unit)-/.test(name)) need(form, `[name="${name}"] + .on-paper`).innerHTML = escTag(field(form, name));
      },
      { signal: bound() },
    );
    form?.addEventListener(
      'change',
      (e) => {
        const l = loaded;
        if (!l) return;
        const name = (e.target as HTMLInputElement | null)?.name ?? '';
        if (name === 'kind') {
          const mine = ++kinds;
          const latest = (): boolean => mine === kinds && loaded === l;
          if (new FormData(form).get('kind') !== 'maintenance') {
            l.jobs = null;
            waiting = false;
            return ctx.rerender();
          }
          waiting = true;
          need<HTMLButtonElement>(root, '[data-import-run]').disabled = true;
          return void asJobs(ctx, l, latest).then((jobs) => {
            if (!latest()) return;
            waiting = false;
            l.jobs = jobs;
            ctx.rerender();
            // Not to be had: the choice goes back.
            const readings = root.querySelector<HTMLInputElement>('[name=kind][value=readings]');
            if (!jobs && readings) readings.checked = true;
          });
        }
        if (l.jobs && tools) {
          l.jobs = tools.readJobForm(form, l.header, l.rows, l.jobs, name);
          if (tools.inPreview(name)) return ctx.rerender();
        } else l.mapping = readMapping(form, l.header, l.mapping);
        // A new shape or time column changes the form itself; anything else only the check.
        if (name === 'shape' || name === 'timeColumn') {
          if (name === 'shape' && l.mapping.long === null && !Object.keys(l.mapping.columns).length)
            l.mapping = { ...suggestMapping(l.header, l.rows, l.mapping.timeZone), timeColumn: l.mapping.timeColumn };
          ctx.rerender();
          return;
        }
        need(root, '[data-import-check]').innerHTML = summaryBox(l);
        markFields(form, l);
        const run = root.querySelector<HTMLButtonElement>('[data-import-run]');
        if (run) run.disabled = running !== null || waiting || blocked(l);
      },
      { signal: bound() },
    );
    onAll(root, '[data-import-run]', 'click', () => void runImport(ctx));
    onAll(root, '[data-import-cancel]', 'click', () => {
      if (running) running.cancelled = true;
    });
  },
};

export default view;
