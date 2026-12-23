// A page whose content is in a file of its own, js/page-<id>.js, loaded the first time the page is
// opened: the bundle, whose size is budgeted, keeps only its head and what it shows while loading.
// scripts/pages.js makes the file from js/lib/<id>-page.ts: a classic script, so it works from
// file:// as help does (js/lib/help.ts). It uses the bundle's own functions (KIT), never copies of
// them: one language, one set of listeners.
import { bound, esc, escTag, fmt, onAll, onRetry, routeOf, scrollBehavior } from './dom.ts';
import { addScript } from './help.ts';
import { t, tHtml } from './i18n.ts';
import { ICONS } from './icon-data.ts';
import { icon } from './icons.ts';
import { ILLUSTRATIONS, illustration } from './illustrations.ts';
import { confirmDialog } from './overlay.ts';
import { PAGE_BUILDS } from './page-builds.ts';
import {
  badge,
  button,
  card,
  chip,
  emptyState,
  errorState,
  field,
  iconButton,
  input,
  kv,
  linkButton,
  needsApi,
  pageHead,
  select,
  skeleton,
  table,
  tabs,
} from './ui.ts';
import type { Context } from '../views/types.ts';

// What the pages' files use of the bundle; the build fails when one uses a name that isn't here.
const KIT = {
  ICONS,
  ILLUSTRATIONS,
  badge,
  button,
  card,
  chip,
  confirmDialog,
  emptyState,
  errorState,
  esc,
  escTag,
  field,
  fmt,
  icon,
  iconButton,
  illustration,
  input,
  kv,
  linkButton,
  needsApi,
  onAll,
  pageHead,
  scrollBehavior,
  select,
  skeleton,
  t,
  tHtml,
  table,
  tabs,
};

// A page's content, under its head.
export interface PageFile {
  render(ctx: Context): string;
  bind(root: HTMLElement, ctx: Context): void;
}

declare global {
  interface Window {
    // Set by each file: the build it is of, and its page, made only once that is the bundle's.
    tilesPages?: Partial<Record<string, { build: string; make(kit: typeof KIT): PageFile }>>;
  }
}

// The page `id`, drawn as `shape()` until its file is here. A file that can't be loaded, or that
// comes broken, says so, with Try again; one of another build than the bundle's (Tiles updated while
// this tab was open, or one of the two kept by a cache) isn't run: it is asked for once more past the
// caches (#630), and if that is of another build too, the page asks for a reload.
export function pageOnDemand(id: keyof typeof PAGE_BUILDS, shape: () => string): PageFile {
  let page: PageFile | null = null;
  let failed: 'missing' | 'outdated' | null = null;
  let waiting = false;
  let again = false; // asked for before, in vain: the browser may have kept that answer
  onRetry(() => (failed = null));
  const ask = async () => {
    // The build in the address: a file cached from before an update isn't taken for this one. Asked for
    // again, the address is one never used before, also after a reload, so no cache has an answer to it.
    delete window.tilesPages?.[id]; // an earlier answer isn't taken for this one, should this one come broken
    await addScript(`js/page-${id}.js?v=${PAGE_BUILDS[id]}${again ? `&try=${Date.now()}` : ''}`);
    const file = window.tilesPages?.[id];
    if (!file) throw new Error(id); // it came broken: cut short, or a sign-in page in its place
    return file;
  };
  const load = async (): Promise<void> => {
    let file = await ask();
    if (file.build !== PAGE_BUILDS[id] && !again) {
      again = true; // once: a server that really has another build isn't asked over and over
      file = await ask();
    }
    if (file.build === PAGE_BUILDS[id]) page = file.make(KIT);
    else failed = 'outdated';
  };
  return {
    render(ctx) {
      if (page) return page.render(ctx);
      if (!failed) return `<div data-page-loading>${shape()}</div>`; // the tests wait for it to go
      const outdated = failed === 'outdated';
      return errorState({
        title: t(outdated ? 'pages.outdated' : 'pages.failed'),
        body: t(outdated ? 'pages.outdatedBody' : 'pages.failedBody'),
        level: 2,
        ...(outdated
          ? {
              actionsHtml: button(t('pages.reload'), {
                size: 'sm',
                icon: 'refresh-cw',
                attrs: { 'data-page-reload': true },
              }),
            }
          : { retry: 'page-retry' }),
      });
    },
    bind(root, ctx) {
      if (page) return page.bind(root, ctx);
      root.querySelector('[data-page-reload]')?.addEventListener('click', () => location.reload(), { signal: bound() });
      onAll(root, '[data-page-retry]', 'click', () => {
        failed = null;
        ctx.rerender();
      });
      if (failed || waiting) return;
      waiting = true;
      load()
        .catch(() => {
          failed = 'missing';
          again = true;
        })
        .finally(() => {
          waiting = false;
          if (routeOf(location.hash) === id) ctx.rerender(); // only while it is the page shown
        });
    },
  };
}
