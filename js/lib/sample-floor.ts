// What the sample site answers for the Plant and Shopfloor pages (#654), worked out from its recorded parts
// as the API does: a place's coverage (coverage.py), its components' remaining life with the next planned
// stop (api_remaining_life.py) and a machine's timeline (api_timeline.py). scripts/sample-site.js --check
// holds each to the API's own answers.
import { assetOf } from './graph-index.ts';
import type {
  ComponentLife,
  Coverage,
  DetectorInfo,
  MachineCoverage,
  MachineTimeline,
  ModelInfo,
  PlannedStop,
  RemainingLife,
  SignalInfo,
  WarningDetail,
} from './api.ts';
import { machinesUnder } from './plant.ts';
import { machineSignals } from './machine-signals.ts';
import type { Judged } from './sample-performance.ts';
import type { Reading } from './sample-series.ts';
import type { Graph } from './types.ts';

export type Stop = Pick<PlannedStop, 'id' | 'asset' | 'starts_at' | 'ends_at' | 'reason'>;
export interface FloorData {
  machines: MachineCoverage[]; // every machine's coverage, in the API's order
  components: Omit<ComponentLife, 'window' | 'window_needed' | 'window_safe'>[]; // soonest first
  stops: Stop[]; // the planned stops, oldest first
  codes: string[]; // the MES's codes for planned downtime
  detectors: DetectorInfo[];
  judged: Judged[]; // the detectors, with what each has judged
  models: ModelInfo[]; // the design models, for setpoint recommendations
}

const HOUR = 3_600_000;
const MAX_ITEMS = 500; // of each kind in a timeline
const MAX_SIGNALS = 6; // its charts
const POINTS = 400; // in each
const at = (time: string): number => Date.parse(time);

export function coverageOf(data: FloorData, graph: Graph, place: string): Coverage {
  const under = new Set(machinesUnder(graph, place));
  const machines = data.machines.filter((m) => under.has(m.id));
  const count = (is: (m: MachineCoverage) => boolean): number => machines.filter(is).length;
  return {
    place,
    machines,
    totals: {
      machines: machines.length,
      covered: count((m) => !m.missing.length),
      with_signals: count((m) => m.signals > 0),
      with_detectors: count((m) => m.detectors > 0),
      with_events: count((m) => m.event_streams.length > 0),
    },
  };
}

// `data` as shown (its times moved on). The next planned stop is the first, on now or later, that starts
// before the limit is reached; safe when it does before the earliest it may be. `place` null: the whole plant.
export function lifeOf(data: FloorData, graph: Graph, place: string | null, now: number): RemainingLife {
  const under = place === null ? null : new Set(machinesUnder(graph, place));
  const components = data.components
    .filter((c) => !under || under.has(c.machine))
    .map((c): ComponentLife => {
      const none = { ...c, window: null, window_needed: false, window_safe: null };
      const machine = graph.nodes[c.machine];
      if (!c.hours_to_limit || !machine) return none;
      const limit = at(c.end) + c.hours_to_limit * HOUR;
      const asset = assetOf(machine);
      const window =
        data.stops.find(
          (s) => at(s.ends_at) > now && at(s.starts_at) < limit && (s.asset === null || s.asset === asset),
        ) ?? null;
      const safe =
        window && c.hours_earliest !== null ? at(window.starts_at) < at(c.end) + c.hours_earliest * HOUR : null;
      return { ...none, window, window_needed: true, window_safe: safe };
    });
  return { place, components, more: false };
}

export async function timelineOf(
  data: FloorData,
  o: {
    graph: Graph;
    machine: string;
    from: number;
    to: number;
    signals: readonly SignalInfo[];
    warnings: readonly WarningDetail[];
    events: (signal: SignalInfo) => Promise<readonly Reading[]>; // an event stream's, as shown
    series: (signal: SignalInfo, points: number) => Promise<MachineTimeline['signals'][number]>;
  },
): Promise<MachineTimeline | null> {
  const { graph, machine, from, to } = o;
  const node = graph.nodes[machine];
  if (node?.type !== 'Machine') return null;
  const asset = assetOf(node);
  const nodes = new Set(machineSignals(graph, machine));
  const tags = o.signals.filter((s) => s.node_id !== null && nodes.has(s.node_id));
  const readings = tags.filter((s) => s.event_kind === null).sort((a, b) => (a.tag < b.tag ? -1 : 1));
  const shown = readings.slice(0, MAX_SIGNALS);
  // The latest of each kind, and from when the kinds with more are given.
  const givenFrom: MachineTimeline['given_from'] = {};
  const capped = <T>(kind: keyof typeof givenFrom, rows: T[], time: (row: T) => string): T[] => {
    const kept = rows.slice(-MAX_ITEMS);
    if (kept[0] && kept.length < rows.length) givenFrom[kind] = time(kept[0]);
    return kept;
  };

  const ids = new Set(tags.map((s) => s.id));
  const warnings = o.warnings
    .filter((w) => ids.has(w.signal_id) || data.detectors.some((d) => d.name === w.detector && d.on_asset === asset))
    .filter((w) => at(w.started_at) < to && (w.ended_at === null || at(w.ended_at) >= from))
    .sort((a, b) => at(a.started_at) - at(b.started_at))
    .map((w): MachineTimeline['warnings'][number] => ({
      id: w.id,
      detector: w.detector,
      tag: w.signal_tag,
      started_at: w.started_at,
      ended_at: w.ended_at,
      status: w.resolved_at ? 'resolved' : w.acknowledged_at ? 'acknowledged' : 'open',
      outcome: w.outcome,
    }));

  const stops = data.stops.filter((s) => s.asset === null || s.asset === asset);
  const codes = new Set(data.codes);
  const planned = (when: number, code: string): boolean =>
    codes.has(code) || stops.some((s) => when >= at(s.starts_at) && when < at(s.ends_at));
  const events: MachineTimeline['events'] = [];
  for (const s of o.signals) {
    const kind = s.event_kind;
    if (kind === null || s.asset !== asset) continue;
    for (const r of await o.events(s)) {
      if (r.at < from || r.at >= to || !r.text) continue;
      const time = new Date(r.at).toISOString();
      events.push({ at: time, kind, code: r.text, tag: s.tag, planned: kind === 'downtime' && planned(r.at, r.text) });
    }
  }
  events.sort((a, b) => at(a.at) - at(b.at) || (a.tag < b.tag ? -1 : a.tag > b.tag ? 1 : 0));

  const signals = [];
  for (const s of shown) signals.push(await o.series(s, POINTS));
  return {
    machine,
    label: node.label,
    asset,
    start: new Date(from).toISOString(),
    end: new Date(to).toISOString(),
    signals,
    more_signals: shown.length < readings.length,
    warnings: capped('warnings', warnings, (w) => w.started_at),
    events: capped('events', events, (e) => e.at),
    planned: capped(
      'planned',
      stops.filter((s) => at(s.starts_at) < to && at(s.ends_at) > from),
      (s) => s.starts_at,
    ),
    changes: [], // the plant model and its signals were set up after its readings end
    more: Object.keys(givenFrom).length > 0,
    given_from: givenFrom,
  };
}
