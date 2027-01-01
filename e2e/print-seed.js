// A plant with enough on it that every page prints full (U6.05), its names as long as a real one's:
// the die-casting sample plant's detectors ("dc01-accumulator-charge"), tags and stops, and a month
// of Warning performance as the ticked-task check of 2026-12-20 printed it. Used by print.test.js.
import { readFileSync } from 'node:fs';
import { seedJobs } from './maintenance-seed.js';
import { generateCutterBatches } from '../js/lib/data.ts';
import { parseCsv } from '../js/lib/csv.ts';

const plant = (path) => readFileSync(new URL(`../data/sample-plants/die-casting/${path}`, import.meta.url), 'utf8');

// Its Signal nodes, each tag's own: names a table's column must hold ("Hydrogen in the melt after…").
const NODES = JSON.parse(plant('plant/ontology.json')).nodes.filter((n) => n.type === 'Signal');

const MODES = ['accumulator-charge', 'die-cooling', 'furnace-heater', 'plunger-friction'];
const OUTPUTS = ['sag', 'over_limit', 'power_residual', 'friction_force_n'];

// A shot in the plant's X-ray tables (tiles_api's sample_plant/die_casting/generate.py).
const XRAY = {
  shot_id: 'DC01-184220',
  time: '2026-05-04T06:12:44+02:00',
  asset: 'DC-01',
  product: 'TH-410',
  cycle_time: 112.4,
  shot_speed_1st: 0.312,
  shot_speed_2nd: 4.21,
  fill_time: 48.6,
  intensification_pressure: 812.5,
  pressure_buildup_time: 21.4,
  biscuit_length: 38.2,
  vacuum_level: 62.1,
  die_temp_fixed: 214.6,
  die_temp_moving: 208.3,
  plunger_pressure_1st: 41.87,
  spray_pressure: 5.2,
  bath_temp: 678.4,
  hydrogen: 0.112,
  porosity: 1.84,
  xray_grade: 2,
  parts: 1,
  scrapped: 0,
  defect: '',
  result: 'OK',
};

// `name`: the first machine's, instead of its own.
export function seedPlant(fake, { detectors = 16, events = 200, name = null } = {}) {
  seedJobs(fake);
  const now = Date.now();
  const iso = (minutesAgo) => new Date(now - minutesAgo * 60_000).toISOString();
  const series = (base, n = 60) => Array.from({ length: n }, (_, i) => ({ at: iso(n - i), value: base + (i % 7) }));
  const machineId = (i) => `cell-dc0${i}`;
  const node = (id, type, label, props = {}) => ({ kind: 'addNode', node: { id, type, label, props } });
  const edge = (from, rel, to) => ({ kind: 'addEdge', edge: { id: `${from}-${rel}-${to}`, from, rel, to } });

  const catalogue = parseCsv(plant('plant/tags.csv')).slice(1);

  // A line of four machines, each with a PLC and its signals.
  fake.commitAs(
    'maria@example.com',
    [
      node('line-hpdc', 'Line', 'High-pressure die casting, hall 2'),
      ...[1, 2, 3, 4].flatMap((i) => [
        // One by its German name, whose long word widens every table it is in.
        node(
          machineId(i),
          'Machine',
          (i === 1 && name) || `${i === 4 ? 'Kaltkammermaschine' : 'Cold-chamber die-casting machine'} DC-0${i}`,
          { asset: `DC-0${i}` },
        ),
        node(`plc-dc0${i}`, 'PLC', `Cell controller DC-0${i}`),
        edge('line-hpdc', 'contains', machineId(i)),
        edge(machineId(i), 'controlledBy', `plc-dc0${i}`),
        ...MODES.flatMap((m, k) => [
          node(`sig-dc0${i}-${m}`, 'Signal', `DC-0${i} ${m.replace('-', ' ')} ${OUTPUTS[k]}`),
          edge(`plc-dc0${i}`, 'emits', `sig-dc0${i}-${m}`),
        ]),
      ]),
      ...NODES.map((n) => node(n.id, 'Signal', n.label, n.props)),
    ],
    'The die-casting line',
  );
  fake.addSignals([
    ...[1, 2, 3, 4].flatMap((i) =>
      MODES.map((m, k) => ({
        tag: `dc0${i}-${m}.${OUTPUTS[k]}`,
        unit: ['ms', 'kW', '°C', 'N'][k],
        source: `model:${m}@1.0.0`,
        // A German plant's words, longer than English ones.
        description:
          i > 2
            ? `Schließkraftüberwachung und Druckaufbauzeit an DC-0${i}`
            : `${m.replace('-', ' ')} on DC-0${i}, worked out by its failure model for each shot`,
        node_id: `sig-dc0${i}-${m}`,
        node_label: `DC-0${i} ${m.replace('-', ' ')} ${OUTPUTS[k]}`,
        asset: `DC-0${i}`,
        ...(i === 1 || (i === 2 && k === 0) ? { wear_limit: 2000, wear_direction: 'up' } : {}), // the components below
        readings: series(-0.576036 - i * k * 1234.5),
      })),
    ),
    // Its own catalogue, whose words a narrow column must hold ("recharged", "Hydrogen").
    ...catalogue.map(([tag, unit, , , description], i) => ({
      tag,
      unit,
      description,
      source: i % 2 ? 'edge:edge-kesselbach-hall-2-die-casting' : 'import:historian_export_kesselbach_2026-09.csv',
      sample_rate_hz: i === 9 ? 11025 : i % 3 ? 1 / 300 : null, // a reading every five minutes
      node_id: NODES.find((n) => n.props.tag === tag)?.id ?? null,
      readings: series(140.123456 + i * 97, 5),
    })),
  ]);

  for (const [tag] of catalogue.filter((_, i) => i % 9 === 0))
    fake.qualityWillBe(tag, {
      badge: 'bad',
      issues: [{ check: 'silent', severity: 'bad', message: 'No reading for 2.5 h; the edge agent may be down' }],
    });

  const warningIds = [1, 2, 3, 4].map((i) => {
    const readings = series(1800 + i * 10);
    const mode = MODES[(i + 2) % 4];
    return fake.raiseWarning(`dc0${i}-${mode}.${OUTPUTS[(i + 2) % 4]}`, readings, {
      detector: `dc0${i}-${mode}`,
      detector_asset: `DC-0${i}`,
      started_at: readings[5].at,
      last_at: readings[59].at,
      peak: 1830 + i * 10,
      baseline: 1800 + i * 10,
      threshold: 1820 + i * 10,
      readings: 24,
    });
  });
  // More of them than Home's cards show: those the reader has, and those nobody has.
  for (const [k, [tag]] of catalogue.slice(0, 14).entries())
    warningIds.push(
      fake.raiseWarning(tag, series(1800, 5), {
        detector: `${tag.replace(/[._]/g, '-')}-spread-over-the-week`,
        detector_asset: k % 2 ? 'DC-02' : 'DC-01',
        started_at: iso(100 + k),
        last_at: iso(1),
        peak: 1850,
        baseline: 1800,
        threshold: 1820,
        readings: 5,
      }),
    );
  const earlier = fake.raiseWarning('dc01-plunger-friction.friction_force_n', [], {
    detector: 'dc01-plunger-friction',
    detector_asset: 'DC-01',
    started_at: iso(4320),
    last_at: iso(4310),
    ended_at: iso(4309),
    peak: 3400,
    baseline: 1800,
    threshold: 2200,
    readings: 10,
    resolved_at: iso(2880),
    outcome: 'true_alarm',
    resolution_note: 'Plunger seized: the tip was changed and the sleeve honed',
  });
  fake.setSimilar({
    followed: { [earlier]: { kind: 'downtime', code: 'DT-PLUNGER-SEIZURE', at: iso(4100), hours_after: 2.5 } },
    datasets: [{ id: 'ds-1', name: 'DC-01 X-ray results 2026-09', why: 'name', matched: 'DC-01' }],
  });

  // The notifications sent about them, by email and to Teams.
  for (const [k, recipient] of ['maria@example.com', 'demo@example.com', 'Teams'].entries())
    fake.addDelivery({
      recipient,
      channel: k === 2 ? 'teams' : 'email',
      kind: k ? 'warning_raised' : 'warning_assigned',
      signal_tag: 'dc01-accumulator-charge.sag',
      ...(k ? { attempts: 5, failed_at: iso(5), last_error: 'SMTPRecipientsRefused' } : { sent_at: iso(5) }),
    });

  const scores = (extra = {}) => ({
    warnings: 3,
    true_warnings: 3,
    false_warnings: 0,
    pending_warnings: 1,
    events: 848,
    caught: 12,
    recall: 0.036,
    precision: 1,
    false_per_day: 0,
    warning_seconds: { count: 3, min: 6080, p10: 14_100, median: 25_320, p90: 25_800, max: 27_790 },
    confirmed: { true_alarm: 10, false_alarm: 12, unknown: 11, unresolved: 23 },
    ...extra,
  });
  fake.setPerformance({
    start: iso(30 * 24 * 60),
    end: iso(0),
    horizon_seconds: 28_800,
    totals: scores({ events: 2226, caught: 31 }),
    detectors: Array.from({ length: detectors }, (_, i) => {
      const name = `dc0${1 + (i >> 2)}-${MODES[i % 4]}`;
      return {
        id: `d${i}`,
        name,
        signal_tag: `${name}.${OUTPUTS[i % 4]}`,
        asset: i === 5 ? null : i === 7 ? 'TRIM-PRESS-07' : `DC-0${1 + (i >> 2)}`,
        matched: i !== 5,
        ...scores(),
      };
    }),
    unwatched: Array.from({ length: 12 }, (_, i) => ({ asset: `TRIM-PRESS-${i}`, events: 40 + i })),
    events: Array.from({ length: events }, (_, i) => ({
      at: iso(30 + i * 60),
      asset: `DC-0${1 + (i % 4)}`,
      kind: i % 2 ? 'scrap' : 'downtime',
      signal_tag: `mes.dc0${1 + (i % 4)}.downtime`,
      code: i % 2 ? 'SC-POROSITY' : 'DT-PLUNGER-SEIZURE',
      warned_at: i % 3 ? null : iso(229 + i * 60),
      warning_seconds: i % 3 ? null : 25_320,
      detector: i % 3 ? null : `dc0${1 + (i % 4)}-accumulator-charge`,
      cause_seconds: 2700,
    })),
    time_to_cause: [
      { month: '2026-09', stops: 3, median_seconds: 5400 },
      { month: '2026-10', stops: 1, median_seconds: 2700 },
    ],
  });
  const period = (start, end, downtime, scrap) => ({
    start,
    end,
    days: 30,
    parts: null,
    counts: { downtime: downtime * 30, scrap: scrap * 30 },
    rates: { downtime, scrap },
    by_asset: [{ asset: 'DC-01', downtime: downtime * 30, scrap: scrap * 30 }],
    warnings: {
      warnings: 4,
      events: 4,
      caught: 3,
      recall: 0.75,
      precision: 1,
      false_per_day: 0,
      median_warning_seconds: 6540,
    },
  });
  const avoided = { stops: 1211.25, downtime_hours: 2128.125, scrap: 1213, cost: 1_128_275 };
  fake.setRoi({
    periods: {
      baseline: period('2026-05-01T00:00:00Z', '2026-05-31T00:00:00Z', 10.5, 20.2),
      pilot: period('2026-06-01T00:00:00Z', '2026-07-01T00:00:00Z', 5.125, 10.1),
    },
    avoided,
    by_machine: [1, 2, 3, 4].map((i) => ({
      asset: `DC-0${i}`,
      baseline: { downtime: 15, scrap: 6 },
      pilot: { downtime: 3, scrap: 3 },
      avoided,
    })),
    by_model: MODES.map((m) => ({ detector: `dc01-${m}`, stops_warned: 2, share: 2 / 3, ...avoided })),
    inputs: { currency: 'EUR' },
    digest: 'a'.repeat(64),
    markdown: '# ROI report\n',
  });

  // The plant's cards: coverage, remaining life, a machine's timeline.
  fake.setCoverage({
    place: 'line-hpdc',
    machines: [1, 2, 3, 4].map((i) => ({
      id: machineId(i),
      label: `Cold-chamber die-casting machine DC-0${i}`,
      asset: `DC-0${i}`,
      signal_nodes: 4,
      signals: 3,
      detectors: 2,
      models: 1,
      event_streams: [
        { tag: `mes.dc0${i}.downtime_reason_code`, kind: 'downtime' },
        { tag: `mes.dc0${i}.scrap_reason_code`, kind: 'scrap' },
      ],
      missing: i % 2 ? [] : ['signal_nodes', 'linked_tags', 'detector', 'event_stream'],
    })),
    totals: { machines: 4, covered: 2, with_signals: 4, with_detectors: 4, with_events: 4 },
  });
  fake.setRemainingLife({
    place: 'line-hpdc',
    // DC-01's four, and one of DC-02's.
    components: [...MODES.map((m, k) => [1, m, k]), [2, MODES[0], 0]].map(([i, m, k]) => ({
      machine: `cell-dc0${i}`,
      machine_label: `Cold-chamber die-casting machine DC-0${i}`,
      node_id: `sig-dc0${i}-${m}`,
      component: `DC-0${i} ${m.replace('-', ' ')} ${OUTPUTS[k]}`,
      signal_id: i === 1 ? `id-${m}` : `id-dc02-${m}`,
      tag: `dc0${i}-${m}.${OUTPUTS[k]}`,
      unit: 'bar',
      limit: 2000,
      direction: 'up',
      verdict: 'wearing',
      level: 1500,
      slope_per_day: 48,
      end: iso(0),
      hours_to_limit: 400,
      hours_earliest: 200,
      hours_latest: k % 2 ? null : 600,
      window_needed: true,
      window_safe: false,
      window: k
        ? { id: 'stop-1', asset: 'DC-01', starts_at: iso(-6000), ends_at: iso(-6480), reason: 'Die change and PM' }
        : null,
    })),
    more: false,
  });
  fake.setTimeline({
    label: 'Cold-chamber die-casting machine DC-01',
    signals: [0, 1].map((k) => ({
      signal_id: `id-${k}`,
      tag: `dc01-${MODES[k]}.${OUTPUTS[k]}`,
      unit: 'bar',
      start: iso(7 * 1440),
      end: iso(0),
      bucket_s: null,
      points: Array.from({ length: 160 }, (_, i) => ({
        at: iso((160 - i) * 60),
        value: 10 + (i % 5),
        min: null,
        max: null,
        n: 1,
        text: null,
      })),
    })),
    warnings: [
      {
        id: warningIds[0],
        detector: 'dc01-accumulator-charge',
        tag: 'dc01-accumulator-charge.sag',
        started_at: iso(1800),
        ended_at: iso(1700),
        status: 'resolved',
        outcome: 'true_alarm',
      },
    ],
    events: Array.from({ length: 12 }, (_, i) => ({
      at: iso(600 * (i + 1)),
      kind: i % 2 ? 'scrap' : 'downtime',
      code: 'DT-PLUNGER-SEIZURE',
      tag: 'mes.dc01.downtime_reason_code',
      planned: i === 4,
    })),
    planned: [{ id: 'p-1', asset: 'DC-01', starts_at: iso(600), ends_at: iso(480), reason: 'Die change' }],
    changes: [{ at: iso(3000), kind: 'ontology', action: 'New PLC', subject: '#3', author: 'Maria' }],
  });

  fake.requestReviewAs(
    'maria@example.com',
    [
      node('machine-press-9', 'Machine', 'Press 9'),
      node('plc-press-9', 'PLC', 'PLC for press 9 with a name long enough to wrap: '.repeat(4)),
    ],
    'Add press 9',
  );
  for (let i = 1; i <= 12; i++)
    fake.siteDocuments.push({
      number: i,
      title: `SOP-DC-${String(i).padStart(2, '0')}: plunger tip and shot sleeve changeover on the die-casting cells`,
      filename: `SOP-DC-${i}_plunger_tip_and_shot_sleeve_changeover_revision_4.md`,
      content_type: 'text/markdown',
      language: 'english',
      pages: ['Changeover steps for the die-casting cell.'],
      size: 42,
      sha256: '0'.repeat(64),
      uploaded_by: 'ana@example.com',
      created_at: iso(120 + i),
      content: Buffer.from('Changeover steps for the die-casting cell.'),
    });
  const keys = ['id', 'material', 'tension', 'speed', 'humidity', 'bladeAge', 'rollDiameter', 'ng'];
  const rows = generateCutterBatches().map((r) => Object.fromEntries(keys.map((k) => [k, r[k]])));
  // A year of them, a list nearly as tall as a sheet.
  for (let i = 0; i < 12; i++)
    fake.datasets.push({
      id: `22222222-2222-2222-2222-2222222222${String(i).padStart(2, '0')}`,
      name: `Cutter batches with every process variable 2026-${String(i + 1).padStart(2, '0')}`,
      description: '',
      columns: keys.map((name) => ({
        name,
        kind: name === 'ng' ? 'bool' : name === 'id' || name === 'material' ? 'text' : 'number',
      })),
      rows,
      created_by: 'ana',
      created_at: iso(60 + i),
    });
  // The plant's X-ray results: a file's own 24 columns, more than any page of the app's has.
  const names = Object.keys(XRAY);
  fake.datasets.push({
    id: '33333333-3333-3333-3333-333333333333',
    name: 'X-ray results DC-01 2026-05',
    description: 'Every shot of DC-01 in 2026-05: its process values and X-ray result',
    columns: names.map((name) => ({ name, kind: typeof XRAY[name] === 'number' ? 'number' : 'text' })),
    rows: Array.from({ length: 40 }, (_, k) => ({ ...XRAY, shot_id: `DC01-${184_220 + k}` })),
    created_by: 'ana',
    created_at: iso(10),
  });
  return { warningIds, start: iso(60), end: iso(0), names };
}

// What only the API's own requests make: an insight, work orders, a planned stop, an agent, an
// import, an app, saved views and what the audit log then holds.
export async function seedRecords(apiUrl, { start, end }) {
  const headers = { 'x-tiles-user': 'demo@example.com', 'content-type': 'application/json' };
  const call = async (method, path, body) => {
    const res = await fetch(`${apiUrl}${path}`, { method, headers, body: body && JSON.stringify(body) });
    if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${await res.text()}`);
    return res.status === 204 ? null : res.json();
  };
  const sites = await call('GET', '/sites');
  const site = `/sites/${(sites.sites ?? sites)[0].id}`;
  const found = await call('GET', `${site}/signals?q=dc01-plunger-friction`);
  const signal = found.signals[0];
  const dc01 = await call('GET', `${site}/signals?q=dc01`);
  // With more charts than a sheet holds.
  await call('POST', `${site}/insights`, {
    title: 'Friction rises before scrap on the cold-chamber machines',
    summary: 'Friction on DC-01 rose for 25 minutes before the scrap.',
    actions: ['Check the plunger tip'],
    source: { kind: 'series', signals: dc01.signals.slice(0, 8).map((s) => s.id), start, end },
  });
  // Every card on Home, and signals checked, some of them bad.
  const cards = [
    'untaken',
    'my-warnings',
    'machines-out',
    'shift',
    'reviews',
    'insights',
    'freshness',
    'agents',
    'quality',
  ];
  await call('PUT', `${site}/me/home`, { cards });
  await call('POST', `${site}/signals/quality`, {});
  // Warnings assigned to someone, whose name then has a column of the list.
  await fetch(`${apiUrl}${site}/me/preferences`, { headers: { ...headers, 'x-tiles-user': 'maria@example.com' } });
  const warnings = await call('GET', `${site}/warnings?status=unresolved`);
  for (const [i, w] of warnings.slice(0, 11).entries())
    await call('PUT', `${site}/warnings/${w.id}/assignee`, {
      user_id: i < 3 ? 'maria@example.com' : 'demo@example.com',
    });
  for (let i = 0; i < 6; i++)
    await call('POST', `${site}/work-orders`, {
      // One open work order per component: the rest are by hand.
      ...(i ? { source: 'manual' } : { source: 'remaining_life', signal_id: signal.id }),
      asset: 'DC-01',
      title: 'Replace the plunger tip and hone the shot sleeve on DC-01',
      description: 'Friction force is 1,200 N above its baseline and rising 48 N a day.',
      priority: i % 2 ? 'high' : 'medium',
      due_at: end,
    });
  for (const s of dc01.signals.slice(0, 6))
    await call('POST', `${site}/apps`, {
      name: `Limits of ${s.tag}`,
      template: 'spc-limits',
      config: { signal: s.id },
    });
  await call('POST', `${site}/agents`, { name: 'edge-kesselbach-hall-2-die-casting' });
  await call('POST', `${site}/imports`, {
    name: 'historian_export_kesselbach_hall_2_2026-09_all_die_casting_cells.csv',
  });
  return { site, signal, call };
}
