// Process & quality: its head and its switch. Its content (js/lib/quality-page.ts) is loaded when the
// page is opened.
import { esc, onAll } from '../lib/dom.ts';
import { t } from '../lib/i18n.ts';
import { pageOnDemand } from '../lib/pages.ts';
import { card, demoNotice, pageHead, skeleton } from '../lib/ui.ts';
import type { Context, View } from './types.ts';

const content = pageOnDemand(
  'quality',
  () => `<div class="stack">${card(skeleton.chart())}${card(skeleton.chart())}</div>`,
);
// The defaults of both: what a page keeps and these don't name is dropped at a reload (the content's, as it
// asks second).
const uiState = (ctx: Context) =>
  ctx.ui<{ split: boolean; variable: string }>('quality', { split: true, variable: 'tension' });

const view: View = {
  id: 'quality',
  get title() {
    return t('quality.title');
  },
  icon: 'gauge',
  render(ctx) {
    const ui = uiState(ctx);
    const rows = ctx.state.batches;
    const ng = rows.filter((r) => r.ng).length;
    return `
      ${pageHead({
        title: t('quality.title'),
        lead: t('quality.lead', { ng, total: rows.length }),
        actionBeside: true,
        actionsHtml: `<div class="seg" role="group" aria-label="${esc(t('quality.segmentation'))}">
          <button data-split="0" class="${ui.split ? '' : 'active'}">${esc(t('quality.pooled'))}</button>
          <button data-split="1" class="${ui.split ? 'active' : ''}">${esc(t('quality.split'))}</button>
        </div>`,
      })}
      ${ctx.api ? demoNotice(t('quality.demoNotice')) : ''}
      ${content.render(ctx)}`;
  },
  bind(root, ctx) {
    content.bind(root, ctx);
    // In the head, and a link under the effects.
    onAll(root, '[data-split]', 'click', (b, e) => {
      e.preventDefault();
      uiState(ctx).split = b.dataset.split === '1';
      ctx.rerender();
    });
  },
};

export default view;
