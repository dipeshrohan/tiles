// The sample site's insights (#654), by the API's rules (api_insights.py): saved with the question asked,
// edited and deleted by who saved them, reviewed by someone else. test/fixtures/sample-insights.json holds
// both sides to the same steps (test/sample-tables.test.js, api/tests/test_sample_site.py). Kept in this
// browser without their evidence: the question asked again reads the same readings and batch tables
// (sample-site.ts; across a clock change, in buckets that start an hour earlier or later).
import type { CorrelationResult, Insight, InsightDraft, InsightSource, InsightSummary } from './api.ts';
import { Refused, type Person } from './sample-warnings.ts';

export type KeptInsight = Omit<Insight, 'evidence'>;
export interface Insights {
  last: number; // the last number given: none is ever given twice
  all: KeptInsight[];
}
export const NO_INSIGHTS: Insights = { last: 0, all: [] };

const STATUSES: readonly string[] = ['proposed', 'accepted', 'rejected'];
const MAX_FINDINGS = 60;
const isText = (v: unknown): boolean => typeof v === 'string';
const orText = (v: unknown): boolean => v === null || isText(v);
const isTime = (v: unknown): boolean => isText(v) && !Number.isNaN(Date.parse(v as string));
const areTexts = (v: unknown): boolean => Array.isArray(v) && v.every(isText);

function canAsk(v: unknown): boolean {
  const q = (v ?? {}) as Partial<Record<string, unknown>>;
  if (q.kind === 'series') return areTexts(q.signals) && isTime(q.start) && isTime(q.end);
  return (
    q.kind === 'correlation' &&
    [q.dataset_id, q.outcome].every(isText) &&
    (q.ng_values == null || Array.isArray(q.ng_values)) &&
    (q.variables == null || areTexts(q.variables)) &&
    (q.split == null || isText(q.split))
  );
}

// Of what is kept here, the insights that can be read.
export function readableInsights(kept: unknown): Insights {
  const { last, all } = (kept ?? {}) as Partial<Record<keyof Insights, unknown>>;
  const read = (Array.isArray(all) ? (all as unknown[]) : []).filter((v): v is KeptInsight => {
    const i = (v ?? {}) as Record<keyof KeptInsight, unknown>;
    return (
      Number.isSafeInteger(i.number) &&
      STATUSES.includes(i.status as string) &&
      [i.title, i.summary, i.author, i.review_note].every(isText) &&
      areTexts(i.actions) &&
      [i.author_id, i.reviewer].every(orText) &&
      [i.created_at, i.updated_at].every(isTime) &&
      (i.reviewed_at === null || isTime(i.reviewed_at)) &&
      canAsk(i.query) &&
      (i.query as InsightSource).kind === i.kind
    );
  });
  return { last: Math.max(Number.isSafeInteger(last) ? (last as number) : 0, ...read.map((i) => i.number)), all: read };
}

export function listInsights({ all }: Insights, q: URLSearchParams): { insights: InsightSummary[]; total: number } {
  const of = all.filter((i) => !q.get('status') || i.status === q.get('status')).sort((a, b) => b.number - a.number);
  const from = Number(q.get('offset') ?? 0);
  return {
    insights: of.slice(from, from + Number(q.get('limit') ?? 100)).map(({ query: _, ...summary }) => summary),
    total: of.length,
  };
}

export function insightOf({ all }: Insights, number: number): KeptInsight {
  const found = all.find((i) => i.number === number);
  if (!found) throw new Refused(404, 'insight.not_found', '', { number });
  return found;
}

export function savedInsight(
  { last, all }: Insights,
  { source, title, summary, actions }: InsightDraft & { source: InsightSource },
  me: Person,
  at: string,
): Insights {
  const query =
    source.kind === 'correlation'
      ? { ng_values: null, variables: null, split: null, ...source, min_effect: source.min_effect ?? 0.8 }
      : { ...source, points: source.points ?? 600 };
  const made: KeptInsight = {
    ...{ number: last + 1, title, summary, actions, kind: source.kind, status: 'proposed', query },
    ...{ author: me.name, author_id: me.user_id, created_at: at, updated_at: at },
    ...{ reviewer: null, reviewed_at: null, review_note: '' },
  };
  return { last: last + 1, all: [...all, made] };
}

// A step on one: `action` undefined edits it, 'delete' takes it away.
export function insightStep(
  insights: Insights,
  number: number,
  action: string | undefined,
  body: Partial<InsightDraft> & { decision?: 'accepted' | 'rejected'; note?: string },
  me: Person,
  at: string,
): Insights {
  const i = insightOf(insights, number);
  const own = (code: string): void => {
    if (i.author_id !== me.user_id && me.role !== 'admin') throw new Refused(403, code);
  };
  const change = (c: Partial<KeptInsight>): Insights => ({
    ...insights,
    all: insights.all.map((x) => (x === i ? { ...i, ...c, updated_at: at } : x)),
  });
  if (action === 'delete') {
    own('insight.delete_not_author');
    return { ...insights, all: insights.all.filter((x) => x !== i) };
  }
  if (action === 'review') {
    if (i.author_id === me.user_id) throw new Refused(403, 'insight.own_review');
    if (i.status !== 'proposed') throw new Refused(409, 'insight.already_decided', '', { number, status: i.status });
    const note = (body.note ?? '').trim();
    if (body.decision === 'rejected' && !note) throw new Refused(422, 'insight.reason_needed', '', { field: 'note' });
    return change({ status: body.decision ?? 'accepted', reviewer: me.name, reviewed_at: at, review_note: note });
  }
  if (action === 'reopen') {
    own('insight.reopen_not_author');
    if (i.status === 'proposed') throw new Refused(409, 'insight.already_waiting', '', { number });
    return change({ status: 'proposed', reviewer: null, reviewed_at: null, review_note: '' });
  }
  own('insight.edit_not_author');
  if (i.status !== 'proposed') throw new Refused(409, 'insight.closed', '', { number, status: i.status });
  const { title, summary, actions } = body;
  if (title == null && summary == null && actions == null) return insights;
  return change({ title: title ?? i.title, summary: summary ?? i.summary, actions: actions ?? i.actions });
}

// Of a correlation, what an insight keeps: the largest effects, and every one its explanations name.
export function keptResult(result: CorrelationResult): CorrelationResult {
  const named = new Set(result.explanations.map((e) => JSON.stringify([e.segment, e.variable])));
  const keeps = (f: CorrelationResult['findings'][number], i: number): boolean =>
    i < MAX_FINDINGS || named.has(JSON.stringify([f.segment, f.variable]));
  return { ...result, findings: result.findings.filter(keeps) };
}
