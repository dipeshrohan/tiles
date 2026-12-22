import { t } from '../lib/i18n.ts';
import { pageOnDemand } from '../lib/pages.ts';
import { pageHead, skeleton } from '../lib/ui.ts';
import type { View } from './types.ts';

// The style guide (U1.07). Not in the menu: Settings → About links to it. Few open it, so its content
// (js/lib/styleguide-page.ts) isn't in the bundle: it is loaded when the page is opened.
const content = pageOnDemand(
  'styleguide',
  // The row of links to its sections, a heading, and the first cards of tokens.
  () => `${skeleton.text(2)}
    <div class="sg-grid">${Array.from({ length: 4 }, () => `<div class="card">${skeleton.table(9, 4)}</div>`).join('')}</div>`,
);

const view: View = {
  id: 'styleguide',
  get title() {
    return t('styleguide.title');
  },
  icon: 'palette',
  under: 'settings',
  render: (ctx) =>
    `${pageHead({
      eyebrow: t('styleguide.eyebrow'),
      title: t('styleguide.title'),
      lead: t('styleguide.lead'),
    })}${content.render(ctx)}`,
  bind: content.bind,
};

export default view;
