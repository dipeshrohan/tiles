// Factory physics: its head. Its content (js/lib/physics-page.ts) is loaded when the page is opened.
import { t } from '../lib/i18n.ts';
import { pageOnDemand } from '../lib/pages.ts';
import { badge, card, demoNotice, pageHead, skeleton } from '../lib/ui.ts';
import type { View } from './types.ts';

const content = pageOnDemand(
  'physics',
  () => `<div class="stack">${card(skeleton.chart())}${card(skeleton.chart())}</div>`,
);

const view: View = {
  id: 'physics',
  get title() {
    return t('physics.title');
  },
  icon: 'atom',
  render(ctx) {
    const { detection } = ctx.state;
    return `
      ${pageHead({
        title: t('physics.title'),
        lead: t('physics.lead'),
        actionsHtml: badge(
          t('physics.windows', { count: detection.alerts.length }),
          detection.alerts.length ? 'bad' : 'good',
        ),
      })}
      ${ctx.api ? demoNotice(t('physics.demoNotice')) : ''}
      ${content.render(ctx)}`;
  },
  bind: content.bind,
};

export default view;
