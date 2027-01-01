// Work orders out (T9.02): what the app needs of them before their page's own file is loaded
// (js/lib/work-orders-page.ts): the lists they come in, the draft being written, and the links that open
// one from a warning or a component's remaining life.
import type { WorkOrder } from './api.ts';

export const SHOWS = ['open', 'draft', 'approved', 'exported', 'done', 'cancelled', 'all'] as const;
export type Show = (typeof SHOWS)[number];

export interface Draft {
  site: string | null; // the site it is drafted on (set when the page first shows it)
  from: 'warning' | 'component' | 'manual';
  id: string; // the warning's or the component's signal's
  title: string;
  description: string;
  priority: WorkOrder['priority'];
  due: string; // a datetime-local value
  asset: string;
}
// The draft being written, if any.
export const drafting: { now: Draft | null } = { now: null };
export const newDraft = (site: string | null, from: Draft['from'], id = '', title = ''): Draft => ({
  ...{ site, from, id, title: title.slice(0, 200) },
  ...{ description: '', priority: 'medium', due: '', asset: '' },
});
// It, if it is this site's: one from a link belongs to the site shown when it opened.
export function draftHere(site: string | null): Draft | null {
  const draft = drafting.now;
  if (!draft) return null;
  if (draft.site === null && site) draft.site = site;
  return draft.site === site ? draft : null;
}

// A link that opens the Work orders page with a draft from a warning or a component, its title filled in.
export function draftHref(from: 'warning' | 'component', id: string, title: string): string {
  return `#/work-orders?${new URLSearchParams({ from, id, title }).toString()}`;
}
