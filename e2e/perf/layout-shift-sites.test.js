// Layout shift on load (U2.04) on sites with little or nothing on them; every page of a full site is
// in layout-shift-1.test.js and the ones after it. Run with `npm run test:perf`.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createFakeApi } from '../fake-api.js';
import {
  browser,
  httpBase,
  MAX_CLS,
  ROLES,
  SIZES,
  quietOf,
  shiftOnLoad,
  startBrowser,
  stopBrowser,
  useFont,
} from './shift.js';

before(startBrowser);
after(stopBrowser);

// Signals remembers how long its list was (#618): on a second visit the card under it is where it was
// while they loaded, whatever the number of signals, and the list keeps no room it doesn't use. The
// first visit has nothing to go by and may move.
test(
  `Signals shifts at most ${MAX_CLS} on a second visit, however few signals (#618)`,
  { timeout: 5 * 60_000 },
  async (t) => {
    const over = [];
    await Promise.all(
      ROLES.map(async (role) => {
        for (const count of [0, 3, 150]) {
          const fake = createFakeApi({ roles: { 'demo@example.com': role } });
          const apiUrl = await fake.listen();
          t.after(() => fake.close());
          const at = new Date(Date.now() - 60_000).toISOString();
          fake.addSignals(
            Array.from({ length: count }, (_, i) => ({
              tag: `dc01.sensor_${i}`,
              description: i ? '' : 'Slow-phase pressure, measured on the hydraulic line behind the accumulator',
              readings: [{ at, value: i }],
            })),
          );
          for (const size of SIZES) {
            const context = await browser.newContext({ viewport: size, bypassCSP: true });
            const where = `${count} signals as ${role} at ${size.width}×${size.height}`;
            const first = await context.newPage();
            const quiet = quietOf(first, where);
            await useFont(first);
            await first.goto(`${httpBase}?api=${encodeURIComponent(apiUrl)}#/signals`);
            await first.waitForSelector('[data-signal-results] :is(tbody tr, .empty-state)');
            await quiet();
            const room = await first.evaluate(() => {
              const box = document.querySelector('[data-signal-results]');
              return box.getBoundingClientRect().bottom - box.lastElementChild.getBoundingClientRect().bottom;
            });
            if (room > 1) over.push(`${where}: ${Math.round(room)} px of empty room under the list`);
            // The size is noted once the list is laid out.
            await first.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
            await first.close();
            const { cls, shifts } = await shiftOnLoad(apiUrl, 'signals', size, { context });
            if (cls > MAX_CLS)
              over.push(`${where}: ${cls.toFixed(3)} (${shifts.map((s) => s.moved.join(', ')).join('; ')})`);
            await context.close();
          }
        }
      }),
    );
    assert.deepEqual(over.sort(), []);
  },
);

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

// What held up the guard on a slow runner (#685): a pause before the page asks for its own files, `load` after them.
test('a page is waited for until its requests are answered, however late it asks, and named when they never are', async () => {
  const page = await browser.newPage();
  const quiet = quietOf(page, 'the page');
  const busy = '{ const t = performance.now(); while (performance.now() - t < 900); }';
  await page.route('http://slow.example.com/**', async (r) => {
    const path = new URL(r.request().url()).pathname;
    if (path === '/never') return;
    if (path === '/b.js') await new Promise((resolve) => setTimeout(resolve, 400));
    const add = (src, then = '') =>
      `{ const s = document.createElement('script'); s.src = '${src}'; s.onload = () => { ${then} }; document.head.append(s); }`;
    const body =
      path === '/'
        ? `<h1>Page</h1><script>${add('/a.js', `setTimeout(() => {}); ${busy} ${add('/b.js', 'window.done = true')}`)}</script>`
        : ' ';
    await r.fulfill({ contentType: path === '/' ? 'text/html' : 'text/javascript', body });
  });
  await page.goto('http://slow.example.com/', { waitUntil: 'commit' });
  await quiet();
  assert.equal(await page.evaluate(() => window.done), true);
  const impatient = quietOf(page, 'the page', 1000);
  await page.evaluate(() => void fetch('/never').catch(() => {}));
  await assert.rejects(impatient(), /^Error: the page: not quiet in 1000 ms, 1 requests without[^]*\/never asked/);
  await page.close();
});
