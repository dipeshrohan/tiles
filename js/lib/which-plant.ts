// Which plant the Plant and Shopfloor pages show without the Tiles API (#654): the sample site's, or the
// one in this browser, once someone has changed or built it (an untouched demo is only its start). The
// two may use the same ids, so an address names this browser's: `?plant=own`. Without it, an id is the
// sample's, and the page itself opens the plant shown last.
import type { Context } from '../views/types.ts';
import type { Repo } from './types.ts';
import { seedOntology } from './data.ts';
import { esc, onAll } from './dom.ts';
import { t } from './i18n.ts';
import { safeWorkingGraph } from './ontology-store.ts';
import { placeFromHash, topPlaces } from './plant.ts';
import { isSample } from './sample.ts';
import { local } from './store.ts';
import { card, emptyState, linkButton, tabs } from './ui.ts';
import { queryOf } from './url-state.ts';

const PAGES = ['plant', 'shopfloor'];
const KEY = 'plant-shown';
type Which = 'sample' | 'own';

let known: { repo: Repo; changed: boolean } | null = null;
let demo: Repo | null = null;
// Whether this browser's plant is someone's work: committed or staged changes beyond the demo's.
export function hasOwn(repo: Repo): boolean {
  if (known?.repo !== repo) {
    demo ??= seedOntology();
    const changed =
      repo.staged.length > 0 ||
      repo.history.length !== demo.history.length ||
      JSON.stringify(repo.head) !== JSON.stringify(demo.head);
    known = { repo, changed };
  }
  return known.changed;
}

const asked = (): Which | null => {
  const named = queryOf(location.hash).get('plant');
  return named === 'own' || named === 'sample' ? named : null;
};
// `ctx` here and below: the app's, without the API.
export function showsOwn(ctx: Context, page: string): boolean {
  if (!PAGES.includes(page) || !hasOwn(ctx.state.repo)) return false;
  const named = asked();
  if (named) return named === 'own';
  return placeFromHash(location.hash) === null && local.getItem(KEY) === 'own';
}
// The address names this browser's plant, which has none (a link from another browser).
export const ownMissing = (ctx: Context): boolean => asked() === 'own' && !hasOwn(ctx.state.repo);
// Instead of it: the sample, one press away. `place`: this browser's plant lacks only the place.
export const plantMissing = (place = false): string =>
  card(
    emptyState({
      illustration: 'search',
      title: t(place ? 'whichPlant.missingPlaceTitle' : 'whichPlant.missing'),
      body: t(place ? 'whichPlant.missingPlace' : 'whichPlant.missingBody'),
      action: linkButton(t('whichPlant.openSample'), '#/plant?plant=sample', { variant: 'primary' }),
    }),
  );
// What the address says of the plant shown.
export function plantQuery(ctx: Context): { plant: Which | null } {
  if (ctx.api && !isSample(ctx)) return { plant: null };
  if (!ctx.api) return { plant: 'own' };
  return { plant: ownMissing(ctx) ? 'own' : hasOwn(ctx.state.repo) ? 'sample' : null };
}

// The two plants by name, to choose between; nothing where there is only one.
export function plantSwitch(ctx: Context, page: string): string {
  if ((ctx.api && !isSample(ctx)) || !hasOwn(ctx.state.repo)) return '';
  const own = showsOwn(ctx, page);
  const { graph } = safeWorkingGraph(ctx.state.repo);
  const name = topPlaces(graph)
    .map((id) => graph.nodes[id]?.label)
    .join(', ');
  return `<div class="row gap-2 wrap mb-4 no-print" data-plant-switch>${tabs({
    label: t('whichPlant.label'),
    items: [
      ['sample', t('whichPlant.sample')],
      ['own', t('whichPlant.own', { name: name || '–' })],
    ],
    current: own ? 'own' : 'sample',
    data: 'plant-shown',
  })}${own ? `<span class="small soft">${esc(t('whichPlant.kept'))}</span>` : ''}</div>`;
}
export function bindSwitch(root: ParentNode, page: string): void {
  onAll(root, '[data-plant-shown]', 'click', (el) => {
    const to = el.dataset.plantShown ?? 'sample';
    local.setItem(KEY, to);
    location.hash = `#/${page}?plant=${to}`;
  });
}
