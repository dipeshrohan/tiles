import { t } from '../lib/i18n.ts';
import { pageOnDemand } from '../lib/pages.ts';
import { button, card, pageHead, skeleton } from '../lib/ui.ts';
import type { View } from './types.ts';

// Setting up a site (T6.06): the wizard (js/lib/onboarding-page.ts) is loaded when the page is opened.
const content = pageOnDemand('onboarding', () => card(skeleton.list(4, t('onboarding.loadingProgress'))));

const view: View = {
  id: 'onboarding',
  get title() {
    return t('onboarding.title');
  },
  icon: 'rocket',
  render(ctx) {
    const site = ctx.ontology.site;
    const head = pageHead({
      eyebrow: t('onboarding.eyebrow'),
      title: site ? t('onboarding.headTitle', { site: site.name }) : t('onboarding.title'),
      lead: t('onboarding.lead'),
      actionsHtml: ctx.api ? button(t('onboarding.refresh'), { attrs: { 'data-onboarding-refresh': true } }) : '',
    });
    return `${head}${content.render(ctx)}`;
  },
  bind: (root, ctx) => content.bind(root, ctx),
};

export default view;
