// The components the Plant page names before their prediction comes (#654, js/views/remaining-life.ts), on the
// machines the API gives them (api_remaining_life.py): test/fixtures/shared-plc.json's plant, where PLCs
// control several machines.
import { test, vi } from 'vitest';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const now = vi.hoisted(() => ({ signals: [], unread: false }));
vi.mock('../js/views/floor-data.ts', () => ({
  linkedSignals: () => now.signals,
  linksUnread: () => now.unread,
}));
const { claimants } = await import('../js/lib/machine-signals.ts');
const { machinesUnder } = await import('../js/lib/plant.ts');
const { wearParts } = await import('../js/views/remaining-life.ts');

const { graph, owner } = JSON.parse(readFileSync(new URL('./fixtures/shared-plc.json', import.meta.url), 'utf8'));
const signal = (node_id, asset) => ({ id: node_id, tag: node_id, unit: null, node_id, asset, wear_limit: 5 });
const machinesOf = (place) => wearParts({ graph }, place)?.map((p) => p.machine);

test('a shared PLC’s signal is on the machine of its tag’s asset, else on the first', () => {
  const under = new Set(machinesUnder(graph, 'site'));
  // Those whose every machine is in the site's hierarchy.
  const cases = owner.filter((c) => claimants(graph, c.signal).every((m) => under.has(m)));
  assert.ok(cases.length > 20);
  for (const { signal: node, asset, machine } of cases) {
    now.signals = [signal(node, asset)];
    assert.deepEqual(machinesOf('site'), [graph.nodes[machine].label], `${node} ${asset}`);
  }
});

test('of the machines under the place alone, as the API finds them', () => {
  now.signals = [signal('s-cycle', 'DC-01')];
  assert.deepEqual(machinesOf('m-hf'), [graph.nodes['m-hf'].label]);
});

test('nothing is said of what wears until the whole catalogue is read', () => {
  now.signals = [];
  now.unread = true;
  assert.equal(wearParts({ graph }, 'site'), null);
  now.unread = false;
  assert.deepEqual(wearParts({ graph }, 'site'), []);
});
