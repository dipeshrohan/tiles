// A site's list of records whose page opens the one its address names (#/documents/3), found in the
// list (Documents, App Studio). A link may name one made since the list was read, so only a reading
// asked for after the link was followed can say it is gone; one that failed says neither (#612).

import type { ApiClient } from '../lib/api.ts';
import { onNavigate, onRetry, routeOf } from '../lib/dom.ts';
import { recordFromHash } from '../lib/split.ts';
import type { Context } from './types.ts';

export type Opened<T> =
  { n: number; state: 'found'; record: T } | { n: number; state: 'waiting' | 'gone' | 'failed'; record: null };

export interface RecordList<T> {
  items(ctx: Context): T[] | null; // as last read for this site; null: not yet, or not read
  failed(ctx: Context): boolean; // none could be read
  opened(ctx: Context): Opened<T> | null; // the record the address names; null: the list alone
  load(ctx: Context): void; // reads what is wanted, once (as the page binds)
  drop(): void; // changed here: only what is read from now on counts
  retry(): void; // reads again, what is known still shown
}

export function recordList<T extends { number: number }>(
  page: string,
  fetch: (api: ApiClient, site: string) => Promise<T[]>,
): RecordList<T> {
  // `read`: which reading answered last, counted as they start (0: none yet).
  let list: { site: string; items: T[] | null; failed: boolean; read: number } | null = null;
  let reads = 0; // readings started so far
  let dropped = 0; // how many had started when the list was dropped: their answers no longer count
  let followed = 0; // and when the link was followed: they say nothing of its record

  const here = (ctx: Context) => (list && list.site === ctx.ontology.site?.id ? list : null);
  const drop = () => {
    list = null;
    dropped = reads;
  };
  const retry = () => {
    if (!list?.items) drop();
    followed = reads;
  };
  onNavigate((hash) => {
    if (routeOf(hash) !== page)
      drop(); // others change them while you are elsewhere: each visit reads afresh
    else followed = reads;
  });
  onRetry(() => {
    if (list?.failed) retry();
  });

  function opened(ctx: Context): Opened<T> | null {
    const n = recordFromHash(page, location.hash);
    if (n === null) return null;
    const known = here(ctx);
    const record = known?.items?.find((r) => r.number === n);
    if (record) return { n, state: 'found', record };
    const state = !known || known.read <= followed ? 'waiting' : known.failed ? 'failed' : 'gone';
    return { n, state, record: null };
  }

  async function read(ctx: Context, api: ApiClient, site: string): Promise<void> {
    const mine = ++reads;
    if (list?.site !== site) list = { site, items: null, failed: false, read: 0 };
    const items = await fetch(api, site).catch(() => null); // the client showed why
    // Answers can come in another order than asked: an earlier one never replaces a later one.
    if (mine <= dropped || list?.site !== site || mine < list.read) return;
    list = { site, items: items ?? list.items, failed: !items, read: mine };
    ctx.rerender();
  }

  return {
    items: (ctx) => here(ctx)?.items ?? null,
    failed: (ctx) => Boolean(here(ctx)?.failed && !here(ctx)?.items),
    opened,
    load(ctx) {
      const site = ctx.ontology.site?.id;
      if (!ctx.api || !site) return;
      if (!here(ctx) || (opened(ctx)?.state === 'waiting' && reads === followed)) void read(ctx, ctx.api, site);
    },
    drop,
    retry,
  };
}
