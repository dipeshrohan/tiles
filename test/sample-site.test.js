// The sample site (#654) answers as the API does. test/fixtures/sample-warnings.json holds steps on
// three warnings and readings cut into buckets, with what js/lib/sample-warnings.ts and
// js/lib/sample-series.ts give for each, and test/fixtures/sample-signals.json what js/lib/sample-signals.ts
// lists; the API must give the same (api/tests/test_sample_site.py).
// Regenerate: UPDATE_FIXTURES=1 npx vitest run test/sample-site.test.js, then npm run format.
import { beforeEach, describe, test, vi } from 'vitest';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { ApiError, createApiClient } from '../js/lib/api.ts';
import { chartRange } from '../js/lib/warnings.ts';
import { wearPlan } from '../js/lib/wear.ts';
import { packed, unpacked, weekOf } from '../js/lib/sample-pack.ts';
import { readSeries } from '../js/lib/sample-series.ts';
import { clockOf, moved, mover, sampleSite, STALE, weeksFor } from '../js/lib/sample-site.ts';
import { listSignals } from '../js/lib/sample-signals.ts';
import { listWarnings, Refused, step, worked } from '../js/lib/sample-warnings.ts';
import { alike, END, PARTS, script } from '../scripts/sample-site.js';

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
  'signal_id=s', // the three's; the API's test puts its own there
  'signal_id=00000000-0000-0000-0000-000000000000',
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

const GONE = 'gone'; // for a node's label: the signal names a node the ontology no longer has
// A catalogue with one of each: [tag, description, source, its node's label, its badge], and what is asked of it.
const SIGNALS = [
  ['dc01.oil_temp', 'Hydraulic oil', 'import:plant.csv', 'DC-01 oil temperature', 'good'],
  ['dc01.shot.v', 'Plunger speed, 100 % open', 'import:plant.csv', 'Kolbengeschwindigkeit', 'bad'],
  ['dc02.oil_temp', '', 'edge:line-2', null, 'warn'],
  ['mes.dc01.scrap', 'Scrap per shot', 'import:MES', null, 'unknown'],
  ['note', 'Entered by hand: Öl', 'manual', null, null],
  // Only a pattern taken as one finds these: the underscore for any letter, the backslash dropped.
  ['oilXtemp', 'Copied from C:\\temp', 'manual', null, null],
  ['plunger.friction', 'What a model works out', 'model:plunger@1.0.0', null, 'good'],
  ['press.force', 'Linked to a node that is gone', 'edge:line-2', GONE, 'good'],
];
const SEARCHES = [
  ...[
    '',
    'q=OIL',
    'q=%20oil%20',
    'q=oil_temp',
    'q=kolben',
    'q=hydraulic',
    'q=%25',
    'q=100%20%25',
    'q=%C3%B6l',
    'q=nothing',
    'q=%3A%5Ctemp',
    'q=gone',
    'q=press.force',
  ],
  ...['source=edge', 'source=import', 'source=manual', 'linked=yes', 'linked=no'],
  ...['good', 'warn', 'bad', 'unknown', 'unchecked'].map((q) => `quality=${q}`),
  ...[
    'q=dc01&source=import&linked=yes&quality=good',
    'limit=2',
    'limit=2&offset=2',
    'limit=2&offset=9',
    'linked=no&limit=1&offset=1',
  ],
];

test('the signals listed are as the fixture the API is held to', () => {
  const signals = SIGNALS.map(([tag, description, source, node_label, badge]) => ({
    ...{ tag, description, source, node_label: node_label === GONE ? null : node_label },
    ...{ node_id: node_label && `sig-${tag}`, quality: badge && { badge } },
  }));
  const lists = SEARCHES.map((q) => {
    const { total, signals: found } = listSignals(signals, new URLSearchParams(q));
    return [q, total, found.map((s) => s.tag)];
  });
  const now = JSON.parse(JSON.stringify({ signals, lists }));
  const fixture = new URL('./fixtures/sample-signals.json', import.meta.url);
  if (process.env.UPDATE_FIXTURES) writeFileSync(fixture, JSON.stringify(now));
  assert.deepEqual(now, JSON.parse(readFileSync(fixture, 'utf8')));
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
  const clock = clockOf('Europe/Berlin');
  test('times move by weeks on the plant’s clock: a shift starts at 06:00 across a clock change', () => {
    const on = (at, weeks) => new Date(mover(clock, weeks)(Date.parse(at))).toISOString();
    assert.equal(on('2026-05-01T04:00:00Z', 1), '2026-05-08T04:00:00.000Z');
    assert.equal(on('2026-05-01T04:00:00Z', 30), '2026-11-27T05:00:00.000Z'); // 06:00 in winter
    assert.equal(on('2026-03-10T05:00:00Z', 10), '2026-05-19T04:00:00.000Z'); // 06:00 in summer
    for (let weeks = 0; weeks < 110; weeks++)
      for (const at of ['2026-03-10T05:00:00Z', '2026-05-05T04:00:00Z']) {
        const t = mover(clock, weeks)(Date.parse(at));
        assert.equal(new Date(t + clock(t)).toISOString().slice(11, 16), '06:00');
        assert.equal(new Date(t).getUTCDay(), 2);
      }
  });
  test('times move, nothing else does', () => {
    const v = { at: '2026-05-01T06:00:00.000Z', n: 1, tag: 'DC1.2026-05', none: null, list: ['2026-05-31T22:00:00Z'] };
    const on = (t) => Math.min(t + WEEK, Date.parse('2026-06-02T00:00:00Z'));
    assert.deepEqual(moved(v, on), {
      ...{ at: '2026-05-08T06:00:00.000Z', n: 1, tag: 'DC1.2026-05', none: null },
      list: ['2026-06-02T00:00:00.000Z'],
    });
    const said = 'Stuck at 0 l/min for 21.9 h from 2026-05-10T22:00:00+00:00';
    assert.equal(moved(said, on), 'Stuck at 0 l/min for 21.9 h from 2026-05-17T22:00:00+00:00');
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

  test('a new recording is another one, but for the last digits of a model’s output', () => {
    for (const part of PARTS) assert.ok(alike(part, parts[part], structuredClone(parts[part])), part);
    const changed = (part, change) => {
      const data = structuredClone(parts[part]);
      change(data);
      return alike(part, parts[part], data);
    };
    const week = parts['week-dc01'].signals;
    const output = Object.keys(week).find((id) => 'x' in week[id]);
    const tag = Object.keys(week).find((id) => 'd' in week[id] && weekOf(parts['week-dc01'], id).rows.some((r) => r.v));
    const largest = (s) => s.x.reduce((a, v, i) => (Math.abs(v) > Math.abs(s.x[a]) ? i : a), 0);
    const by = (share) => (d) => {
      const s = d.signals[output];
      s.x[largest(s)] *= 1 + share;
    };
    assert.ok(changed('week-dc01', by(1e-14)));
    assert.ok(!changed('week-dc01', by(1e-6)));
    assert.ok(!changed('week-dc01', (d) => (d.signals[tag].d += 1)));
    assert.ok(!changed('week-dc01', (d) => delete d.signals[tag]));
    // When a model's output, read once an hour, was: to the millisecond.
    const read = (d) => Object.values(d.signals).find((s) => s.d > 5 && !d.times[s.t].includes(' '));
    const once = PARTS.find((p) => p.startsWith('hours-') && read(parts[p]));
    const later = (d) =>
      (d.times[read(d).t] = packed(unpacked(d.times[read(d).t]).map((ms, i) => ms + (i === 9 ? 1 : 0))));
    assert.ok(!changed(once, later));
    assert.ok(!changed('hours-dc01', (d) => (d.signals[tag].min = `2${d.signals[tag].min.slice(1)}`)));
    assert.ok(!changed('plant', (d) => (d.signals[0].tag = 'x')));
    assert.ok(!changed('events', (d) => Object.values(d)[0].texts.reverse()));
  });

  test('a warning is raised at the reading that made it, not when the demo was loaded', () => {
    for (const w of parts.warnings.warnings)
      assert.deepEqual(
        w.activity.map((a) => [a.action, a.at]),
        [['raised', w.started_at]],
      );
  });

  test('has no address but example.com', () => {
    for (const part of PARTS)
      for (const [, domain] of JSON.stringify(parts[part]).matchAll(/@([\w.-]+\.[a-z]+)/g))
        assert.equal(domain, 'example.com');
  });

  test('in any week of two years, a warning’s chart was recorded, across clock changes too', async () => {
    const { warnings, readings } = parts.warnings;
    const clock = clockOf('Europe/Berlin');
    for (let weeks = 0; weeks < 105; weeks++) {
      const on = mover(clock, weeks);
      const at = on(END) + 3 * 24 * 3_600_000;
      for (const w of warnings) {
        const { from, to } = chartRange(moved(w, on), at);
        const s = readSeries(readings[w.signal_id], from, to, 400, on);
        assert.ok(s?.points.length, `${w.id} in week ${weeks}`);
        assert.ok(s.points.every((p, i) => !i || s.points[i - 1].at < p.at || s.bucket_s === null));
      }
    }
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

  test('what is done stays for the next visit, and shows among the warnings like it', async () => {
    const first = await open(now);
    // One that another is like: how it ended shows there.
    const { warnings, similar } = parts.warnings;
    const like = warnings.find((x) => similar[x.id].similar.length);
    const w = { id: similar[like.id].similar[0].id };
    const done = await first.api.warnings.resolve(first.id, w.id, 'true_alarm', 'Seal worn');
    assert.equal(done.resolved_by, user.name);
    assert.equal(done.resolved_at, new Date(now).toISOString());
    const next = await open(now + WEEK);
    assert.deepEqual(await next.api.warnings.get(next.id, w.id), done);
    const s = await next.api.warnings.similar(next.id, like.id);
    assert.equal(s.similar.find((x) => x.id === w.id).outcome, 'true_alarm');
    assert.equal(s.outcomes.true_alarm, 1);
    assert.deepEqual(
      s.datasets.map((d) => d.name),
      [1, 2, 3].map((n) => `X-ray results ${like.asset}, month ${n}`),
    );
    await assert.rejects(next.api.warnings.resolve(next.id, w.id, 'unknown', ''), refused(409, 'warning.resolved'));
  });

  test('steps keep their time and words from visit to visit; the plant moved on, they follow it', async () => {
    const DAY = 24 * 3_600_000;
    const day = (n) => Date.parse('2027-01-04T09:00:00Z') + n * DAY;
    const note = 'seen at 2026-12-23T06:12:00Z';
    await open(day(0)); // the plant's dates are set here
    const at = async (n) => {
      const { api, id } = await open(day(n));
      return { api, id, get: (w) => api.warnings.get(id, w.id) };
    };
    const twenty = await at(20);
    const [w] = await twenty.api.warnings.list(twenty.id, { status: 'raised' });
    await twenty.api.warnings.acknowledge(twenty.id, w.id, note);
    const next = await at(21);
    await next.api.warnings.comment(next.id, w.id, note);
    const done = await next.api.warnings.resolve(next.id, w.id, 'true_alarm', note);
    assert.equal(done.acknowledged_at, new Date(day(20)).toISOString());
    assert.equal(done.resolved_at, new Date(day(21)).toISOString());
    assert.deepEqual(await (await at(22)).get(w), done);
    let was = null;
    for (const n of [30, 33, 40, 80, 200]) {
      const { get } = await at(n);
      const later = await get(w);
      const times = [later.started_at, ...later.activity.map((a) => a.at)].map(Date.parse);
      assert.deepEqual(
        times,
        times.toSorted((a, b) => a - b),
        `day ${n}`,
      );
      assert.ok(times.at(-1) <= day(n), `day ${n}`);
      assert.equal(new Set(times.slice(-3)).size > 1, true, `day ${n}: all at one time`);
      assert.deepEqual([later.acknowledged_at, later.resolved_at], [later.activity[1].at, later.activity.at(-1).at]);
      assert.equal(later.resolution_note, note);
      assert.deepEqual(
        later.activity.slice(1).map((a) => a.note),
        [note, note, note],
      );
      if (was?.started_at === later.started_at) assert.deepEqual(later, was, `day ${n}`); // no drift
      was = later;
    }
  });

  test('the one who acts here is this browser’s, in the list of people too', async () => {
    const { api, id } = await open(now);
    assert.ok((await api.members(id)).some((m) => m.name === user.name && m.email === user.email));
  });

  test('recorded answers that can’t be loaded, of another version, and a fault of its own are told apart', async () => {
    const said = async (part) => {
      const site = await sampleSite({
        part: (name) => (name === 'plant' ? Promise.resolve(parts.plant) : part()),
        user: () => user,
        now: () => now,
      });
      const api = createApiClient({ baseUrl: 'sample:', fetch: site.fetch });
      return api.warnings.list(site.site.id, {}).catch((e) => [e.status, e.message]);
    };
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    assert.match((await said(() => Promise.reject(new Error('missing')))).join(), /^503,.*connection/i);
    assert.match((await said(() => Promise.reject(new Error('outdated')))).join(), /^503,.*[Rr]eload/);
    assert.equal(logged.mock.calls.length, 0);
    assert.match((await said(() => Promise.resolve({}))).join(), /^500,.*in Tiles itself/);
    assert.equal(logged.mock.calls.length, 1);
    logged.mockRestore();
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

  test('every signal is listed in the API’s order, its times moved on with the readings', async () => {
    const { api, id } = await open(now);
    const { total, signals } = await api.signals.list(id, { limit: 500 });
    assert.equal(total, parts.plant.signals.length);
    const tags = signals.map((s) => s.tag);
    assert.deepEqual(tags, [...tags].sort());
    const last = Math.max(...signals.map((s) => Date.parse(s.last_at)));
    assert.ok(now - last < WEEK && last <= now);
    for (const s of signals) assert.ok(Date.parse(s.quality.last_at) <= Date.parse(s.quality.checked_at));
    // A time in a report's sentence is within the hours it says it checked.
    const said = signals.flatMap((s) => s.quality.issues.map((i) => [s, / from (\S+)$/.exec(i.message)?.[1]]));
    const dated = said.filter(([, at]) => at);
    assert.ok(dated.length > 0);
    for (const [s, at] of dated) assert.ok(Date.parse(at) >= Date.parse(s.quality.first_at), `${s.tag} ${at}`);
  });
  test('what was not recorded is refused in words, never answered', async () => {
    const { api, id } = await open(now);
    for (const ask of [
      () => api.sites(),
      () => api.signals.suggestions(id),
      () => api.signals.list(id, { sort: 'tag' }),
      () => api.signals.checkQuality(id, [parts.plant.signals[0].id]),
      () => api.signals.update(id, parts.plant.signals[0].id, { unit: 'bar' }),
      () => api.reviews.list(id, 'open', {}),
    ])
      await assert.rejects(ask(), (e) => refused(501)(e) && /Tiles server/.test(e.message));
    await assert.rejects(api.warnings.get(id, 'gone'), refused(404, 'warning.not_found'));
  });

  // ---- the Data explorer ----
  const HOUR = 3_600_000;
  const DAY = 24 * HOUR;
  const iso = (ms) => new Date(ms).toISOString();
  const signal = (tag) => parts.plant.signals.find((s) => s.tag === tag).id;
  const asked = (site, api, id, tag, from, to, points = 900) =>
    api.signals.series(id, signal(tag), iso(from), iso(to), points);

  test('every signal has a chart of its last day, week and month, in at most the points asked for', async () => {
    const { site, api, id } = await open(now);
    for (const s of parts.plant.signals)
      for (const days of [1, 7, 30]) {
        const r = await api.signals.series(id, s.id, iso(site.end - days * DAY), iso(site.end), 900);
        assert.ok(r.points.length <= 900, s.tag);
        assert.ok(r.points.length || typeof s.last_value === 'string' || s.tag.includes('.shot.'), `${s.tag} ${days}`);
        assert.ok(r.points.every((p) => Date.parse(p.at) >= site.end - days * DAY && Date.parse(p.at) < site.end));
      }
  });

  test('a week is every reading, a longer range averages by the hour', async () => {
    const { site, api, id } = await open(now);
    const week = await asked(site, api, id, 'dc01-accumulator-charge.sag', site.end - 7 * DAY, site.end);
    assert.equal(week.bucket_s, null);
    const month = await asked(site, api, id, 'dc01.cycle_time', site.end - 30 * DAY, site.end);
    assert.equal(month.bucket_s, 3600);
    // A signal read once an hour has few enough: each reading at its own time, as on a server.
    const once = await asked(site, api, id, 'dc01-accumulator-charge.sag', site.end - 30 * DAY, site.end);
    assert.equal(once.bucket_s, null);
    const days = once.points.slice(-week.points.length);
    assert.deepEqual(
      days.map((p) => p.at),
      week.points.map((p) => p.at),
    );
    days.forEach((p, i) => assert.ok(Math.abs(p.value - week.points[i].value) < 1e-6));
    assert.deepEqual([once.start, once.end], [iso(site.end - 30 * DAY), iso(site.end)]);
    // By the hour, off the hour: the whole hours, and which they were.
    const from = site.end - 20 * DAY + 10.75 * HOUR;
    const off = await asked(site, api, id, 'dc01.cycle_time', from, from + 3 * HOUR);
    assert.deepEqual([off.start, off.end], [iso(from + HOUR / 4), iso(from + 2.25 * HOUR)]);
    // Before and after everything there is nothing, as on a server.
    for (const from of [site.end + DAY, site.end - 200 * DAY])
      assert.deepEqual((await asked(site, api, id, 'dc01.cycle_time', from, from + DAY)).points, []);
  });

  test('what isn’t kept is refused with why, and a range over which it is answered', async () => {
    const { site, api, id } = await open(now);
    const refusal = async (ask) => {
      const e = await ask().then(
        () => assert.fail('answered'),
        (x) => x,
      );
      assert.equal(e.code, 'sample_range');
      return e;
    };
    const half = 30 * 60_000;
    for (const tag of ['dc01.cycle_time', 'dc01.shot.ph']) {
      const from = site.end - 12 * DAY + 5 * 60_000;
      const { params } = await refusal(() => asked(site, api, id, tag, from, from + half));
      const works = await asked(site, api, id, tag, Date.parse(params.from), Date.parse(params.to));
      assert.ok(works.points.length, tag);
    }
    const check = (tag, days, end = site.end) =>
      api.signals.wearCheck(id, signal(tag), {
        ...wearPlan({ from: iso(end - days * DAY), to: iso(end) }),
        limit: null,
      });
    const { params } = await refusal(() => check('dc01-accumulator-charge.sag', 7));
    assert.equal((Date.parse(params.to) - Date.parse(params.from)) / DAY, 2);
    assert.equal((await check('dc01-accumulator-charge.sag', 2)).verdict, 'wearing');
    await refusal(() => check('dc01-accumulator-charge.sag', 1, site.end - 20 * DAY));
    assert.deepEqual((await refusal(() => check('dc01.shot.ph', 1, site.end - 4 * DAY))).params, {}); // no range has enough
  });

  test('the last week and its wear check are whole in any week, across clock changes too', async () => {
    const clock = clockOf('Europe/Berlin');
    for (let weeks = 0; weeks < 53; weeks += 1) {
      vi.stubGlobal('window', { localStorage: memory() });
      const { site, api, id } = await open(mover(clock, weeks)(END) + DAY);
      const r = await asked(site, api, id, 'dc02.cycle_time', site.end - 7 * DAY, site.end, 5000);
      assert.ok(r.bucket_s === null || r.bucket_s < 3600, `week ${weeks}`);
      const plan = wearPlan({ from: iso(site.end - 2 * DAY), to: iso(site.end) });
      await api.signals.wearCheck(id, signal('dc02.cycle_time'), plan);
    }
  });

  test('the planned stops move on with the readings: the next one is still to come, weeks later', async () => {
    for (const weeks of [0, 6, 30]) {
      vi.stubGlobal('window', { localStorage: memory() });
      const { site, api, id } = await open(now + weeks * 7 * DAY);
      const { components } = await api.remainingLife(id, 'line-2');
      const next = components.flatMap((c) => c.window ?? []);
      assert.ok(next.length, `none in week ${weeks}`);
      for (const w of next) {
        assert.ok(Date.parse(w.ends_at) > site.end, `${w.ends_at} is over`);
        assert.ok(Date.parse(w.starts_at) < site.end + 14 * DAY, `${w.starts_at} is no next stop`);
      }
    }
  });

  test('a time from a link made weeks ago is where the same reading is now', async () => {
    const then = await open(now);
    vi.stubGlobal('window', { localStorage: memory() });
    const later = await open(now + 6 * 7 * DAY);
    assert.ok(later.site.weeks > then.site.weeks);
    assert.equal(later.site.since(then.site.weeks)(then.site.end), later.site.end);
  });
});
