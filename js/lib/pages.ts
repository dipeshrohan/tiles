// A page whose content is in a file of its own, js/page-<id>.js, loaded the first time the page is
// opened: the bundle, whose size is budgeted, keeps only its head and what it shows while loading.
// scripts/pages.js makes the file from js/lib/<id>-page.ts: a classic script, so it works from
// file:// as help does (js/lib/help.ts). It uses the bundle's own functions (KIT), never copies of
// them: one language, one set of listeners.
import { needsServer, partFailed } from './sample.ts';
import {
  bound,
  esc,
  escTag,
  fmt,
  formValue,
  need,
  onAction,
  onAll,
  onNavigate,
  onRetry,
  onSubmit,
  routeOf,
  scrollBehavior,
  signed,
  download,
} from './dom.ts';
import { createApiClient, isHttpUrl, isTilesHealth, normalizeBaseUrl } from './api.ts';
import { auditDetail, auditText, describeAudit } from './audit.ts';
import { feedbackListHtml } from './feedback.ts';
import { addScript, helpHref } from './help.ts';
import { when } from './insights.ts';
import { morph } from './morph.ts';
import { rowClicks } from './split.ts';
import { isRemoving, removeLater } from './undo.ts';
import { datedField } from './date-fields.ts';
import { share } from './performance.ts';
import { bindTable, dataTable } from './data-table.ts';
import {
  dateTime,
  duration,
  fromInput,
  inputValue,
  upTo,
  zonedTime,
  number,
  percent,
  signedNumber,
  significant,
  textOrder,
} from './format.ts';
import { guessTimeFormat, isTimeZone, isoTime, parseNumber, parseTime } from './importer.ts';
import { machineSignals, ownerOf } from './machine-signals.ts';
import { HIERARCHY } from './ontology.ts';
import { machinesUnder, placeLink } from './plant.ts';
import { machineOf } from './shopfloor.ts';
import { afterRender, setFieldError, checkOnSubmit, showErrors } from './forms.ts';
import { load, save } from './store.ts';
import { cohensD, mean, median, pearson } from './stats.ts';
import { correlationFinder, explain, wearCheck, workingSlots } from './analysis.ts';
import { dumbbell, gapFor, hbars, laneChart, lineChart, TIME_CHART, timeChart, toFit, toPoints } from './svg.ts';
import { currentLocale, t, tHtml } from './i18n.ts';
import { ICONS } from './icon-data.ts';
import { assetOf, machineByAsset, outgoing, signalByTag } from './graph-index.ts';
import { icon } from './icons.ts';
import { ILLUSTRATIONS, illustration } from './illustrations.ts';
import { confirmDialog, infoDialog } from './overlay.ts';
import { estimateFriction, PLUNGER, simulateShot } from './physics.ts';
import { createRng } from './rng.ts';
import { CUTTER_VARIABLES } from './data.ts';
import { PAGE_BUILDS } from './page-builds.ts';
import {
  badge,
  bracketed,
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
  term,
  apiUnreachable,
  fileTable,
  loadFailed,
} from './ui.ts';
import { draftHere, drafting, newDraft, SHOWS } from './work-orders.ts';
import type { Context } from '../views/types.ts';

// What the pages' files use of the bundle; the build fails when one uses a name that isn't here.
const KIT = {
  afterRender,
  auditDetail,
  auditText,
  createApiClient,
  currentLocale,
  describeAudit,
  feedbackListHtml,
  helpHref,
  infoDialog,
  isHttpUrl,
  isRemoving,
  isTilesHealth,
  morph,
  normalizeBaseUrl,
  removeLater,
  rowClicks,
  when,
  datedField,
  duration,
  inputValue,
  share,
  signedNumber,
  draftHere,
  drafting,
  fromInput,
  machineByAsset,
  newDraft,
  ownerOf,
  SHOWS,
  checkOnSubmit,
  download,
  needsServer,
  partFailed,
  number,
  percent,
  showErrors,
  significant,
  textOrder,
  apiUnreachable,
  assetOf,
  badge,
  bindTable,
  bound,
  button,
  card,
  chip,
  confirmDialog,
  dataTable,
  dateTime,
  emptyState,
  errorState,
  esc,
  escTag,
  field,
  fileTable,
  fmt,
  formValue,
  guessTimeFormat,
  HIERARCHY,
  icon,
  iconButton,
  ICONS,
  illustration,
  ILLUSTRATIONS,
  input,
  isoTime,
  isTimeZone,
  kv,
  linkButton,
  bracketed,
  correlationFinder,
  createRng,
  CUTTER_VARIABLES,
  dumbbell,
  estimateFriction,
  explain,
  hbars,
  lineChart,
  need,
  PLUNGER,
  signed,
  simulateShot,
  term,
  wearCheck,
  load,
  loadFailed,
  machineOf,
  machineSignals,
  machinesUnder,
  median,
  cohensD,
  mean,
  pearson,
  needsApi,
  onAction,
  onAll,
  onNavigate,
  onRetry,
  onSubmit,
  outgoing,
  pageHead,
  parseNumber,
  parseTime,
  placeLink,
  routeOf,
  save,
  scrollBehavior,
  select,
  setFieldError,
  signalByTag,
  skeleton,
  t,
  table,
  tabs,
  tHtml,
  upTo,
  zonedTime,
  workingSlots,
  gapFor,
  laneChart,
  TIME_CHART,
  timeChart,
  toFit,
  toPoints,
};

// A page's content, under its head.
export interface PageFile {
  render(ctx: Context): string;
  bind(root: HTMLElement, ctx: Context): void;
}

declare global {
  interface Window {
    // Set by each file: the build it is of, and what it makes, made only once that is the bundle's.
    tilesPages?: Partial<Record<string, { build: string; make(kit: typeof KIT): unknown }>>;
  }
}

// Asks for the file `id`: what it makes of the KIT, or null when it is of another build than the
// bundle's (Tiles updated while this tab was open, or one of the two kept by a cache): such a file isn't
// run, and is asked for once more past the caches first (#630). It throws when no file could be loaded,
// or it came broken. A page's file is asked for by pageOnDemand; another's (the import form for past
// maintenance jobs) by what uses it.
export function fileOnDemand<T>(id: keyof typeof PAGE_BUILDS): () => Promise<T | null> {
  let again = false; // asked for before, in vain: the browser may have kept that answer
  const ask = async () => {
    // The build in the address: a file cached from before an update isn't taken for this one. Asked for
    // again, the address is one never used before, also after a reload, so no cache has an answer to it.
    delete window.tilesPages?.[id]; // an earlier answer isn't taken for this one, should this one come broken
    await addScript(`js/page-${id}.js?v=${PAGE_BUILDS[id]}${again ? `&try=${Date.now()}` : ''}`);
    const file = window.tilesPages?.[id];
    if (!file) throw new Error(id); // it came broken: cut short, or a sign-in page in its place
    return file;
  };
  return async () => {
    try {
      let file = await ask();
      if (file.build !== PAGE_BUILDS[id] && !again) {
        again = true; // once: a server that really has another build isn't asked over and over
        file = await ask();
      }
      return file.build === PAGE_BUILDS[id] ? (file.make(KIT) as T) : null;
    } catch (e) {
      again = true;
      throw e;
    }
  };
}

// Said in place of what a file of another build would show: app.ts reloads the page.
export const outdated = (level: 2 | 3): string =>
  errorState({
    title: t('pages.outdated'),
    body: t('pages.outdatedBody'),
    level,
    actionsHtml: button(t('pages.reload'), { size: 'sm', icon: 'refresh-cw', attrs: { 'data-page-reload': true } }),
  });

// The page `id`, drawn as `shape()` until its file is here. A file that can't be loaded, or that
// comes broken, says so, with Try again; one of another build asks for a reload.
export function pageOnDemand(id: keyof typeof PAGE_BUILDS, shape: () => string): PageFile {
  const ask = fileOnDemand<PageFile>(id);
  let page: PageFile | null = null;
  let failed: 'missing' | 'outdated' | null = null;
  let waiting = false;
  onRetry(() => (failed = null));
  return {
    render(ctx) {
      if (page) return page.render(ctx);
      if (!failed) return `<div data-page-loading>${shape()}</div>`; // the tests wait for it to go
      if (failed === 'outdated') return outdated(2);
      return errorState({ title: t('pages.failed'), body: t('pages.failedBody'), level: 2, retry: 'page-retry' });
    },
    bind(root, ctx) {
      if (page) return page.bind(root, ctx);
      onAll(root, '[data-page-retry]', 'click', () => {
        failed = null;
        ctx.rerender();
      });
      if (failed || waiting) return;
      waiting = true;
      ask()
        .then((made) => {
          page = made;
          if (!made) failed = 'outdated';
        })
        .catch(() => (failed = 'missing'))
        .finally(() => {
          waiting = false;
          if (routeOf(location.hash) === id) ctx.rerender(); // only while it is the page shown
        });
    },
  };
}

// A part of the page `page` in the file `id`: asked for as the page is bound, beside the page itself; `made`
// is null until it is here. In its place, `failed` says that it couldn't be loaded, with Try again for the
// file alone: the page beside it works.
export function partOnDemand<T>(id: keyof typeof PAGE_BUILDS, page: string) {
  const ask = fileOnDemand<T>(id);
  let is: 'asked' | 'missing' | 'outdated' | null = null;
  onRetry(() => {
    if (is === 'missing') is = null;
  });
  const part = {
    made: null as T | null,
    failed: (what: string): string | null =>
      is === 'missing'
        ? errorState({
            title: t('ui.couldNotBeLoaded', { what }),
            body: t('pages.failedBody'),
            retry: `${id}-retry`,
            compact: true,
            level: 3,
          })
        : is === 'outdated'
          ? outdated(3)
          : null,
    bind(root: HTMLElement, ctx: Context): void {
      onAll(root, `[data-${id}-retry]`, 'click', () => {
        is = null;
        ctx.rerender(); // which asks again
      });
      if (part.made || is) return;
      is = 'asked';
      ask()
        .then(
          (made) => {
            part.made = made;
            if (!made) is = 'outdated';
          },
          () => (is = 'missing'),
        )
        .finally(() => {
          if (routeOf(location.hash) === page) ctx.rerender();
        });
    },
  };
  return part;
}
