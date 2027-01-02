// Work orders (T9.02): drafted from a warning or a component's remaining life (or by hand), approved
// by someone other than their drafter, exported as CSV for the plant's CMMS, and closed with their
// outcome. Tiles only sends them out. `#/work-orders?from=warning&id=…&title=…` opens a draft. Its content
// (js/lib/work-orders-page.ts) is loaded when the page is opened; its address is read here.
import { esc, onNavigate, routeOf } from '../lib/dom.ts';
import { t } from '../lib/i18n.ts';
import { pageOnDemand } from '../lib/pages.ts';
import { isSample, sampleFailed, sampleNote } from '../lib/sample.ts';
import { card, needsApi, pageHead, skeleton } from '../lib/ui.ts';
import { draftHere, drafting, newDraft, SHOWS, type Show } from '../lib/work-orders.ts';
import type { Context, View } from './types.ts';

const content = pageOnDemand('work-orders', () => card(skeleton.table(3, 5)));
const uiState = (ctx: Context) => ctx.ui<{ show: Show }>('work-orders', { show: 'open' });

// A draft left unsent goes.
onNavigate((hash) => {
  if (routeOf(hash) !== 'work-orders') drafting.now = null;
});

const view: View = {
  id: 'work-orders',
  needsApi: true,
  get title() {
    return t('workOrders.title');
  },
  icon: 'clipboard-list',
  query: {
    read(params, ctx) {
      const show = params.get('show');
      uiState(ctx).show = (SHOWS as readonly string[]).includes(show ?? '') ? (show as Show) : 'open';
      const from = params.get('from');
      const id = params.get('id') ?? '';
      if ((from === 'warning' || from === 'component') && id)
        drafting.now = newDraft(null, from, id, params.get('title') ?? '');
    },
    write(ctx) {
      const here = draftHere(ctx.ontology.site?.id ?? null);
      const d = here && here.from !== 'manual' ? here : null;
      return {
        show: uiState(ctx).show === 'open' ? null : uiState(ctx).show,
        from: d?.from,
        id: d?.id,
        title: d?.title,
      };
    },
  },
  render(ctx) {
    const head = pageHead({
      title: t('workOrders.title'),
      lead: t('workOrders.lead'),
      noteHtml: sampleNote(ctx, t('sample.workOrders')),
    });
    if (!ctx.api) return `${head}${card(needsApi(esc(t('workOrders.needsApi'))))}`;
    if (isSample(ctx) && ctx.ontology.status === 'error') return `${head}${sampleFailed()}`;
    return `${head}${content.render(ctx)}`;
  },
  bind: (root, ctx) => ctx.api && content.bind(root, ctx),
};

export default view;
