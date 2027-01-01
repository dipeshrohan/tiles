// The sample site's batch tables (#654): a month of a casting machine's shots each, with its process
// values and X-ray result, and the correlation finder run over them as the API does it (api_datasets.py,
// correlate.py). test/fixtures/sample-tables.json holds both to the same answers (test/sample-tables.test.js,
// api/tests/test_sample_site.py). scripts/sample-site.js packs the rows, a file per table.
import type { CorrelationFinding, CorrelationResult, Dataset, DatasetColumn, DatasetValue } from './api.ts';
import { packed, unpacked } from './sample-pack.ts';
import { Refused } from './sample-warnings.ts';
import { general, python } from './sample-wear.ts';
import { cohensD, mean, pearson } from './stats.ts';

export const TABLES = ['dc01', 'dc02', 'dc03', 'dc04'] as const;
export type Table = (typeof TABLES)[number];
export type TableInfo = Dataset & { splits: string[]; file: Table };

// A column's values, one of: numbers, whole once times 10^`d`; times; texts that are `id` and a number, one
// more a row or so; or few texts, each once in `texts`.
type Column = { v: string } & (
  { d: number } | { time: true } | { id: string } | { texts: (string | boolean | null)[] }
);
export type TableData = Record<string, Column>;

type Rows = readonly Record<string, DatasetValue>[];
const ID = /^(.*?\D)([1-9]\d*)$/;
const isIso = (v: unknown): boolean =>
  typeof v === 'string' && /^\d{4}-\d\d-\d\dT/.test(v) && new Date(v).toISOString() === v;

function packColumn(values: readonly (DatasetValue | undefined)[]): Column {
  if (values.every((v): v is number => typeof v === 'number')) {
    const d = values.reduce((most, v) => Math.max(most, (String(v).split('.')[1] ?? '').length), 0);
    return { d, v: packed(values.map((v) => Math.round(v * 10 ** d))) };
  }
  if (values.every(isIso)) return { time: true, v: packed(values.map((v) => Date.parse(String(v)))) };
  const id = ID.exec(String(values[0]))?.[1];
  if (id && values.every((v) => ID.exec(String(v))?.[1] === id))
    return { id, v: packed(values.map((v) => Number(String(v).slice(id.length)))) };
  const texts = [...new Set(values.map((v) => v ?? null))];
  if (texts.some((v) => typeof v === 'number')) throw new Error('numbers and blanks in one column'); // none so far
  return {
    texts: texts as (string | null)[],
    v: packed(
      values.map((v) => texts.indexOf(v ?? null)),
      true,
    ),
  };
}
export function packTable(columns: readonly DatasetColumn[], rows: Rows): TableData {
  const data = Object.fromEntries(columns.map(({ name }) => [name, packColumn(rows.map((r) => r[name]))]));
  for (const { name } of columns) {
    const given = rows.map((r) => r[name] ?? null);
    if (columnOf(data, name, (t) => t).some((v, i) => v !== given[i])) throw new Error(`${name} isn't kept whole`); // i18n-ok: the recorder's
  }
  return data;
}

// A column as its rows have it, times where `on` shows them.
export function columnOf(data: TableData, name: string, on: (t: number) => number): DatasetValue[] {
  const c = data[name];
  if (!c) return [];
  const v = unpacked(c.v, 'texts' in c);
  if ('time' in c) return v.map((t) => new Date(on(t)).toISOString());
  if ('id' in c) return v.map((n) => `${c.id}${n}`);
  if ('texts' in c) return v.map((n) => c.texts[n] ?? null);
  return v.map((n) => Number((n / 10 ** c.d).toPrecision(15)));
}

export interface Question {
  outcome: string;
  ng_values?: DatasetValue[] | null;
  variables?: string[] | null;
  split?: string | null;
  min_effect?: number;
}
export const MAX_WORK = 2_000_000;
const MAX_SEGMENTS = 50;
const MAX_HINTS = 5;
const MAX_NG = 100;
const TOO_MANY = `List should have at most ${MAX_NG} items after validation, not #`; // i18n-ok: the API's
const Z95 = 1.959963984540054;

function interval(d: number, n1: number, n2: number): [number, number] | null {
  if (n1 < 2 || n2 < 2) return null;
  const se = Math.sqrt((n1 + n2) / (n1 * n2) + (d * d) / (2 * (n1 + n2)));
  return [d - Z95 * se, d + Z95 * se];
}
const segmentOf = (v: DatasetValue | undefined): string => (v === null || v === undefined ? '(blank)' : String(v)); // i18n-ok: the API's
const finite = (x: number): number | null => (Number.isFinite(x) ? x : null);

function textOf(f: CorrelationFinding, split: boolean): string {
  const way = f.effect > 0 ? 'higher' : 'lower'; // i18n-ok: the API's sentence, in its one language
  const means = `${general(f.ng_mean ?? 0, 4)} vs ${general(f.ok_mean ?? 0, 4)} in good ones`; // i18n-ok: the API's
  const range = `95% CI ${python(f.ci_low ?? 0, 2)} to ${python(f.ci_high ?? 0, 2)}`; // i18n-ok: the API's
  return `${split ? `${f.segment}: ` : ''}failed batches ran ${f.variable} ${way} (${means}; d = ${python(f.effect, 2)}, ${range}).`; // i18n-ok: the API's
}

// `column` gives a column's values; `pause` lets the page draw and answer between two variables.
export async function correlate(
  info: Pick<TableInfo, 'columns' | 'row_count' | 'splits'>,
  column: (name: string) => DatasetValue[] | Promise<DatasetValue[]>,
  q: Question,
  pause: () => Promise<void> | void = () => undefined,
): Promise<CorrelationResult> {
  const kinds = new Map(info.columns.map((c) => [c.name, c.kind]));
  const split = q.split ?? null;
  const minEffect = q.min_effect ?? 0.8;
  const no = (code: string, params: Record<string, string | number>): never => {
    throw new Refused(422, code, '', params);
  };
  const given = q.ng_values?.length ?? 0;
  if (given > MAX_NG) throw new Refused(422, null, TOO_MANY.replace('#', String(given)), { field: 'ng_values' });
  if (split === q.outcome) throw new Refused(422, null, 'Value error, Split by another column than the outcome', {}); // i18n-ok: the API's
  for (const name of [q.outcome, ...(split ? [split] : []), ...(q.variables ?? [])])
    if (!kinds.has(name)) no('dataset.no_column', { column: name });
  if (!q.ng_values && kinds.get(q.outcome) !== 'bool')
    no('dataset.ng_values_missing', { column: q.outcome, field: 'ng_values' });
  const failing = q.ng_values ?? [true];
  const variables =
    q.variables ??
    info.columns.filter((c) => c.kind === 'number' && c.name !== q.outcome && c.name !== split).map((c) => c.name);
  if (!variables.length) no('dataset.no_number_columns', { field: 'variables' });
  const other = variables.find((v) => kinds.get(v) !== 'number');
  if (other !== undefined) no('dataset.not_number_column', { column: other, field: 'variables' });
  const work = info.row_count * variables.length;
  if (work > MAX_WORK)
    no('dataset.too_much_work', { rows: info.row_count, variables: variables.length, field: 'variables' });

  const room = work ? Math.floor(MAX_WORK / work) - 1 : MAX_HINTS;
  const tries = split
    ? []
    : info.splits.filter((c) => c !== q.outcome).slice(0, Math.max(0, Math.min(MAX_HINTS, room)));
  const outcome = await column(q.outcome);
  if (split) {
    const values = new Set((await column(split)).map(segmentOf));
    if (values.size > MAX_SEGMENTS)
      no('dataset.too_many_segments', { column: split, max: MAX_SEGMENTS, field: 'split' });
  }
  const failed = outcome.map((v) => failing.includes(v));
  const judged = outcome.flatMap((v, i) => (v === null ? [] : [i]));

  const find = async (by: string | null): Promise<CorrelationFinding[]> => {
    const segments = new Map<string, number[]>(); // in order of first appearance
    if (by) {
      const values = await column(by);
      for (const i of judged) {
        const s = segmentOf(values[i]);
        const of = segments.get(s);
        if (of) of.push(i);
        else segments.set(s, [i]);
      }
    } else segments.set('all', judged);
    const found: CorrelationFinding[] = [];
    for (const [segment, rows] of segments)
      for (const variable of variables) {
        await pause();
        const values = await column(variable);
        const read = rows.filter((i) => typeof values[i] === 'number');
        const xs = read.map((i) => values[i] as number);
        const ng = read.map((i) => failed[i] ?? false);
        const [bad, good] = [xs.filter((_, k) => ng[k]), xs.filter((_, k) => !ng[k])];
        const effect = cohensD(bad, good);
        const ci = interval(effect, bad.length, good.length);
        found.push({
          ...{ segment, variable, ng_mean: finite(mean(bad)), ok_mean: finite(mean(good)) },
          ...{ ng_count: bad.length, ok_count: good.length, effect },
          ...{ ci_low: ci?.[0] ?? null, ci_high: ci?.[1] ?? null, clear: ci !== null && (ci[0] > 0 || ci[1] < 0) },
          r: pearson(xs, ng.map(Number)), // against 1 where it failed, 0 where it didn't
        });
      }
    return found.sort((a, b) => Math.abs(b.effect) - Math.abs(a.effect));
  };
  const explain = (findings: readonly CorrelationFinding[], by: string | null): CorrelationResult['explanations'] => {
    const top = new Map<string, CorrelationFinding>();
    for (const f of findings)
      if (f.clear && Math.abs(f.effect) >= minEffect && !top.has(f.segment)) top.set(f.segment, f);
    return [...top.values()].map((f) => ({ segment: f.segment, variable: f.variable, text: textOf(f, by !== null) }));
  };

  const findings = await find(split);
  const explanations = explain(findings, split);
  const hints: NonNullable<CorrelationResult['hints']> = [];
  if (!explanations.length)
    for (const by of tries) {
      const shown = explain(await find(by), by);
      if (shown.length) hints.push({ split: by, explanations: shown });
    }
  const ng = judged.filter((i) => failed[i]).length;
  return {
    ...{ rows: judged.length, ng, ok: judged.length - ng, findings, explanations },
    hints: hints.sort((a, b) => b.explanations.length - a.explanations.length),
  };
}
