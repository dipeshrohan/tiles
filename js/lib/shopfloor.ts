// The shopfloor view's logic (T5.16), apart from the page: where on the line a warning is (its
// signal's machine in the ontology), the order a shift works through warnings in, the board of
// machines with the worst state of each, and the line that says how things stand.

import type { DetectorInfo, WarningInfo } from './api.ts';
import { incoming, machineByAsset, outgoing, signalByLabel, signalByTag } from './graph-index.ts';
import { ownerOf, watchedBy } from './machine-signals.ts';
import type { Graph, OntologyNode } from './types.ts';
import { t } from './i18n.ts';
import { dateTime, duration, textOrder } from './format.ts';
import { problemOf } from './warning-words.ts';

// How a warning stands on the floor, worst first.
export type FloorState = 'out' | 'new' | 'taken' | 'ok';

export interface FloorItem {
  id: string;
  tag: string; // the signal, or what the local demo detector watches
  problem: string | null; // what is wrong, in plain words; the local demo's tag says it
  machineId: string | null; // the Machine node, when the ontology places it
  machine: string; // its label, or the tag when nothing places it (then `machineId` is null)
  path: string[]; // the hierarchy above the machine, top first, without the site: e.g. Workcenter, Line
  state: FloorState;
  status: WarningInfo['status'];
  out: boolean; // the signal is still out
  startedAt: string | null; // null for the local demo, which counts shots rather than time
  endedAt: string | null;
  assignee: string | null;
  assigneeId: string | null;
  detail: string; // how far out it went, in words
}

const isMachine = (graph: Graph, id: string): boolean => graph.nodes[id]?.type === 'Machine';

// The hierarchy parent (`contains`), if any.
const parentOf = (graph: Graph, id: string): string | null => incoming(graph, id, 'contains')[0] ?? null;

// The machine a node belongs to:
// - a Machine is its own;
// - a Signal is the machine that has it (js/lib/machine-signals.ts, the API's rule: of a PLC that
//   controls several machines, the one its label names; of several, the one whose asset is `asset`,
//   else the first by name);
// - a PLC is its machine's;
// - a Model is the machine it monitors.
// Otherwise, the nearest Machine above it in the hierarchy.
export function machineOf(graph: Graph, id: string, asset?: string | null): string | null {
  const node = graph.nodes[id];
  if (!node) return null;
  if (node.type === 'Machine') return id;
  if (node.type === 'Signal') {
    const machine = ownerOf(graph, id, asset);
    if (machine) return machine;
  }
  if (node.type === 'PLC') {
    const machine = incoming(graph, id, 'controlledBy').find((m) => isMachine(graph, m));
    if (machine) return machine;
  }
  if (node.type === 'Model') {
    const machine = outgoing(graph, id, 'monitors').find((m) => isMachine(graph, m));
    if (machine) return machine;
  }
  const seen = new Set([id]);
  for (let up = parentOf(graph, id); up && !seen.has(up); up = parentOf(graph, up)) {
    if (isMachine(graph, up)) return up;
    seen.add(up);
  }
  return null;
}

// The labels above a node in the hierarchy, top first, leaving out the enterprise and the site
// (the page names the site once).
export function pathOf(graph: Graph, id: string): string[] {
  const path: string[] = [];
  const seen = new Set([id]);
  for (let up = parentOf(graph, id); up && !seen.has(up); up = parentOf(graph, up)) {
    const node = graph.nodes[up];
    if (node && node.type !== 'Site' && node.type !== 'Enterprise') path.unshift(node.label);
    seen.add(up);
  }
  return path;
}

// The Signal node a tag stands for:
// - the signal catalogue's link (`links`: tag to node id);
// - a Signal node whose `tag` property is the tag (made from a mapping suggestion);
// - or one whose label is the tag.
export function nodeForTag(graph: Graph, tag: string, links: ReadonlyMap<string, string>): string | null {
  const linked = links.get(tag);
  if (linked && graph.nodes[linked]) return linked;
  return signalByTag(graph, tag) ?? signalByLabel(graph, tag) ?? null;
}

export function stateOf(w: Pick<WarningInfo, 'status' | 'ended_at'>): FloorState {
  if (w.status === 'resolved') return 'ok';
  if (!w.ended_at) return 'out';
  return w.status === 'raised' ? 'new' : 'taken';
}

const RANK: Record<FloorState, number> = { out: 0, new: 1, taken: 2, ok: 3 };

// The machine a warning is on: its signal's (through its Signal node), else the one its detector
// watches (the asset the API gives with it, matched to a Machine node's `asset` property, else its
// label, as coverage and Warning performance match them). Null when neither places it.
export function machineOfWarning(
  graph: Graph,
  w: Pick<WarningInfo, 'signal_tag' | 'asset'>,
  links: ReadonlyMap<string, string>,
): string | null {
  const node = nodeForTag(graph, w.signal_tag, links);
  const bySignal = node ? machineOf(graph, node, w.asset) : null;
  if (bySignal) return bySignal;
  return w.asset ? (machineByAsset(graph, w.asset) ?? null) : null;
}

// The machines something watches (#654): those an enabled detector's warnings are placed on (as
// machineOfWarning does, by the tag's link, its node's `tag` or label, or the asset), and every machine
// the Coverage counts that detector for. A machine that none watches shows no warnings whatever happens
// to it, so it is never called OK.
export function machinesWatched(
  graph: Graph,
  detectors: readonly DetectorInfo[],
  links: ReadonlyMap<string, string>,
): Set<string> {
  const on = new Set<string>();
  for (const d of detectors) {
    if (!d.enabled) continue;
    const placed = machineOfWarning(graph, { signal_tag: d.signal_tag, asset: d.on_asset }, links);
    if (placed) on.add(placed);
    for (const m of watchedBy(graph, links.get(d.signal_tag) ?? null, d.on_asset)) on.add(m);
  }
  return on;
}

// Where a warning stands in the API's terms, as the floor reads it.
export function placeWarning(
  graph: Graph,
  w: WarningInfo,
  links: ReadonlyMap<string, string>,
  detail: string,
): FloorItem {
  const machineId = machineOfWarning(graph, w, links);
  const machine = machineId ? graph.nodes[machineId] : undefined;
  const signal = nodeForTag(graph, w.signal_tag, links);
  return {
    id: w.id,
    tag: w.signal_tag,
    problem: problemOf(w, signal && graph.nodes[signal]?.label),
    machineId,
    machine: machine?.label ?? w.signal_tag,
    path: machineId ? pathOf(graph, machineId) : [],
    state: stateOf(w),
    status: w.status,
    out: !w.ended_at,
    startedAt: w.started_at,
    endedAt: w.ended_at,
    assignee: w.assignee,
    assigneeId: w.assignee_id,
    detail,
  };
}

// The order a shift works through warnings in:
// - signals still out first;
// - then the ones nobody has taken;
// - then the newest first.
export function floorOrder(a: FloorItem, b: FloorItem): number {
  return (
    RANK[a.state] - RANK[b.state] || (b.startedAt ?? '').localeCompare(a.startedAt ?? '') || a.id.localeCompare(b.id)
  );
}

export interface MachineTile {
  id: string;
  label: string;
  path: string[];
  state: FloorState; // the worst of its warnings; ok without any
  warnings: number;
}

// Every machine of the ontology with the worst state of its open warnings: machines with warnings
// first (worst first), then by where they are (workcenter, line, then name; "Line 2" before
// "Line 10"). The ontology keeps no order of its own between siblings.
export function machineBoard(graph: Graph, items: readonly FloorItem[]): MachineTile[] {
  const open = new Map<string, FloorItem[]>();
  for (const i of items) {
    if (i.machineId === null || i.state === 'ok') continue;
    open.set(i.machineId, [...(open.get(i.machineId) ?? []), i]);
  }
  const machines = Object.values(graph.nodes).filter((n): n is OntologyNode => n.type === 'Machine');
  const tiles = machines.map((m) => {
    const mine = open.get(m.id) ?? [];
    const state = mine.reduce<FloorState>((worst, i) => (RANK[i.state] < RANK[worst] ? i.state : worst), 'ok');
    return { id: m.id, label: m.label, path: pathOf(graph, m.id), state, warnings: mine.length };
  });
  const where = (t: MachineTile) => [...t.path, t.label].join('\u0000');
  const text = textOrder({ numeric: true });
  return tiles.sort((a, b) => RANK[a.state] - RANK[b.state] || text.compare(where(a), where(b)));
}

// The open warnings no machine could be placed for, and the worst of their states: shown as their
// own group ("Not on a machine") rather than left out, so the board never says all is well while
// they are open.
export function unplaced(items: readonly FloorItem[]): { state: FloorState; warnings: FloorItem[] } {
  const warnings = items.filter((i) => i.machineId === null && i.state !== 'ok');
  const state = warnings.reduce<FloorState>((worst, i) => (RANK[i.state] < RANK[worst] ? i.state : worst), 'ok');
  return { state, warnings };
}

// The Shopfloor's board: every machine (machineBoard), and the open warnings no machine is found
// for as a tile of their own (`id` null), placed by its worst state like the machines, worst first,
// ahead of machines in the same state (it needs someone to place them too).
export type BoardTile = Omit<MachineTile, 'id'> & { id: string | null };
export function floorBoard(graph: Graph, items: readonly FloorItem[]): BoardTile[] {
  const tiles: BoardTile[] = machineBoard(graph, items);
  const lost = unplaced(items);
  if (!lost.warnings.length) return tiles;
  const at = tiles.findIndex((tile) => RANK[tile.state] >= RANK[lost.state]);
  const tile: BoardTile = { id: null, label: '', path: [], state: lost.state, warnings: lost.warnings.length };
  return at < 0 ? [...tiles, tile] : [...tiles.slice(0, at), tile, ...tiles.slice(at)];
}

// A card's subtitle: the tag, unless the title already is the tag (a warning on no machine).
export const subtitleOf = (item: Pick<FloorItem, 'machine' | 'tag'>): string | null =>
  item.machine === item.tag ? null : item.tag;

// The page's headline: what needs someone now. `asOf`: when the list was read, if it no longer stands
// as current; then an empty one is not "all clear" (#587), nor unless something is `watched` (#654; null:
// not known yet; 'failed': it couldn't be read), nor while this visit's answers are on their way (`checking`).
export function headline(
  items: readonly FloorItem[],
  asOf: string | null = null,
  watched: boolean | null | 'failed' = null,
  checking = false,
): { tone: 'bad' | 'warn' | 'good' | ''; text: string } {
  const open = items.filter((i) => i.state !== 'ok');
  const out = open.filter((i) => i.state === 'out').length;
  const untaken = open.filter((i) => i.status === 'raised').length;
  if (!open.length && checking) return { tone: '', text: t('floor.checking') };
  if (!open.length && asOf !== null) return { tone: 'warn', text: t('shopfloor.headline.unknown', { at: asOf }) };
  if (!open.length && watched === false) return { tone: 'warn', text: t('shopfloor.headline.unwatched') };
  if (!open.length && watched === 'failed') return { tone: 'warn', text: t('shopfloor.headline.unread') };
  if (!open.length && watched === null) return { tone: '', text: t('shopfloor.headline.none') };
  if (!open.length) return { tone: 'good', text: t('shopfloor.headline.clear') };
  // Of one: taken or not; of more: none, some or all of them.
  const left =
    open.length === 1 ? (untaken ? 'lone' : 'mine') : !untaken ? 'none' : untaken < open.length ? 'some' : 'all';
  return {
    tone: out || untaken ? 'bad' : 'warn',
    text: t('shopfloor.headline.open', { count: open.length, out, untaken, left }),
  };
}

// How long a signal has been out: "Out for 5 min"; from 12 hours (as `when` in warnings.ts), or by a
// clock ahead of this one, since when.
export function outSince(startedAt: string, now: number): string {
  const ago = now - Date.parse(startedAt);
  if (!(ago >= 0 && ago < 12 * 3_600_000))
    return t('shopfloor.outSince', { when: dateTime(startedAt, { zone: false }) });
  return t('shopfloor.outFor', { time: duration(ago < 60_000 ? ago : Math.floor(ago / 60_000) * 60_000) });
}

// ---- the field round (U5.08): how fresh the floor is, said for the line ------------------------

export interface Freshness {
  text: string;
  tone: '' | 'warn';
}

// What the line reads under the headline: when the list is from, and, offline or after a failed
// refresh, that it is old and what happens next. `clock` writes a time as the page does.
export function freshness(
  o: { at: number | null; stale: boolean; offline: boolean; checking?: boolean },
  clock: (t: number) => string,
): Freshness | null {
  // Nothing read yet: never "all clear" when nothing is known.
  if (o.at === null) {
    if (o.offline) return { text: t('shopfloor.fresh.offlineNothing'), tone: 'warn' };
    if (o.stale) return { text: t('shopfloor.fresh.failedNothing'), tone: 'warn' };
    return null;
  }
  const at = clock(o.at);
  if (o.offline)
    return {
      text: t('shopfloor.fresh.offline', { at }),
      tone: 'warn',
    };
  if (o.stale) return { text: t('shopfloor.fresh.stale', { at }), tone: 'warn' };
  if (o.checking) return { text: t('shopfloor.fresh.checking', { at }), tone: '' };
  return { text: t('shopfloor.fresh.updated', { at }), tone: '' };
}

// The high-contrast option for direct light: kept for this browser (the tablet on the line).
export const CONTRAST_KEY = 'floor-contrast';
