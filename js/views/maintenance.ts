import { t } from '../lib/i18n.ts';
import { HISTORY_FILTERS, type HistoryUi } from '../lib/maintenance-query.ts';
import { pageOnDemand } from '../lib/pages.ts';
import { isSample, sampleFailed, sampleNote, sampleWeeks } from '../lib/sample.ts';
import { card, needsApi, pageHead, skeleton } from '../lib/ui.ts';
import { esc } from '../lib/dom.ts';
import type { Context, View } from './types.ts';

// Maintenance history (T13.06): the past jobs imported from the plant's maintenance system, for
// everyone on the site. History coming in, never Tiles' own work orders going out (work-orders.ts). Its
// content (js/lib/maintenance-page.ts) is loaded when the page is opened; its address is read here.
const content = pageOnDemand(
  'maintenance',
  // The filters and the first jobs.
  () => `<div class="stack gap-4">${card(skeleton.text(4))}${card(skeleton.table(8, 6))}</div>`,
);
const uiState = (ctx: Context): HistoryUi => ctx.ui<HistoryUi>('maintenance', { page: 1 });

// A link to the sample from before its dates moved on, or days kept in this tab from then: the same jobs,
// where they are now.
function settle(ctx: Context): void {
  const ui = uiState(ctx);
  const weeks = sampleWeeks(ctx);
  if (weeks === null) return;
  const days = (weeks - (ui.weeks ?? weeks)) * 7;
  for (const f of ['from', 'to'] as const) {
    const at = Date.parse(ui[f] ?? '');
    if (days && Number.isFinite(at)) ui[f] = new Date(at + days * 86_400_000).toISOString().slice(0, 10);
  }
  ui.weeks = weeks;
}

const view: View = {
  id: 'maintenance',
  needsApi: true,
  get title() {
    return t('maintenance.title');
  },
  icon: 'wrench',
  query: {
    read(params, ctx) {
      const ui = uiState(ctx);
      for (const f of HISTORY_FILTERS) ui[f] = params.get(f) ?? '';
      ui.page = Math.max(1, Math.trunc(Number(params.get('page'))) || 1);
      ui.weeks = /^\d{1,5}$/.test(params.get('sample') ?? '') ? Number(params.get('sample')) : null;
    },
    // The page is always written: Back from the second to the first has an address to read.
    write(ctx) {
      const { page, weeks, ...filters } = uiState(ctx);
      const dated = isSample(ctx) && (filters.from || filters.to);
      return { ...filters, page: String(page), sample: dated ? (weeks?.toString() ?? null) : null };
    },
  },
  // Another site has its own machines, components and codes, and its own pages of them (#610).
  leaveSite(ctx) {
    Object.assign(uiState(ctx), { asset: '', type: '', component: '', code: '', page: 1 });
  },
  render(ctx) {
    const head = `${pageHead({ title: t('maintenance.title'), lead: t('maintenance.lead') })}${sampleNote(ctx, t('sample.orderNumbers'))}`;
    if (!ctx.api) return `${head}${card(needsApi(esc(t('maintenance.needsApi'))))}`;
    if (isSample(ctx) && ctx.ontology.status === 'error') return `${head}${sampleFailed()}`;
    if (ctx.ontology.status === 'ready') settle(ctx);
    return `${head}${content.render(ctx)}`;
  },
  bind: (root, ctx) => ctx.api && content.bind(root, ctx),
};

export default view;
