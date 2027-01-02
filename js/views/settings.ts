// Settings: its head. Its cards (js/lib/settings-page.ts) are loaded when the page is opened.
import { t } from '../lib/i18n.ts';
import { pageOnDemand } from '../lib/pages.ts';
import { card, pageHead, skeleton } from '../lib/ui.ts';
import type { View } from './types.ts';

const content = pageOnDemand(
  'settings',
  () => `<div class="grid g2">${card(skeleton.card())}${card(skeleton.card())}</div>`,
);

const view: View = {
  id: 'settings',
  get title() {
    return t('settings.title');
  },
  icon: 'settings',
  render: (ctx) => `${pageHead({ title: t('settings.title') })}${content.render(ctx)}`,
  bind: content.bind,
};

export default view;
