// A shared PLC's signals (#540, #565): test/fixtures/shared-plc.json holds a plant whose PLCs control
// several machines, the signals each machine has, and the machine each signal is placed on (with
// and without its tag's asset), as js/lib/machine-signals.ts gives them; the API's coverage
// (api/src/tiles_api/coverage.py: `signal_nodes`, `owner`) must give the same
// (api/tests/test_coverage.py), and the Plant and Shopfloor pages use them.
// Regenerate: UPDATE_FIXTURES=1 npx vitest run test/shared-plc-parity.test.js, then npm run format.
import { test } from 'vitest';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { claimants, machineSignals, namesAsset, ownerOf, watchedBy } from '../js/lib/machine-signals.ts';
import { machineSheet } from '../js/lib/plant.ts';
import { machineOf, machineOfWarning } from '../js/lib/shopfloor.ts';

const file = new URL('./fixtures/shared-plc.json', import.meta.url);

// A die-casting cell's PLC controls the machine, its holding furnace and vacuum unit; a slitter's
// PLC controls ST-1 and ST-10 (a prefix that isn't a token); a press whose asset has regex
// characters; a PLC with one machine; a signal a machine contains itself.
function plant() {
  const nodes = {};
  const edges = {};
  const node = (id, type, label, props = {}) => (nodes[id] = { id, type, label, props });
  const edge = (from, rel, to) => {
    const id = `e${Object.keys(edges).length + 1}`;
    edges[id] = { id, from, rel, to };
  };
  node('site', 'Site', 'Plant');
  node('line', 'Line', 'Line 1');
  node('m-dc', 'Machine', 'Die-casting machine 1', { asset: 'DC-01' });
  node('m-hf', 'Machine', 'Holding furnace 1', { asset: 'HF-01' });
  node('m-vu', 'Machine', 'VU-01'); // no asset property: its label
  node('plc-cell', 'PLC', 'Cell 1 PLC');
  node('s-shot', 'Signal', 'DC-01 shot pressure');
  node('s-heat', 'Signal', 'HF-01 heater power');
  node('s-heat-lc', 'Signal', 'hf-01 melt temperature'); // any case
  node('s-vac', 'Signal', 'VU-01_vacuum'); // `_` isn't a letter or digit
  node('s-cycle', 'Signal', 'Cell 1 cycle count'); // names none: each machine's
  node('s-both', 'Signal', 'DC-01 to HF-01 ladle time'); // names two: both
  node('s-other', 'Signal', 'DC-02 shot pressure'); // names a machine not on the PLC: each one's
  node('s-prefix', 'Signal', 'DC-011 spare'); // DC-01 isn't a token of DC-011
  node('m-st1', 'Machine', 'Slitter 1', { asset: 'ST-1' });
  node('m-st10', 'Machine', 'Slitter 10', { asset: 'ST-10' });
  node('plc-slit', 'PLC', 'Slitting PLC');
  node('s-st10', 'Signal', 'ST-10 tension');
  node('s-st1', 'Signal', 'st-1 tension');
  node('m-press', 'Machine', 'Press', { asset: 'P1.2 (A)' });
  node('m-press2', 'Machine', 'Press 2', { asset: 'P1x2 (A)' });
  node('plc-press', 'PLC', 'Press PLC');
  node('s-press', 'Signal', 'P1.2 (A) force');
  node('s-press-x', 'Signal', 'P1x2 (A) force'); // `.` is no wildcard
  node('m-solo', 'Machine', 'Saw', { asset: 'SAW-1' });
  node('plc-solo', 'PLC', 'Saw PLC');
  node('s-solo', 'Signal', 'DC-01 coolant'); // one machine on the PLC: its own, whatever it names
  node('s-own', 'Signal', 'Saw blade speed');
  for (const m of ['m-dc', 'm-hf', 'm-vu', 'm-st1', 'm-st10', 'm-press', 'm-press2', 'm-solo'])
    edge('line', 'contains', m);
  edge('site', 'contains', 'line');
  for (const m of ['m-dc', 'm-hf', 'm-vu']) edge(m, 'controlledBy', 'plc-cell');
  for (const s of ['s-shot', 's-heat', 's-heat-lc', 's-vac', 's-cycle', 's-both', 's-other', 's-prefix']) {
    edge('plc-cell', 'emits', s);
  }
  for (const m of ['m-st1', 'm-st10']) edge(m, 'controlledBy', 'plc-slit');
  for (const s of ['s-st10', 's-st1']) edge('plc-slit', 'emits', s);
  for (const m of ['m-press', 'm-press2']) edge(m, 'controlledBy', 'plc-press');
  for (const s of ['s-press', 's-press-x']) edge('plc-press', 'emits', s);
  // Ids that sort against their labels, and a label in lower case: the first by name is by the label
  // in lower case, then the id (Alpha, beta, Omega), not by id nor by the label as written.
  node('z-alpha', 'Machine', 'Alpha', { asset: 'AL-1' });
  node('a-omega', 'Machine', 'Omega', { asset: 'OM-1' });
  node('m-beta', 'Machine', 'beta', { asset: 'BE-1' });
  node('plc-order', 'PLC', 'Order PLC');
  node('s-order', 'Signal', 'Order count'); // names none: each one's
  for (const m of ['z-alpha', 'a-omega', 'm-beta']) edge(m, 'controlledBy', 'plc-order');
  edge('plc-order', 'emits', 's-order');
  // Assets differing only in case: the owner is the one whose asset is the tag's exactly.
  node('m-case-up', 'Machine', 'Furnace A', { asset: 'HF-02' });
  node('m-case-low', 'Machine', 'Furnace B', { asset: 'hf-02' });
  node('plc-case', 'PLC', 'Twin furnace PLC');
  node('s-twin', 'Signal', 'Twin furnace flow');
  for (const m of ['m-case-up', 'm-case-low']) edge(m, 'controlledBy', 'plc-case');
  edge('plc-case', 'emits', 's-twin');
  // Case is ignored as lower() and toLowerCase() do, not casefold(): STRASSE-1 doesn't name Straße-1,
  // nor iz-1 İZ-1 (whose lower case is i + a combining dot).
  node('m-strasse', 'Machine', 'Straße 1', { asset: 'Straße-1' });
  node('m-iz', 'Machine', 'İzmir 1', { asset: 'İZ-1' });
  node('plc-uni', 'PLC', 'Unicode PLC');
  node('s-strasse-up', 'Signal', 'STRASSE-1 temp'); // names none: each one's
  node('s-strasse', 'Signal', 'straße-1 flow'); // names Straße-1
  node('s-iz', 'Signal', 'iz-1 level'); // names none
  node('s-iz-dot', 'Signal', 'İZ-1 level'); // names İZ-1
  for (const m of ['m-strasse', 'm-iz']) edge(m, 'controlledBy', 'plc-uni');
  for (const sig of ['s-strasse-up', 's-strasse', 's-iz', 's-iz-dot']) edge('plc-uni', 'emits', sig);
  edge('m-solo', 'controlledBy', 'plc-solo');
  edge('plc-solo', 'emits', 's-solo');
  edge('m-solo', 'contains', 's-own');
  return { nodes, edges };
}

function cases() {
  const graph = plant();
  const machines = Object.values(graph.nodes)
    .filter((n) => n.type === 'Machine')
    .map((n) => n.id)
    .sort();
  const signals = Object.values(graph.nodes)
    .filter((n) => n.type === 'Signal')
    .map((n) => n.id)
    .sort();
  const assets = [null, '', '  ', 'HF-01', 'VU-01', ' DC-01 ', 'ST-1', 'SAW-1', 'nowhere', 'hf-02', 'HF-02', 'OM-1'];
  const watching = [
    ['s-heat', null], // on a signal of a shared PLC that names one machine
    ['s-cycle', null], // on one naming none: each machine that has it
    [null, 'HF-01'], // on a model's output: by its asset alone
    [null, ' VU-01 '], // a machine known by its label
    [null, 'hf-01'], // not as written
    [null, '  '],
    [null, null],
    ['s-heat', 'DC-01'], // on one machine's signal, with another's asset: both
    ['m-dc', null], // not a signal
  ];
  return {
    graph,
    signal_nodes: Object.fromEntries(machines.map((m) => [m, machineSignals(graph, m)])),
    claimants: Object.fromEntries(signals.map((s) => [s, claimants(graph, s)])),
    owner: signals.flatMap((signal) =>
      assets.map((asset) => ({ signal, asset, machine: ownerOf(graph, signal, asset) })),
    ),
    watched: watching.map(([node, asset]) => ({ node, asset, machines: watchedBy(graph, node, asset) })),
  };
}

test('the fixture is what js/lib/machine-signals.ts gives', () => {
  const now = cases();
  if (process.env.UPDATE_FIXTURES) writeFileSync(file, `${JSON.stringify(now, null, 2)}\n`);
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), JSON.parse(JSON.stringify(now)));
});

// The answers written out, so a fixture regenerated from a broken rule doesn't pass.
test('a shared PLC: each machine has the signals naming it, and those naming none of its machines', () => {
  const { signal_nodes: has } = JSON.parse(readFileSync(file, 'utf8'));
  const common = ['s-cycle', 's-other', 's-prefix'];
  assert.deepEqual(has['m-dc'], ['s-both', 's-shot', ...common].sort());
  assert.deepEqual(has['m-hf'], ['s-both', 's-heat', 's-heat-lc', ...common].sort());
  assert.deepEqual(has['m-vu'], ['s-vac', ...common].sort());
  assert.deepEqual(has['m-st1'], ['s-st1']);
  assert.deepEqual(has['m-st10'], ['s-st10']);
  assert.deepEqual(has['m-press'], ['s-press']);
  assert.deepEqual(has['m-press2'], ['s-press-x']);
  assert.deepEqual(has['m-solo'], ['s-own', 's-solo']);
  assert.deepEqual(has['m-strasse'], ['s-iz', 's-strasse', 's-strasse-up']);
  assert.deepEqual(has['m-iz'], ['s-iz', 's-iz-dot', 's-strasse-up']);
});

test('the first by name: the label in lower case, then the id, not the id or the label as written', () => {
  const { claimants: by } = JSON.parse(readFileSync(file, 'utf8'));
  assert.deepEqual(by['s-order'], ['z-alpha', 'm-beta', 'a-omega']);
  assert.deepEqual(by['s-twin'], ['m-case-up', 'm-case-low']);
});

test('a detector watches the machines that have its signal, and those of its asset as written (#654)', () => {
  const { watched } = JSON.parse(readFileSync(file, 'utf8'));
  const cell = ['m-dc', 'm-hf', 'm-vu'];
  assert.deepEqual(
    watched.map((w) => w.machines),
    [['m-hf'], cell, ['m-hf'], ['m-vu'], [], [], [], ['m-dc', 'm-hf'], []],
  );
});

test('the owner: the asset as written (no other case), a blank asset is none', () => {
  const { owner } = JSON.parse(readFileSync(file, 'utf8'));
  const of = (signal, asset) => owner.find((o) => o.signal === signal && o.asset === asset)?.machine;
  assert.equal(of('s-twin', 'hf-02'), 'm-case-low');
  assert.equal(of('s-twin', 'HF-02'), 'm-case-up');
  assert.equal(of('s-order', 'OM-1'), 'a-omega');
  assert.equal(of('s-order', null), 'z-alpha');
  assert.equal(of('s-order', ''), 'z-alpha');
  assert.equal(of('s-order', '  '), 'z-alpha');
});

// QA's worst case (#580): shared PLCs of 10 machines, 179 signals each, 1,792 signals placed. Before
// the per-PLC memo it took about 1.7 s here; now about 25 ms. The bound leaves CI room.
test('placing every signal of large shared PLCs is quick', () => {
  const nodes = {};
  const edges = {};
  let e = 0;
  const node = (id, type, label, props = {}) => (nodes[id] = { id, type, label, props });
  const edge = (from, rel, to) => (edges[`e${++e}`] = { id: `e${e}`, from, rel, to });
  let n = 0;
  for (let p = 0; n < 1792; p++) {
    node(`plc${p}`, 'PLC', `PLC ${p}`);
    for (let m = 0; m < 10; m++) {
      node(`m${p}-${m}`, 'Machine', `Machine ${p}-${m}`, { asset: `M${p}-${m}` });
      edge(`m${p}-${m}`, 'controlledBy', `plc${p}`);
    }
    for (let s = 0; s < 179 && n < 1792; s++, n++) {
      node(`s${n}`, 'Signal', s % 2 ? `M${p}-${s % 10} reading ${s}` : `Common ${s}`);
      edge(`plc${p}`, 'emits', `s${n}`);
    }
  }
  const g = { nodes, edges };
  const start = performance.now();
  const placed = Object.keys(nodes)
    .filter((id) => nodes[id].type === 'Signal')
    .map((id) => machineOf(g, id));
  const took = performance.now() - start;
  assert.equal(placed.filter(Boolean).length, 1792);
  assert.equal(machineOf(g, 's1'), 'm0-1'); // "M0-1 reading 1"
  assert.ok(took < 400, `took ${took.toFixed(0)} ms`);
});

test('a signal is placed on the machine its tag asset names among those that have it, else the first by name', () => {
  const g = plant();
  assert.equal(ownerOf(g, 's-heat'), 'm-hf');
  assert.equal(ownerOf(g, 's-cycle'), 'm-dc'); // "Die-casting machine 1" first by name
  assert.equal(ownerOf(g, 's-cycle', 'VU-01'), 'm-vu');
  assert.equal(ownerOf(g, 's-cycle', ' HF-01 '), 'm-hf'); // trimmed
  assert.equal(ownerOf(g, 's-cycle', 'nowhere'), 'm-dc');
  assert.equal(ownerOf(g, 's-heat', 'DC-01'), 'm-hf'); // an asset that doesn't have it doesn't move it
  assert.equal(ownerOf(g, 's-st1'), 'm-st1');
  assert.equal(ownerOf(g, 's-own'), 'm-solo');
  assert.equal(ownerOf(g, 'm-dc'), null); // not a signal
  assert.equal(ownerOf(g, 's-cycle', '   '), 'm-dc'); // blank: none
});

test('names the asset as a whole token, in any case', () => {
  const g = plant();
  assert.equal(namesAsset(g, 'm-hf', 'HF-01 heater'), true);
  assert.equal(namesAsset(g, 'm-hf', 'xHF-01 heater'), false);
  assert.equal(namesAsset(g, 'm-hf', 'HF-010 heater'), false);
  assert.equal(namesAsset(g, 'm-st1', 'ST-10 tension'), false);
  assert.equal(namesAsset(g, 'm-press', 'P1x2 (A) force'), false);
  assert.equal(namesAsset(g, 'm-vu', 'line/VU-01/vacuum'), true);
  assert.equal(namesAsset(g, 'nope', 'anything'), false);
});

test('Shopfloor: a shared PLC signal goes to the machine it names, not the first on the PLC (#565)', () => {
  const g = plant();
  assert.equal(machineOf(g, 's-heat'), 'm-hf');
  assert.equal(machineOf(g, 's-vac'), 'm-vu');
  assert.equal(machineOf(g, 's-shot'), 'm-dc');
  const links = new Map([['TAG-HEAT', 's-heat']]);
  assert.equal(machineOfWarning(g, { signal_tag: 'TAG-HEAT', asset: 'DC-01' }, links), 'm-hf');
  assert.equal(machineOfWarning(g, { signal_tag: 'Cell 1 cycle count', asset: 'VU-01' }, new Map()), 'm-vu');
  assert.equal(machineOfWarning(g, { signal_tag: 'Cell 1 cycle count', asset: null }, new Map()), 'm-dc');
});

test("Plant: a machine's sheet lists only its signals of a shared PLC (#565)", () => {
  const g = plant();
  const ids = (sheet) => sheet.plcs.map((p) => [p.plc.id, p.signals.map((s) => s.id).sort()]);
  const common = ['s-cycle', 's-other', 's-prefix'];
  assert.deepEqual(ids(machineSheet(g, 'm-hf')), [['plc-cell', ['s-both', 's-heat', 's-heat-lc', ...common].sort()]]);
  assert.deepEqual(ids(machineSheet(g, 'm-vu')), [['plc-cell', ['s-vac', ...common].sort()]]);
  assert.deepEqual(ids(machineSheet(g, 'm-st1')), [['plc-slit', ['s-st1']]]);
  assert.deepEqual(ids(machineSheet(g, 'm-solo')), [['plc-solo', ['s-solo']]]);
  assert.deepEqual(
    machineSheet(g, 'm-solo').signals.map((s) => s.id),
    ['s-own'],
  );
});

// Answers are kept per graph object (a WeakMap each), never across graphs: a graph with the same ids
// but a machine's asset changed (as applyOp makes a new one) gets its own answers.
test('a new graph gets new answers', () => {
  const first = plant();
  const second = plant();
  // VU-01 is now known as HF-01 too: the furnace's signals are its as well, and VU-01_vacuum names none.
  second.nodes['m-vu'] = { ...second.nodes['m-vu'], props: { asset: 'HF-01' } };
  second.nodes['m-case-low'] = { ...second.nodes['m-case-low'], props: { asset: 'HF-03' } };
  const common = ['s-cycle', 's-other', 's-prefix'];
  assert.deepEqual(machineSignals(first, 'm-vu'), [...common, 's-vac'].sort());
  assert.deepEqual(claimants(first, 's-vac'), ['m-vu']);
  assert.equal(ownerOf(first, 's-twin', 'hf-02'), 'm-case-low');
  assert.deepEqual(machineSignals(second, 'm-vu'), [...common, 's-both', 's-heat', 's-heat-lc', 's-vac'].sort());
  assert.deepEqual(claimants(second, 's-vac'), ['m-dc', 'm-hf', 'm-vu']);
  assert.equal(ownerOf(second, 's-twin', 'hf-02'), 'm-case-up'); // no machine has hf-02 now: the first
  assert.equal(machineOf(second, 's-vac'), 'm-dc');
  // And the first graph's answers are still its own.
  assert.deepEqual(machineSignals(first, 'm-vu'), [...common, 's-vac'].sort());
  assert.equal(machineOf(first, 's-vac'), 'm-vu');
});
