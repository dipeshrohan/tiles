// The audit log's entries in words (T1.18): what an entry did, and each field it changed with its
// value before and after, for the Audit log card in Settings and its CSV. An entry keeps a secret
// (a token, a webhook's address) at most as set or replaced; a field named like one is never shown
// with its value here either, whatever was stored.
import type { AuditEntry } from './api.ts';
import type { Op, PropValue } from './types.ts';
import { dateTime, upTo } from './format.ts';
import { t, tKnown } from './i18n.ts';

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

// Anywhere in the name (token_hash, tokens), however it is written: props are named by people, in
// German too. Better a harmless field hidden than a secret shown.
const SECRET =
  /token|secret|passw(or)?[dt]|passphrase|pwd|kennwort|credential|webhook|authorization|bearer|cookie|(api|private|access|data|signing|encryption|licen[cs]e|ssh)[\s._-]*key/i;
const REPLACED = /_replaced$/;
const TIME = /^\d{4}-\d\d-\d\dT\d\d:\d\d.*(Z|[+-]\d\d:?\d\d)$/;

const named = (key: string): string => tKnown(`settings.audit.field.${key}`) ?? key;

// A record in a list, as JSON, its secrets hidden as anywhere else.
const json = (v: unknown): string => JSON.stringify(v, (k, x: unknown) => (SECRET.test(k) ? hidden(x) : x));

function say(v: unknown): string {
  if (isEmpty(v)) return t('settings.audit.none');
  if (typeof v === 'boolean') return t(v ? 'settings.audit.yes' : 'settings.audit.no');
  if (typeof v === 'number') return upTo(v, 20); // as recorded, not rounded
  if (Array.isArray(v)) return v.map((x) => (isFields(x) ? json(x) : say(x))).join(', ');
  return TIME.test(String(v)) ? dateTime(String(v), { seconds: true }) : String(v);
}

const hidden = (v: unknown): string => t(isEmpty(v) || v === false ? 'settings.audit.notSet' : 'settings.audit.hidden');

// ---- fields ----

interface Leaf {
  field: string;
  value: unknown;
  secret: boolean;
}

// An entry's side as single values: {config: {k: 6}} is "config › k". Ops are described on their own.
function leaves(side: Fields, into = new Map<string, Leaf>(), path = '', label = '', secret = false) {
  for (const [key, value] of Object.entries(side)) {
    if (!path && (key === 'ops' || key === 'inverses')) continue;
    const leaf = {
      field: label + named(key.replace(REPLACED, '')),
      value,
      secret: secret || SECRET.test(key.replace(REPLACED, '')),
    };
    if (isFields(value) && !isEmpty(value)) leaves(value, into, `${path}${key}\n`, `${leaf.field} › `, leaf.secret);
    else into.set(path + key, leaf);
  }
  return into;
}

// A commit made by approving a request is kept whole under `commit`: its fields are the entry's.
const sideOf = (v: unknown): Fields | null =>
  !isFields(v) ? null : isFields(v.commit) ? { ...v, commit: undefined, ...v.commit } : v;

// ---- the ontology's ops ----

const propsOf = (props: Readonly<Record<string, PropValue>> | undefined): string =>
  Object.entries(props ?? {})
    .map(([k, v]) => `${k}: ${SECRET.test(k) ? hidden(v) : say(v)}`)
    .join(', ');

// Each op with the value it replaced, from the inverses a commit keeps (last op first); a staged op
// has none, so its value before isn't given.
function opChanges(ops: readonly Op[], inverses: readonly Op[]): FieldChange[] {
  const labels = new Map(
    [...ops, ...inverses].flatMap((op) => (op.kind === 'addNode' ? [[op.node.id, op.node.label] as const] : [])),
  );
  const label = (id: string): string => labels.get(id) ?? id;
  const added = t('settings.audit.op.added');
  const removed = t('settings.audit.op.removed');
  const node = (n: Extract<Op, { kind: 'addNode' }>['node']): string => `${n.type} ${n.label}`;
  const edge = (e: Extract<Op, { kind: 'addEdge' }>['edge']): string => `${label(e.from)} —${e.rel}→ ${label(e.to)}`;
  return ops.map((op, i): FieldChange => {
    const undo = inverses.length === ops.length ? inverses[ops.length - 1 - i] : undefined;
    switch (op.kind) {
      case 'addNode':
        return { field: node(op.node), after: [added, propsOf(op.node.props)].filter(Boolean).join('; ') };
      case 'removeNode': {
        const was = undo?.kind === 'addNode' ? undo.node : null;
        return {
          field: was ? node(was) : op.id,
          before: was ? propsOf(was.props) || undefined : undefined,
          after: removed,
        };
      }
      case 'addEdge':
        return { field: edge(op.edge), after: added };
      case 'removeEdge':
        return { field: undo?.kind === 'addEdge' ? edge(undo.edge) : op.id, after: removed };
      case 'setProp': {
        const shown = SECRET.test(op.key) ? hidden : say;
        return {
          field: `${label(op.id)} › ${op.key}`,
          before: undo?.kind === 'setProp' ? shown(undo.value) : undefined,
          after: shown(op.value),
        };
      }
    }
  });
}

const opsIn = (side: Fields | null, key: 'ops' | 'inverses'): Op[] => {
  const ops = side?.[key];
  return Array.isArray(ops) ? (ops as Op[]) : [];
};

// ---- an entry ----

export function auditDetail(e: Pick<AuditEntry, 'before' | 'after'>): AuditDetail {
  const [before, after] = [sideOf(e.before), sideOf(e.after)];
  const was = leaves(before ?? {});
  const is = leaves(after ?? {});
  const changes: FieldChange[] = [];
  const same: FieldChange[] = [];
  for (const key of new Set([...was.keys(), ...is.keys()])) {
    const a = was.get(key);
    const b = is.get(key);
    const { field, secret } = (b ?? a) as Leaf;
    const shown = secret ? hidden : say;
    if (REPLACED.test(key)) {
      if (b?.value) changes.push({ field, before: hidden(true), after: t('settings.audit.replaced') });
    } else if (a && b) {
      if (JSON.stringify(a.value) === JSON.stringify(b.value)) {
        if (!isEmpty(b.value)) same.push({ field, after: shown(b.value) });
      } else {
        const both = secret && hidden(a.value) === hidden(b.value);
        changes.push({ field, before: shown(a.value), after: both ? t('settings.audit.replaced') : shown(b.value) });
      }
    } else if (a && !isEmpty(a.value)) changes.push({ field, before: shown(a.value) });
    else if (b && !isEmpty(b.value)) changes.push({ field, after: shown(b.value) });
  }
  const side = opsIn(after, 'ops').length ? after : before;
  return { changes: [...changes, ...opChanges(opsIn(side, 'ops'), opsIn(side, 'inverses'))], same };
}

// The changes as text, for the CSV: "unit: °C → K; asset: DC-01".
export const auditText = (e: Pick<AuditEntry, 'before' | 'after'>): string =>
  auditDetail(e)
    .changes.map((c) => `${c.field}: ${[c.before, c.after].filter((v) => v !== undefined).join(' → ')}`)
    .join('; ');

// One line per entry: what it did, in words.
export function describeAudit(e: AuditEntry): string {
  const before = (isFields(e.before) ? e.before : {}) as Fields;
  const after = (isFields(e.after) ? e.after : {}) as Fields;
  const count = (v: unknown): number => (Array.isArray(v) ? v.length : 0);
  const num = (key: string): number => Number(after[key] ?? 0);
  const text = (v: unknown): string => (isEmpty(v) ? '' : String(v));
  switch (e.action) {
    case 'signal.update':
      return t('settings.audit.signal', {
        fields: Object.keys(after)
          .filter((k) => k !== 'tag')
          .map(named)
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
  const name = after.name ?? before.name ?? after.title ?? before.title ?? after.file;
  return (
    tKnown(`settings.audit.action.${e.action.replaceAll('.', '_')}`, {
      id: e.entity_id,
      name: text(name) || e.entity_id,
      count: count(after.ops) || count(before.ops),
      message: text(after.message),
      reverted: text(before.reverted),
      from: text(before.role) || '?',
      to: text(after.role) || '?',
      stored: num('stored'),
      received: num('received'),
    }) ?? `${e.action} ${e.entity_type} ${e.entity_id}`
  );
}
