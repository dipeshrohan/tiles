import { t } from '../lib/i18n.ts';
import { HISTORY_FILTERS, type HistoryUi } from '../lib/maintenance-query.ts';
import { pageOnDemand } from '../lib/pages.ts';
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
    },
    // The page is always written: Back from the second to the first has an address to read.
    write(ctx) {
      const { page, ...filters } = uiState(ctx);
      return { ...filters, page: String(page) };
    },
  },
  // Another site has its own machines, components and codes, and its own pages of them (#610).
  leaveSite(ctx) {
    Object.assign(uiState(ctx), { asset: '', type: '', component: '', code: '', page: 1 });
  },
  render: (ctx) =>
    `${pageHead({ title: t('maintenance.title'), lead: t('maintenance.lead') })}${
      ctx.api ? content.render(ctx) : card(needsApi(esc(t('maintenance.needsApi'))))
    }`,
  bind: (root, ctx) => ctx.api && content.bind(root, ctx),
};

export default view;
