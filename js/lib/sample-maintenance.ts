// The sample plant's past maintenance jobs (#654): kept column by column, each repeated word once, and
// listed as the API lists them (api_maintenance.py): test/fixtures/sample-maintenance.json holds both to
// the same answers. In js/page-sample.js, the jobs themselves in js/page-sample-maintenance.js.
import type { MaintenanceChoices, MaintenanceJob } from './api.ts';

const WORDS = ['type', 'component', 'code', 'parts', 'currency', 'description'] as const;
type Word = (typeof WORDS)[number];
type Amount = 'labour_hours' | 'parts_cost';

export interface JobsData {
  choices: MaintenanceChoices;
  words: Record<Word, string[]>;
  // The latest reported first, as the API lists them.
  jobs: Record<Word, number[]> & // in `words`, -1 for none
    Record<Amount, (number | null)[]> & {
      work_order: string[];
      asset: number[]; // in the choices' assets
      reported: number[]; // in seconds before the one above it, the first since 1970
      started: (number | null)[]; // in seconds after it was reported
      finished: (number | null)[];
    };
}

const seconds = (at: string): number => {
  const s = Date.parse(at) / 1000;
  if (!Number.isInteger(s)) throw new Error(`${at} isn't a whole second`); // i18n-ok: to whoever records
  return s;
};

// For the recorder: the API's jobs, in its order, with what they can be narrowed to.
export function packJobs(jobs: readonly MaintenanceJob[], choices: MaintenanceChoices): JobsData {
  const words = Object.fromEntries(
    WORDS.map((w) => [w, [...new Set(jobs.map((j) => j[w]).filter((v) => v !== null))].sort()]),
  ) as JobsData['words'];
  const after = (at: string | null, j: MaintenanceJob) => (at === null ? null : seconds(at) - seconds(j.reported_at));
  const of = (w: Word) => jobs.map((j) => (j[w] === null ? -1 : words[w].indexOf(j[w])));
  return {
    choices,
    words,
    jobs: {
      work_order: jobs.map((j) => j.work_order),
      asset: jobs.map((j) => choices.assets.findIndex((a) => a.asset === j.asset)),
      reported: jobs.map((j, i) => Math.abs((i ? seconds(jobs[i - 1]!.reported_at) : 0) - seconds(j.reported_at))),
      started: jobs.map((j) => after(j.started_at, j)),
      finished: jobs.map((j) => after(j.finished_at, j)),
      type: of('type'),
      component: of('component'),
      code: of('code'),
      parts: of('parts'),
      currency: of('currency'),
      description: of('description'),
      labour_hours: jobs.map((j) => j.labour_hours),
      parts_cost: jobs.map((j) => j.parts_cost),
    },
  };
}

// The jobs again, their times moved by `on`.
export function unpackJobs({ choices, words, jobs }: JobsData, on: (t: number) => number): MaintenanceJob[] {
  let reported = 0;
  return jobs.work_order.map((work_order, i) => {
    reported = i ? reported - jobs.reported[i]! : jobs.reported[0]!;
    const at = (after: number | null | undefined): string | null =>
      typeof after === 'number' ? new Date(on((reported + after) * 1000)).toISOString() : null;
    const word = (w: Word): string | null => words[w][jobs[w][i]!] ?? null;
    return {
      work_order,
      type: word('type') ?? '',
      ...choices.assets[jobs.asset[i]!]!,
      component: word('component'),
      code: word('code'),
      reported_at: at(0)!,
      started_at: at(jobs.started[i]),
      finished_at: at(jobs.finished[i]),
      labour_hours: jobs.labour_hours[i] ?? null,
      parts: word('parts'),
      parts_cost: jobs.parts_cost[i] ?? null,
      currency: word('currency'),
      description: word('description'),
    };
  });
}

// A page of them: `q` in an order's number, description or parts, `from` included and `to` not.
export function listJobs(
  jobs: readonly MaintenanceJob[],
  query: URLSearchParams,
): { total: number; jobs: MaintenanceJob[] } {
  const said = (name: string): string => query.get(name) ?? '';
  const words = said('q').trim().toLowerCase(); // i18n-ok: compared, not shown
  const [from, to] = [Date.parse(said('from')), Date.parse(said('to'))];
  const found = jobs.filter((j) => {
    const at = Date.parse(j.reported_at);
    return (
      (['asset', 'type', 'component', 'code'] as const).every((f) => !said(f) || j[f] === said(f)) &&
      (!words || [j.work_order, j.description, j.parts].some((v) => v?.toLowerCase().includes(words))) && // i18n-ok
      !(at < from) &&
      !(at >= to)
    );
  });
  const offset = Number(query.get('offset') ?? 0);
  return { total: found.length, jobs: found.slice(offset, offset + Number(query.get('limit') ?? 50)) };
}
