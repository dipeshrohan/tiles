import { onRetry, esc, onAll, onSubmit, onNavigate, routeOf, bound, onAction, download, escTag } from '../lib/dom.ts';
import type { PerformanceReport, PlannedStops } from '../lib/api.ts';
import { duration, HORIZONS, kpis, parseCodes, PERIODS, share, spread, type Kpi, nearest } from '../lib/performance.ts';
import { when } from '../lib/warnings.ts';
import { EVENT_KINDS } from '../lib/audit.ts';
import type { Context, View } from './types.ts';
import {
  bracketed,
  emptyState,
  needsApi,
  pageHead,
  skeleton,
  apiUnreachable,
  loadFailed,
  term,
  field,
  input,
  button,
  table,
  kv,
} from '../lib/ui.ts';
import { checkOnSubmit, showErrors } from '../lib/forms.ts';
import { dateTime, fromInput, month, number, percent } from '../lib/format.ts';
import { bindReadsAs, datedField } from '../lib/date-fields.ts';
import {
  change,
  defaultPeriods,
  fileName,
  roiRequest,
  type RoiForm,
  type RoiPeriod,
  type RoiReport,
} from '../lib/roi.ts';
import { t, tHtml } from '../lib/i18n.ts';
import { isSample, latestOf, needsServer, partFailed, sampleFailed, sampleNote } from '../lib/sample.ts';

// Warning performance (T3.10): how the real warnings did against the downtime and scrap the MES
// reported, live: per detector and in total, with what people resolved them as. Events are
// readings on signals marked as event streams (Signals page), matched to a detector by asset.

interface Ui {
  days: number;
  horizonHours: number;
  codes: string; // as typed
}

// The sample opens with what its detectors watch, up to as long ahead as those faults show: among every stop and
// scrapped part, most of which nothing could have warned of, a reader would take them for failing.
const uiState = (ctx: Context) =>
  isSample(ctx)
    ? ctx.ui<Ui>('performance-sample', { days: 30, horizonHours: 336, codes: 'DT-HYD, DT-FUR, DT-DIE' })
    : ctx.ui<Ui>('performance', { days: 30, horizonHours: 8, codes: '' });

let fetched: { key: string; report: PerformanceReport | null } | null = null; // null report: loading
let seq = 0;
// The form as being changed, not yet shown: kept when an answer re-renders the page meanwhile.
let pending: { days: number; horizonHours: number; codes: string } | null = null;
const assetDrafts = new Map<string, string>(); // detector id -> the asset being typed
// The ROI report (T6.01): the form as last sent (drawn again with it) and the report it made.
let roi: { form: RoiForm; report: RoiReport | null } | null = null;
// Planned stops (T7.03): null while loading, 'failed' when the API refused.
let planned: PlannedStops | null | 'failed' = null;
let plannedSeq = 0; // only the latest request's answer is shown
// What the add form held when sent, drawn again until the stop is added (a check that fails keeps it).
let plannedDraft: Record<'asset' | 'from' | 'to' | 'reason', string> | null = null;
const FIRST = 10;
const FIRST_ON_PHONE = 3;
// What is listed whole: the detectors with nothing to count, every event (folded on a phone), every planned stop.
let whole = { quiet: false, events: false, planned: false };
const CODES_LIKE = 'PM, CHANGEOVER'; // i18n-ok: codes

const siteId = (ctx: Context): string | null => ctx.ontology.site?.id ?? null;
const keyFor = (ctx: Context): string => {
  const u = uiState(ctx);
  return `${siteId(ctx)}|${u.days}|${u.horizonHours}|${parseCodes(u.codes).join(',')}`;
};

// Warnings and events come in all the time: each visit fetches afresh.
onNavigate((hash) => {
  if (routeOf(hash) !== 'performance') {
    fetched = null;
    pending = null;
    assetDrafts.clear();
    roi = null;
    planned = null;
    plannedSeq++;
    plannedDraft = null;
    whole = { quiet: false, events: false, planned: false };
  }
});

onRetry(() => {
  if (fetched?.key.endsWith('|failed') || planned === 'failed') fetched = null;
});

async function loadPlanned(ctx: Context): Promise<void> {
  const site = siteId(ctx);
  if (!ctx.api || !site) return;
  const mine = ++plannedSeq;
  let answer: PlannedStops | 'failed';
  try {
    answer = await ctx.api.plannedStops(site);
  } catch {
    answer = 'failed'; // the client showed why
  }
  if (mine !== plannedSeq) return; // a later request, or the page was left
  planned = answer;
  ctx.rerender();
}

async function load(ctx: Context): Promise<void> {
  const site = siteId(ctx);
  if (!ctx.api || !site) return;
  const key = keyFor(ctx);
  const mine = ++seq;
  fetched = { key, report: null };
  void loadPlanned(ctx); // what the report left out, asked with it
  const u = uiState(ctx);
  try {
    const report = await ctx.api.performance(site, {
      days: u.days,
      horizonHours: u.horizonHours,
      codes: parseCodes(u.codes),
    });
    if (mine === seq) fetched = { key, report };
  } catch {
    if (mine === seq) fetched = { key: `${key}|failed`, report: null }; // the client showed why
  }
  if (mine === seq) ctx.rerender();
}

const TERMS = {
  recall: 'term.recall',
  precision: 'term.precision',
  'warning-time': 'term.warningTime',
} as const;

// A headline's label with its glossary term: the words themselves when they are the term ("Warning
// time (median)"), else the term after them ("Events warned of (recall)").
function kpiLabel(k: Kpi): string {
  if (!k.term) return esc(k.label);
  const name = t(TERMS[k.term]);
  if (k.label.toLowerCase().startsWith(name.toLowerCase()))
    return `${term(k.term, k.label.slice(0, name.length))}${esc(k.label.slice(name.length))}`;
  return `${esc(k.label)} ${bracketed(term(k.term, name))}`;
}

// Who may set a detector's asset and the planned stops: on the sample nobody, as nothing would keep it.
const changes = (ctx: Context): boolean =>
  !isSample(ctx) && (ctx.ontology.role === 'engineer' || ctx.ontology.role === 'admin');

function controls(shown: Ui): string {
  const u = pending ?? shown;
  const option = (v: number, label: string, current: number) =>
    `<option value="${v}" ${v === current ? 'selected' : ''}>${label}</option>`;
  return `<form class="card source-bar small" id="performance-form">
      <span class="row gap-3 wrap items-center grow">
        <label class="row gap-1_5">${esc(t('performance.form.last'))} <select name="days">${PERIODS.map((d) => option(d, esc(t('performance.form.days', { count: d })), u.days)).join('')}</select></label>
        <label class="row gap-1_5" title="${esc(t('performance.form.horizonHint'))}">${esc(t('performance.form.horizon'))} <select name="horizon">${HORIZONS.map((h) => option(h, esc(duration(h * 3600)), u.horizonHours)).join('')}</select></label>
        <span class="row gap-3 wrap items-center field-and-button">
          <label class="row gap-1_5 wrap label-beside">${esc(t('performance.form.codes'))} <textarea name="codes" rows="1" placeholder="${esc(t('performance.form.codesPlaceholder'))}" class="grow min-w-field one-row">${esc(u.codes)}</textarea></label>
          <button class="btn sm primary" type="submit">${esc(t('performance.form.show'))}</button>
        </span>
      </span>
    </form>`;
}

// Shows all of a list, or its first few again; on a phone alone when a wider screen has them all.
const folds = (list: keyof typeof whole, all: string, wide = false): string =>
  `<div class="no-print${wide ? '' : ' phone-only'}">${button(whole[list] ? t('performance.planned.showFewer') : all, { size: 'sm', attrs: { 'data-whole': list, 'aria-expanded': String(whole[list]) } })}</div>`;

function detectorsCard(ctx: Context, r: PerformanceReport): string {
  const canEdit = changes(ctx);
  // Those with something to show first, then those with events they didn't warn of or no asset to have events
  // on, then, folded under a line, those with nothing to count; each part by name as the API has them.
  type Detector = (typeof r.detectors)[number];
  const active = (d: Detector): boolean => d.warnings > 0 || d.caught > 0;
  const idle = (d: Detector): boolean => !active(d) && d.matched && !d.events;
  const quiet = r.detectors.filter(idle);
  const row = (d: Detector): string => {
    // On a phone, no figure of nothing: how many of no events, how often of no warnings.
    const no = (count: number): string => (count ? '' : ' data-said');
    const asset = canEdit
      ? `<span class="on-paper">${escTag(d.asset ?? '–')}</span><form class="row gap-1_5 nowrap no-print" data-asset-form="${esc(d.id)}"><input type="text" name="asset" value="${esc(assetDrafts.get(d.id) ?? d.asset ?? '')}" maxlength="100" placeholder="${esc(t('performance.assetPlaceholder'))}" aria-label="${esc(t('performance.assetLabel', { name: d.name }))}" class="w-7em"><button class="btn sm" type="submit">${esc(t('performance.set'))}</button></form>`
      : esc(d.asset ?? '–');
    const c = d.confirmed;
    const scored = d.matched
      ? `<td${canEdit ? '' : ' class="one-line"'}${no(d.events)}>${esc(number(d.caught))}&nbsp;/&nbsp;${esc(number(d.events))} · ${share(d.recall)}</td><td>${share(d.precision)}${d.pending_warnings ? ` <span class="small soft">${esc(t('performance.pending', { count: d.pending_warnings }))}</span>` : ''}</td><td${no(d.warnings)}>${d.false_per_day === null ? '–' : esc(number(d.false_per_day, 2))}</td><td>${spread(d.warning_seconds)}</td>`
      : `<td colspan="4" class="small soft">${esc(t('performance.noAsset'))}</td>`;
    return `<tr data-detector-row="${esc(d.id)}"${idle(d) && !whole.quiet ? ' class="folded-row"' : ''}><td${canEdit ? '' : ' class="roomy"'}><b>${escTag(d.name)}</b><div class="small soft mono">${escTag(d.signal_tag)}</div></td><td class="one-line">${asset}</td><td>${esc(number(d.warnings))}</td>${scored}<td class="small">${d.warnings ? esc(t('performance.outcomes', { trueAlarm: c.true_alarm, falseAlarm: c.false_alarm, unknown: c.unknown, open: c.unresolved })) : '–'}</td></tr>`;
  };
  const fold = `<tr class="no-print" data-key="quiet"><td colspan="8">${folds('quiet', t('performance.quiet', { count: quiet.length }), true)}</td></tr>`;
  const missed = r.detectors.filter((d) => !active(d) && !idle(d));
  const rows = [
    ...[...r.detectors.filter(active), ...missed].map(row),
    ...(quiet.length ? [fold, ...quiet.map(row)] : []),
  ].join('');
  // A heading with its term. On a phone the first block's labels have theirs too (`first`), but for recall and
  // precision, which the figures above explain.
  type Word = 'recall' | 'precision' | 'outcome';
  const head = (key: Word): { label: string; html: string } => {
    const words = `performance.head.${key}` as const;
    return {
      label: t(words, { term: '' }).trim(),
      html: tHtml(words, { term: bracketed(term(key, t(`term.${key}`))) }),
    };
  };
  const [time, span] = [t('performance.head.warningTimeTerm'), t('svg.span', { lo: 'p10', hi: 'p90' })];
  const heads = [
    { label: t('warnings.col.detector'), html: term('detector', t('warnings.col.detector')) },
    { first: true, label: t('performance.head.asset'), html: term('asset', t('performance.head.asset')) },
    t('performance.head.warnings'),
    head('recall'),
    head('precision'),
    {
      first: true,
      label: t('performance.head.falsePerDay'),
      html: term('false-per-day', t('performance.head.falsePerDay')),
    },
    {
      first: true,
      label: t('performance.head.warningTime', { term: time, spread: `(${span})` }),
      html: tHtml('performance.head.warningTime', {
        term: term('warning-time', time),
        spread: bracketed(term('percentile', span)),
      }),
    },
    { first: true, ...head('outcome') },
  ];
  const unwatched = r.unwatched.length
    ? `<p class="small soft" data-unwatched>${tHtml(canEdit ? 'performance.unwatched' : 'performance.unwatchedOnly', { assets: r.unwatched.map((u) => esc(t('performance.unwatchedAsset', { asset: u.asset, count: u.events }))).join(', ') })}</p>`
    : '';
  return `<div class="card stack gap-2_5">
      <h2>${esc(t('performance.byDetector'))}</h2>
      ${
        r.detectors.length
          ? table({
              headers: heads,
              rowsHtml: rows,
              class: 'first-stays tight flat-heads',
              stacks: { even: true },
            })
          : emptyState({
              illustration: 'chart',
              compact: true,
              level: 3,
              title: t('performance.noDetectors'),
              body: t('performance.noDetectorsBody'),
            })
      }
      ${r.detectors.length ? `<p class="small soft">${tHtml('performance.byAsset', { detector: term('detector', t('term.detector')) })}</p>` : ''}
      ${unwatched}
    </div>`;
}

// Why no event is listed, and what the reader can do about it.
function noEvents(ctx: Context): string {
  const body = parseCodes(uiState(ctx).codes).length
    ? 'performance.noCodesBody'
    : changes(ctx)
      ? 'performance.noEventsBody'
      : 'performance.noEventsLonger';
  const link = `<a href="#/signals">${esc(t('performance.signalsLink'))}</a>`;
  return emptyState({ compact: true, level: 3, title: t('performance.noEvents'), bodyHtml: tHtml(body, { link }) });
}

function eventsCard(ctx: Context, r: PerformanceReport): string {
  // Not broken at its hyphen, unless it is long.
  const unbroken = (s: string): string => (s.length > 16 ? '' : ' one-line');
  const rows = r.events
    .map(
      (e) =>
        `<tr><td class="one-line">${esc(when(e.at, Date.now()))}</td><td class="${unbroken(e.asset)}">${esc(e.asset)}</td><td>${esc(t(EVENT_KINDS[e.kind]))}</td><td class="mono${unbroken(e.code)}">${esc(e.code)}</td><td>${
          e.warned_at && e.warning_seconds !== null
            ? `<span class="badge good">${esc(t('performance.warned'))}</span> ${esc(t('performance.ahead', { duration: duration(e.warning_seconds), detector: e.detector ?? t('performance.aDetector') }))}`
            : `<span class="badge bad">${esc(t('performance.missed'))}</span>`
        }</td></tr>`,
    )
    .join('');
  const { events } = r.totals;
  const latest =
    events > r.events.length
      ? t('performance.latestEvents', { shown: number(r.events.length), events: number(events) })
      : '';
  return `<div class="card stack gap-2_5${whole.events ? '' : ' first-rows'}" data-events>
      <h2>${esc(t('performance.events'))}</h2>
      ${latest && `<p class="small soft">${esc(latest)}</p>`}
      ${
        r.events.length
          ? table({
              headers: [
                t('performance.head.when'),
                t('performance.head.asset'),
                t('performance.head.kind'),
                t('performance.head.code'),
                t('performance.head.warning'),
              ],
              rowsHtml: rows,
              stacks: { even: true },
            })
          : noEvents(ctx)
      }
      ${r.events.length > FIRST ? folds('events', t('performance.showEvents', { count: r.events.length })) : ''}
    </div>`;
}

// Time to cause (T10.04): per month, the median time from a stop to its warning resolved as a true alarm.
function causeCard(r: PerformanceReport): string {
  const rows = r.time_to_cause
    .map(
      (m) =>
        `<tr data-key="${esc(m.month)}"><td>${esc(month(`${m.month}-15T12:00:00Z`))}</td><td>${esc(number(m.stops))}</td><td>${esc(duration(m.median_seconds))}</td></tr>`,
    )
    .join('');
  return `<div class="card stack gap-2_5" data-cause>
      <h2>${esc(t('performance.cause.title'))}</h2>
      <p class="small soft">${esc(t('performance.cause.lead'))}</p>
      ${
        r.time_to_cause.length
          ? table({
              headers: [t('performance.cause.month'), t('performance.cause.stops'), t('performance.cause.median')],
              rowsHtml: rows,
              stacks: { even: true },
            })
          : `<p class="small soft">${esc(t('performance.cause.none'))}</p>`
      }
    </div>`;
}

// A number for the report: a dash when there is none.
const num = (v: number | null, digits = 1): string => (v === null ? '–' : number(v, digits));

function roiResult(r: RoiReport): string {
  const b = r.periods.baseline;
  const p = r.periods.pilot;
  const perParts = b.parts !== null;
  const unit = t(perParts ? 'performance.roi.perParts' : 'performance.roi.perDay');
  const rateRow = (label: string, k: 'downtime' | 'scrap') => {
    const c = change(b.rates[k], p.rates[k]);
    return `<tr><th scope="row">${esc(label)}</th><td>${esc(num(b.rates[k], 2))}</td><td>${esc(num(p.rates[k], 2))}</td><td>${esc(c === null ? '–' : `${c > 0 ? '+' : ''}${percent(c)}`)}</td></tr>`;
  };
  const warnRow = (label: string, f: (w: RoiPeriod['warnings']) => string) =>
    `<tr><th scope="row">${esc(label)}</th><td>${esc(f(b.warnings))}</td><td>${esc(f(p.warnings))}</td><td></td></tr>`;
  const minutes = (s: number | null) => (s === null ? '–' : duration(s));
  const rows =
    rateRow(t('performance.roi.stops', { unit }), 'downtime') +
    rateRow(t('performance.roi.scrap', { unit }), 'scrap') +
    warnRow(t('performance.roi.recall'), (w) => share(w.recall)) +
    warnRow(t('performance.roi.precision'), (w) => share(w.precision)) +
    warnRow(t('performance.roi.falsePerDay'), (w) => num(w.false_per_day, 2)) +
    warnRow(t('performance.roi.warningTime'), (w) => minutes(w.median_warning_seconds));
  const a = r.avoided;
  const currency = typeof r.inputs.currency === 'string' ? r.inputs.currency : '';
  const money = (v: number | null): string => (v === null ? '–' : `${number(v)}${currency ? ` ${currency}` : ''}`);
  const cost = money(a.cost);
  const machines = r.by_machine
    .map(
      (m) =>
        `<tr data-key="${esc(m.asset)}"><th scope="row">${esc(m.asset)}</th><td>${esc(num(m.avoided.stops))}</td><td>${esc(num(m.avoided.downtime_hours))}</td><td>${esc(num(m.avoided.scrap))}</td><td>${esc(money(m.avoided.cost))}</td></tr>`,
    )
    .join('');
  const models = r.by_model
    .map(
      (d) =>
        `<tr data-key="${esc(d.detector)}"><th scope="row">${esc(d.detector)}</th><td>${esc(number(d.stops_warned))}</td><td>${esc(percent(d.share))}</td><td>${esc(num(d.stops))}</td><td>${esc(money(d.cost))}</td></tr>`,
    )
    .join('');
  return `<div class="stack gap-3" data-roi-result>
      ${table({ headers: [t('performance.roi.measure'), t('performance.roi.baseline'), t('performance.roi.pilot'), t('performance.roi.change')], rowsHtml: rows, stacks: { dashes: true, even: true } })}
      <h3>${esc(t('performance.roi.avoided'))}</h3>
      ${kv([
        [t('performance.roi.avoidedStops'), num(a.stops)],
        [t('performance.roi.avoidedHours'), num(a.downtime_hours)],
        [t('performance.roi.avoidedScrap'), num(a.scrap)],
        [t('performance.roi.avoidedCost'), cost],
      ])}
      <h3>${esc(t('performance.roi.byMachine'))}</h3>
      <div data-roi-machines>${table({ headers: [t('performance.roi.asset'), t('performance.roi.avoidedStops'), t('performance.roi.avoidedHours'), t('performance.roi.avoidedScrap'), t('performance.roi.avoidedCost')], rowsHtml: machines, stacks: { dashes: true, even: true } })}</div>
      <h3>${esc(t('performance.roi.byModel'))}</h3>
      <p class="small soft">${esc(t('performance.roi.byModelLead'))}</p>
      ${
        r.by_model.length
          ? `<div data-roi-models>${table({ headers: [t('performance.roi.detector'), t('performance.roi.stopsWarned'), t('performance.roi.share'), t('performance.roi.avoidedStops'), t('performance.roi.avoidedCost')], rowsHtml: models, stacks: { dashes: true, even: true } })}</div>`
          : `<p class="small soft">${esc(t('performance.roi.noModels'))}</p>`
      }
      <p class="small soft">${esc(t('performance.roi.digest'))} <code class="mono roi-digest" data-roi-digest>${esc(r.digest)}</code></p>
      <div class="row gap-2 wrap no-print">${button(t('performance.roi.download'), { icon: 'download', attrs: { 'data-roi-download': '' } })}</div>
    </div>`;
}

// On the sample, a button that needs a server with the reason beside it, where a finger finds it too.
function withReason(ctx: Context, label: string, variant?: 'primary'): string {
  const id = `needs-${variant ?? 'server'}`;
  const own = { ...needsServer(ctx), 'data-tooltip': undefined, 'aria-describedby': id };
  return `<div class="row gap-2 wrap items-center no-print">${button(label, { variant, attrs: own })}<span class="small soft" id="${id}">${esc(t('sample.needsServer'))}</span></div>`;
}

function plannedCard(ctx: Context): string {
  const canEdit = changes(ctx);
  const head = `<h2>${esc(t('performance.planned.title'))}</h2>
      <p class="small soft">${esc(t('performance.planned.lead'))}</p>`;
  if (planned === 'failed')
    return `<div class="card stack gap-3" data-planned>${head}${loadFailed(t('performance.planned.title'), 3, false, partFailed(ctx))}</div>`;
  if (!planned)
    return `<div class="card stack gap-3" data-planned>${head}${skeleton.table(3, 4, t('performance.planned.loading'))}</div>`;
  const codes = planned.codes.join(', ');
  const codesPart = canEdit
    ? `<form id="planned-codes" class="row gap-2 wrap items-end no-print">
        ${field(t('performance.planned.codes'), `<textarea name="codes" rows="1" placeholder="${CODES_LIKE}" class="grow one-row">${esc(codes)}</textarea>`, { class: 'label-beside', hint: t('performance.planned.codesHint') })}
        ${button(t('performance.planned.saveCodes'), { type: 'submit', size: 'sm' })}
      </form>`
    : `<p class="small">${esc(t('performance.planned.codesAre', { codes: codes || t('performance.planned.none') }))}</p>`;
  const shown = whole.planned ? planned.stops : nearest(planned.stops, Date.now(), FIRST);
  const at = (iso: string): string => dateTime(iso).replace(/ (?=\S+$)/, '\u00a0'); // the clock with its zone
  const near = new Set(nearest(shown, Date.now(), FIRST_ON_PHONE));
  const rows = shown
    .map(
      (s) => `<tr data-key="${esc(s.id)}"${whole.planned || near.has(s) ? '' : ' class="wide-only"'}>
          <td>${esc(s.asset ?? t('performance.planned.wholeSite'))}</td>
          <td>${esc(at(s.starts_at))}</td>
          <td>${esc(at(s.ends_at))}</td>
          <td>${esc(s.reason)}</td>
          ${canEdit ? `<td class="no-print">${button(t('performance.planned.remove'), { size: 'sm', variant: 'ghost', attrs: { 'data-planned-remove': s.id } })}</td>` : ''}
        </tr>`,
    )
    .join('');
  const headers = [
    t('performance.planned.asset'),
    t('performance.planned.from'),
    t('performance.planned.to'),
    t('performance.planned.reason'),
    ...(canEdit ? [{ label: t('performance.planned.actions'), srOnly: true }] : []),
  ];
  const count = planned.stops.length;
  const fold =
    count > FIRST_ON_PHONE ? folds('planned', t('performance.planned.showAll', { count }), count > FIRST) : '';
  const more = fold + (planned.more ? `<p class="small soft">${esc(t('performance.planned.more'))}</p>` : '');
  // Keyed, so that the table and the button under them are kept, and the focus with them, when they go.
  const said = (first: number, where: string): string =>
    first < count
      ? `<p class="small soft ${where}" data-key="nearest-${where}">${esc(t('performance.planned.nearest', { count: first, total: number(count) }))}</p>`
      : '';
  const list = planned.stops.length
    ? (whole.planned ? '' : said(shown.length, 'wide-only') + said(near.size, 'phone-only')) +
      table({ headers, rowsHtml: rows, stacks: { even: true } }) +
      more
    : `<p class="small soft">${esc(t('performance.planned.noStops'))}</p>`;
  const d = plannedDraft;
  const addForm = canEdit
    ? `<form id="planned-form" class="roi-form no-print">
        ${field(t('performance.planned.asset'), input({ name: 'asset', value: d?.asset ?? '', placeholder: t('performance.planned.wholeSite'), attrs: { maxlength: '100' } }), { hint: t('performance.planned.assetHint') })}
        ${datedField(t('performance.planned.from'), { name: 'from', kind: 'datetime-local', value: d?.from ?? '', required: true, api: 'starts_at' })}
        ${datedField(t('performance.planned.to'), { name: 'to', kind: 'datetime-local', value: d?.to ?? '', required: true, api: 'ends_at' })}
        ${field(t('performance.planned.reason'), input({ name: 'reason', value: d?.reason ?? '', attrs: { maxlength: '200' } }))}
        <div>${button(t('performance.planned.add'), { type: 'submit', variant: 'primary' })}</div>
      </form>`
    : isSample(ctx)
      ? withReason(ctx, t('performance.planned.add'))
      : '';
  return `<div class="card stack gap-3" data-planned>${head}${codesPart}${list}${addForm}</div>`;
}

function roiCard(ctx: Context): string {
  const head = `<h2>${esc(t('performance.roi.title'))}</h2>
      <p class="small soft">${esc(t('performance.roi.lead'))}</p>`;
  if (isSample(ctx))
    return `<div class="card stack gap-3" id="roi">${head}${withReason(ctx, t('performance.roi.make'), 'primary')}</div>`;
  const f: RoiForm = roi?.form ?? defaultPeriods(Date.now());
  const date = (name: string, api: string, label: string) =>
    datedField(label, { name, kind: 'date', value: f[name] ?? '', required: true, api });
  const amount = (name: string, label: string, hint?: string) =>
    field(label, input({ name, type: 'number', value: f[name] ?? '', attrs: { min: '0', step: 'any' } }), { hint });
  return `<div class="card stack gap-3" id="roi">
      ${head}
      <form id="roi-form" class="stack gap-3 no-print">
        <div class="roi-form">
          ${date('baselineFrom', 'baseline_start', t('performance.roi.baselineFrom'))}
          ${date('baselineTo', 'baseline_end', t('performance.roi.baselineTo'))}
          ${date('pilotFrom', 'pilot_start', t('performance.roi.pilotFrom'))}
          ${date('pilotTo', 'pilot_end', t('performance.roi.pilotTo'))}
          ${amount('hoursPerStop', t('performance.roi.hoursPerStop'), t('performance.roi.hoursPerStopHint'))}
          ${field(t('performance.roi.hoursSource'), input({ name: 'hoursSource', value: f.hoursSource ?? '', attrs: { maxlength: '200' } }))}
          ${amount('costPerHour', t('performance.roi.costPerHour'))}
          ${amount('costPerScrap', t('performance.roi.costPerScrap'))}
          ${field(t('performance.roi.currency'), input({ name: 'currency', value: f.currency ?? '', placeholder: 'EUR', attrs: { maxlength: '3', pattern: '[A-Za-z]{3}', title: t('performance.roi.error.currency') } }))}
          ${amount('baselineParts', t('performance.roi.baselineParts'), t('performance.roi.partsHint'))}
          ${amount('pilotParts', t('performance.roi.pilotParts'))}
        </div>
        <div>${button(t('performance.roi.make'), { variant: 'primary', type: 'submit' })}</div>
      </form>
      ${roi?.report ? roiResult(roi.report) : ''}
    </div>`;
}

const view: View = {
  id: 'performance',
  needsApi: true,
  get title() {
    return t('performance.title');
  },
  icon: 'target',
  render(ctx) {
    const head = `${pageHead({
      eyebrow: t('performance.eyebrow'),
      title: t('performance.title'),
      leadHtml: tHtml('performance.lead', {
        warnings: term('warning', t('term.warnings')),
        events: term('event', t('term.events')),
      }),
    })}${sampleNote(ctx, t('sample.performance'))}`;
    if (!ctx.api) return `${head}<div class="card">${needsApi(t('performance.needsApi'))}</div>`;
    const o = ctx.ontology;
    const u = uiState(ctx);
    const ends = isSample(ctx)
      ? `<p class="small soft" data-sample-ends>${esc(t('sample.endsAt', { end: o.status === 'ready' ? dateTime(latestOf(ctx)) : '…' }))}</p>`
      : '';
    // While the site or the report loads: the form, the figures and the detectors' table in the
    // places they will take (U2.04).
    const waiting = (label: string): string =>
      `${skeleton.cards(4, 'grid g4', 'card kpi', label)}<div class="card stack gap-2_5"><h2>${esc(t('performance.byDetector'))}</h2>${skeleton.table(6, 7, label)}</div>`;
    if (o.status === 'loading')
      return `${head}${controls(u)}<div class="stack gap-4 mt-4">${ends}${waiting(t(isSample(ctx) ? 'sample.loading' : 'performance.loading'))}</div>`;
    if (o.status !== 'ready')
      return `${head}${isSample(ctx) ? sampleFailed() : apiUnreachable(o.error, { signIn: Boolean(ctx.auth.config?.enabled && !ctx.auth.signedIn) })}`;
    const key = keyFor(ctx);
    let body: string;
    if (fetched?.key === `${key}|failed`)
      body = `<section class="card">${loadFailed(t('performance.report'), 2, true, partFailed(ctx))}</section>`; // a new card, not the table's moved up (#645)
    else if (fetched?.key !== key || !fetched.report) body = waiting(t('performance.loadingReport'));
    else {
      const r = fetched.report;
      const tiles = kpis(r.totals)
        .map(
          (k) =>
            `<div class="card kpi ${k.tone}"><div class="label">${kpiLabel(k)}</div><div class="value">${esc(k.value)}</div><div class="note">${esc(k.note)}</div></div>`,
        )
        .join('');
      body = `<div class="grid g4" data-kpis>${tiles}</div>${detectorsCard(ctx, r)}${eventsCard(ctx, r)}${causeCard(r)}${plannedCard(ctx)}${roiCard(ctx)}`;
    }
    return `${head}${controls(u)}<div class="stack gap-4 mt-4">${ends}${body}</div>`;
  },
  bind(root, ctx) {
    bindReadsAs(root);
    if (!ctx.api || ctx.ontology.status !== 'ready') return;
    const key = keyFor(ctx);
    if (fetched?.key !== key && fetched?.key !== `${key}|failed`) void load(ctx);
    onSubmit(root, '#performance-form', (form) => {
      const u = uiState(ctx);
      const data = new FormData(form);
      u.days = Number(data.get('days')) || 30;
      u.horizonHours = Number(data.get('horizon')) || 8;
      u.codes = String(data.get('codes') ?? '');
      pending = null;
      fetched = null; // Show: always fresh
      ctx.rerender();
    });
    const form = root.querySelector<HTMLFormElement>('#performance-form');
    form?.addEventListener(
      'input',
      () => {
        const data = new FormData(form);
        pending = {
          days: Number(data.get('days')) || 30,
          horizonHours: Number(data.get('horizon')) || 8,
          codes: String(data.get('codes') ?? ''),
        };
      },
      { signal: bound() },
    );
    // Codes wrap on a phone, in a field whose Enter sends the form as a line's does.
    onAll(root, '.one-row', 'keydown', (field, e) => {
      if (e.key !== 'Enter' || e.isComposing) return;
      e.preventDefault();
      field.closest('form')?.requestSubmit();
    });
    onSubmit(root, '#roi-form', (form) => {
      const site = siteId(ctx);
      const api = ctx.api;
      if (!site || !api) return;
      const values: RoiForm = {};
      new FormData(form).forEach((v, k) => (values[k] = String(v)));
      const u = uiState(ctx);
      const body = roiRequest(values, u.horizonHours, parseCodes(u.codes));
      if (Array.isArray(body)) return showErrors(form, body);
      roi = { form: values, report: null }; // the last report was made from other values
      return api.roi(site, body).then(
        (report) => {
          roi = { form: values, report };
          ctx.rerender();
        },
        () => undefined, // the client showed why, on the form
      );
    });
    // Planned stops (T7.03): a change shows in the report at once.
    const changed = (): void => {
      fetched = null;
      if (roi) roi = { ...roi, report: null }; // made with the planned stops as they were
      ctx.rerender();
    };
    onAll(root, '[data-whole]', 'click', (el) => {
      const list = el.dataset.whole as keyof typeof whole;
      whole[list] = !whole[list];
      ctx.rerender();
    });
    onSubmit(root, '#planned-codes', (form) => {
      const site = siteId(ctx);
      if (!site || !ctx.api) return;
      const codes = parseCodes(String(new FormData(form).get('codes') ?? ''));
      return ctx.api.setPlannedCodes(site, codes).then(
        () => {
          ctx.toast(t('performance.planned.codesSaved'));
          changed();
        },
        () => undefined, // the client showed why
      );
    });
    onSubmit(root, '#planned-form', (form) => {
      const site = siteId(ctx);
      if (!site || !ctx.api) return;
      const data = new FormData(form);
      const text = (name: string): string => String(data.get(name) ?? '');
      plannedDraft = { asset: text('asset'), from: text('from'), to: text('to'), reason: text('reason') };
      const from = fromInput(plannedDraft.from);
      const to = fromInput(plannedDraft.to);
      if (!(to > from)) return showErrors(form, [{ name: 'to', message: t('performance.planned.order') }]);
      const asset = plannedDraft.asset.trim();
      return ctx.api
        .addPlannedStop(site, {
          asset: asset || null,
          starts_at: new Date(from).toISOString(),
          ends_at: new Date(to).toISOString(),
          reason: plannedDraft.reason.trim(),
        })
        .then(
          () => {
            plannedDraft = null;
            whole.planned = true; // the new one may be far from now
            form.reset();
            ctx.toast(t('performance.planned.added'));
            changed();
          },
          () => undefined, // the client showed why
        );
    });
    onAction(root, '[data-planned-remove]', (el) => {
      const site = siteId(ctx);
      const id = el.dataset.plannedRemove ?? '';
      if (!site || !ctx.api || !id) return;
      return ctx.api.removePlannedStop(site, id).then(
        () => {
          ctx.toast(t('performance.planned.removed'));
          changed();
        },
        () => undefined, // the client showed why
      );
    });
    onAction(root, '[data-roi-download]', () => {
      if (roi?.report) download(fileName(roi.report), roi.report.markdown, 'text/markdown');
    });
    onAll(root, '[data-asset-form] [name=asset]', 'input', (el) => {
      const id = el.closest<HTMLElement>('[data-asset-form]')?.dataset.assetForm;
      if (id) assetDrafts.set(id, (el as HTMLInputElement).value);
    });
    onAll(root, '[data-asset-form]', 'submit', (el, e) => {
      e.preventDefault();
      const site = siteId(ctx);
      const api = ctx.api;
      const id = el.dataset.assetForm ?? '';
      const input = el.querySelector<HTMLInputElement>('[name=asset]');
      if (!site || !api || !input || !checkOnSubmit(el as HTMLFormElement)) return;
      const asset = input.value.trim() || null;
      api.setDetectorAsset(site, id, asset).then(
        () => {
          assetDrafts.delete(id);
          ctx.toast(asset ? t('performance.matched', { asset }) : t('performance.cleared'));
          fetched = null;
          ctx.rerender();
        },
        () => undefined, // the client showed why
      );
    });
  },
};

export default view;
