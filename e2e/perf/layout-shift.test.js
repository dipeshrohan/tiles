// Layout shift on load (U2.04): every page, opened in a fresh tab with the API's data on its way
// (the fake API's GETs answered late, as a busy site's are), holds its shape while it loads: what
// arrives takes the place its skeleton kept, so nothing on screen jumps. Cumulative Layout Shift is
// summed over the whole load (every shift without input, not only the worst window) and must stay
// at or below MAX_CLS at three desktop sizes, a tablet and a phone, for a viewer, an engineer and an
// admin (the pages differ by role). The healthy pages measure at most about 0.014; 0.02 catches a
// skeleton that lost its shape (#585's planted bugs: 0.029 to 0.121). It takes about 10 minutes.
// Run with `npm run test:perf` (CI's Performance budget job): layout shift is a web vital.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { createTilesServer } from '../../server.js';
import { createFakeApi } from '../fake-api.js';
import { generateCutterBatches } from '../../js/lib/data.ts';

export const MAX_CLS = 0.02;
// The app's user in API mode without sign-in (the development identity), in each role.
const ROLES = ['viewer', 'engineer', 'admin'];
// How late each GET is answered: long enough that every skeleton is drawn (they show after 300 ms).
const SLOW_GET_MS = 600;
const SIZES = [
  { width: 1280, height: 720 },
  { width: 1440, height: 900 },
  { width: 1920, height: 1080 },
  { width: 768, height: 1024 }, // a tablet held upright: below 960 px, a list and its record one at a time
  { width: 390, height: 844 }, // a phone
];
// Every page, a machine's sheet in Plant and a warning opened by its address too.
const PAGES = [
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

let browser;
let server;
let httpBase;

before(async () => {
  server = createTilesServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  httpBase = `http://127.0.0.1:${server.address().port}/`;
  browser = await chromium.launch();
});

after(async () => {
  await browser?.close();
  server?.close();
});

// A site with enough on it that every page fills: signals with readings, warnings, a change
// request, Warning performance's report, documents and batch tables.
export function seed(fake) {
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

// From the first script: every layout shift that no input caused, with what moved.
function observeShifts() {
  window.layoutShifts = [];
  new PerformanceObserver((list) => {
    for (const e of list.getEntries())
      if (!e.hadRecentInput)
        window.layoutShifts.push({
          value: e.value,
          moved: e.sources.map((s) => {
            const n = s.node instanceof Element ? s.node : s.node?.parentElement;
            const what = n
              ? `${n.tagName.toLowerCase()}${n.className ? `.${String(n.className).split(' ').join('.')}` : ''}`
              : '?';
            return `${what} y${Math.round(s.previousRect.y)}→${Math.round(s.currentRect.y)}`;
          }),
        });
  }).observe({ type: 'layout-shift', buffered: true });
}

// The page's layout shift as it loads: opened in a fresh tab, read once everything has arrived.
// The app asks for Inter, which it doesn't ship: most people see their system's sans-serif, wider
// or narrower, and text wraps where it will. The guard reads every page in DejaVu Sans (wider than
// Inter; Ubuntu's default, on CI's runner and here), so local runs measure what CI does and a page
// must hold its shape when its words take more room.
const FONT = 'DejaVu Sans';
function wideFont(font) {
  document.addEventListener('DOMContentLoaded', () => {
    const style = document.createElement('style');
    style.textContent = `:root { --font: '${font}', sans-serif; }`;
    document.head.append(style);
  });
}

async function shiftOnLoad(apiUrl, route, size) {
  // The font goes in as an inline style, which the app's Content-Security-Policy refuses (as it
  // should): these tabs bypass the policy, for the test's style only.
  const page = await browser.newPage({ viewport: size, bypassCSP: true });
  try {
    await page.addInitScript(wideFont, process.env.TILES_CLS_FONT ?? FONT);
    await page.addInitScript(observeShifts);
    await page.route(`${apiUrl}/**`, async (r) => {
      if (r.request().method() === 'GET') await new Promise((resolve) => setTimeout(resolve, SLOW_GET_MS));
      await r.continue().catch(() => {}); // the tab may close while a late answer waits
    });
    // A page's own file (js/lib/pages.ts) late too, so its loading state is what it replaces.
    await page.route('**/js/page-*.js*', async (r) => {
      await new Promise((resolve) => setTimeout(resolve, SLOW_GET_MS));
      await r.continue().catch(() => {});
    });
    await page.goto(`${httpBase}?api=${encodeURIComponent(apiUrl)}#/${route}`);
    await page.waitForSelector('#view h1');
    await page.waitForSelector('#view:not(:has([data-page-loading]))');
    await page.waitForLoadState('networkidle');
    // The style guide shows skeletons as examples: they never finish.
    if (route !== 'styleguide')
      await page
        .waitForFunction(() => !document.querySelector('#view [aria-busy="true"]'), null, { timeout: 15_000 })
        .catch(async () => {
          const busy = await page.evaluate(() =>
            document.querySelector('#view [aria-busy="true"]')?.outerHTML.slice(0, 200),
          );
          throw new Error(`${route || 'home'} at ${size.width}×${size.height} still loading: ${busy}`);
        });
    // Answers that start other requests (a page's second step), and the frames that draw them.
    await page.waitForLoadState('networkidle');
    await page.waitForTimeout(SLOW_GET_MS + 400);
    const shifts = await page.evaluate(() => window.layoutShifts);
    return { cls: shifts.reduce((sum, s) => sum + s.value, 0), shifts };
  } finally {
    await page.close();
  }
}

test('every page is measured', () => {
  const views = join(import.meta.dirname, '../../js/views');
  const ids = readdirSync(views)
    .flatMap((f) => [...readFileSync(join(views, f), 'utf8').matchAll(/^ {2}id: '([\w-]+)',$/gm)].map((m) => m[1]))
    .map((id) => (id === 'home' ? '' : id));
  assert.deepEqual(
    ids.filter((id) => !PAGES.includes(id)),
    [],
  );
});

test(
  `no page shifts more than ${MAX_CLS} as it loads from a slow API, in any role (U2.04)`,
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
          for (const route of PAGES) {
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

// Signals keeps the height of a full table (#618): a site with three signals, or none, has the card
// under it where it was while they loaded.
test(`Signals shifts at most ${MAX_CLS} when few or no signals arrive (#618)`, { timeout: 5 * 60_000 }, async (t) => {
  const over = [];
  await Promise.all(
    ROLES.map(async (role) => {
      for (const count of [0, 3]) {
        const fake = createFakeApi({ roles: { 'demo@example.com': role } });
        const apiUrl = await fake.listen();
        t.after(() => fake.close());
        const at = new Date(Date.now() - 60_000).toISOString();
        fake.addSignals(
          Array.from({ length: count }, (_, i) => ({ tag: `dc01.sensor_${i}`, readings: [{ at, value: i }] })),
        );
        for (const size of SIZES) {
          const { cls, shifts } = await shiftOnLoad(apiUrl, 'signals', size);
          if (cls > MAX_CLS)
            over.push(
              `${count} signals as ${role} at ${size.width}×${size.height}: ${cls.toFixed(3)} (${shifts.map((s) => s.moved.join(', ')).join('; ')})`,
            );
        }
      }
    }),
  );
  assert.deepEqual(over.sort(), []);
});

// A site with no detectors and no events yet (#634): the report the API sends then, all zeros and
// nulls (performance.py). Without one the fake API answers 503, which is a failed load, not an
// empty site.
test(
  `Warning performance shifts at most ${MAX_CLS} on a site with nothing on it (#634)`,
  { timeout: 5 * 60_000 },
  async (t) => {
    const over = [];
    await Promise.all(
      ROLES.map(async (role) => {
        const fake = createFakeApi({ roles: { 'demo@example.com': role } });
        const apiUrl = await fake.listen();
        t.after(() => fake.close());
        fake.setPerformance({
          start: new Date(Date.now() - 30 * 86_400_000).toISOString(),
          end: new Date().toISOString(),
          horizon_seconds: 28_800,
          totals: {
            warnings: 0,
            true_warnings: 0,
            false_warnings: 0,
            pending_warnings: 0,
            events: 0,
            caught: 0,
            recall: null,
            precision: null,
            false_per_day: 0,
            warning_seconds: null,
            confirmed: { true_alarm: 0, false_alarm: 0, unknown: 0, unresolved: 0 },
          },
          detectors: [],
          unwatched: [],
          events: [],
          time_to_cause: [],
          caught_by: {},
        });
        for (const size of SIZES) {
          const { cls, shifts } = await shiftOnLoad(apiUrl, 'performance', size);
          if (cls > MAX_CLS)
            over.push(
              `as ${role} at ${size.width}×${size.height}: ${cls.toFixed(3)} (${shifts.map((s) => s.moved.join(', ')).join('; ')})`,
            );
        }
      }),
    );
    assert.deepEqual(over.sort(), []);
  },
);
