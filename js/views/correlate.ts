import { signedNumber } from '../lib/format.ts';
import {
  onRetry,
  esc,
  fmt,
  onAll,
  onSubmit,
  onNavigate,
  onPageItself,
  routeOf,
  bound,
  scrollBehavior,
  escTag,
} from '../lib/dom.ts';
import { detectDelimiter, parseCsv } from '../lib/csv.ts';
import { forestPlot, freeName, inferColumns, parseNgValues, saidOf, segmentName, typedRows } from '../lib/datasets.ts';
import { toFit } from '../lib/svg.ts';
import {
  ApiError,
  isGone,
  NAME_TAKEN,
  type CorrelationResult,
  type Dataset,
  type DatasetDetail,
  type InsightSource,
} from '../lib/api.ts';
import { bindDraft, correlationDraft, draftForm, insightLink, readDraft, type DraftText } from '../lib/insights.ts';
import type { Context, View } from './types.ts';
import { t, tHtml } from '../lib/i18n.ts';
import { isRemoving, removeLater } from '../lib/undo.ts';
import { isSample, needsServer, partFailed, sampleFailed, sampleNote } from '../lib/sample.ts';
import {
  bracketed,
  button,
  loadFailed,
  emptyState,
  errorState,
  needsApi,
  pageHead,
  skeleton,
  apiUnreachable,
  term,
  fileTable,
} from '../lib/ui.ts';

// The correlation finder (T3.11): which settings separate failed batches from good ones, on real
// batch tables kept by the Tiles API. Upload a CSV (one row per batch), choose the outcome and what
// failed means, the variables and a split (material, line, shift…), and read each effect (Cohen's
// d) with its 95% confidence interval. The Process & quality page shows the same on demo data.

interface Ui {
  selected: string | null;
  outcome: string;
  ngText: string;
  variables: string[] | null; // null: every number column
  split: string; // '' for none
}

const uiState = (ctx: Context) =>
  ctx.ui<Ui>('correlate', { selected: null, outcome: '', ngText: '', variables: null, split: '' });

type Listing = { site: string; items: Dataset[] | null; failed?: boolean };
let listing: Listing | null = null; // null until this page's first reading of it, `items` until its answer
let detail: { id: string; data: DatasetDetail | null } | null = null;
let result: { key: string; data: CorrelationResult; split: boolean; source: InsightSource; dataset: string } | null =
  null;
let saving: { key: string; text: DraftText } | null = null; // the insight being saved from the result
let busy = '';
let upload: { done: number; total: number } | null = null;
// The file and name chosen for upload, kept across re-renders (a file input can't be refilled).
// `typed`: the name is the person's, not one suggested from the file's.
let chosen: { file: File | null; name: string; typed: boolean } = { file: null, name: '', typed: false };
const NONE_CHOSEN = { file: null, name: '', typed: false };

// The name offered for the file chosen (review H-10): its file name, or the first free one after it
// ("batches (2)"), worked out again once the list of batch tables has arrived; never over a typed one.
function suggestName(): void {
  if (!chosen.file || chosen.typed) return;
  const base = chosen.file.name
    .replace(/\.[^.]+$/, '')
    .trim()
    .slice(0, 200)
    .trim();
  chosen.name = freeName(
    base,
    (listing?.items ?? []).map((d) => d.name),
  );
}

// The sample's tables open with its X-ray result chosen, and what isn't a result itself to compare (#654).
const SAMPLE_ASKS = { outcome: 'result', ngText: 'NG' };
const RESULTS: readonly string[] = ['parts', 'porosity', 'xray_grade', 'scrapped'];

// The number columns to compare, and those chosen: all, until some are.
function variablesOf(ctx: Context, d: DatasetDetail, outcome: string | undefined): { all: string[]; chosen: string[] } {
  const all = d.columns.filter((c) => c.kind === 'number' && c.name !== outcome).map((c) => c.name);
  const some = uiState(ctx).variables ?? (isSample(ctx) ? all.filter((v) => !RESULTS.includes(v)) : all);
  return { all, chosen: all.filter((v) => some.includes(v)) };
}

// The value a yes/no outcome takes when it failed, as the file has it.
const TRUE = 'true'; // i18n-ok

const siteId = (ctx: Context): string | null => ctx.ontology.site?.id ?? null;
const resultKey = (ctx: Context): string => JSON.stringify({ site: siteId(ctx), ...uiState(ctx) });

onNavigate((hash) => {
  if (routeOf(hash) !== 'correlate') {
    listing = null;
    detail = null;
  }
});

onRetry(() => {
  if (listing?.failed) listing = null;
});

async function loadList(ctx: Context): Promise<void> {
  const site = siteId(ctx);
  if (!ctx.api || !site) return;
  // Only the latest reading counts: one from before an upload lacks its table. What is there stays until
  // it answers, so the page keeps its height and the reader their place (#653).
  const mine: Listing = (listing = { items: null, ...listing, site });
  try {
    const items = await ctx.api.datasets.list(site);
    if (listing === mine) listing = { site, items };
  } catch {
    if (listing === mine) listing = { site, items: [], failed: true }; // the client showed why
  }
  suggestName();
  ctx.rerender();
}

// Something changed on the list: read again, if this page is still open (else its next visit reads it).
const readAgain = (ctx: Context): void => {
  if (listing) void loadList(ctx);
};

// The table being read: once, however often the page is drawn meanwhile. Only the latest read's answer
// counts: one from before it may be out of date.
let asking: { key: string } | null = null;
async function loadDetail(ctx: Context, id: string): Promise<void> {
  const site = siteId(ctx);
  const key = `${site}|${id}`;
  if (!ctx.api || !site || asking?.key === key) return;
  const mine = (asking = { key });
  const counts = () => asking === mine && uiState(ctx).selected === id;
  try {
    const data = await ctx.api.datasets.get(site, id);
    if (counts()) detail = { id, data };
  } catch (e) {
    if (counts()) {
      if (isGone(e)) uiState(ctx).selected = null;
      else detail = { id, data: null }; // not read: kept, to try again
    }
  } finally {
    if (asking === mine) asking = null;
  }
  ctx.rerender();
}

function listCard(ctx: Context, ui: Ui): string {
  const canEdit = ctx.ontology.role === 'engineer' || ctx.ontology.role === 'admin';
  const removing = (id: string) =>
    isRemoving({ kind: 'dataset', api: ctx.api?.baseUrl ?? '', site: siteId(ctx) ?? '', id });
  const items = listing?.items?.filter((d) => !removing(d.id));
  const rows =
    items === null || items === undefined
      ? skeleton.list(3)
      : items
          .map(
            (d) => `<button class="review-row ${ui.selected === d.id ? 'sel' : ''}" data-dataset="${esc(d.id)}">
              <b>${esc(d.name)}</b>
              <span class="small muted">${esc(t('correlate.listMeta', { batches: t('correlate.batches', { count: d.row_count, n: fmt(d.row_count, 0) }), columns: d.columns.length }))}${d.created_by ? ` · ${esc(d.created_by)}` : ''}</span>
            </button>`,
          )
          .join('') ||
        (listing?.failed
          ? loadFailed(t('correlate.loadName'), 2, false, partFailed(ctx))
          : emptyState({
              compact: true,
              title: t('correlate.empty.title'),
              body: canEdit ? t('correlate.empty.body') : undefined,
            }));
  // The form comes below the list once the list is known (U2.04).
  const form =
    canEdit && items && isSample(ctx)
      ? `<div class="stack gap-2 mt-3"><h2 class="like-h3">${esc(t('correlate.upload.title'))}</h2>
        <p class="small soft">${esc(t('correlate.upload.hint'))}</p>
        <div>${button(t('correlate.upload.submit'), { variant: 'primary', attrs: needsServer(ctx) })}</div></div>`
      : canEdit && items
        ? `<form class="stack gap-2 mt-3" id="dataset-form">
        <h2 class="like-h3">${esc(t('correlate.upload.title'))}</h2>
        <p class="small soft">${esc(t('correlate.upload.hint'))}</p>
        <label class="field">${esc(t('correlate.upload.file'))}<input type="file" name="file" accept=".csv,text/csv,text/plain"></label>
        ${chosen.file ? `<p class="small break-anywhere" data-chosen-file>${esc(t('correlate.upload.chosen', { name: chosen.file.name }))}</p>` : ''}
        <label class="field">${esc(t('correlate.upload.name'))}<input type="text" name="name" maxlength="200" value="${esc(chosen.name)}" placeholder="${esc(t('correlate.upload.namePlaceholder'))}"></label>
        <div><button class="btn primary" type="submit" ${busy ? 'disabled' : ''}>${esc(upload ? t('correlate.upload.progress', { done: fmt(upload.done, 0), total: fmt(upload.total, 0) }) : t('correlate.upload.submit'))}</button></div>
      </form>`
        : '';
  return `<div class="card"><div class="review-list" data-dataset-list>${rows}</div>${form}</div>`;
}

function analysisCard(ctx: Context, ui: Ui): string {
  if (!ui.selected)
    // On a narrow screen the list alone, as split() shows one at a time (U2.04): nothing under it.
    return `<div class="card split-record">${emptyState({ illustration: 'chart', title: t('correlate.choose.title'), body: t(isSample(ctx) ? 'sample.chooseTable' : 'correlate.choose.body') })}</div>`;
  // Nor under a list on its way there: it grows, and pushes this off a phone's screen (#653).
  const waits = listing?.items ? '' : 'split-record';
  const d = detail?.id === ui.selected ? detail.data : null;
  if (!d && detail?.id === ui.selected)
    return `<div class="card ${waits}">${errorState({ title: t('correlate.loadFailed'), body: partFailed(ctx) ?? t('errors.notRead'), retry: 'dataset-retry', compact: true })}</div>`;
  if (!d) return `<div class="card ${waits}">${skeleton.card(t('correlate.loadingEffects'), { chart: 200 })}</div>`;
  const outcome =
    d.columns.find((c) => c.name === ui.outcome) ?? d.columns.find((c) => c.kind === 'bool') ?? d.columns[0];
  const { all: numbers, chosen: checked } = variablesOf(ctx, d, outcome?.name);
  const option = (name: string, current: string) =>
    `<option value="${esc(name)}" ${name === current ? 'selected' : ''}>${esc(name)}</option>`;
  const preview = d.preview.length
    ? `<details><summary class="small">${esc(t('correlate.preview', { count: d.preview.length }))}</summary>${fileTable(
        d.columns.map((c) => c.name),
        d.preview.map((r) => d.columns.map((c) => String(r[c.name] ?? ''))),
        'small',
      )}</details>`
    : '';
  const r = result?.key === resultKey(ctx) ? result : null;
  const canEdit = ctx.ontology.role === 'engineer' || ctx.ontology.role === 'admin';
  return `<div class="card stack gap-3 ${waits}" data-analysis>
      <div class="row justify-between items-start gap-3">
        <div><h2>${esc(d.name)}</h2><p class="small soft">${esc(t('correlate.batches', { count: d.row_count, n: fmt(d.row_count, 0) }))}</p></div>
        ${canEdit ? button(t('correlate.delete'), { attrs: { 'data-delete-dataset': true, disabled: Boolean(busy), ...needsServer(ctx) } }) : ''}
      </div>
      ${preview}
      <form class="stack gap-2_5" id="correlate-form">
        <div class="row gap-3 wrap items-end">
          <label class="field">${esc(t('correlate.form.outcome'))}<select name="outcome">${d.columns.map((c) => option(c.name, outcome?.name ?? '')).join('')}</select></label>
          <label class="field">${esc(t(outcome?.kind === 'bool' ? 'correlate.form.failedWhenBool' : 'correlate.form.failedWhen'))}<input type="text" name="ng" data-api="ng_values" value="${esc(ui.ngText)}" placeholder="${outcome?.kind === 'bool' ? TRUE : esc(t('correlate.form.ngPlaceholder'))}" class="w-12em"></label>
          <label class="field">${esc(t('correlate.form.splitBy'))}<select name="split"><option value="">${esc(t('correlate.form.pooled'))}</option>${splitsOf(
            d,
            outcome?.name,
          )
            .map((name) => option(name, ui.split))
            .join('')}</select></label>
          <button class="btn primary" type="submit" ${busy ? 'disabled' : ''}>${esc(t('correlate.form.find'))}</button>
        </div>
        <fieldset class="row gap-2_5 wrap border-0 p-0 m-0"><legend class="small soft">${esc(t('correlate.form.variables'))}</legend>${numbers
          .map(
            (n) =>
              `<label class="row small gap-1"><input type="checkbox" name="variable" data-api="variables" value="${esc(n)}" ${checked.includes(n) ? 'checked' : ''}> ${esc(n)}</label>`,
          )
          .join('')}</fieldset>
      </form>
      ${r ? resultBlock(r.data, r.split) : ''}
      ${r && canEdit ? (saving?.key === r.key ? `<div class="stack gap-1_5"><h3>${esc(t('correlate.save.title'))}</h3>${draftForm('insight-save', saving.text, Boolean(busy))}</div>` : `<div><button class="btn" type="button" data-save-insight>${esc(t('correlate.save.button'))}</button></div>`) : ''}
    </div>`;
}

// The columns offered as splits (review H-11): those the API finds have few values, not the outcome.
const splitsOf = (d: DatasetDetail, outcome: string | undefined): string[] =>
  (d.splits ?? []).filter((name) => name !== outcome);

// A pooled run that found nothing large: the splits that do show effects, each with a way to it.
function hintsBlock(r: CorrelationResult): string {
  const hints = r.hints ?? [];
  if (r.explanations.length || !hints.length) return '';
  return `<div class="stack gap-2_5" data-hints>${hints
    .map(
      (h) => `<div class="stack gap-1" data-key="hint-${esc(h.split)}">
        <p>${esc(t('correlate.hint.lead', { column: h.split }))}</p>
        <ul class="stack gap-1">${h.explanations.map((e) => `<li>${esc(saidOf(e))}</li>`).join('')}</ul>
        <div><button class="btn sm" type="button" data-split-by="${esc(h.split)}" ${busy ? 'disabled' : ''}>${esc(t('correlate.hint.button', { column: h.split }))}</button></div>
      </div>`,
    )
    .join('')}</div>`;
}

function resultBlock(r: CorrelationResult, split: boolean): string {
  const said = r.explanations.length
    ? `<ul class="stack gap-1" data-explanations>${r.explanations.map((e) => `<li>${esc(saidOf(e))}</li>`).join('')}</ul>`
    : `<p class="small soft" data-explanations>${tHtml('correlate.noEffect', { d: term('cohens-d', 'd'), interval: term('confidence-interval', t('correlate.term.interval')) })}</p>${hintsBlock(r)}`;
  const rows = r.findings
    .slice(0, 50)
    .map((f) => {
      const mean = (v: number | null): string => (v === null ? '–' : signedNumber(v, 2));
      const told = f.ci_low !== null && f.ci_high !== null; // else fewer than two failed or good: the API's 0 is no effect
      const interval = told
        ? `<span class="one-line">${esc(t('correlate.range', { low: signedNumber(f.ci_low!, 2), high: signedNumber(f.ci_high!, 2) }))}</span>${f.clear ? '' : ` <br><span class="small soft one-line">${esc(t('correlate.couldBeZero'))}</span>`}`
        : '–';
      const r = f.ng_mean === null || f.ok_mean === null ? '–' : signedNumber(f.r, 2);
      return `<tr>${split ? `<td>${esc(segmentName(f.segment))}</td>` : ''}<td>${escTag(f.variable)}</td><td>${mean(f.ng_mean)}</td><td>${mean(f.ok_mean)}</td><td><b>${told ? signedNumber(f.effect, 2) : '–'}</b></td><td>${interval}</td><td>${r}</td><td><span class="one-line">${fmt(f.ng_count, 0)} /</span> <span class="one-line">${fmt(f.ok_count, 0)}</span></td></tr>`;
    })
    .join('');
  return `<div class="stack gap-2_5" data-result>
      <p class="small soft">${esc(t('correlate.counts', { count: r.rows, rows: fmt(r.rows, 0), ng: fmt(r.ng, 0), ok: fmt(r.ok, 0) }))}</p>
      ${said}
      <p class="small soft">${tHtml('correlate.forest', { term: term('forest-plot', t('correlate.term.forestPlot')) })}</p>
      ${toFit('correlate', 760, (width) => forestPlot(r.findings, split, width))}
      <div class="table-wrap"><table class="first-stays tight${split ? ' short-first' : ''}"><thead><tr>${split ? `<th>${term('segment', t('correlate.head.segment'))}</th>` : ''}<th>${esc(t('correlate.head.variable'))}</th><th>${esc(t('correlate.head.failedMean'))}</th><th>${esc(t('correlate.head.goodMean'))}</th><th>${term('cohens-d', 'd')}</th><th>${tHtml('correlate.head.ci', { term: term('confidence-interval', t('correlate.term.ci')) })}</th><th>${term('point-biserial-r', 'r')}</th><th>${esc(t('correlate.head.failedGood'))}</th></tr></thead><tbody>${rows}</tbody></table></div>
    </div>`;
}

async function uploadFile(ctx: Context, file: File, name: string): Promise<void> {
  const site = siteId(ctx);
  const api = ctx.api;
  if (!api || !site) return;
  const text = await file.text();
  const table = parseCsv(text, detectDelimiter(text)).filter((r) => r.some((c) => c.trim()));
  const [header, ...body] = table;
  if (!header || !body.length) {
    ctx.toast(t('correlate.toast.noRows'));
    return;
  }
  const columns = inferColumns(header, body);
  const rows = typedRows(body, columns);
  busy = 'upload';
  upload = { done: 0, total: rows.length };
  ctx.rerender();
  let created: string | null = null;
  let made: string | null = null;
  try {
    const d = await api.datasets.create(site, name, columns);
    created = d.id;
    for (let i = 0; i < rows.length; i += 2000) {
      const sent = await api.datasets.addRows(site, d.id, rows.slice(i, i + 2000));
      upload = { done: sent.row_count, total: rows.length };
      ctx.rerender();
    }
    ctx.toast(
      t('correlate.toast.uploaded', {
        name,
        batches: t('correlate.batches', { count: rows.length, n: fmt(rows.length, 0) }),
      }),
    );
    select(ctx, d.id);
    chosen = { ...NONE_CHOSEN };
    detail = null;
    readAgain(ctx);
    created = null;
    await loadDetail(ctx, d.id);
    made = d.id;
  } catch (e) {
    // The client showed why. A name taken (review H-10), said under the name: the file is kept to
    // send again. A half-uploaded table would mislead: remove it.
    // The first free name after it is offered in its place, under the error.
    if (e instanceof ApiError && e.code === NAME_TAKEN)
      chosen.name = freeName(name, [...(listing?.items ?? []).map((d) => d.name), name]);
    if (created) await api.datasets.remove(site, created).catch(() => undefined);
    readAgain(ctx);
  } finally {
    busy = '';
    upload = null;
    ctx.rerender();
  }
  // The new table comes into view: the form sent is below the list, far from it beside a long one (#653).
  if (made && listing && uiState(ctx).selected === made)
    document.querySelector('[data-analysis]')?.scrollIntoView({ block: 'nearest', behavior: scrollBehavior() });
}

// Deleted at once, with Undo (U2.03): sent when the toast goes, so Undo needs nothing back.
function removeDataset(ctx: Context): void {
  const site = siteId(ctx);
  const ui = uiState(ctx);
  const d = detail?.id === ui.selected ? detail.data : null;
  const api = ctx.api;
  if (!api || !site || !d) return;
  const before = { ...ui };
  removeLater({
    toast: ctx.toast,
    message: t('correlate.toast.deleted', { name: d.name }),
    removal: { kind: 'dataset', api: api.baseUrl, site, id: d.id },
    hide: () => {
      Object.assign(ui, { selected: null, outcome: '', ngText: '', variables: null, split: '' });
      ctx.rerender();
    },
    restore: () => {
      if (siteId(ctx) === site && !ui.selected) Object.assign(ui, before);
      ctx.rerender();
    },
    send: () => api.datasets.remove(site, d.id),
    sent: () => {
      if (detail?.id === d.id) detail = null;
      if (listing?.items) listing.items = listing.items.filter((x) => x.id !== d.id);
      readAgain(ctx);
    },
  });
}

async function saveInsight(ctx: Context): Promise<void> {
  const site = siteId(ctx);
  if (!ctx.api || !site || !result || !saving || saving.key !== result.key) return;
  const draft = readDraft(saving.text);
  if (typeof draft === 'string') return void ctx.toast(draft);
  busy = 'save';
  ctx.rerender();
  try {
    const saved = await ctx.api.insights.create(site, draft, result.source);
    saving = null;
    ctx.toast(isSample(ctx) ? t('insights.toast.saved') : t('correlate.toast.saved', { number: saved.number }));
    location.hash = insightLink(saved.number);
  } catch {
    // the client showed why
  } finally {
    busy = '';
    ctx.rerender();
  }
}

// Shows a batch table (null: the list alone), its form afresh.
const select = (ctx: Context, id: string | null): void => {
  const asks = id !== null && isSample(ctx) ? SAMPLE_ASKS : { outcome: '', ngText: '' };
  Object.assign(uiState(ctx), { selected: id, ...asks, variables: null, split: '' });
};
// The page itself asked for with a table open (the breadcrumb above it): none chosen.
let closeOpen = false;
onPageItself('correlate', (itself) => (closeOpen = itself));

async function find(ctx: Context): Promise<void> {
  const site = siteId(ctx);
  const ui = uiState(ctx);
  const d = detail?.data;
  if (!ctx.api || !site || !d || !ui.selected) return;
  const outcome =
    d.columns.find((c) => c.name === ui.outcome) ?? d.columns.find((c) => c.kind === 'bool') ?? d.columns[0];
  if (!outcome) return;
  const split = ui.split && splitsOf(d, outcome.name).includes(ui.split) ? ui.split : null;
  const ng = parseNgValues(ui.ngText, outcome.kind);
  if (typeof ng === 'string') {
    ctx.toast(ng);
    return;
  }
  const variables = variablesOf(ctx, d, outcome.name).chosen;
  if (!variables.length) {
    ctx.toast(t('correlate.toast.noVariables'));
    return;
  }
  const key = resultKey(ctx);
  busy = 'find';
  ctx.rerender();
  try {
    const q = { outcome: outcome.name, ng_values: ng, variables, split };
    const data = await ctx.api.datasets.correlate(site, ui.selected, q);
    const source: InsightSource = { kind: 'correlation', dataset_id: ui.selected, ...q };
    result = { key, data, split: split !== null, source, dataset: d.name };
  } catch {
    // the client showed why
  } finally {
    busy = '';
    ctx.rerender();
  }
}

const view: View = {
  id: 'correlate',
  needsApi: true,
  get title() {
    return t('correlate.title');
  },
  icon: 'chart-scatter',
  // The batch table open: `#/correlate?dataset=<id>` (a saved insight links here too).
  query: {
    read(params, ctx) {
      const id = params.get('dataset');
      if (!id || id === uiState(ctx).selected) return;
      select(ctx, id);
      asking = null; // one begun before the link was followed doesn't answer it
    },
    write(ctx) {
      return { dataset: ctx.api ? uiState(ctx).selected : null };
    },
  },
  leaveSite(ctx) {
    select(ctx, null);
    listing = null; // another plant's tables
  },
  crumbs(ctx) {
    const { selected } = uiState(ctx);
    if (!selected || !ctx.api) return [];
    // One made since the list was read is named by its own record.
    const table = listing?.items?.find((d) => d.id === selected) ?? (detail?.id === selected ? detail.data : undefined);
    return table ? [{ label: table.name }] : [];
  },
  render(ctx) {
    if (closeOpen) select(ctx, null);
    closeOpen = false;
    const head = `${pageHead({
      eyebrow: t('correlate.eyebrow'),
      title: t('correlate.title'),
      leadHtml: tHtml('correlate.lead', {
        batchTable: term('batch-table', t('correlate.term.batchTable')),
        effect: term('effect', t('correlate.term.effect')),
        d: bracketed(term('cohens-d')),
        interval: term('confidence-interval', t('correlate.term.confidenceInterval')),
        segment: term('segment', t('correlate.term.segment')),
      }),
    })}${sampleNote(ctx, t('sample.tables'))}`;
    if (!ctx.api)
      return `${head}<div class="card">${needsApi(tHtml('correlate.needsApi', { link: `<a href="#/quality">${esc(t('correlate.qualityLink'))}</a>` }))}</div>`;
    const o = ctx.ontology;
    if (o.status !== 'ready' && o.status !== 'loading')
      return `${head}${isSample(ctx) ? sampleFailed() : apiUnreachable(o.error, { signIn: Boolean(ctx.auth.config?.enabled && !ctx.auth.signedIn) })}`;
    const ui = uiState(ctx);
    return `${head}<div class="split">${listCard(ctx, ui)}${analysisCard(ctx, ui)}</div>`;
  },
  bind(root, ctx) {
    if (!ctx.api || ctx.ontology.status !== 'ready') return;
    const ui = uiState(ctx);
    const site = siteId(ctx);
    if (site && listing?.site !== site) void loadList(ctx);
    if (ui.selected && detail?.id !== ui.selected) void loadDetail(ctx, ui.selected);
    onAll(root, '[data-dataset-retry]', 'click', () => {
      detail = null;
      ctx.rerender();
    });
    onAll(root, '[data-dataset]', 'click', (el) => {
      select(ctx, el.dataset.dataset ?? null);
      ctx.rerender();
    });
    const uploadForm = root.querySelector<HTMLFormElement>('#dataset-form');
    uploadForm?.querySelector<HTMLInputElement>('[name=file]')?.addEventListener(
      'change',
      (e) => {
        chosen.file = (e.target as HTMLInputElement).files?.[0] ?? null;
        suggestName();
        ctx.rerender();
      },
      { signal: bound() },
    );
    uploadForm?.querySelector<HTMLInputElement>('[name=name]')?.addEventListener(
      'input',
      (e) => {
        chosen.name = (e.target as HTMLInputElement).value;
        chosen.typed = true;
      },
      { signal: bound() },
    );
    onSubmit(root, '#dataset-form', () => {
      const name = chosen.name.trim();
      if (!chosen.file) return void ctx.toast(t('correlate.toast.noFile'));
      if (!name) return void ctx.toast(t('correlate.toast.noName'));
      return uploadFile(ctx, chosen.file, name);
    });
    // Every choice is kept as it is made, so a re-render never loses it.
    const form = root.querySelector<HTMLFormElement>('#correlate-form');
    form?.addEventListener(
      'change',
      (e) => {
        const el = e.target as HTMLInputElement | HTMLSelectElement;
        if (el.name === 'outcome')
          Object.assign(ui, {
            outcome: el.value,
            ngText: '',
            variables: null,
            split: ui.split === el.value ? '' : ui.split,
          });
        if (el.name === 'split') ui.split = el.value;
        if (el.name === 'variable')
          ui.variables = [...form.querySelectorAll<HTMLInputElement>('[name=variable]:checked')].map((c) => c.value);
        if (el.name === 'outcome') ctx.rerender();
      },
      { signal: bound() },
    );
    form?.querySelector<HTMLInputElement>('[name=ng]')?.addEventListener(
      'input',
      (e) => {
        ui.ngText = (e.target as HTMLInputElement).value;
      },
      { signal: bound() },
    );
    onSubmit(root, '#correlate-form', () => find(ctx));
    // A hint's split, chosen and run (review H-11).
    onAll(root, '[data-split-by]', 'click', (el) => {
      ui.split = el.dataset.splitBy ?? '';
      void find(ctx);
    });
    onAll(root, '[data-save-insight]', 'click', () => {
      if (!result || !detail) return;
      saving = { key: result.key, text: correlationDraft(result.dataset, result.data) };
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
    onAll(root, '[data-delete-dataset]', 'click', () => removeDataset(ctx));
  },
};

export default view;
