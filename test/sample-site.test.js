// The sample site (#654) answers as the API does. test/fixtures/sample-warnings.json holds steps on
// three warnings and readings cut into buckets, with what js/lib/sample-warnings.ts and
// js/lib/sample-series.ts give for each; the API must give the same (api/tests/test_sample_site.py).
// Regenerate: UPDATE_FIXTURES=1 npx vitest run test/sample-site.test.js, then npm run format.
import { beforeEach, describe, test, vi } from 'vitest';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { ApiError, createApiClient } from '../js/lib/api.ts';
import { chartRange } from '../js/lib/warnings.ts';
import { readSeries } from '../js/lib/sample-series.ts';
import { moved, sampleSite, STALE, weeksFor } from '../js/lib/sample-site.ts';
import { listWarnings, Refused, step, worked } from '../js/lib/sample-warnings.ts';
import { END, PARTS, script } from '../scripts/sample-site.js';

const file = new URL('./fixtures/sample-warnings.json', import.meta.url);
const WEEK = 7 * 24 * 3_600_000;

const PEOPLE = [
  { user_id: 'eng', name: 'eng', role: 'engineer' },
  { user_id: 'eng2', name: 'eng2', role: 'engineer' },
  { user_id: 'admin', name: 'admin', role: 'admin' },
  { user_id: 'viewer', name: 'viewer', role: 'viewer' },
];

// [the warning (0 the oldest), who, the step, its body]: in one go, each on what the last left.
const STEPS = [
  [0, 'eng', 'acknowledge', { note: 'On it' }],
  [0, 'eng', 'acknowledge', {}],
  [0, 'eng', 'reopen', {}],
  [1, 'eng', 'assignee', { user_id: 'eng2', note: 'Your line' }],
  [1, 'eng', 'assignee', { user_id: 'eng2' }],
  [1, 'eng', 'assignee', { user_id: 'eng2', note: 'Today please' }],
  [1, 'eng', 'assignee', { user_id: 'viewer' }],
  [1, 'eng2', 'resolve', { outcome: 'true_alarm', note: 'Seized' }],
  [1, 'eng', 'resolve', { outcome: 'false_alarm' }],
  [1, 'eng', 'acknowledge', {}],
  [1, 'eng', 'assignee', { user_id: null }],
  [2, 'admin', 'comments', { note: 'Looks like noise' }],
  [2, 'eng', 'comments', { note: '  ' }],
  [2, 'eng', 'resolve', { outcome: 'false_alarm' }],
  [2, 'eng', 'comments', { note: 'Checked the log' }],
  'lists',
  [1, 'eng', 'reopen', { note: 'Came back' }],
  [1, 'eng', 'assignee', { user_id: null }],
  [0, 'admin', 'assignee', { user_id: 'admin' }],
];
const LISTS = [
  '',
  'status=unresolved',
  'status=raised',
  'status=acknowledged',
  'status=resolved',
  'assignee=me',
  'assignee=none',
  'outcome=true_alarm',
  'state=open',
  'state=ended',
  'status=unresolved&assignee=none&state=ended',
  'limit=1&offset=1',
];

const bare = (n) => ({
  id: String(n),
  signal_id: 's',
  started_at: new Date(Date.UTC(2026, 0, 1 + n)).toISOString(),
  ended_at: new Date(Date.UTC(2026, 0, 1 + n, 1)).toISOString(),
  ...{ status: 'raised', acknowledged_at: null, acknowledged_by: null, assignee_id: null, assignee: null },
  ...{ resolved_at: null, resolved_by: null, outcome: null, resolution_note: '' },
  activity: [{ at: '', action: 'raised', actor: null, assignee: null, outcome: null, note: '' }],
  detector_config: {},
});

const kept = (w) => ({
  status: w.status,
  acknowledged: w.acknowledged_at !== null,
  acknowledged_by: w.acknowledged_by,
  assignee: w.assignee,
  resolved: w.resolved_at !== null,
  resolved_by: w.resolved_by,
  outcome: w.outcome,
  resolution_note: w.resolution_note,
  activity: w.activity.map((a) => [a.action, a.actor, a.assignee, a.outcome, a.note]),
});

function workflow() {
  const warnings = [0, 1, 2].map(bare);
  const done = {};
  return STEPS.map((s) => {
    const now = warnings.map((w) => worked(w, done[w.id]));
    if (s === 'lists')
      return {
        as: 'eng2',
        lists: LISTS.map((q) => [q, listWarnings(now, new URLSearchParams(q), 'eng2').map((w) => +w.id)]),
      };
    const [on, as, action, body] = s;
    const me = PEOPLE.find((p) => p.name === as);
    try {
      const next = step(now[on], done[on], action, body, me, PEOPLE, '2026-02-01T00:00:00Z');
      if (next) done[on] = next;
      return { on, as, action, body, status: 200, gives: kept(worked(warnings[on], done[on])) };
    } catch (e) {
      if (!(e instanceof Refused)) throw e;
      return { on, as, action, body, status: e.status, code: e.code };
    }
  });
}

// Readings every 7 seconds with a gap, asked for whole and in buckets of several widths.
function series() {
  const from = Date.UTC(2026, 0, 1);
  const seconds = Array.from({ length: 300 }, (_, i) => i * 7).filter((s) => s < 700 || s > 1100);
  const values = seconds.map((s, i) => ((i * 37) % 101) / 4 + s / 100);
  const stretch = {
    from,
    to: from + 2_200_000,
    t: seconds.map((s, i) => (s - (seconds[i - 1] ?? 0)) * 1000),
    v: values,
  };
  const cases = [
    [0, 2_200_000, 400],
    [0, 2_200_000, 20],
    [3_500, 1_900_250, 17],
    [700_000, 1_100_000, 10],
    [0, 2_093_000, 10],
  ];
  return {
    from: new Date(from).toISOString(),
    seconds,
    values,
    cases: cases.map(([a, b, points]) => ({
      from: a,
      to: b,
      points,
      gives: readSeries([stretch], from + a, from + b, points),
    })),
  };
}

test('steps on warnings, the lists and the buckets are as the fixture the API is held to', () => {
  const now = JSON.parse(JSON.stringify({ steps: workflow(), series: series() }));
  if (process.env.UPDATE_FIXTURES) writeFileSync(file, JSON.stringify(now));
  assert.deepEqual(now, JSON.parse(readFileSync(file, 'utf8')));
});

test('readings that were not recorded for the whole range give nothing, rather than a gap', () => {
  const s = { from: 0, to: 1000, t: [100, 100], v: [1, 2] };
  assert.equal(readSeries([s], 0, 1001, 10), null);
  assert.equal(readSeries([], 0, 1, 10), null);
  assert.equal(readSeries([s], 150, 1000, 10).points.length, 1);
});

describe('dates', () => {
  test('the data ends within the last week at first, and stays put until it is weeks old', () => {
    const now = END + 10.5 * WEEK;
    assert.equal(weeksFor(END, now, null), 10);
    assert.equal(weeksFor(END, now + (STALE - 1) * WEEK, 10), 10);
    assert.equal(weeksFor(END, now + STALE * WEEK, 10), 10 + STALE);
    assert.equal(weeksFor(END, now - 2 * WEEK, 10), 8); // a clock put back: never ahead of now
    assert.equal(weeksFor(END, END - WEEK, null), 0);
  });
  test('times move, nothing else does, and none past now', () => {
    const v = { at: '2026-05-01T06:00:00.000Z', n: 1, tag: 'DC1.2026-05', none: null, list: ['2026-05-31T22:00:00Z'] };
    assert.deepEqual(moved(v, WEEK, Date.parse('2026-06-02T00:00:00Z')), {
      ...{ at: '2026-05-08T06:00:00.000Z', n: 1, tag: 'DC1.2026-05', none: null },
      list: ['2026-06-02T00:00:00.000Z'],
    });
    const said = 'Stuck at 0 l/min for 21.9 h from 2026-05-10T22:00:00+00:00';
    assert.equal(moved(said, WEEK), 'Stuck at 0 l/min for 21.9 h from 2026-05-17T22:00:00+00:00');
  });
});

// ---- the recorded site, through the app's own client ----------------------------------------

const recorded = (part) => {
  const window = {};
  new Function('window', readFileSync(new URL(`../js/page-sample-${part}.js`, import.meta.url), 'utf8'))(window);
  return window.tilesPages[`sample-${part}`];
};
const parts = Object.fromEntries(PARTS.map((p) => [p, recorded(p).make()]));
const user = { name: 'Alex Example', email: 'alex@example.com' };

function memory() {
  const kept = new Map();
  return {
    getItem: (k) => kept.get(k) ?? null,
    setItem: (k, v) => void kept.set(k, v),
    removeItem: (k) => void kept.delete(k),
  };
}

async function open(now, user_ = user) {
  const site = await sampleSite({ part: (name) => Promise.resolve(parts[name]), user: () => user_, now: () => now });
  return { site, id: site.site.id, api: createApiClient({ baseUrl: 'sample:', fetch: site.fetch }) };
}

const refused = (status, code) => (e) => e instanceof ApiError && e.status === status && (!code || e.code === code);

describe('the recorded plant', () => {
  const now = Date.parse('2026-12-24T09:00:00Z');
  beforeEach(() => vi.stubGlobal('window', { localStorage: memory() }));

  test('its files are as the recorder writes them', () => {
    for (const part of PARTS)
      assert.equal(
        script(part, parts[part]),
        readFileSync(new URL(`../js/page-sample-${part}.js`, import.meta.url), 'utf8'),
      );
  });

  test('has no address but example.com', () => {
    for (const part of PARTS)
      for (const [, domain] of JSON.stringify(parts[part]).matchAll(/[\w.+-]+@([\w.-]+\.[a-z]+)/g))
        assert.equal(domain, 'example.com');
  });

  test('every warning opens with its chart, whenever it is opened, and its similar ones', async () => {
    const { api, id } = await open(now);
    const list = await api.warnings.list(id, { limit: 500 });
    assert.equal(list.length, parts.warnings.warnings.length);
    assert.ok(list.every((w) => Date.parse(w.started_at) <= now));
    for (const w of list) {
      const { from, to } = chartRange(w, now);
      const iso = (ms) => new Date(ms).toISOString();
      const s = await api.signals.series(id, w.signal_id, iso(from), iso(to), 400);
      assert.ok(s.points.length > 0 && s.points.length <= 400, w.id);
      assert.ok(s.points.every((p) => Date.parse(p.at) >= from && Date.parse(p.at) < to));
      const detail = await api.warnings.get(id, w.id);
      assert.equal(detail.activity[0].action, 'raised');
      for (const x of (await api.warnings.similar(id, w.id)).similar) assert.ok(list.some((y) => y.id === x.id));
    }
  });

  test('what is done stays for the next visit, dates included, and moves with the plant', async () => {
    const first = await open(now);
    const [w] = await first.api.warnings.list(first.id, { status: 'raised' });
    const done = await first.api.warnings.resolve(first.id, w.id, 'true_alarm', 'Seal worn');
    assert.equal(done.resolved_by, user.name);
    assert.equal(done.resolved_at, new Date(now).toISOString());
    const next = await open(now + WEEK);
    assert.deepEqual(await next.api.warnings.get(next.id, w.id), done);
    const months = await open(now + 10 * WEEK);
    const later = await months.api.warnings.get(months.id, w.id);
    assert.equal(Date.parse(later.resolved_at) - Date.parse(later.started_at), now - Date.parse(w.started_at));
    // How it ended shows among the warnings like it.
    const like = parts.warnings.warnings.find((x) => parts.warnings.similar[x.id].similar.some((y) => y.id === w.id));
    if (like) {
      const s = await next.api.warnings.similar(next.id, like.id);
      assert.equal(s.similar.find((x) => x.id === w.id).outcome, 'true_alarm');
      assert.equal(s.outcomes.true_alarm, 1);
    }
    await assert.rejects(next.api.warnings.resolve(next.id, w.id, 'unknown', ''), refused(409, 'warning.resolved'));
  });

  test('blocked storage: it works until the page is left', async () => {
    vi.stubGlobal('window', {});
    const { api, id } = await open(now);
    const [w] = await api.warnings.list(id, { status: 'raised' });
    await api.warnings.acknowledge(id, w.id);
    assert.equal((await api.warnings.get(id, w.id)).status, 'acknowledged');
  });

  test('saved views are kept here, their names once per page, and shared with nobody', async () => {
    const { api, id } = await open(now);
    const view = { page: 'warnings', name: 'Mine', query: { who: 'me' }, table: null, shared: false };
    const made = await api.views.create(id, view);
    assert.deepEqual([made.name, made.mine, made.owner], ['Mine', true, user.name]);
    await assert.rejects(api.views.create(id, view), refused(409, 'view.name_taken'));
    await assert.rejects(api.views.create(id, { ...view, name: 'Ours', shared: true }), refused(501));
    const again = await open(now);
    assert.deepEqual(await again.api.views.list(id), [made]);
    await again.api.views.remove(id, made.id);
    assert.deepEqual(await api.views.list(id), []);
  });

  test('what was not recorded is refused in words, never answered', async () => {
    const { api, id } = await open(now);
    for (const ask of [
      () => api.sites(),
      () => api.signals.list(id, { q: 'x' }),
      () => api.signals.series(id, parts.plant.signals[0].id, '2020-01-01T00:00:00Z', '2020-02-01T00:00:00Z', 100),
      () => api.reviews.list(id, 'open', {}),
    ])
      await assert.rejects(ask(), (e) => refused(501)(e) && /Tiles server/.test(e.message));
    await assert.rejects(api.warnings.get(id, 'gone'), refused(404, 'warning.not_found'));
  });
});
