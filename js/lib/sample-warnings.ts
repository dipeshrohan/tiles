// The sample site's warnings (#654): the lists, steps and similar warnings of the API
// (api/src/tiles_api/api_warnings.py, api_similar.py), worked out in this browser over the recorded
// ones. Its rules are the API's: test/fixtures/sample-warnings.json holds steps and what each gives,
// tried here (test/sample-site.test.js) and on the API (api/tests/test_sample_site.py).
import type { SimilarWarnings, WarningActivity, WarningDetail, WarningInfo } from './api.ts';

// What people did to a warning in this browser, kept over the recorded one.
export type Worked = Pick<
  WarningInfo,
  | 'status'
  | 'acknowledged_at'
  | 'acknowledged_by'
  | 'assignee_id'
  | 'assignee'
  | 'resolved_at'
  | 'resolved_by'
  | 'outcome'
  | 'resolution_note'
> & { steps: WarningActivity[] };

export interface Person {
  user_id: string;
  name: string;
  role: string;
}

// A request refused, as the API's errors.Problem: its status and code (the catalogue's `api.<code>`).
export class Refused extends Error {
  readonly status: number;
  readonly code: string | null;
  readonly params: Record<string, string | number>;
  constructor(status: number, code: string | null, message = '', params: Record<string, string | number> = {}) {
    super(message);
    this.status = status;
    this.code = code;
    this.params = params;
  }
}

// What this browser kept of them that can be read: a warning's steps damaged there are left out, rather than
// stopping every page of the sample.
export function readableSteps(kept: unknown): Record<string, Worked> {
  const isTime = (v: unknown): boolean => typeof v === 'string' && Number.isFinite(Date.parse(v));
  const steps = Object.entries((kept ?? {}) as Record<string, Partial<Worked> | null>).filter(([, w]) => {
    const status = ['raised', 'acknowledged', 'resolved'].includes(w?.status ?? '');
    const times = [w?.acknowledged_at, w?.resolved_at].every((at) => at === null || isTime(at));
    return status && times && Array.isArray(w?.steps) && w.steps.every((s: WarningActivity | null) => isTime(s?.at));
  });
  return Object.fromEntries(steps) as Record<string, Worked>;
}

// A recorded warning with what was done to it here.
export function worked(w: WarningDetail, done: Worked | undefined): WarningDetail {
  if (!done) return w;
  const { steps, ...fields } = done;
  return { ...w, ...fields, activity: [...w.activity, ...steps] };
}

// GET …/warnings: the filters, newest first, without what only one warning's page gives.
export function listWarnings(all: readonly WarningDetail[], q: URLSearchParams, me: string): WarningInfo[] {
  const state = q.get('state') ?? 'all';
  const status = q.get('status') ?? 'all';
  const assignee = q.get('assignee');
  const outcome = q.get('outcome');
  const signal = q.get('signal_id');
  const limit = Number(q.get('limit') ?? 100);
  const offset = Number(q.get('offset') ?? 0);
  return all
    .filter(
      (w) =>
        (state === 'all' || (state === 'open') === (w.ended_at === null)) &&
        (status === 'all' || (status === 'unresolved' ? w.status !== 'resolved' : w.status === status)) &&
        (!assignee || w.assignee_id === (assignee === 'none' ? null : assignee === 'me' ? me : assignee)) &&
        (!outcome || w.outcome === outcome) &&
        (!signal || w.signal_id === signal),
    )
    .sort((a, b) => Date.parse(b.started_at) - Date.parse(a.started_at) || (a.id < b.id ? -1 : 1))
    .slice(offset, offset + limit)
    .map(({ detector_config: _config, activity: _activity, ...info }) => info);
}

interface StepBody {
  note?: string;
  user_id?: string | null;
  outcome?: WarningInfo['outcome'];
}

// One step on a warning, by `me` at `at`: what is kept of it from then on (null: nothing changed).
export function step(
  w: WarningDetail,
  before: Worked | undefined,
  action: string,
  body: StepBody,
  me: Person,
  people: readonly Person[],
  at: string,
): Worked | null {
  const { status, acknowledged_at, acknowledged_by, assignee_id, assignee } = w;
  const { resolved_at, resolved_by, outcome, resolution_note } = w;
  const now: Worked = {
    ...{ status, acknowledged_at, acknowledged_by, assignee_id, assignee },
    ...{ resolved_at, resolved_by, outcome, resolution_note },
    steps: [...(before?.steps ?? [])],
  };
  const note = body.note ?? '';
  const add = (did: WarningActivity['action'], more: Partial<WarningActivity> = {}): void => {
    now.steps.push({ at, action: did, actor: me.name, assignee: null, outcome: null, note: '', ...more });
  };
  const acknowledge = (said = ''): boolean => {
    if (now.acknowledged_at !== null) return false;
    Object.assign(now, { status: 'acknowledged', acknowledged_at: at, acknowledged_by: me.name });
    add('acknowledged', { note: said });
    return true;
  };
  if (action === 'comments') {
    if (!note.trim()) throw new Refused(422, null);
    add('commented', { note });
    return now;
  }
  if (action === 'reopen') {
    if (w.resolved_at === null) throw new Refused(409, 'warning.not_resolved');
    const open = { status: 'acknowledged' as const, resolved_at: null, resolved_by: null, outcome: null };
    Object.assign(now, open, { resolution_note: '' });
    add('reopened', { note });
    return now;
  }
  if (w.resolved_at !== null) throw new Refused(409, 'warning.resolved');
  if (action === 'acknowledge') {
    if (!acknowledge(note)) throw new Refused(409, 'warning.already_acknowledged');
    return now;
  }
  if (action === 'assignee') {
    const id = body.user_id ?? null;
    if (id === w.assignee_id) {
      if (!note.trim()) return null;
      add('commented', { note });
      return now;
    }
    const who = people.find((p) => p.user_id === id);
    if (id !== null && (!who || who.role === 'viewer')) throw new Refused(422, 'warning.assignee_not_editor');
    if (id !== null) acknowledge();
    Object.assign(now, { assignee_id: id, assignee: who?.name ?? null });
    add(id ? 'assigned' : 'unassigned', { assignee: who?.name ?? null, note });
    return now;
  }
  if (action === 'resolve') {
    if (!body.outcome) throw new Refused(422, null);
    acknowledge();
    const resolved = { status: 'resolved' as const, resolved_at: at, resolved_by: me.name };
    Object.assign(now, resolved, { outcome: body.outcome, resolution_note: note });
    add('resolved', { outcome: body.outcome, note });
    return now;
  }
  throw new Refused(404, 'warning.not_found');
}

// The recorded similar warnings, with how each stands here: their likeness never changes (it is of the
// signal's readings), how people resolved them does.
export function similarNow(s: SimilarWarnings, now: (id: string) => WarningDetail | undefined): SimilarWarnings {
  const similar = s.similar.map((x) => {
    const w = now(x.id);
    if (!w) return x;
    const { status, outcome, resolution_note, resolved_at } = w;
    return { ...x, status, outcome, resolution_note, resolved_at };
  });
  const outcomes = { true_alarm: 0, false_alarm: 0, unknown: 0, open: 0 };
  for (const x of similar) outcomes[x.outcome ?? 'open']++;
  return { ...s, similar, outcomes };
}
