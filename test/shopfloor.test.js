// The shopfloor view's logic (T5.16): placing a warning on its machine, the order a shift works
// through them, the machine board and the headline.
import { test } from 'vitest';
import assert from 'node:assert/strict';
import { workingGraph } from '../js/lib/ontology.ts';
import { seedOntology } from '../js/lib/data.ts';
import {
  floorBoard,
  freshness,
  floorOrder,
  headline,
  machineBoard,
  machineOf,
  machinesWatched,
  nodeForTag,
  outSince,
  pathOf,
  placeWarning,
  stateOf,
  subtitleOf,
  unplaced,
} from '../js/lib/shopfloor.ts';

const graph = workingGraph(seedOntology());

const warning = (over = {}) => ({
  id: 'w1',
  detector_id: 'd1',
  detector: 'friction',
  signal_id: 's1',
  signal_tag: 'dc02.velocity',
  asset: null,
  started_at: '2026-10-09T10:00:00Z',
  last_at: '2026-10-09T10:05:00Z',
  ended_at: null,
  side: 'above',
  peak: 3,
  baseline: 1,
  threshold: 2,
  readings: 4,
  status: 'raised',
  acknowledged_at: null,
  acknowledged_by: null,
  assignee_id: null,
  assignee: null,
  resolved_at: null,
  resolved_by: null,
  outcome: null,
  resolution_note: '',
  ...over,
});

test('a machine is watched by an enabled detector whose warnings would be on it (#654)', () => {
  const on = (signal_tag, on_asset = null, enabled = true) => ({
    id: signal_tag,
    name: 'd',
    signal_tag,
    on_asset,
    enabled,
  });
  const links = new Map([['dc02.velocity', 'sig-vel']]);
  const watched = (...d) => [...machinesWatched(graph, d, links)];
  assert.deepEqual(watched(on('dc02.velocity'), on('dc02.velocity')), ['m-dc02']); // its tag is linked
  assert.deepEqual(watched(on('a.model.output', 'Tab Welder W-03')), ['m-weld03']); // no node: by its asset
  assert.deepEqual(watched(on('dc02.velocity', null, false)), []); // stopped
  assert.deepEqual(watched(on('nowhere')), []);
  // A tag no link places: its warnings go by a node's `tag` or label, so the machine is watched too.
  const g = structuredClone(graph);
  g.nodes['sig-power'].props.tag = 'w03.power';
  const byNode = (tag) => [...machinesWatched(g, [on(tag)], new Map())];
  assert.deepEqual(byNode('w03.power'), ['m-weld03']);
  assert.deepEqual(byNode(g.nodes['sig-vel'].label), ['m-dc02']);
  for (const tag of ['w03.power', g.nodes['sig-vel'].label])
    assert.deepEqual(byNode(tag), [placeWarning(g, warning({ signal_tag: tag }), new Map(), '').machineId]);
});

test('a signal belongs to the machine its PLC controls; a model to the machine it monitors', () => {
  assert.equal(machineOf(graph, 'sig-vel'), 'm-dc02');
  assert.equal(machineOf(graph, 'sig-power'), 'm-weld03');
  assert.equal(machineOf(graph, 'plc-cut'), 'm-cut01');
  assert.equal(machineOf(graph, 'mdl-friction'), 'm-dc02');
  assert.equal(machineOf(graph, 'm-dc02'), 'm-dc02');
  assert.equal(machineOf(graph, 'ln-dc1'), null); // above the machines
  assert.equal(machineOf(graph, 'nope'), null);
});

test('a node under a machine in the hierarchy belongs to it', () => {
  const g = structuredClone(graph);
  g.nodes['sig-x'] = { id: 'sig-x', type: 'Signal', label: 'Loose tag', props: {} };
  g.edges['e-x'] = { id: 'e-x', from: 'm-cut01', rel: 'contains', to: 'sig-x' };
  assert.equal(machineOf(g, 'sig-x'), 'm-cut01');
});

test('a cycle in the hierarchy ends the search rather than looping', () => {
  const g = structuredClone(graph);
  g.nodes['a'] = { id: 'a', type: 'Signal', label: 'a', props: {} };
  g.nodes['b'] = { id: 'b', type: 'Cell', label: 'b', props: {} };
  g.edges['ab'] = { id: 'ab', from: 'a', rel: 'contains', to: 'b' };
  g.edges['ba'] = { id: 'ba', from: 'b', rel: 'contains', to: 'a' };
  assert.equal(machineOf(g, 'a'), null);
  assert.deepEqual(pathOf(g, 'a'), ['b']);
});

test('the path above a machine leaves out the site', () => {
  assert.deepEqual(pathOf(graph, 'm-dc02'), ['Housing Casting', 'Die-cast Line 1']);
  assert.deepEqual(pathOf(graph, 'site-nk'), []);
});

test("a tag's node: the catalogue's link, then a Signal node's tag property, then its label", () => {
  const g = structuredClone(graph);
  g.nodes['sig-vel'].props.tag = 'dc02.velocity';
  assert.equal(nodeForTag(g, 'dc02.velocity', new Map()), 'sig-vel');
  assert.equal(nodeForTag(g, 'dc02.velocity', new Map([['dc02.velocity', 'sig-pm']])), 'sig-pm');
  // A link to a node the ontology no longer has falls back to the tag.
  assert.equal(nodeForTag(g, 'dc02.velocity', new Map([['dc02.velocity', 'gone']])), 'sig-vel');
  assert.equal(nodeForTag(g, 'Metal pressure', new Map()), 'sig-pm');
  assert.equal(nodeForTag(g, 'unknown', new Map()), null);
});

test('a warning is placed on its machine, or named by its tag when nothing places it', () => {
  const links = new Map([['dc02.velocity', 'sig-vel']]);
  const placed = placeWarning(graph, warning(), links, 'Peak 3');
  assert.equal(placed.machine, 'Die-caster DC-02');
  assert.equal(placed.machineId, 'm-dc02');
  assert.deepEqual(placed.path, ['Housing Casting', 'Die-cast Line 1']);
  assert.equal(placed.state, 'out');
  assert.equal(placed.detail, 'Peak 3');
  const loose = placeWarning(graph, warning({ signal_tag: 'line9.temp' }), links, '');
  assert.equal(loose.machine, 'line9.temp');
  assert.equal(loose.machineId, null);
  assert.deepEqual(loose.path, []);
});

test("a warning its signal can't place goes on its detector's machine: the asset property, else the label (H-04)", () => {
  const g = structuredClone(graph);
  g.nodes['m-dc02'].props.asset = 'DC-02';
  const links = new Map();
  // No Signal node for the tag: placed by the asset the API gives (the detector's).
  const byAsset = placeWarning(g, warning({ signal_tag: 'dc02.plunger_friction', asset: 'DC-02' }), links, '');
  assert.equal(byAsset.machineId, 'm-dc02');
  assert.equal(byAsset.machine, 'Die-caster DC-02');
  assert.deepEqual(byAsset.path, ['Housing Casting', 'Die-cast Line 1']);
  // A machine without an `asset` property is matched by its label, exactly as written.
  const byLabel = placeWarning(g, warning({ signal_tag: 'x.y', asset: 'Tab Welder W-03' }), links, '');
  assert.equal(byLabel.machineId, 'm-weld03');
  assert.equal(placeWarning(g, warning({ signal_tag: 'x.y', asset: 'dc-02' }), links, '').machineId, null); // exact
  // The signal's own node wins over the asset.
  const both = placeWarning(g, warning({ asset: 'Tab Welder W-03' }), new Map([['dc02.velocity', 'sig-vel']]), '');
  assert.equal(both.machineId, 'm-dc02');
  // Neither: not on a machine.
  assert.equal(placeWarning(g, warning({ signal_tag: 'x.y', asset: 'Nowhere' }), links, '').machineId, null);
});

test("warnings no machine is found for are their own group, never left out; the tag isn't repeated (H-04)", () => {
  const links = new Map([['dc02.velocity', 'sig-vel']]);
  const place = (over) => placeWarning(graph, warning(over), links, '');
  const items = [
    place({ id: 'on' }),
    place({ id: 'lost', signal_tag: 'dc01.plunger_friction', ended_at: '2026-10-09T10:10:00Z' }),
    place({ id: 'lost-out', signal_tag: 'dc01.other' }),
    place({ id: 'lost-done', signal_tag: 'dc01.done', status: 'resolved' }),
  ];
  const lost = unplaced(items);
  assert.deepEqual(
    lost.warnings.map((i) => i.id),
    ['lost', 'lost-out'],
  );
  assert.equal(lost.state, 'out');
  assert.deepEqual(unplaced([place({ id: 'on' })]), { state: 'ok', warnings: [] });
  // Placed: the machine is the title and the tag its subtitle; unplaced: the tag is the title alone.
  assert.equal(subtitleOf(items[0]), 'dc02.velocity');
  assert.equal(subtitleOf(items[1]), null);
});

test('the board puts the not-on-a-machine tile by its worst state, not always first (H-04)', () => {
  const links = new Map([['dc02.velocity', 'sig-vel']]);
  const place = (over) => placeWarning(graph, warning(over), links, '');
  const back = '2026-10-09T10:10:00Z';
  const ids = (tiles) => tiles.slice(0, 3).map((tile) => [tile.id, tile.state]);
  // Every unplaced warning taken (amber): after the machine with a signal still out (red).
  const taken = floorBoard(graph, [
    place({ id: 'on' }),
    place({ id: 'lost', signal_tag: 'x.y', status: 'acknowledged', ended_at: back }),
  ]);
  assert.deepEqual(ids(taken), [
    ['m-dc02', 'out'],
    [null, 'taken'],
    [taken[2].id, 'ok'],
  ]);
  assert.equal(taken.length, Object.values(graph.nodes).filter((n) => n.type === 'Machine').length + 1);
  // Still out: first, ahead of a machine in the same state.
  const out = floorBoard(graph, [place({ id: 'on' }), place({ id: 'lost', signal_tag: 'x.y' })]);
  assert.deepEqual(ids(out).slice(0, 2), [
    [null, 'out'],
    ['m-dc02', 'out'],
  ]);
  // None unplaced: the machines alone.
  assert.ok(floorBoard(graph, [place({ id: 'on' })]).every((tile) => tile.id !== null));
  // No machines: the tile alone.
  assert.deepEqual(
    floorBoard({ nodes: {}, edges: {} }, [place({ id: 'lost', signal_tag: 'x.y' })]).map((t) => t.id),
    [null],
  );
});

test("a warning's state: out while its signal is, then new until someone takes it", () => {
  assert.equal(stateOf({ status: 'raised', ended_at: null }), 'out');
  assert.equal(stateOf({ status: 'acknowledged', ended_at: null }), 'out');
  assert.equal(stateOf({ status: 'raised', ended_at: '2026-10-09T10:10:00Z' }), 'new');
  assert.equal(stateOf({ status: 'acknowledged', ended_at: '2026-10-09T10:10:00Z' }), 'taken');
  assert.equal(stateOf({ status: 'resolved', ended_at: null }), 'ok');
});

test('the floor works through signals still out, then untaken warnings, newest first', () => {
  const links = new Map();
  const place = (over) => placeWarning(graph, warning(over), links, '');
  const back = '2026-10-09T11:00:00Z';
  const taken = place({ id: 'taken', status: 'acknowledged', ended_at: back, started_at: '2026-10-09T12:00:00Z' });
  const oldNew = place({ id: 'old-new', ended_at: back, started_at: '2026-10-09T08:00:00Z' });
  const newNew = place({ id: 'new-new', ended_at: back, started_at: '2026-10-09T09:00:00Z' });
  const out = place({ id: 'out', status: 'acknowledged', started_at: '2026-10-09T07:00:00Z' });
  assert.deepEqual(
    [taken, oldNew, newNew, out].sort(floorOrder).map((i) => i.id),
    ['out', 'new-new', 'old-new', 'taken'],
  );
});

test('the board has every machine, those with warnings first, each with its worst state', () => {
  const links = new Map([
    ['dc02.velocity', 'sig-vel'],
    ['weld.power', 'sig-power'],
  ]);
  const items = [
    placeWarning(graph, warning({ id: 'a', status: 'acknowledged', ended_at: '2026-10-09T10:10:00Z' }), links, ''),
    placeWarning(graph, warning({ id: 'b' }), links, ''),
    placeWarning(
      graph,
      warning({ id: 'c', signal_tag: 'weld.power', status: 'acknowledged', ended_at: '2026-10-09T10:10:00Z' }),
      links,
      '',
    ),
  ];
  const tiles = machineBoard(graph, items);
  assert.deepEqual(
    tiles.map((t) => [t.label, t.state, t.warnings]),
    [
      ['Die-caster DC-02', 'out', 2],
      ['Tab Welder W-03', 'taken', 1],
      ['Notching Cutter C-01', 'ok', 0],
    ],
  );
  assert.deepEqual(tiles[2].path, ['Electrode', 'Cutting Line 1']);
});

test('the board orders machines by where they are, "Line 2" before "Line 10"', () => {
  const g = { nodes: {}, edges: {} };
  const node = (id, type, label) => (g.nodes[id] = { id, type, label, props: {} });
  const edge = (from, to) => (g.edges[`${from}-${to}`] = { id: `${from}-${to}`, from, rel: 'contains', to });
  for (const n of [10, 2, 1]) {
    node(`l${n}`, 'Line', `Line ${n}`);
    node(`m${n}`, 'Machine', 'Press');
    edge(`l${n}`, `m${n}`);
  }
  assert.deepEqual(
    machineBoard(g, []).map((t) => t.path[0]),
    ['Line 1', 'Line 2', 'Line 10'],
  );
});

test('the headline says what needs someone', () => {
  const links = new Map();
  const place = (over) => placeWarning(graph, warning(over), links, '');
  assert.deepEqual(headline([], null, true), { tone: 'good', text: 'All clear: no open warnings' });
  // What is watched isn't known yet, or couldn't be read: never green, never "all clear".
  assert.deepEqual(headline([]), { tone: '', text: 'No open warnings' });
  assert.deepEqual(headline([], null, 'failed'), {
    tone: 'warn',
    text: 'No open warnings, but what is watched isn’t known',
  });
  // Read too long ago to stand as current: what was last known, never that all is clear (#587).
  assert.deepEqual(headline([], null, false), {
    tone: 'warn',
    text: 'No open warnings, but no machine is watched',
  });
  // This visit's answers on their way: whatever was known before, an empty list says nothing yet.
  assert.deepEqual(headline([], null, true, true), { tone: '', text: 'Checking again…' });
  assert.deepEqual(headline([], '14:02', true, true), { tone: '', text: 'Checking again…' });
  assert.equal(headline([place({})], '14:02', true, true).tone, 'bad');
  assert.deepEqual(headline([], '14:02'), { tone: 'warn', text: 'Not known now: no open warnings at 14:02' });
  assert.equal(headline([place({})], '14:02').tone, 'bad');
  assert.deepEqual(headline([place({ status: 'acknowledged', ended_at: '2026-10-09T10:10:00Z' })]), {
    tone: 'warn',
    text: '1 warning, taken',
  });
  const back = { ended_at: '2026-10-09T10:10:00Z' };
  const taken = { status: 'acknowledged', ...back };
  const said = (...of) => headline(of.map((over, i) => place({ id: `w${i}`, ...over }))).text;
  assert.equal(said(back), '1 warning, not taken yet');
  assert.equal(said(back, back), '2 warnings, none taken yet');
  assert.equal(said(back, back, taken), '3 warnings, 2 not taken yet');
  assert.equal(said(taken, taken), '2 warnings, all taken');
  assert.equal(said({ status: 'acknowledged' }), '1 warning, 1 still out, taken');
  assert.deepEqual(headline([place({}), place({ id: 'w2', ended_at: '2026-10-09T10:10:00Z' })]), {
    tone: 'bad',
    text: '2 warnings, 1 still out, none taken yet',
  });
});

test('the line reads how fresh the floor is: offline, after a failed refresh, or up to date', () => {
  const clock = () => '14:02';
  assert.equal(freshness({ at: null, stale: false, offline: false }, clock), null);
  // Nothing read yet is never all clear.
  assert.match(freshness({ at: null, stale: true, offline: true }, clock).text, /^Offline: the warnings can’t be read/);
  assert.match(freshness({ at: null, stale: true, offline: false }, clock).text, /could not be read: trying again/);
  assert.deepEqual(freshness({ at: 1, stale: false, offline: false }, clock), {
    text: 'Updated 14:02; refreshes every 30 seconds',
    tone: '',
  });
  assert.deepEqual(freshness({ at: 1, stale: false, offline: false, checking: true }, clock), {
    text: `As of ${clock(1)}: checking again`,
    tone: '',
  });
  assert.deepEqual(freshness({ at: 1, stale: true, offline: false }, clock), {
    text: 'As of 14:02: the last refresh failed, trying again in 30 seconds',
    tone: 'warn',
  });
  const off = freshness({ at: 1, stale: true, offline: true }, clock);
  assert.equal(off.tone, 'warn');
  assert.match(off.text, /^Offline: as of 14:02\. Taking and resolving wait for the network/);
});

test('how long a signal has been out reads as a length of time, or since when', async () => {
  const now = Date.parse('2026-10-09T12:00:00Z');
  const ago = (ms) => outSince(new Date(now - ms).toISOString(), now);
  assert.equal(ago(90_000), 'Still out for 1 min');
  assert.equal(ago(2 * 3_600_000 + 10 * 60_000), 'Still out for 2 h 10 min');
  assert.match(ago(30 * 3_600_000), /^Still out since 8 Oct 2026/);
  assert.match(ago(-60_000), /^Still out since 9 Oct 2026/); // the other clock is ahead
});
