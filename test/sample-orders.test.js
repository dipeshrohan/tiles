// The sample site's work orders (#654, js/lib/sample-orders.ts): the one Tiles drafts itself, and what
// people do to them. test/fixtures/sample-orders.json holds both, and the API must do the same
// (api/tests/test_sample_site.py).
// Regenerate: UPDATE_FIXTURES=1 npx vitest run test/sample-orders.test.js, then npm run format.
import { beforeEach, describe, test, vi } from 'vitest';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { createApiClient } from '../js/lib/api.ts';
import { drafted, draftsOf, exported, lastRun, listOrders, shownOrder, stepped } from '../js/lib/sample-orders.ts';
import { clockOf, KEY, mover, sampleSite } from '../js/lib/sample-site.ts';
import { Refused } from '../js/lib/sample-warnings.ts';
import { END, fileOf } from '../scripts/sample-site.js';

const HOUR = 3_600_000;
const KEPT = `tiles:${KEY}`; // as js/lib/store.ts keeps it
const NOW = Date.parse('2026-03-10T06:00:00Z');
const iso = (hours) => new Date(NOW + hours * HOUR).toISOString();

// What remaining life says of each component: [tag, unit, level, limit, hours to it, earliest, latest,
// hours since its latest reading, the next planned stop in hours, its reason].
const COMPONENTS = [
  ['p.bar', 'bar', 19.555, 36, 1127.65714, 773.882353, 2466.75, 1, 46.5, 'Weekly planned maintenance'],
  ['p.now', null, 1000.125, 1000, 0, 0, 0, 2, null, null], // there already
  ['p.soon', '°C', 0.00001234567, 1234567, 47, 30.5, null, 1, 40, ''], // or never; a stop without a reason
  ['p.even', 'mm', 99.99995, 0.5, 60, null, null, 12, null, null], // two days from now; to the even digit
  ['p.late', 'mm', null, 5, 1500, 1400, 1600, 100, null, null], // from now, not from its latest reading
  ['p.far', 'mm', 1, 5, 1500, 1400, 1600, 1, null, null],
  ['p.never', 'mm', 1, 5, null, null, null, 1, null, null],
].map(([tag, unit, level, limit, hours, earliest, latest, ago, stop, reason]) => ({
  machine: 'm1',
  machine_label: 'Press 1',
  node_id: tag,
  component: tag.slice(2),
  ...{ tag, signal_id: tag, unit, limit, direction: 'up', verdict: 'wearing', level, slope_per_day: 1 },
  ...{ hours_to_limit: hours, hours_earliest: earliest, hours_latest: latest, end: iso(-ago) },
  window:
    stop === null ? null : { id: tag, asset: null, starts_at: iso(stop), ends_at: iso(stop + 2), reason: reason ?? '' },
  ...{ window_needed: true, window_safe: null },
}));

const PEOPLE = Object.fromEntries(['eng', 'eng2'].map((id) => [id, { user_id: id, name: id, role: 'engineer' }]));
const SITE = {
  asset: (id) => (id === 'tip' ? 'Welder 1' : null),
  signal: (id) => (id === 'tip' ? { tag: 'w1.tip' } : undefined),
  warning: (id) =>
    id === 'w'
      ? { signal_id: 'f', signal_tag: 'dc1.friction', asset: 'DC-01', started_at: '2026-03-01T10:00:00.250Z' }
      : undefined,
};
// [who, the path after /work-orders, its body]: in one go, each on what the last left. 'w' and 'tip' stand
// for a warning and a component's signal, 'none' for one that isn't there, FILE for the first export's name.
const TITLE = '=HYPERLINK("http://example.com")';
const STEPS = [
  ['eng', '', { source: 'warning', warning_id: 'w', title: 'Check the tip, "today"', priority: 'high' }],
  ['eng', '', { source: 'warning', warning_id: 'w', title: 'Again' }],
  ['eng', '', { source: 'warning', title: 'Which?' }],
  ['eng', '', { source: 'warning', warning_id: 'none', title: 'Which?' }],
  ['eng', '', { source: 'remaining_life', title: 'Which?' }],
  ['eng', '', { source: 'remaining_life', signal_id: 'none', title: 'Which?' }],
  ['eng', '/1/approve', {}],
  ['eng2', '/9/approve', {}],
  ['eng2', '/1/outcome', { outcome: 'done' }],
  ['eng2', '/1/approve', {}],
  ['eng2', '/1/approve', {}],
  [
    'eng2',
    '',
    { source: 'remaining_life', signal_id: 'tip', title: 'Replace the tip', due_at: '2026-04-01T06:00:00Z' },
  ],
  ['eng', '', { source: 'remaining_life', signal_id: 'tip', title: 'Replace the tip' }],
  ['eng', '', { source: 'manual', asset: 'Press 9', title: TITLE, description: '-1+2\nthen look' }],
  ['eng2', '/3/approve', {}],
  ['eng', '/export', {}],
  ['eng', '/export', {}],
  ['eng', '/export', { again: 'nope.csv' }],
  ['eng', '/1/outcome', { outcome: 'not_needed', note: 'Looked at' }],
  ['eng', '/1/cancel', {}],
  ['eng', '/3/cancel', { note: 'Twice' }],
  ['eng', '/export', { again: 'FILE' }],
  ['eng', '/2/cancel', {}],
  ['eng', '', { source: 'manual', title: '' }],
  ['eng', '', { source: 'warning', warning_id: 'w', title: 'Next time' }],
];
const SHOWS = ['open', 'all', 'draft', 'approved', 'exported', 'done', 'cancelled'];

const named = ['number', 'source', 'asset', 'title', 'description', 'priority', 'status', 'drafted_by'];
const keptOf = (o) => Object.fromEntries(named.map((k) => [k, o[k]]));

test('what Tiles drafts, and each step on a work order, is as the fixture the API is held to', () => {
  const tiles = draftsOf([], COMPONENTS, { now: NOW, asset: () => 'P-1' }).map((o) => ({
    ...keptOf(o),
    due_at: o.due_at,
  }));
  let orders = [];
  let file = null;
  const steps = STEPS.map(([as, path, body]) => {
    const at = '2026-03-10T06:00:00.123Z';
    const [, n, action] = path.split('/');
    let gives;
    try {
      if (n === 'export') {
        const made = exported(orders, body.again === 'FILE' ? file : body.again, SITE, at);
        orders = [...made.orders];
        file ??= made.file.name;
        gives = { numbers: made.file.numbers, csv: made.file.csv };
      } else {
        orders = n
          ? stepped(orders, Number(n), action, body, PEOPLE[as], at)
          : drafted(orders, body, SITE, PEOPLE[as], at);
        const o = shownOrder(n ? orders[Number(n) - 1] : orders.at(-1), SITE, as);
        const more = ['mine', 'signal_tag', 'warning_tag', 'approved_by', 'outcome', 'outcome_note'];
        gives = { ...keptOf(o), ...Object.fromEntries(more.map((k) => [k, o[k]])), closed: o.closed_at !== null };
      }
    } catch (e) {
      if (!(e instanceof Refused)) throw e;
      return { as, path, body, status: e.status, code: e.code, params: e.code ? e.params : {} };
    }
    return { as, path, body, status: n ? 200 : 201, gives };
  });
  assert.equal(file, 'tiles-work-orders-20260310-060000-123-1.csv');
  const lists = SHOWS.map((show) => [show, listOrders(orders, show).map((o) => o.number)]);
  const now = JSON.parse(
    JSON.stringify({ now: new Date(NOW).toISOString(), days: 60, components: COMPONENTS, tiles, steps, lists }),
  );
  const fixture = new URL('./fixtures/sample-orders.json', import.meta.url);
  if (process.env.UPDATE_FIXTURES) writeFileSync(fixture, JSON.stringify(now));
  assert.deepEqual(now, JSON.parse(readFileSync(fixture, 'utf8')));
});

test('Tiles drafts no second one while a component’s is open', () => {
  const [first] = draftsOf([], COMPONENTS, { now: NOW, asset: () => null });
  const next = (o) => draftsOf([o], COMPONENTS.slice(0, 1), { now: NOW, asset: () => null }).map((x) => x.number);
  assert.deepEqual(next(first), []);
  assert.deepEqual(next({ ...first, status: 'exported' }), []);
  assert.deepEqual(next({ ...first, status: 'done' }), [2]);
  assert.deepEqual(next({ ...first, source: 'manual' }), [2]);
  // Closed since its job's latest run: the next one drafts another, at that time.
  const ran = (o, now) =>
    draftsOf([{ ...first, ...o }], COMPONENTS.slice(0, 1), { now: lastRun(now), asset: () => null }).map(
      (x) => x.drafted_at,
    );
  const closed = { status: 'cancelled', closed_at: iso(0.1) };
  assert.deepEqual(ran(closed, NOW + 0.2 * HOUR), []);
  assert.deepEqual(ran(closed, NOW + 0.26 * HOUR), [iso(0.25)]);
  assert.deepEqual(ran(closed, NOW + 30 * HOUR), [iso(0.25)]);
});

describe('on the recorded plant', () => {
  beforeEach(() => {
    const kept = new Map();
    vi.stubGlobal('localStorage', {
      getItem: (k) => kept.get(k) ?? null,
      setItem: (k, v) => void kept.set(k, String(v)),
      removeItem: (k) => void kept.delete(k),
    });
  });
  const part = (name) => {
    const window = {};
    new Function('window', readFileSync(fileOf(name), 'utf8'))(window);
    return Promise.resolve(window.tilesPages[`sample-${name}`].make());
  };
  const open = async (now) => {
    const site = await sampleSite({ part, now: () => now, user: () => ({ name: 'Ana', email: 'ana@example.com' }) });
    const api = createApiClient({ baseUrl: 'sample:', fetch: site.fetch, onError: () => {} });
    return { site, id: site.site.id, api, orders: api.workOrders };
  };
  const DAY = 24 * HOUR;

  test('Tiles has drafted one, for DC-03’s plunger, due at the planned stop its machine’s page names', async () => {
    // Whenever it is opened in the weeks the readings stay where they are.
    for (const days of [0.1, 3, 6.5, 13, 27]) {
      localStorage.setItem(KEPT, JSON.stringify({ weeks: 0 }));
      const now = END + days * DAY;
      const { id, api, orders } = await open(now);
      const [o, ...others] = await orders.list(id, 'all');
      assert.deepEqual(others, []);
      assert.deepEqual([o.number, o.status, o.asset, o.signal_tag], [1, 'draft', 'DC-03', 'dc03.plunger_pressure_1st']);
      assert.deepEqual([o.drafted_by, o.mine, o.priority], ['Tiles', false, 'medium']);
      const [c] = (await api.remainingLife(id, 'dc-03')).components;
      assert.equal(o.due_at, c.window.starts_at);
      assert.ok(Date.parse(o.due_at) > now - DAY * 3 && Date.parse(o.drafted_at) <= now);
      assert.match(
        o.description,
        /is at 19\.555 bar, its wear limit 36 bar\. It reaches its wear limit in about 47\.0 days/,
      );
      assert.ok(o.description.includes(c.window.reason));
      assert.deepEqual(await orders.policy(id), { lead_days: 60 });
    }
  });

  test('a person approves it, exports it and closes it; their own drafts wait for someone else', async () => {
    const { id, orders } = await open(END + DAY);
    assert.equal((await orders.approve(id, 1)).approved_by, 'Ana');
    const file = await orders.export(id);
    assert.match(file.csv, /^number,asset,title,.*\r\n1,DC-03,Replace .*,Tiles,Ana\r\n$/);
    assert.deepEqual(await orders.export(id, file.name), file);
    const own = await orders.draft(id, { source: 'manual', title: 'Grease it' });
    assert.deepEqual([own.number, own.mine, own.drafted_by], [2, true, 'Ana']);
    await assert.rejects(orders.approve(id, 2), { status: 403, code: 'work_order.own_draft' });
    await orders.outcome(id, 1, 'done');
    await orders.cancel(id, 2);
    assert.deepEqual(await orders.list(id), []); // nor another by Tiles yet: its job's next run drafts it
    // Kept for the next visit.
    const again = await open(END + 2 * DAY);
    assert.deepEqual(
      (await again.orders.list(id, 'all')).map((o) => [o.number, o.status, o.drafted_by]),
      [
        [3, 'draft', 'Tiles'],
        [2, 'cancelled', 'Ana'],
        [1, 'done', 'Tiles'],
      ],
    );
    await assert.rejects(again.orders.setPolicy(id, 30), { status: 501 });
    await assert.rejects(again.orders.draft(id, { source: 'manual', title: '' }), (e) => e.fields[0].name === 'title');
  });

  test('a day no clock reaches stays as it was typed, and stops no page as the readings move on', async () => {
    const due = ['0202-06-03T06:00:00.000Z', '0999-01-01T00:00:00.000Z', '9999-12-31T22:59:00.000Z'];
    const before = await open(END + DAY);
    for (const due_at of due) await before.orders.draft(before.id, { source: 'manual', title: 'Look', due_at });
    for (const weeks of [7, 60]) {
      const after = await open(END + weeks * 7 * DAY + DAY / 4);
      assert.equal(after.site.weeks, weeks);
      const kept = (await after.orders.list(after.id)).filter((o) => o.source === 'manual');
      assert.equal(kept.length, 3);
      assert.ok(kept.every((o) => Number.isFinite(Date.parse(o.due_at))));
      assert.equal(kept[2].due_at.slice(0, 4), '0202');
      assert.ok((await after.api.warnings.list(after.id, {})).length);
    }
  });

  test('what was kept and can’t be read is left out; the rest stays, and every page opens', async () => {
    const good = await open(END + DAY);
    await good.orders.approve(good.id, 1);
    const [w] = await good.api.warnings.list(good.id, {});
    await good.api.warnings.acknowledge(good.id, w.id);
    await good.api.views.create(good.id, { page: 'warnings', name: 'Mine', query: {}, table: null, shared: false });
    const kept = JSON.parse(localStorage.getItem(KEPT));
    const [order] = kept.orders;
    const broken = ['x', 5, null, true, { a: 1 }, [null], [{}], [[]], ['x']];
    const reads = async (o) => {
      localStorage.setItem(KEPT, typeof o === 'string' ? o : JSON.stringify(o));
      const site = await open(END + 7 * 7 * DAY + DAY / 4); // moved on: every time kept is read
      return {
        orders: (await site.orders.list(site.id, 'all')).map((x) => `${x.number} ${x.status}`),
        taken: (await site.api.warnings.list(site.id, {})).filter((x) => x.status !== 'raised').length,
        views: (await site.api.views.list(site.id)).length,
      };
    };
    const none = { orders: ['1 draft'], taken: 0, views: 0 };
    for (const b of broken) {
      assert.deepEqual(await reads({ ...kept, orders: b }), { orders: ['1 draft'], taken: 1, views: 1 });
      assert.deepEqual(await reads({ ...kept, warnings: b }), { orders: ['1 approved'], taken: 0, views: 1 });
      assert.deepEqual(await reads({ ...kept, views: b }), { orders: ['1 approved'], taken: 1, views: 0 });
      assert.deepEqual(await reads({ ...kept, weeks: b }), { orders: ['1 approved'], taken: 1, views: 1 });
      assert.deepEqual(await reads(b), none);
    }
    // Weeks that are a number, and no date's: every page stopped.
    for (const weeks of [1e5, 1e9, 1e15, 1e300, -1e15, 1.5])
      assert.deepEqual(await reads({ ...kept, weeks }), { orders: ['1 approved'], taken: 1, views: 1 }, `${weeks}`);
    // A warning's steps with a time that isn't one go; the page that would move it on opens.
    const [id, done] = Object.entries(kept.warnings)[0];
    const said = { id: 'x', kind: 'comment', body: '', author: 'Demo User' };
    for (const broken of [
      { ...done, acknowledged_at: 'yesterday' },
      { ...done, acknowledged_at: 5 },
      { ...done, resolved_at: {} },
      { ...done, steps: [{ ...done.steps[0], ...said, at: 'soon' }] },
      { ...done, steps: [{ ...done.steps[0], at: null }] },
    ])
      assert.equal((await reads({ ...kept, warnings: { [id]: broken } })).taken, 0, JSON.stringify(broken));
    // One broken field is enough, and only that order goes; its number isn't given again below another's.
    for (const field of Object.keys(order)) {
      const b = { ...order, number: 2, [field]: field === 'outcome_note' ? null : { a: 1 } };
      assert.deepEqual((await reads({ ...kept, orders: [order, b] })).orders, ['1 approved'], field);
    }
    for (const field of ['drafted_at', 'due_at', 'approved_at', 'exported_at', 'closed_at'])
      assert.deepEqual((await reads({ ...kept, orders: [{ ...order, [field]: 'soon' }] })).orders, ['1 draft'], field);
    await reads({ ...kept, orders: [{ ...order, number: 7 }] });
    const next = await open(END + 7 * 7 * DAY + DAY / 4);
    assert.equal((await next.orders.draft(next.id, { source: 'manual', title: 'Next' })).number, 8);
  });

  test('one from a warning or a component is for its machine', async () => {
    const { id, api, orders } = await open(END + DAY);
    const [w] = await api.warnings.list(id, {});
    const made = await orders.draft(id, { source: 'warning', warning_id: w.id, title: 'Look' });
    assert.deepEqual([made.asset, made.warning_tag, made.warning_started_at], [w.asset, w.signal_tag, w.started_at]);
    const [, c] = (await api.remainingLife(id, 'line-1')).components.concat(
      (await api.remainingLife(id, 'line-2')).components,
    );
    const tip = await orders.draft(id, { source: 'remaining_life', signal_id: c.signal_id, title: 'Tip' });
    assert.equal(tip.asset, c.machine_label.split(' ')[0]);
  });

  test('as the readings move on, what people did follows them, in order, and what is due with the plant', async () => {
    const before = await open(END + DAY);
    await before.orders.approve(before.id, 1);
    await before.orders.draft(before.id, {
      source: 'manual',
      title: 'By 2026-06-03 06:00 UTC',
      description: '2026-06-03 06:00 UTC',
      due_at: '2026-06-03T06:00:00Z',
    });
    const [own, tiles] = await before.orders.list(before.id);
    const now = END + 7 * 7 * DAY + DAY / 4;
    const after = await open(now);
    assert.equal(after.site.weeks, 7);
    const on = mover(clockOf('Europe/Berlin'), 7);
    const [own2, tiles2] = await after.orders.list(before.id);
    assert.equal(Date.parse(tiles2.due_at), on(Date.parse(tiles.due_at)));
    assert.equal(Date.parse(own2.due_at), on(Date.parse(own.due_at)));
    assert.equal(own2.description, own.description); // a person's words stay as written
    const stop = (o) => Date.parse(/stop: (\S+ \S+) UTC/.exec(o.description)[1].replace(' ', 'T') + 'Z');
    assert.equal(stop(tiles2), on(stop(tiles)));
    const times = [tiles2.drafted_at, tiles2.approved_at, own2.drafted_at].map((x) => Date.parse(x));
    assert.deepEqual(
      times,
      times.toSorted((a, b) => a - b),
    );
    assert.ok(times[0] >= after.site.end && times[2] <= now);
  });
});
