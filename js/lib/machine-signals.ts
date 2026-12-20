// A machine's signals, by the rule the API's coverage uses (api/src/tiles_api/coverage.py: `names`,
// `signal_nodes`, `owner`; #540, #565): the Signal nodes it contains itself, and those its PLCs
// emit. A PLC that controls several machines emits all their signals (a die-casting cell's PLC: the
// machine, its holding furnace and vacuum unit), so of a shared PLC's signals a machine has those
// whose label names its asset as a whole token ("HF-01 heater power" is HF-01's, not DC-01's; ST-1
// isn't in "ST-10 tension"), and those whose label names none of the PLC's machines, which stay with
// each of them. test/fixtures/shared-plc.json holds the cases both sides must answer alike.

import { incoming, outgoing } from './graph-index.ts';
import { assetOf } from './recommendations.ts';
import type { Graph } from './types.ts';

const isType = (graph: Graph, id: string, type: string): boolean => graph.nodes[id]?.type === type;

const patterns = new WeakMap<Graph, Map<string, RegExp>>();

// Whether `label` names the machine's asset (its `asset` property, else its label) as a whole
// token: bounded by what isn't a letter or digit, ignoring case.
export function namesAsset(graph: Graph, machine: string, label: string): boolean {
  const node = graph.nodes[machine];
  if (!node) return false;
  let cache = patterns.get(graph);
  if (!cache) patterns.set(graph, (cache = new Map()));
  let pattern = cache.get(machine);
  if (!pattern) {
    const asset = assetOf(node)
      .toLowerCase()
      .replace(/[.*+?^${}()|[\]\\/-]/g, '\\$&');
    pattern = new RegExp(`(?<![0-9a-z])${asset}(?![0-9a-z])`); // i18n-ok
    cache.set(machine, pattern);
  }
  return pattern.test(label.toLowerCase());
}

// The machines a PLC controls, in the graph's order.
const controlled = (graph: Graph, plc: string): string[] =>
  incoming(graph, plc, 'controlledBy').filter((m) => isType(graph, m, 'Machine'));

// Of a PLC's signals, those that are the machine's.
export function plcSignals(graph: Graph, machine: string, plc: string): string[] {
  const sharing = controlled(graph, plc);
  return outgoing(graph, plc, 'emits').filter((s) => {
    if (!isType(graph, s, 'Signal')) return false;
    if (sharing.length < 2) return true;
    const label = graph.nodes[s]?.label ?? '';
    const named = sharing.filter((m) => namesAsset(graph, m, label));
    return !named.length || named.includes(machine);
  });
}

// The machine's Signal nodes: those it contains, and those of its PLCs that are its; by id.
export function machineSignals(graph: Graph, machine: string): string[] {
  const found = new Set(outgoing(graph, machine, 'contains').filter((c) => isType(graph, c, 'Signal')));
  for (const plc of outgoing(graph, machine, 'controlledBy')) {
    for (const s of plcSignals(graph, machine, plc)) found.add(s);
  }
  return [...found].sort();
}

// The machines that have a Signal node, by name as the API lists them (its label in lower case,
// then its id, by code point).
export function claimants(graph: Graph, signal: string): string[] {
  if (!isType(graph, signal, 'Signal')) return [];
  const candidates = new Set(incoming(graph, signal, 'contains'));
  for (const plc of incoming(graph, signal, 'emits')) for (const m of controlled(graph, plc)) candidates.add(m);
  const key = (m: string) => [graph.nodes[m]?.label.toLowerCase() ?? '', m] as const;
  const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
  return [...candidates]
    .filter((m) => isType(graph, m, 'Machine') && machineSignals(graph, m).includes(signal))
    .sort((a, b) => {
      const [la, ia] = key(a);
      const [lb, ib] = key(b);
      return cmp(la, lb) || cmp(ia, ib);
    });
}

// The one machine a Signal node is placed on: of those that have it (several when its label names
// none of its shared PLC's machines), the one whose asset is `asset` (its catalogue tag's, or the
// warning's), else the first.
export function ownerOf(graph: Graph, signal: string, asset?: string | null): string | null {
  const machines = claimants(graph, signal);
  const wanted = asset?.trim();
  const named = wanted
    ? machines.find((m) => {
        const node = graph.nodes[m];
        return node !== undefined && assetOf(node) === wanted;
      })
    : undefined;
  return named ?? machines[0] ?? null;
}
