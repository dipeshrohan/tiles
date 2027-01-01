// The sample site's work orders (#654), by the API's rules: the draft Tiles itself makes for a component
// nearing its wear limit (work_order_job.py), and what people do to them (api_work_orders.py).
// test/fixtures/sample-orders.json holds both, tried here (test/sample-orders.test.js) and on the API
// (api/tests/test_sample_site.py).
import type { ComponentLife, WorkOrder, WorkOrderIn } from './api.ts';
import { t } from './i18n.ts';
import { Refused, type Person } from './sample-warnings.ts';
import { general, python } from './sample-wear.ts';

// As kept: what its warning and signal say of themselves is read with it, as the API joins them.
export type Order = Omit<WorkOrder, 'mine' | 'signal_tag' | 'warning_tag' | 'warning_started_at'> & {
  drafted_by_id: string | null; // null: Tiles
};
// The site it is on.
export interface OrdersOf {
  asset: (signal: string) => string | null; // the asset of the machine whose signal it is
  signal: (id: string) => { tag: string } | undefined;
  warning: (
    id: string,
  ) => { signal_id: string; signal_tag: string; asset: string | null; started_at: string } | undefined;
}

// How many days before a component's predicted wear limit Tiles drafts one here.
export const LEAD_DAYS = 60;
const DRAFTER = 'Tiles';
const HOUR = 3_600_000;
// tiles-draft-work-orders runs every quarter of an hour (deploy/helm/tiles/values.yaml): its latest run by `now`.
const RUN = HOUR / 4;
export const lastRun = (now: number): number => Math.floor(now / RUN) * RUN;
// None is ever removed, but a broken one is dropped: a number is never given twice.
const nextNumber = (orders: readonly Order[]): number => Math.max(0, ...orders.map((o) => o.number)) + 1;
const OPEN: readonly string[] = ['draft', 'approved', 'exported'];
const MAX_LIST = 500;
const isOpen = (o: Order): boolean => OPEN.includes(o.status);

const lasting = (hours: number): string => (hours >= 48 ? `${python(hours / 24, 1)} days` : `${python(hours, 0)} h`); // i18n-ok: the API's

// The API's own words (work_order_job._description), which it writes in English.
function described(c: ComponentLife): string {
  const unit = c.unit ? ` ${c.unit}` : '';
  const level = c.level === null ? 'unknown' : `${general(c.level)}${unit}`; // i18n-ok: the API's
  let when = 'It is at its wear limit now.'; // i18n-ok: the API's
  if (c.hours_to_limit) {
    const latest = c.hours_latest === null ? 'or never' : lasting(c.hours_latest); // i18n-ok: the API's
    const between = c.hours_earliest === null ? '' : ` (${lasting(c.hours_earliest)} to ${latest})`; // i18n-ok: the API's
    when = `It reaches its wear limit in about ${lasting(c.hours_to_limit)}${between}.`; // i18n-ok: the API's
  }
  const w = c.window;
  const stop = w
    ? ` Next planned stop: ${stamp(Date.parse(w.starts_at))}${w.reason ? ` (${w.reason})` : ''}.` // i18n-ok: the API's
    : ' No planned stop comes before it.'; // i18n-ok: the API's
  const head = `Drafted by Tiles from remaining life: ${c.tag} is at ${level}, its wear limit ${general(c.limit)}${unit}. `; // i18n-ok: the API's
  return (head + when + stop).slice(0, 4000);
}
const stamp = (at: number): string => `${new Date(at).toISOString().slice(0, 16).replace('T', ' ')} UTC`;
// The planned stop named in Tiles' own words, moved with the plant's times.
export const restamped = (text: string, on: (at: string) => string): string =>
  text.replace(
    /(\d{4}-\d\d-\d\d) (\d\d:\d\d) UTC/,
    (_, day: string, time: string) => `${on(`${day}T${time}Z`).slice(0, 16).replace('T', ' ')} UTC`,
  );

const blank = {
  ...{ approved_by: null, approved_at: null, exported_at: null, export_ref: null },
  ...{ outcome: null, outcome_note: '', closed_at: null },
};

// What Tiles has drafted by its run at `now`: one for each component due within `days` that had no open one then.
export function draftsOf(
  orders: readonly Order[],
  components: readonly ComponentLife[],
  { days = LEAD_DAYS, now, asset }: { days?: number; now: number; asset: OrdersOf['asset'] },
): Order[] {
  const made: Order[] = [];
  for (const c of components) {
    if (c.hours_to_limit === null) continue;
    const limit = Date.parse(c.end) + c.hours_to_limit * HOUR;
    if (limit - now > days * 24 * HOUR) continue;
    const its = (o: Order): boolean => o.source === 'remaining_life' && o.signal_id === c.signal_id && isOpen(o);
    if ([...orders, ...made].some(its)) continue;
    // One closed since that run was open then: the next run drafts another.
    const closed = Math.max(
      0,
      ...orders.filter((o) => o.signal_id === c.signal_id && o.closed_at).map((o) => Date.parse(o.closed_at ?? '')),
    );
    if (closed >= now) continue;
    made.push({
      ...blank,
      number: nextNumber(orders) + made.length,
      source: 'remaining_life',
      warning_id: null,
      signal_id: c.signal_id,
      asset: asset(c.signal_id),
      title: `Replace ${c.component} on ${c.machine_label} before its wear limit`.slice(0, 200), // i18n-ok: the API's
      description: described(c),
      priority: limit - now <= 48 * HOUR ? 'high' : 'medium',
      due_at: c.window?.starts_at ?? new Date(limit).toISOString(),
      status: 'draft',
      drafted_by_id: null,
      drafted_by: DRAFTER,
      drafted_at: new Date(closed ? Math.min(now, lastRun(closed) + RUN) : now).toISOString(),
    });
  }
  return made;
}

// As the API gives one to `me`.
export function shownOrder(o: Order, site: OrdersOf, me: string): WorkOrder {
  const { drafted_by_id, ...order } = o;
  const warning = o.warning_id === null ? undefined : site.warning(o.warning_id);
  return {
    ...order,
    signal_tag: (o.signal_id !== null && site.signal(o.signal_id)?.tag) || null,
    warning_tag: warning?.signal_tag ?? null,
    warning_started_at: warning?.started_at ?? null,
    mine: drafted_by_id === me,
  };
}

// What this browser kept of them that can be read: an order damaged there is left out, rather than stopping
// every page of the sample.
const isTime = (v: unknown): boolean => typeof v === 'string' && Number.isFinite(Date.parse(v));
const orNull = (v: unknown, ok: (v: unknown) => boolean): boolean => v === null || ok(v);
const isText = (v: unknown): boolean => typeof v === 'string';
export function readable(kept: unknown): Order[] | null {
  if (!Array.isArray(kept)) return null;
  return (kept as unknown[]).filter((v): v is Order => {
    const o = (v ?? {}) as Record<keyof Order, unknown>;
    return (
      Number.isSafeInteger(o.number) &&
      ['warning', 'remaining_life', 'manual'].includes(o.source as string) &&
      [...OPEN, 'done', 'cancelled'].includes(o.status as string) &&
      ['low', 'medium', 'high'].includes(o.priority as string) &&
      [o.title, o.description, o.drafted_by, o.outcome_note].every(isText) &&
      [o.warning_id, o.signal_id, o.asset, o.drafted_by_id, o.approved_by, o.export_ref, o.outcome].every((x) =>
        orNull(x, isText),
      ) &&
      isTime(o.drafted_at) &&
      [o.due_at, o.approved_at, o.exported_at, o.closed_at].every((x) => orNull(x, isTime))
    );
  });
}

// GET …/work-orders: the newest first.
export const listOrders = (orders: readonly Order[], show: string): Order[] =>
  orders
    .filter((o) => (show === 'open' ? isOpen(o) : show === 'all' || o.status === show))
    .sort((a, b) => b.number - a.number)
    .slice(0, MAX_LIST);

// POST …/work-orders: `orders` with the one drafted, last.
export function drafted(orders: readonly Order[], b: WorkOrderIn, site: OrdersOf, me: Person, at: string): Order[] {
  if (!b.title) throw new Refused(422, null, t('api.field.string_too_short', { min_length: 1 }), { field: 'title' });
  const [warning_id, signal_id] = [b.warning_id ?? null, b.signal_id ?? null];
  if (b.source === 'warning' && !warning_id) throw new Refused(422, 'work_order.needs_warning');
  if (b.source === 'remaining_life' && !signal_id) throw new Refused(422, 'work_order.needs_signal');
  let asset = b.asset ?? null;
  if (warning_id) {
    const warning = site.warning(warning_id);
    if (!warning) throw new Refused(404, 'warning.not_found');
    asset = warning.asset ?? site.asset(warning.signal_id);
    const taken = orders.find((o) => o.warning_id === warning_id && isOpen(o));
    if (taken) throw new Refused(409, 'work_order.exists', '', { number: taken.number });
  } else if (signal_id) {
    if (!site.signal(signal_id)) throw new Refused(404, 'signal.not_found');
    asset = site.asset(signal_id);
  }
  if (b.source === 'remaining_life') {
    const taken = orders.find((o) => o.source === b.source && o.signal_id === signal_id && isOpen(o));
    if (taken) throw new Refused(409, 'work_order.exists_component', '', { number: taken.number });
  }
  const made: Order = {
    ...blank,
    ...{ number: nextNumber(orders), source: b.source, warning_id, signal_id, asset, title: b.title },
    ...{ description: b.description ?? '', priority: b.priority ?? 'medium', due_at: b.due_at ?? null },
    ...{ status: 'draft', drafted_by_id: me.user_id, drafted_by: me.name, drafted_at: at },
  };
  return [...orders, made];
}

// POST …/work-orders/{n}/approve, cancel or outcome: `orders` with it changed.
export function stepped(
  orders: readonly Order[],
  number: number,
  action: string,
  body: { note?: string; outcome?: WorkOrder['outcome'] },
  me: Person,
  at: string,
): Order[] {
  const o = orders.find((x) => x.number === number);
  if (!o) throw new Refused(404, 'work_order.not_found', '', { number });
  const expect = (...allowed: string[]): void => {
    if (!allowed.includes(o.status))
      throw new Refused(409, 'work_order.wrong_status', '', { number, status: o.status });
  };
  const outcome_note = body.note ?? '';
  let now: Partial<Order>;
  if (action === 'approve') {
    expect('draft');
    if (o.drafted_by_id === me.user_id) throw new Refused(403, 'work_order.own_draft');
    now = { status: 'approved', approved_by: me.name, approved_at: at };
  } else if (action === 'cancel') {
    expect(...OPEN);
    now = { status: 'cancelled', outcome_note, closed_at: at };
  } else {
    expect('approved', 'exported');
    now = { status: 'done', outcome: body.outcome ?? 'done', outcome_note, closed_at: at };
  }
  return orders.map((x) => (x === o ? { ...o, ...now } : x));
}

const COLUMNS =
  'number,asset,title,description,priority,due,source,warning_signal,warning_started,component_signal,drafted_by,approved_by';
// A cell as Python's csv writes it: a time in full, and text that a spreadsheet would run as a formula
// after a quote.
function cell(value: string | number | null): string {
  const text = String(value ?? '');
  const safe = /^[=+\-@\t\r]/.test(text) ? `'${text}` : text;
  return /[",\r\n]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
}
function isoformat(at: string | null): string | null {
  if (at === null) return null;
  const [day = '', ms = ''] = new Date(at).toISOString().split(/[.Z]/);
  return `${day}${ms === '000' ? '' : `.${ms}000`}+00:00`;
}

// POST …/work-orders/export: every approved one as a CSV file, then exported; or an earlier file `again`.
export function exported(
  orders: readonly Order[],
  again: string | undefined,
  site: OrdersOf,
  at: string,
): { orders: readonly Order[]; file: { name: string; numbers: number[]; csv: string } } {
  const out = orders.filter((o) =>
    again ? o.export_ref === again && o.status !== 'cancelled' : o.status === 'approved',
  );
  const first = out[0];
  if (!first)
    throw again
      ? new Refused(404, 'work_order.no_export', '', { file: again })
      : new Refused(409, 'work_order.none_approved');
  const [day = '', time = '', ms = ''] = at.replace(/[-:Z]/g, '').split(/[T.]/);
  const name = again ?? `tiles-work-orders-${day}-${time}-${ms}-${first.number}.csv`; // i18n-ok: the file's name
  const rows = out.map((o) => {
    const w = shownOrder(o, site, '');
    return [
      ...[o.number, o.asset, o.title, o.description, o.priority, isoformat(o.due_at), o.source],
      ...[w.warning_tag, isoformat(w.warning_started_at), w.signal_tag, o.drafted_by, o.approved_by],
    ].map(cell);
  });
  return {
    orders: again
      ? orders
      : orders.map((o) => (out.includes(o) ? { ...o, status: 'exported', exported_at: at, export_ref: name } : o)),
    file: {
      name,
      numbers: out.map((o) => o.number),
      csv: [COLUMNS, ...rows.map((r) => r.join(','))].map((line) => `${line}\r\n`).join(''),
    },
  };
}
