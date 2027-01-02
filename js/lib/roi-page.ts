// The ROI report (T6.01) on the Warning performance page: its form and the report the API made, in a file of
// its own (js/page-roi.js), loaded when that page is opened. The card's head is in js/views/performance.ts.
import { datedField } from './date-fields.ts';
import { download, esc, onAction, onSubmit } from './dom.ts';
import { duration, number, percent, signedNumber } from './format.ts';
import { showErrors } from './forms.ts';
import { t } from './i18n.ts';
import { share } from './performance.ts';
import {
  change,
  changeText,
  defaultPeriods,
  fileName,
  roiRequest,
  type RoiForm,
  type RoiPeriod,
  type RoiReport,
} from './roi.ts';
import { button, field, input, kv, table } from './ui.ts';
import type { Context } from '../views/types.ts';

// The form as last sent (drawn again with it) and the report it made.
// `asked` numbers the requests; `changed`: what the report counts has changed since it was asked for;
// `dropped`: its answer came after that, so it isn't shown, and the page says why.
type Made = { form: RoiForm; report: RoiReport | null; asked: number; changed?: boolean; dropped?: boolean };
let roi: Made | null = null;
let last = 0;
export const forget = (): void => void (roi = null);
// What the report counted has changed: the form stays.
export const outOfDate = (): void => {
  if (roi) roi = { ...roi, report: null, changed: true };
};

// A number for the report: a dash when there is none.
const num = (v: number | null, digits = 1): string => (v === null ? '–' : signedNumber(v, digits));

function roiResult(r: RoiReport): string {
  const b = r.periods.baseline;
  const p = r.periods.pilot;
  const perParts = b.parts !== null;
  const unit = t(perParts ? 'performance.roi.perParts' : 'performance.roi.perDay');
  const rateRow = (label: string, k: 'downtime' | 'scrap') => {
    const c = change(b.rates[k], p.rates[k]);
    return `<tr><th scope="row">${esc(label)}</th><td>${esc(num(b.rates[k], 2))}</td><td>${esc(num(p.rates[k], 2))}</td><td>${esc(c === null ? '–' : changeText(c))}</td></tr>`;
  };
  const warnRow = (label: string, f: (w: RoiPeriod['warnings']) => string) =>
    `<tr><th scope="row">${esc(label)}</th><td>${esc(f(b.warnings))}</td><td>${esc(f(p.warnings))}</td><td></td></tr>`;
  const length = (s: number | null) => (s === null ? '–' : duration(s * 1000));
  const rows =
    rateRow(t('performance.roi.stops', { unit }), 'downtime') +
    rateRow(t('performance.roi.scrap', { unit }), 'scrap') +
    warnRow(t('performance.roi.recall'), (w) => share(w.recall)) +
    warnRow(t('performance.roi.precision'), (w) => share(w.precision)) +
    warnRow(t('performance.roi.falsePerDay'), (w) => num(w.false_per_day, 2)) +
    warnRow(t('performance.roi.warningTime'), (w) => length(w.median_warning_seconds));
  const a = r.avoided;
  const currency = typeof r.inputs.currency === 'string' ? r.inputs.currency : '';
  const money = (v: number | null): string => (v === null ? '–' : `${num(v, 0)}${currency ? `\u00a0${currency}` : ''}`);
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
      ${
        r.by_machine.length
          ? `<div data-roi-machines>${table({ headers: [t('performance.roi.asset'), t('performance.roi.avoidedStops'), t('performance.roi.avoidedHours'), t('performance.roi.avoidedScrap'), t('performance.roi.avoidedCost')], rowsHtml: machines, stacks: { dashes: true, even: true } })}</div>`
          : `<p class="small soft">${esc(t('performance.roi.noMachines'))}</p>`
      }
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

// `lastDay`: a time on the day the form's first pilot period ends.
export function render(lastDay: number): string {
  const f: RoiForm = roi?.form ?? defaultPeriods(lastDay);
  const date = (name: string, api: string, label: string) =>
    datedField(label, { name, kind: 'date', value: f[name] ?? '', required: true, api });
  const amount = (name: string, label: string, hint?: string) =>
    field(label, input({ name, type: 'number', value: f[name] ?? '', attrs: { min: '0', step: 'any' } }), { hint });
  return `<form id="roi-form" class="stack gap-3 no-print">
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
      ${roi?.dropped ? `<p class="small" role="status" data-roi-dropped>${esc(t('performance.roi.dropped'))}</p>` : ''}${roi?.report ? roiResult(roi.report) : ''}`;
}

// `counted` is what the page counts: how far ahead a warning may be, and of which codes.
export function bind(root: HTMLElement, ctx: Context, counted: () => { horizonHours: number; codes: string[] }): void {
  onSubmit(root, '#roi-form', (form) => {
    const site = ctx.ontology.site?.id;
    const api = ctx.api;
    if (!site || !api) return;
    const values: RoiForm = {};
    new FormData(form).forEach((v, k) => (values[k] = String(v)));
    const { horizonHours, codes } = counted();
    const body = roiRequest(values, horizonHours, codes);
    if (Array.isArray(body)) return showErrors(form, body);
    const asked = ++last;
    roi = { form: values, report: null, asked }; // the last report was made from other values
    return api.roi(site, body).then(
      (report) => {
        if (roi?.asked !== asked) return; // the page was left
        roi = roi.changed ? { ...roi, dropped: true } : { ...roi, report };
        ctx.rerender();
      },
      () => undefined, // the client showed why, on the form
    );
  });
  onAction(root, '[data-roi-download]', () => {
    if (roi?.report) download(fileName(roi.report), roi.report.markdown, 'text/markdown');
  });
}
