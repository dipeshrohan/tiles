// The sample site's batch tables and insights (#654, js/lib/sample-tables.ts, sample-insights.ts): the
// correlation finder over a table with every gap a file can have, and each step on an insight.
// test/fixtures/sample-tables.json holds both, and the API must do the same (api/tests/test_sample_site.py).
// Regenerate: UPDATE_FIXTURES=1 npx vitest run test/sample-tables.test.js, then npm run format.
import { beforeEach, test, vi } from 'vitest';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { createApiClient } from '../js/lib/api.ts';
import {
  insightOf,
  insightStep,
  keptResult,
  listInsights,
  NO_INSIGHTS,
  readableInsights,
  savedInsight,
} from '../js/lib/sample-insights.ts';
import { KEY, sampleSite } from '../js/lib/sample-site.ts';
import { columnOf, correlate, MAX_WORK, packTable } from '../js/lib/sample-tables.ts';
import { Refused } from '../js/lib/sample-warnings.ts';
import { END, fileOf } from '../scripts/sample-site.js';

const COLUMNS = [
  ['id', 'text'],
  ['line', 'text'],
  ['shift', 'text'],
  ['hot', 'bool'],
  ['temp', 'number'],
  ['force', 'number'],
  ['flat', 'number'],
  ['grade', 'number'],
  ['ok', 'text'],
  ['ng', 'bool'],
].map(([name, kind]) => ({ name, kind }));
// Line A fails high, line B low, so together nothing shows; C has one failed batch; some of each is blank.
const ROWS = Array.from({ length: 64 }, (_, i) => {
  const line = i % 16 === 15 ? null : i % 16 === 14 ? 'C' : i % 2 ? 'B' : 'A';
  const ng = line === 'C' ? i === 14 : i % 3 === 0;
  const way = line === 'A' ? 1 : line === 'B' ? -1 : 0;
  return {
    ...{ id: `b${i + 1}`, line, shift: ['early', 'late', ''][(i >> 2) % 3], hot: i % 7 === 0 ? null : i % 5 === 0 },
    temp: i % 11 === 10 ? null : 180.25 + ((i * 37) % 19) / 8 + (ng ? 4.5 * way : 0),
    force: 1234.5678 * (1 + ((i * 13) % 7) / 1000) * (ng ? 1.00002 : 1),
    ...{ flat: 2, grade: i % 4, ok: i % 13 === 12 ? null : ng ? 'NG' : 'OK', ng: i % 13 === 12 ? null : ng },
  };
});
const INFO = { columns: COLUMNS, row_count: ROWS.length, splits: ['hot', 'ok', 'ng', 'shift', 'line'] };
const QUESTIONS = [
  { outcome: 'ng' }, // together: its hints
  { outcome: 'ng', split: 'line' },
  { outcome: 'ng', split: 'hot', variables: ['temp', 'flat'] },
  { outcome: 'ok', ng_values: ['NG'], split: 'shift' },
  { outcome: 'ok', ng_values: ['OK', null], variables: ['force'] },
  { outcome: 'grade', ng_values: [3, 2], split: 'line' },
  { outcome: 'grade', ng_values: ['3'] }, // a text, not the number
  { outcome: 'ng', ng_values: [false], split: 'line', variables: ['temp'] },
  { outcome: 'ng', split: 'grade', variables: ['temp'] },
  { outcome: 'ng', split: 'id' }, // refused, as all below
  { outcome: 'ng', split: 'ng' },
  { outcome: 'nope' },
  { outcome: 'ng', split: 'nope' },
  { outcome: 'ok' },
  { outcome: 'ng', variables: ['temp', 'line'] },
  { outcome: 'ng', ng_values: Array.from({ length: 101 }, (_, i) => i) },
];
const asked = (q) =>
  correlate(INFO, (name) => ROWS.map((r) => r[name]), q).catch((e) => {
    if (!(e instanceof Refused)) throw e;
    return { status: e.status, code: e.code };
  });

const PEOPLE = {
  eng: { user_id: 'eng', name: 'eng', role: 'engineer' },
  eng2: { user_id: 'eng2', name: 'eng2', role: 'engineer' },
  admin: { user_id: 'admin', name: 'admin', role: 'admin' },
};
// [who, the path after /insights, its body, null for a deletion]; 'table' stands for a batch table's id.
const SOURCE = { kind: 'correlation', dataset_id: 'table', outcome: 'ng', split: 'line' };
const STEPS = [
  ['eng', '', { title: 'Line A fails hot', summary: 'And B cold.', actions: ['Cool A'], source: SOURCE }],
  ['eng', '', { title: 'Second', summary: '', actions: [], source: SOURCE }],
  ['eng', '/1/review', { decision: 'accepted' }], // their own
  ['admin', '', { title: 'Third', summary: '', actions: [], source: SOURCE }],
  ['admin', '/3/review', { decision: 'accepted' }], // their own, an admin too
  ['eng2', '/3', { title: 'Mine' }],
  ['eng2', '/3', null],
  ['admin', '/2', null],
  ['eng', '/2', null], // gone
  ['eng', '', { title: 'Fourth', summary: '', actions: [], source: SOURCE }], // never 2 again
  ['eng', '/1', { title: 'Line A fails hot, B cold', actions: ['Cool A', 'Heat B'] }],
  ['eng', '/1', {}],
  ['eng2', '/1/review', { decision: 'rejected', note: '  ' }],
  ['eng2', '/1/review', { decision: 'rejected', note: ' Too few batches ' }],
  ['eng2', '/1/review', { decision: 'accepted' }],
  ['eng', '/1', { title: 'Again' }],
  ['eng2', '/1/reopen', {}],
  ['eng', '/1/reopen', {}],
  ['eng', '/1/reopen', {}],
  ['eng2', '/1/review', { decision: 'accepted', note: '' }],
  ['eng', '/4', null],
  ['eng2', '/9/review', { decision: 'accepted' }],
];
const shown = (i) =>
  Object.fromEntries(
    ['number', 'title', 'summary', 'actions', 'kind', 'status', 'author', 'reviewer', 'review_note', 'query']
      .map((k) => [k, i[k]])
      .concat([['reviewed', i.reviewed_at !== null]]),
  );

test('the correlation finder and the steps on insights are as the fixture the API is held to', async () => {
  const answers = [];
  for (const q of QUESTIONS) answers.push({ q, gives: await asked(q) });
  let all = NO_INSIGHTS;
  const steps = STEPS.map(([as, path, body]) => {
    const at = '2026-03-10T06:00:00.123Z';
    const [, n, action] = path.split('/');
    try {
      all = n
        ? insightStep(all, Number(n), body ? action : 'delete', body ?? {}, PEOPLE[as], at)
        : savedInsight(all, body, PEOPLE[as], at);
    } catch (e) {
      if (!(e instanceof Refused)) throw e;
      return { as, path, body, status: e.status, code: e.code };
    }
    return {
      ...{ as, path, body, status: body ? (n ? 200 : 201) : 204 },
      ...(body && { gives: shown(insightOf(all, n ? Number(n) : all.last)) }),
    };
  });
  const lists = ['', 'proposed', 'accepted', 'rejected'].map((status) => [
    status,
    listInsights(all, new URLSearchParams(status && { status })).insights.map((i) => i.number),
  ]);
  const now = JSON.parse(JSON.stringify({ columns: COLUMNS, rows: ROWS, splits: INFO.splits, answers, steps, lists }));
  const fixture = new URL('./fixtures/sample-tables.json', import.meta.url);
  if (process.env.UPDATE_FIXTURES) writeFileSync(fixture, JSON.stringify(now));
  assert.deepEqual(now, JSON.parse(readFileSync(fixture, 'utf8')));
  // It tries what it should: a hint, an explanation, a segment too small for an interval.
  assert.ok(now.answers[0].gives.hints.some((h) => h.split === 'line'));
  assert.ok(now.answers[1].gives.explanations.length >= 2);
  assert.ok(now.answers[1].gives.findings.some((f) => f.ci_low === null));
});

test('too many batches and variables at once are refused, with fewer named', async () => {
  const big = { ...INFO, row_count: 1_000_000 };
  await assert.rejects(
    correlate(big, () => [], { outcome: 'ng' }),
    (e) => e.code === 'dataset.too_much_work' && e.params.rows === 1_000_000 && e.params.variables === 4,
  );
});

test('an effect of just the least asked for counts, and a large table tries fewer splits', async () => {
  const column = (name) => ROWS.map((r) => r[name]);
  const q = { outcome: 'ng', split: 'line' };
  const { findings } = await correlate(INFO, column, q);
  const least = Math.abs(findings.find((f) => f.clear).effect);
  assert.equal((await correlate(INFO, column, { ...q, min_effect: least })).explanations.length, 1);
  assert.equal((await correlate(INFO, column, { ...q, min_effect: least + 1e-9 })).explanations.length, 0);
  // “line”, the fourth split, shows one: tried while four more runs fit, not when three do.
  const hints = async (runs) => {
    const info = { ...INFO, row_count: MAX_WORK / (runs * 4) };
    return (await correlate(info, column, { outcome: 'ng' })).hints.map((h) => h.split);
  };
  assert.deepEqual(await hints(5), ['shift', 'line']);
  assert.deepEqual(await hints(4), ['shift']);
});

test('a table is packed whole, or not at all', () => {
  const columns = ['n', 'at', 'id', 'text'].map((name) => ({ name, kind: 'text' }));
  const rows = [
    { n: -1.25, at: '2026-05-01T20:01:52.255Z', id: 'DC01-99', text: 'a' },
    { n: 3, at: '2026-05-01T20:03:43.966Z', id: 'DC01-100', text: null },
    { n: 0.1, at: '2026-04-30T20:03:43.000Z', id: 'DC01-7', text: '' },
  ];
  const data = packTable(columns, rows);
  for (const { name } of columns)
    assert.deepEqual(
      columnOf(data, name, (t) => t),
      rows.map((r) => r[name]),
    );
  assert.equal(columnOf(data, 'at', (t) => t + 7 * 24 * 3_600_000)[0], '2026-05-08T20:01:52.255Z');
  assert.throws(() => packTable([{ name: 'n', kind: 'number' }], [{ n: 1e-7 }, { n: 1 }]), /isn't kept whole/);
  assert.throws(() => packTable([{ name: 'n', kind: 'number' }], [{ n: null }, { n: 1 }]), /numbers and blanks/);
});

test('an insight keeps its largest effects, and every one it explains', () => {
  const findings = Array.from({ length: 70 }, (_, i) => ({ segment: 's', variable: `v${i}` }));
  const kept = keptResult({ findings, explanations: [{ segment: 's', variable: 'v65', text: '' }] });
  assert.equal(kept.findings.length, 61);
  assert.equal(kept.findings.at(-1).variable, 'v65');
});

test('insights that can’t be read are dropped, and a number is still never given twice', () => {
  const { all } = savedInsight(
    NO_INSIGHTS,
    { title: 'T', summary: '', actions: [], source: SOURCE },
    PEOPLE.eng,
    '2026-03-10T06:00:00Z',
  );
  const good = all[0];
  for (const bad of [
    null,
    { ...good, number: 'x' },
    { ...good, status: 'lost' },
    { ...good, actions: 'none' },
    { ...good, created_at: 'then' },
    { ...good, query: null },
    { ...good, query: { kind: 'correlation', dataset_id: 't' } },
    { ...good, query: { kind: 'series', signals: ['a'], start: 'x', end: 'y' } },
  ])
    assert.deepEqual(readableInsights({ last: 4, all: [bad, good] }), { last: 4, all: [good] });
  assert.deepEqual(readableInsights({ last: 'x', all: [{ ...good, number: 7 }] }).last, 7);
  for (const none of [undefined, null, 3, {}, { all: {} }]) assert.deepEqual(readableInsights(none), NO_INSIGHTS);
});

// ---- on the recorded plant ----
let store;
beforeEach(() => {
  store = new Map();
  vi.stubGlobal('localStorage', {
    getItem: (k) => store.get(k) ?? null,
    setItem: (k, v) => void store.set(k, v),
    removeItem: (k) => void store.delete(k),
  });
});
const read = [];
const part = (name) => {
  read.push(name);
  const window = {};
  new Function('window', readFileSync(fileOf(name), 'utf8'))(window);
  return Promise.resolve(window.tilesPages[`sample-${name}`].make());
};
const DAY = 24 * 3_600_000;
async function open(now) {
  const site = await sampleSite({ part, now: () => now, user: () => ({ name: 'Demo', email: 'demo@example.com' }) });
  return { site, id: site.site.id, api: createApiClient({ baseUrl: 'sample:', fetch: site.fetch }) };
}

test('the list names four of the plant’s twelve tables, and reads none of their rows', async () => {
  read.length = 0;
  const { api, id, site } = await open(END + DAY);
  const tables = await api.datasets.list(id);
  assert.deepEqual(
    tables.map((d) => d.name),
    [1, 2, 3, 4].map((n) => `X-ray results DC-0${n}, month 3`),
  );
  assert.ok(!read.some((name) => name.startsWith('table-')));
  assert.equal((await part('plant')).tablesInAll, 12); // as sample.tables says
  assert.deepEqual(
    tables.map((d) => d.id),
    site.tables,
  );
  const one = await api.datasets.get(id, tables[0].id);
  assert.equal(one.preview.length, 20);
  assert.equal(one.preview[0].shot_id, 'DC01-1623036');
  assert.deepEqual(
    read.filter((name) => name.startsWith('table-')),
    ['table-dc01'],
  );
  await assert.rejects(api.datasets.get(id, 'nope'), { status: 404 });
  for (const refused of [
    api.datasets.create(id, 'x', []),
    api.datasets.remove(id, tables[0].id),
    api.datasets.addRows(id, tables[0].id, []),
  ])
    await assert.rejects(refused, { status: 501 });
});

test('a saved insight shows the same readings once the sample’s times have moved on', async () => {
  const first = await open(END + DAY);
  const [signal] = (await first.api.signals.list(first.id, { q: 'dc01' })).signals;
  const end = first.site.end;
  const source = {
    ...{ kind: 'series', signals: [signal.id], points: 600 },
    ...{ start: new Date(end - DAY).toISOString(), end: new Date(end).toISOString() },
  };
  const draft = { title: 'Look', summary: 'Here', actions: [] };
  const saved = await first.api.insights.create(first.id, draft, source);
  const table = (await first.api.datasets.list(first.id))[0];
  const q = { kind: 'correlation', dataset_id: table.id, outcome: 'result', ng_values: ['NG'] };
  const other = await first.api.insights.create(first.id, draft, q);
  assert.equal(other.evidence.dataset.name, 'X-ray results DC-01, month 3');
  assert.equal(other.evidence.findings_total, 18);
  assert.match(other.evidence.result.explanations[0].text, /^failed batches ran die_temp_fixed lower/);
  // Kept as the question, not its evidence, in this browser.
  assert.ok(store.get(`tiles:${KEY}`).length < 2500);
  await assert.rejects(first.api.insights.review(first.id, 1, 'accepted', ''), { status: 403 });

  const later = await open(END + 8 * 7 * DAY);
  assert.ok(later.site.weeks > first.site.weeks);
  const again = await later.api.insights.get(later.id, 1);
  const moved = later.site.end - end;
  assert.equal(Date.parse(again.query.start), Date.parse(source.start) + moved);
  const readings = (i) => i.evidence.series[0].points.map((p) => p.mean ?? p.value ?? p.avg);
  assert.deepEqual(readings(again), readings(saved));
  assert.ok(Date.parse(again.created_at) <= END + 8 * 7 * DAY);
  assert.equal((await later.api.insights.list(later.id, {})).total, 2);
  await later.api.insights.remove(later.id, 2);
  assert.equal((await later.api.insights.create(later.id, draft, q)).number, 3);
});

test('an insight whose question can’t be answered any more is still read, edited and deleted', async () => {
  const { api, id } = await open(END + DAY);
  const draft = { title: 'Look', summary: 'Here', actions: ['Do it'] };
  const table = (await api.datasets.list(id))[0].id;
  await api.insights.create(id, draft, {
    kind: 'correlation',
    dataset_id: table,
    outcome: 'result',
    ng_values: ['NG'],
  });
  const kept = () => JSON.parse(store.get(`tiles:${KEY}`));
  const [at, { query }] = [new Date(END).toISOString(), kept().insights.all[0]];
  for (const now of [
    { ...query, dataset_id: 'of-another-recording' },
    { ...query, outcome: 'gone' },
    { ...query, variables: ['gone'] },
    { kind: 'series', signals: ['gone'], start: at, end: new Date(END + DAY).toISOString(), points: 600 },
  ]) {
    const all = kept();
    all.insights.all[0] = { ...all.insights.all[0], query: now, kind: now.kind, title: 'Look' };
    store.set(`tiles:${KEY}`, JSON.stringify(all));
    const got = await api.insights.get(id, 1);
    assert.deepEqual([got.title, got.evidence], ['Look', {}]);
    const edited = await api.insights.edit(id, 1, { ...draft, title: 'Looked' });
    assert.deepEqual([edited.title, edited.evidence], ['Looked', {}]);
    await assert.rejects(api.insights.create(id, draft, now)); // and never saved so
  }
  await api.insights.remove(id, 1);
  assert.equal((await api.insights.list(id, {})).total, 0);
});

test('an open tab knows when another has moved the dates on', async () => {
  const old = await open(END + DAY);
  assert.ok(old.site.current());
  const later = await open(END + 8 * 7 * DAY);
  assert.deepEqual([old.site.current(), later.site.current()], [false, true]);
});
