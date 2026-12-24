// The pages of a full site and what is on it, for the layout-shift guard (U2.04). Every page in every
// role and size takes longer than one file may (CI gives a file 10 minutes), so the pages are dealt
// to PARTS files, layout-shift-<part>.test.js, each calling `guard` with its own.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createFakeApi } from '../fake-api.js';
import { seedJobs } from '../maintenance-seed.js';
import { generateCutterBatches } from '../../js/lib/data.ts';
import { MAX_CLS, ROLES, SIZES, shiftOnLoad, startBrowser, stopBrowser } from './shift.js';

export const PARTS = 2;

// Every page, a machine's sheet in Plant and a warning opened by its address too.
export const PAGES = [
  '',
  'chat',
  'shopfloor',
  'plant',
  'plant/m-dc02',
  'ontology',
  'reviews',
  'warnings',
  'performance',
  'work-orders',
  'maintenance',
  'quality',
  'physics',
  'design',
  'signals',
  'explorer',
  'correlate',
  'insights',
  'apps',
  'documents',
  'import',
  'onboarding',
  'settings',
  'preferences',
  'styleguide',
  'help',
  'glossary',
];

// A site with enough on it that every page fills: signals with readings, warnings, a change
// request, Warning performance's report, documents and batch tables.
export function seed(fake) {
  seedJobs(fake);
  const now = Date.now();
  const iso = (minutesAgo) => new Date(now - minutesAgo * 60_000).toISOString();
  const series = (base) => Array.from({ length: 30 }, (_, i) => ({ at: iso(30 - i), value: base + (i % 7) }));
  fake.addSignals(
    Array.from({ length: 150 }, (_, i) => ({
      tag: `dc0${1 + (i % 4)}.sensor_${String(i).padStart(3, '0')}`,
      unit: i % 2 ? 'bar' : '°C',
      description: `Sensor ${i}`,
      readings: series(100 + i),
    })),
  );
  for (const [i, tag] of [
    'dc1.friction',
    'dc2.friction',
    'dc3.pressure',
    'dc4.temp',
    'dc1.flow',
    'dc2.flow',
  ].entries()) {
    const readings = series(1800 + i * 10);
    fake.raiseWarning(tag, readings, {
      started_at: readings[5].at,
      last_at: readings[29].at,
      peak: 1830 + i * 10,
      baseline: 1800 + i * 10,
      threshold: 1820 + i * 10,
      readings: 24,
    });
  }
  const press = { id: 'machine-press-9', type: 'Machine', label: 'Press 9', props: {} };
  fake.requestReviewAs('maria@example.com', [{ kind: 'addNode', node: press }], 'Add press 9');
  const scores = (extra = {}) => ({
    warnings: 3,
    true_warnings: 3,
    false_warnings: 0,
    pending_warnings: 0,
    events: 4,
    caught: 3,
    recall: 0.75,
    precision: 1,
    false_per_day: 0,
    warning_seconds: { count: 3, min: 6080, p10: 6175, median: 6555, p90: 7543, max: 7790 },
    confirmed: { true_alarm: 1, false_alarm: 0, unknown: 0, unresolved: 2 },
    ...extra,
  });
  fake.setPerformance({
    start: iso(30 * 24 * 60),
    end: iso(0),
    horizon_seconds: 28_800,
    totals: scores(),
    detectors: Array.from({ length: 8 }, (_, i) => ({
      id: `d${i}`,
      name: `dc${i}-friction`,
      signal_tag: `dc${i}.friction`,
      asset: `DC-0${i}`,
      matched: true,
      ...scores(),
    })),
    unwatched: [{ asset: 'DC-09', events: 1 }],
    events: Array.from({ length: 12 }, (_, i) => ({
      at: iso(30 + i * 60),
      asset: 'DC-01',
      kind: i % 2 ? 'scrap' : 'downtime',
      signal_tag: 'mes.dc1.downtime',
      code: 'DT-SEIZURE',
      warned_at: iso(229 + i * 60),
      warning_seconds: 6555,
      detector: 'dc1-friction',
      cause_seconds: 2700,
    })),
    time_to_cause: [
      { month: '2026-09', stops: 3, median_seconds: 5400 },
      { month: '2026-10', stops: 1, median_seconds: 2700 },
    ],
  });
  const keys = ['id', 'material', 'tension', 'speed', 'humidity', 'bladeAge', 'rollDiameter', 'ng'];
  const rows = generateCutterBatches().map((r) => Object.fromEntries(keys.map((k) => [k, r[k]])));
  // Thirty documents: the list that arrives is taller than the screen, so whatever is drawn under
  // it before it comes would be pushed down.
  for (let i = 1; i <= 30; i++)
    fake.siteDocuments.push({
      number: i,
      title: `SOP ${String(i).padStart(2, '0')}: die-casting cell changeover`,
      filename: `sop-${i}.md`,
      content_type: 'text/markdown',
      language: 'english',
      pages: ['Changeover steps for the die-casting cell.'],
      size: 42,
      sha256: '0'.repeat(64),
      uploaded_by: 'ana@example.com',
      created_at: iso(120 + i),
      content: Buffer.from('Changeover steps for the die-casting cell.'),
    });
  // Forty batch tables, as a plant's monthly exports per line make: the list is far taller than the
  // screen (with a dozen, a list pushing what is under it stays under the threshold).
  for (let i = 0; i < 40; i++)
    fake.datasets.push({
      id: `22222222-2222-2222-2222-2222222222${String(i).padStart(2, '0')}`,
      name: `Cutter batches ${i + 1}`,
      description: '',
      columns: keys.map((name) => ({
        name,
        kind: name === 'ng' ? 'bool' : name === 'id' || name === 'material' ? 'text' : 'number',
      })),
      rows,
      created_by: 'ana',
      created_at: iso(60 + i),
    });
}

// Every PARTS-th page from the part's own, so neighbours (often alike) are shared out.
export const pagesOf = (part) => PAGES.filter((_, i) => i % PARTS === part - 1);

export function guard(part) {
  before(startBrowser);
  after(stopBrowser);
  const pages = pagesOf(part);
  test(
    `no page shifts more than ${MAX_CLS} as it loads from a slow API, in any role (U2.04, part ${part} of ${PARTS})`,
    { timeout: 30 * 60_000 },
    async (t) => {
      const over = [];
      const measured = [];
      // A fake API per role, the roles measured side by side (one tab each), the sizes and pages in turn.
      await Promise.all(
        ROLES.map(async (role) => {
          const fake = createFakeApi({ roles: { 'demo@example.com': role } });
          const apiUrl = await fake.listen();
          t.after(() => fake.close());
          seed(fake);
          for (const size of SIZES)
            for (const route of pages) {
              const { cls, shifts } = await shiftOnLoad(apiUrl, route, size);
              const label = `${route || 'home'} as ${role} at ${size.width}×${size.height}`;
              measured.push(`${label}: ${cls.toFixed(3)}`);
              if (cls > MAX_CLS)
                over.push(
                  `${label}: ${cls.toFixed(3)} (${shifts
                    .filter((s) => s.value >= 0.002)
                    .map((s) => `${s.value.toFixed(3)}: ${s.moved.join(', ')}`)
                    .join('; ')})`,
                );
            }
        }),
      );
      if (process.env.TILES_CLS_REPORT) console.log(measured.sort().join('\n'));
      assert.deepEqual(over.sort(), []);
    },
  );
}
