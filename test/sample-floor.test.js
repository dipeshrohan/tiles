// The sample site's answers for the Plant and Shopfloor pages (#654, js/lib/sample-floor.ts), worked out as
// the API does. scripts/sample-answers.js holds the recorded plant's to the API's own in CI; here are
// the rules its data doesn't try: which planned stop is next, what is cut, whose events are planned.
import { test } from 'vitest';
import assert from 'node:assert/strict';
import { coverageOf, lifeOf, timelineOf } from '../js/lib/sample-floor.ts';
import { difference } from '../scripts/sample-answers.js';

const node = (id, type, props = {}) => ({ id, type, label: id.toUpperCase(), props });
const edge = (from, rel, to) => ({ id: `${from}-${rel}-${to}`, from, rel, to });
const graphOf = (nodes, edges) => ({
  nodes: Object.fromEntries(nodes.map((n) => [n.id, n])),
  edges: Object.fromEntries(edges.map((e) => [e.id, e])),
});
const graph = graphOf(
  [
    node('line', 'Line'),
    node('m1', 'Machine', { asset: 'A1' }),
    node('m2', 'Machine'),
    node('plc', 'PLC'),
    ...Array.from({ length: 8 }, (_, i) => node(`s${i}`, 'Signal')),
  ],
  [
    edge('line', 'contains', 'm1'),
    edge('line', 'contains', 'm2'),
    edge('m1', 'controlledBy', 'plc'),
    ...Array.from({ length: 8 }, (_, i) => edge('plc', 'emits', `s${i}`)),
  ],
);
const T = Date.parse('2026-06-01T00:00:00Z');
const H = 3_600_000;
const iso = (hours) => new Date(T + hours * H).toISOString();
const stop = (id, asset, from, to) => ({ id, asset, starts_at: iso(from), ends_at: iso(to), reason: id });
const component = {
  ...{ machine: 'm1', machine_label: 'M1', node_id: 's0', component: 'Tip', signal_id: 'sig0', tag: 't0', unit: 'bar' },
  ...{ limit: 5, direction: 'up', verdict: 'wearing', level: 4, slope_per_day: 1, end: iso(0) },
  ...{ hours_to_limit: 100, hours_earliest: 50, hours_latest: 200 },
};
const machine = (id, over) => ({
  ...{ id, label: id, asset: id, signal_nodes: 0, signals: 0, detectors: 0, models: 0, event_streams: [], missing: [] },
  ...over,
});
const floor = (over) => ({ machines: [], components: [], stops: [], codes: [], detectors: [], models: [], ...over });

test('a place’s coverage is its machines’, counted', () => {
  const data = floor({
    machines: [
      machine('m1', { signals: 2, detectors: 1, event_streams: [{ tag: 'e', kind: 'scrap' }] }),
      machine('m2', { signals: 1, detectors: 1, missing: ['event_stream'] }), // watched, yet not all it needs,
    ],
  });
  const line = coverageOf(data, graph, 'line');
  assert.deepEqual(line.totals, { machines: 2, covered: 1, with_signals: 2, with_detectors: 2, with_events: 1 });
  assert.deepEqual(
    coverageOf(data, graph, 'm2').machines.map((m) => m.id),
    ['m2'],
  );
});

test('the next planned stop is the machine’s or the site’s, not over, and starts before the limit', () => {
  const next = (stops, over = {}, now = T + H) => {
    const [c] = lifeOf(floor({ components: [{ ...component, ...over }], stops }), graph, 'line', now).components;
    return [c.window?.id ?? null, c.window_needed, c.window_safe];
  };
  const [past, others, on, site, late, tooLate] = [
    stop('past', 'A1', -5, 1),
    stop('others', 'A2', 2, 3),
    stop('on', 'A1', 0, 2),
    stop('site', null, 10, 12),
    stop('late', 'A1', 60, 61),
    stop('too-late', 'A1', 100, 101),
  ];
  assert.deepEqual(next([past, on, others, site]), ['on', true, true]);
  assert.deepEqual(next([past, others, site, late]), ['site', true, true]);
  assert.deepEqual(next([late]), ['late', true, false]); // after the earliest it may be reached
  assert.deepEqual(next([past, others, tooLate]), [null, true, null]);
  assert.deepEqual(next([late], { hours_earliest: null }), ['late', true, null]);
  assert.deepEqual(next([site], { hours_to_limit: null }), [null, false, null]);
  assert.deepEqual(next([site], { hours_to_limit: 0 }), [null, false, null]);
});

test('a machine’s timeline: its warnings, events, stops and first six signals, up to 500 of each', async () => {
  const signal = (i, over = {}) => ({
    id: `sig${i}`,
    tag: `t${i}`,
    node_id: `s${i}`,
    event_kind: null,
    asset: null,
    ...over,
  });
  const signals = [
    ...[7, 6, 5, 4, 3, 2, 1, 0].map((i) => signal(i)),
    signal(8, { node_id: null, event_kind: 'downtime', asset: 'A1' }),
    signal(9, { node_id: null, event_kind: 'downtime', asset: 'A2' }),
    signal(10, { node_id: null, event_kind: 'scrap', asset: 'A1' }),
  ];
  const warning = (id, over) => ({
    ...{ id, detector: 'd', signal_id: 'sig0', signal_tag: 't0', started_at: iso(1), ended_at: null },
    ...{ outcome: null, acknowledged_at: null, resolved_at: null, ...over },
  });
  const ask = (over = {}) =>
    timelineOf(
      floor({
        stops: [stop('pm', 'A1', 4, 5), stop('else', 'A2', 0, 9)],
        codes: ['PM'],
        detectors: [{ name: 'mine', on_asset: 'A1' }],
      }),
      {
        ...{ graph, machine: 'm1', from: T, to: T + 10 * H, signals },
        warnings: [
          warning('later', { started_at: iso(3), acknowledged_at: iso(4) }),
          warning('first', {}),
          warning('over', { started_at: iso(-3), ended_at: iso(-1) }),
          warning('other', { signal_id: 'x', detector: 'theirs' }),
          warning('by-asset', { signal_id: 'x', detector: 'mine', started_at: iso(5), resolved_at: iso(6) }),
          warning('after', { started_at: iso(10) }),
        ],
        events: (s) =>
          Promise.resolve(
            s.id === 'sig8'
              ? [
                  [-1, 'BD'],
                  [1, 'BD'],
                  [2, 'PM'],
                  [4, 'BD'],
                  [5, 'BD'],
                  [10, 'BD'],
                ].map(([h, text]) => ({ at: T + h * H, v: null, text }))
              : [{ at: T + 4 * H, v: null, text: 'PM' }],
          ),
        series: (s) => Promise.resolve({ tag: s.tag }),
        ...over,
      },
    );
  const made = await ask();
  assert.deepEqual(
    made.warnings.map((w) => [w.id, w.status]),
    [
      ['first', 'open'],
      ['later', 'acknowledged'],
      ['by-asset', 'resolved'],
    ],
  );
  assert.deepEqual(
    made.events.map((e) => [e.at, e.tag, e.planned]),
    [
      [iso(1), 't8', false],
      [iso(2), 't8', true], // its code
      [iso(4), 't10', false], // scrap never is
      [iso(4), 't8', true], // within the stop
      [iso(5), 't8', false], // as it ends
    ],
  );
  assert.deepEqual(
    made.planned.map((s) => s.id),
    ['pm'],
  );
  assert.deepEqual(
    made.signals.map((s) => s.tag),
    ['t0', 't1', 't2', 't3', 't4', 't5'],
  );
  assert.equal(made.more_signals, true);
  assert.equal(made.more, false);
  assert.deepEqual(made.given_from, {});
  const many = await ask({
    events: (s) =>
      Promise.resolve(
        s.id === 'sig8' ? Array.from({ length: 501 }, (_, i) => ({ at: T + i, v: null, text: 'BD' })) : [],
      ),
  });
  // The latest ones, and from when.
  assert.equal(many.events.length, 500);
  assert.equal(many.events.at(-1).at, new Date(T + 500).toISOString());
  assert.deepEqual(many.given_from, { events: new Date(T + 1).toISOString() });
  assert.equal(many.more, true);
  assert.equal(await ask({ machine: 'line' }), null);
});

test('the check tells an answer that differs from one that is the same', () => {
  const a = { id: 'a', at: '2026-06-01T00:00:00Z', v: 1, list: [1, 2] };
  assert.equal(difference(a, { ...a, at: '2026-06-01T00:00:00.000Z', v: 1 + 1e-9 }), '');
  assert.match(difference(a, { ...a, id: 'b' }), /\.id/);
  assert.match(difference(a, { ...a, v: 1.001 }), /\.v/);
  assert.match(difference(a, { ...a, list: [1] }), /list/);
  assert.match(difference(a, { ...a, at: '2026-06-01T01:00:00Z' }), /at/);
  assert.match(difference(a, { ...a, more: true }), /more/);
});
