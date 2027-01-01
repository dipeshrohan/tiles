// The sample plant's past maintenance jobs (#654, js/lib/sample-maintenance.ts). What it lists for each
// search is in test/fixtures/sample-maintenance.json, and the API must list the same
// (api/tests/test_sample_site.py).
// Regenerate: UPDATE_FIXTURES=1 npx vitest run test/sample-maintenance.test.js, then npm run format.
import { describe, test } from 'vitest';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { createApiClient } from '../js/lib/api.ts';
import { listJobs, packJobs, unpackJobs } from '../js/lib/sample-maintenance.ts';
import { sampleSite } from '../js/lib/sample-site.ts';
import { parseCsv } from '../js/lib/csv.ts';
import { movedDay } from '../js/lib/maintenance-query.ts';
import { END, fileOf } from '../scripts/sample-site.js';

// [order, type, asset, component, code, reported, started, finished, hours, parts, cost, currency, description]
const JOBS = [
  ['WO-6', 'Corrective', 'DC-02', 'Plunger', 'DT-PLG', '05T09:00:00Z', null, null, null, null, null, null, null],
  ['WO-5', 'Preventive', 'DC-01', null, null, '04T00:00:00Z', null, '04T02:30:01Z', 0, 'Seal 50%', 0, 'EUR', ''],
  [
    'WO-4',
    'Corrective',
    'DC-01',
    'Die',
    'DT-DIE',
    '03T10:00:00Z',
    '03T10:05:00Z',
    null,
    1.25,
    null,
    null,
    null,
    'ÖL_leck',
  ],
  [
    'WO-3',
    'Corrective',
    'DC-01',
    'Plunger',
    'DT-PLG',
    '03T10:00:00Z',
    null,
    null,
    2,
    'Tip',
    410.5,
    'EUR',
    'Tip seized, 50 C',
  ],
  [
    'WO-2',
    'Inspection',
    'Crane',
    null,
    'DT-DIE',
    '01T23:59:59Z',
    '01T23:00:00Z',
    null,
    null,
    null,
    null,
    null,
    'öl changed',
  ],
].map(
  ([
    work_order,
    type,
    asset,
    component,
    code,
    reported,
    started,
    finished,
    labour_hours,
    parts,
    cost,
    currency,
    description,
  ]) => {
    const at = (day) => day && new Date(`2026-03-${day}`).toISOString();
    return {
      ...{ work_order, type, asset, component, code, labour_hours, parts, parts_cost: cost, currency, description },
      ...{ reported_at: at(reported), started_at: at(started), finished_at: at(finished) },
      ...{ machine: null, machine_label: null },
    };
  },
);
const CHOICES = {
  assets: ['Crane', 'DC-01', 'DC-02'].map((asset) => ({ asset, machine: null, machine_label: null })),
  types: ['Corrective', 'Inspection', 'Preventive'],
  components: ['Die', 'Plunger'],
  codes: ['DT-DIE', 'DT-PLG'],
};
const SEARCHES = [
  ...['', 'q=wo-3', 'q=%20TIP%20', 'q=50%25', 'q=_', 'q=öl', 'q=DC-01', 'q=nothing'],
  ...['asset=DC-01', 'asset=dc-01', 'type=Corrective', 'component=Plunger', 'code=DT-DIE', 'asset=DC-01&code=DT-PLG'],
  ...['from=2026-03-03T10:00:00Z', 'to=2026-03-03T10:00:00Z', 'from=2026-03-02T00:00:00Z&to=2026-03-04T00:00:00Z'],
  ...['limit=2', 'limit=2&offset=2', 'limit=2&offset=9', 'type=Corrective&limit=1&offset=1'],
];

test('packed and unpacked, a job is itself, its times moved', () => {
  const packed = JSON.parse(JSON.stringify(packJobs(JOBS, CHOICES)));
  assert.deepEqual(
    unpackJobs(packed, (t) => t),
    JOBS,
  );
  const [job] = unpackJobs(packed, (t) => t + 1000);
  assert.equal(job.reported_at, '2026-03-05T09:00:01.000Z');
});

test('the jobs listed are as the fixture the API is held to', () => {
  const lists = SEARCHES.map((q) => {
    const { total, jobs } = listJobs(JOBS, new URLSearchParams(q));
    return [q, total, jobs.map((j) => j.work_order)];
  });
  const now = JSON.parse(JSON.stringify({ jobs: JOBS, choices: CHOICES, lists }));
  const fixture = new URL('./fixtures/sample-maintenance.json', import.meta.url);
  if (process.env.UPDATE_FIXTURES) writeFileSync(fixture, JSON.stringify(now));
  assert.deepEqual(now, JSON.parse(readFileSync(fixture, 'utf8')));
});

describe('the recorded plant', () => {
  const part = (name) => {
    const window = {};
    new Function('window', readFileSync(fileOf(name), 'utf8'))(window);
    return Promise.resolve(window.tilesPages[`sample-${name}`].make());
  };
  const client = async (now) => {
    const site = await sampleSite({ part, now: () => now, user: () => ({ name: 'A', email: 'a@example.com' }) });
    return { site, api: createApiClient({ baseUrl: 'sample:', fetch: site.fetch, onError: () => {} }) };
  };
  const CSV = new URL('../data/sample-plants/die-casting/cmms/work-orders.csv', import.meta.url);

  test('has every job of the plant’s own file up to its end, by the same numbers, and nobody’s name', async () => {
    const { site, api } = await client(END + 3_600_000);
    const all = [];
    for (let total = 1; all.length < total;) {
      const page = await api.maintenance.list(site.site.id, { limit: 200, offset: all.length });
      total = page.total;
      all.push(...page.jobs);
    }
    const [names, ...rows] = parseCsv(readFileSync(CSV, 'utf8').trim());
    // Every one reported before the sample ends: none missing, none more.
    const reported = names.indexOf('reported');
    const expected = rows.filter((r) => Date.parse(r[reported]) < END).map((r) => r[0]);
    assert.ok(expected.length > 1000);
    assert.deepEqual(all.map((j) => j.work_order).sort(), expected.sort());
    assert.ok(all.every((j) => Date.parse(j.reported_at) < END));
    // Whoever did them stays in the file.
    const who = names.findIndex((n) => /technician/i.test(n));
    assert.ok(who > 0);
    assert.doesNotMatch(readFileSync(fileOf('maintenance'), 'utf8'), /technician/i);
  });

  test('its jobs move on with the readings, none ahead of now, each on its machine of the plant', async () => {
    const now = Date.parse('2026-12-25T12:00:00Z');
    const { site, api } = await client(now);
    const { jobs } = await api.maintenance.list(site.site.id, { limit: 200 });
    assert.ok(now - Date.parse(jobs[0].reported_at) < 14 * 24 * 3_600_000);
    for (const j of jobs)
      for (const at of [j.reported_at, j.started_at, j.finished_at]) assert.ok(at === null || Date.parse(at) <= now);
    for (const j of jobs) if (j.machine) assert.equal(site.graph.nodes[j.machine].label, j.machine_label);
    await assert.rejects(api.imports.start(site.site.id, 'cmms.csv', 'maintenance'), { status: 501 });
  });
});

test('a day in a link moves on with the sample, and what is no day is left as it was', () => {
  assert.equal(movedDay('2026-02-23', 7), '2026-03-02');
  assert.equal(movedDay('2026-03-02', -7), '2026-02-23');
  for (const no of ['', '2026', '2026-13-01', '+275760-09-13', '9999-12-31', 'yesterday'])
    assert.equal(movedDay(no, 140), no);
});
