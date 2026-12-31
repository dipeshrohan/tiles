// The audit log's entries in words (T1.18): what an entry did, and each field it changed with its
// value before and after, for the Audit log card in Settings and its CSV. An entry keeps a secret
// (a token, a webhook's address) at most as set or replaced; what people typed into properties and
// names is shown without what looks like a secret (secrets.ts).
import type { AuditEntry } from './api.ts';
import type { Op, PropValue } from './types.ts';
import { dateTime, upTo } from './format.ts';
import { t, tKnown, type MessageKey } from './i18n.ts';
import { LANGUAGES } from './language.ts';
import { isMasked, maskSecrets, secretName } from './secrets.ts';

export interface FieldChange {
  field: string;
  before?: string; // as text; missing: the entry has no value on that side
  after?: string;
}

export interface AuditDetail {
  changes: FieldChange[];
  same: FieldChange[]; // recorded on both sides, not changed: which signal, which detector
}

type Fields = Readonly<Record<string, unknown>>;
const isFields = (v: unknown): v is Fields => typeof v === 'object' && v !== null && !Array.isArray(v);
const isEmpty = (v: unknown): boolean =>
  v === null || v === undefined || v === '' || (Array.isArray(v) ? !v.length : isFields(v) && !Object.keys(v).length);

const REPLACED = /_replaced$/; // a flag Tiles sets, only at an entry's top: deeper, a name is somebody's tag or parameter
const TIME = /^\d{4}-\d\d-\d\dT\d\d:\d\d.*(Z|[+-]\d\d:?\d\d)$/;

// A field whose word depends on the action: a work order export's `numbers` are the orders'.
const OWN: Readonly<Record<string, MessageKey>> = { 'work_order.numbers': 'settings.audit.field.work_order.numbers' };

const named = (key: string, action = ''): string => {
  const own = OWN[`${action.split('.')[0]}.${key}`];
  return own ? t(own) : (tKnown(`settings.audit.field.${key}`) ?? key);
};

// An event's code in words.
export const EVENT_KINDS: Readonly<Record<'downtime' | 'scrap' | 'other', MessageKey>> = {
  downtime: 'signals.edit.downtime',
  scrap: 'signals.edit.scrap',
  other: 'signals.edit.other',
};
// A code in the words its page uses for it: by the action's first part and the field, else the field.
const CODES: Record<string, Readonly<Record<string, MessageKey>>> = {
  direction: {
    above: 'plant.templates.direction.above',
    below: 'plant.templates.direction.below',
    both: 'plant.templates.direction.both',
    up: 'signals.edit.wearUp',
    down: 'signals.edit.wearDown',
    either: 'plant.templates.direction.both',
  },
  wear_direction: { up: 'signals.edit.wearUp', down: 'signals.edit.wearDown' },
  event_kind: EVENT_KINDS,
  dir: { asc: 'settings.audit.word.asc', desc: 'settings.audit.word.desc' },
  mood: { happy: 'feedback.mood.happy', neutral: 'feedback.mood.neutral', unhappy: 'feedback.mood.unhappy' },
  rating: { up: 'chat.helpful', down: 'chat.notHelpful' },
  density: { comfortable: 'preferences.density.comfortable', compact: 'preferences.density.compact' },
  theme: { system: 'preferences.theme.system', light: 'preferences.theme.light', dark: 'preferences.theme.dark' },
  motion: { system: 'preferences.motion.system', reduce: 'preferences.motion.reduce' },
  time_zone: { site: 'preferences.zone.siteNone', device: 'settings.audit.word.device' },
  numbers: { auto: 'preferences.numbers.auto' },
  language: { auto: 'settings.audit.word.auto' },
  role: {
    viewer: 'settings.audit.word.viewer',
    engineer: 'welcome.role.engineer',
    admin: 'welcome.role.admin',
  },
  'ontology.status': {
    open: 'reviews.status.open',
    approved: 'reviews.status.approved',
    rejected: 'reviews.status.rejected',
    withdrawn: 'reviews.status.withdrawn',
  },
  'ontology.source': { person: 'settings.audit.word.person', copilot: 'settings.usage.copilot' },
  'ontology.mode': { merge: 'ontology.import.merge', replace: 'ontology.import.replace' },
  'insight.status': {
    proposed: 'insights.status.proposed',
    accepted: 'insights.status.accepted',
    rejected: 'insights.status.rejected',
  },
  'insight.kind': { correlation: 'insights.kind.correlation', series: 'insights.kind.signals' },
  'recommendation.status': {
    proposed: 'plant.recs.status.proposed',
    approved: 'plant.recs.status.approved',
    applied: 'plant.recs.status.applied',
    rejected: 'plant.recs.status.rejected',
  },
  'warning.outcome': {
    true_alarm: 'warnings.outcomes.trueAlarm',
    false_alarm: 'warnings.outcomes.falseAlarm',
    unknown: 'warnings.outcomes.unknown',
  },
  'work_order.status': {
    draft: 'workOrders.status.draft',
    approved: 'workOrders.status.approved',
    exported: 'workOrders.status.exported',
    done: 'workOrders.status.done',
    cancelled: 'workOrders.status.cancelled',
  },
  'work_order.priority': {
    low: 'workOrders.priority.low',
    medium: 'workOrders.priority.medium',
    high: 'workOrders.priority.high',
  },
  'work_order.source': {
    warning: 'warnings.col.warning',
    remaining_life: 'plant.life.title',
    manual: 'workOrders.from.manual',
  },
  'work_order.outcome': { done: 'home.done', not_needed: 'workOrders.by.notNeeded' },
  'sweep.status': {
    queued: 'settings.audit.word.queued',
    running: 'settings.audit.word.running',
    cancelled: 'settings.audit.word.cancelled',
  },
};
CODES['insight.decision'] = CODES['insight.status'] ?? {}; // as reviews recorded it at first

const PAGES: Record<string, MessageKey> = { help: 'common.help', import: 'imports.title' }; // the others by their id

function coded(action: string, field: string, v: string): string | null {
  const word = (CODES[`${action.split('.')[0]}.${field}`] ?? CODES[field])?.[v];
  if (word) return t(word);
  if (field === 'language') return LANGUAGES.find((l) => l.code === v)?.name ?? null;
  // A page by its title (work-orders is workOrders.title).
  if ((field === 'page' || field === 'start') && PAGES[v]) return t(PAGES[v]);
  if (field === 'page' || field === 'start')
    return tKnown(`${v.replace(/-(\w)/g, (_, c: string) => c.toUpperCase())}.title`);
  return null;
}

// A record in a list, as JSON, its secrets hidden as anywhere else.
const json = (v: unknown): string =>
  JSON.stringify(v, (k, x: unknown) => (secretName(k) ? hidden(x) : typeof x === 'string' ? maskSecrets(x) : x));

const plain = (): null => null;
function say(v: unknown, code: (v: string) => string | null = plain): string {
  if (isEmpty(v)) return t('settings.audit.none');
  if (typeof v === 'boolean') return t(v ? 'settings.audit.yes' : 'settings.audit.no');
  if (typeof v === 'number') return upTo(v, 20); // as recorded, not rounded
  if (Array.isArray(v)) return v.map((x) => (isFields(x) ? json(x) : say(x, code))).join(', ');
  const text = String(v);
  return code(text) ?? (TIME.test(text) ? dateTime(text, { seconds: true }) : maskSecrets(text));
}

const hidden = (v: unknown): string => t(isEmpty(v) || v === false ? 'settings.audit.notSet' : 'settings.audit.hidden');

// Both sides of a value that changed. When what is shown is the same, only what is hidden differs.
function sides(a: unknown, b: unknown, secret: boolean, shown: (v: unknown) => string): [string, string] {
  const [before, after] = [shown(a), shown(b)];
  const hid = before === after && (secret ? !isEmpty(a) && a !== false : isMasked(after));
  return [before, hid && JSON.stringify(a) !== JSON.stringify(b) ? t('settings.audit.replaced') : after];
}

// ---- fields ----

interface Leaf {
  key: string;
  field: string;
  value: unknown;
  flag: boolean; // a secret was replaced, from REPLACED
  secret: boolean;
}

const OPS = new Set(['ops', 'inverses', 'names']);
const TYPED = new Set(['params', 'inputs', 'outputs', 'state', 'proposal', 'units']); // what is in them has its own names

// An entry's side as single values: {config: {k: 6}} is "config › k". Ops are described on their own.
function leaves(
  action: string,
  side: Fields,
  into = new Map<string, Leaf>(),
  path = '',
  label = '',
  secret = false,
  typed = false,
) {
  for (const [key, value] of Object.entries(side)) {
    if (!path && OPS.has(key)) continue;
    const own = path ? key : key.replace(REPLACED, '');
    const leaf = {
      key,
      field: label + (typed ? own : named(own, action)),
      value,
      flag: own !== key,
      secret: secret || secretName(own),
    };
    if (isFields(value) && !isEmpty(value))
      leaves(action, value, into, `${path}${key}\n`, `${leaf.field} › `, leaf.secret, TYPED.has(key));
    else into.set(path + key, leaf);
  }
  return into;
}

// A commit made by approving a request is kept whole under `commit`: its fields are the entry's.
const sideOf = (v: unknown): Fields | null =>
  !isFields(v) ? null : isFields(v.commit) ? { ...v, commit: undefined, ...v.commit } : v;

// ---- the ontology's ops ----

// A property named only "key" is somebody's key; Tiles' own fields of that name are a column's.
const secretProp = (name: string): boolean => secretName(name) || /^keys?$/i.test(name.trim());

const propsOf = (props: Readonly<Record<string, PropValue>> | undefined): string =>
  Object.entries(props ?? {})
    .map(([k, v]) => `${k}: ${secretProp(k) ? hidden(v) : say(v)}`)
    .join(', ');

// Each op with the value it replaced, from the inverses a commit keeps (last op first); a staged op
// has none, so its value before isn't given. `names` are the labels of what the ops name by id only
// (not in entries from before they were recorded: the id stands then).
function opChanges(ops: readonly Op[], inverses: readonly Op[], names: Fields): FieldChange[] {
  const labels = new Map(Object.entries(names).map(([id, label]) => [id, String(label)]));
  for (const op of [...ops, ...inverses]) if (op.kind === 'addNode') labels.set(op.node.id, op.node.label);
  const label = (id: string): string => maskSecrets(labels.get(id) ?? id);
  const added = t('settings.audit.op.added');
  const removed = t('settings.audit.op.removed');
  const node = (n: Extract<Op, { kind: 'addNode' }>['node']): string => maskSecrets(`${n.type} ${n.label}`);
  type Edge = Extract<Op, { kind: 'addEdge' }>['edge'];
  const edge = (e: Edge): string => `${label(e.from)} —${e.rel}→ ${label(e.to)}`;
  for (const op of [...ops, ...inverses])
    if (op.kind === 'addEdge' && !labels.has(op.edge.id)) labels.set(op.edge.id, edge(op.edge));
  return ops.map((op, i): FieldChange => {
    const undo = inverses.length === ops.length ? inverses[ops.length - 1 - i] : undefined;
    switch (op.kind) {
      case 'addNode':
        return { field: node(op.node), after: [added, propsOf(op.node.props)].filter(Boolean).join('; ') };
      case 'removeNode': {
        const was = undo?.kind === 'addNode' ? undo.node : null;
        return {
          field: was ? node(was) : label(op.id),
          before: was ? propsOf(was.props) || undefined : undefined,
          after: removed,
        };
      }
      case 'addEdge':
        return { field: edge(op.edge), after: added };
      case 'removeEdge':
        return { field: label(op.id), after: removed };
      case 'setProp': {
        const secret = secretProp(op.key);
        const shown = (v: unknown): string => (secret ? hidden(v) : say(v));
        const field = `${label(op.id)} › ${op.key}`;
        if (undo?.kind !== 'setProp') return { field, before: undefined, after: shown(op.value) };
        const [before, after] = sides(undo.value, op.value, secret, shown);
        return { field, before, after };
      }
    }
  });
}

const opsIn = (side: Fields | null, key: 'ops' | 'inverses'): Op[] => {
  const ops = side?.[key];
  return Array.isArray(ops) ? (ops as Op[]) : [];
};

// ---- an entry ----

type Recorded = Pick<AuditEntry, 'action' | 'before' | 'after'>;

export function auditDetail(e: Recorded): AuditDetail {
  const [before, after] = [sideOf(e.before), sideOf(e.after)];
  const was = leaves(e.action, before ?? {});
  const is = leaves(e.action, after ?? {});
  const changes: FieldChange[] = [];
  const same: FieldChange[] = [];
  for (const key of new Set([...was.keys(), ...is.keys()])) {
    const a = was.get(key);
    const b = is.get(key);
    const { field, secret, flag, key: name } = (b ?? a) as Leaf;
    const shown = (v: unknown): string => (secret ? hidden(v) : say(v, (code) => coded(e.action, name, code)));
    if (flag) {
      if (b?.value) changes.push({ field, before: hidden(true), after: t('settings.audit.replaced') });
    } else if (a && b) {
      if (JSON.stringify(a.value) === JSON.stringify(b.value)) {
        if (!isEmpty(b.value)) same.push({ field, after: shown(b.value) });
      } else {
        const [was, now] = sides(a.value, b.value, secret, shown);
        changes.push({ field, before: was, after: now });
      }
    } else if (a && !isEmpty(a.value)) changes.push({ field, before: shown(a.value) });
    else if (b && !isEmpty(b.value)) changes.push({ field, after: shown(b.value) });
  }
  // Ops on the side before are staged changes thrown away: none of them took effect.
  const dropped = !opsIn(after, 'ops').length;
  const side = dropped ? before : after;
  const ops = opChanges(opsIn(side, 'ops'), opsIn(side, 'inverses'), isFields(side?.names) ? side.names : {});
  if (dropped) for (const c of ops) c.after = t('settings.audit.discarded', { value: c.after ?? '' });
  return { changes: [...changes, ...ops], same };
}

// The changes as text, for the CSV: "unit: °C → K; asset: DC-01".
export const auditText = (e: Recorded): string =>
  auditDetail(e)
    .changes.map((c) => `${c.field}: ${[c.before, c.after].filter((v) => v !== undefined).join(' → ')}`)
    .join('; ');

// One line per entry: what it did, in words.
export function describeAudit(e: AuditEntry): string {
  const before = (isFields(e.before) ? e.before : {}) as Fields;
  const after = (isFields(e.after) ? e.after : {}) as Fields;
  const count = (v: unknown): number => (Array.isArray(v) ? v.length : 0);
  const num = (key: string): number => Number(after[key] ?? 0);
  const text = (v: unknown): string => (isEmpty(v) ? '' : maskSecrets(String(v)));
  const role = (v: unknown): string => coded(e.action, 'role', text(v)) ?? (text(v) || '?');
  switch (e.action) {
    case 'signal.update':
      return t('settings.audit.signal', {
        fields: Object.keys(after)
          .filter((k) => k !== 'tag')
          .map((k) => named(k))
          .join(', '),
        tag: text(after.tag),
      });
    case 'signal.quality_check':
      return t('settings.audit.quality', {
        count: num('checked'),
        good: num('good'),
        warn: num('warn'),
        bad: num('bad'),
      });
  }
  const name = after.name ?? before.name ?? after.title ?? before.title ?? after.file ?? after.tag ?? after.model;
  return (
    tKnown(`settings.audit.action.${e.action.replaceAll('.', '_')}`, {
      id: e.entity_id,
      name: text(name) || e.entity_id,
      named: name ? 'yes' : 'no', // entries from before their record's name was kept have only its id
      count: count(after.ops) || count(before.ops),
      message: text(after.message),
      reverted: text(before.reverted),
      from: role(before.role),
      to: role(after.role),
      units: isFields(after.units) ? Object.keys(after.units).length : 0,
      stored: num('stored'),
      received: num('received'),
      new: num('new'),
      changed: num('changed'),
      unchanged: num('unchanged'),
    }) ?? `${e.action} ${e.entity_type} ${e.entity_id}`
  );
}
