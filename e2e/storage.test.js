// A browser that blocks website storage (reading localStorage or sessionStorage throws), has none, is
// full, or blocks it once the page is open (#644): every page in js/views/ opens and works, and what
// would be kept is kept for as long as the page is open. Run with `npm run test:e2e`.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { createTilesServer } from '../server.js';
import { createFakeApi } from './fake-api.js';

const VIEWS = join(import.meta.dirname, '../js/views');
const PAGES = readdirSync(VIEWS)
  .map((f) => readFileSync(join(VIEWS, f), 'utf8'))
  .filter((source) => /^export default /m.test(source)) // a page; the other files are parts of one
  .map((source) => /^ {2}id: '([\w-]+)',$/m.exec(source)?.[1]);

// Warning performance's report, with nothing in it.
const NO_SCORES = {
  warnings: 0,
  true_warnings: 0,
  false_warnings: 0,
  pending_warnings: 0,
  events: 0,
  caught: 0,
  recall: null,
  precision: null,
  false_per_day: 0,
  warning_seconds: { count: 0, min: null, p10: null, median: null, p90: null, max: null },
  confirmed: { true_alarm: 0, false_alarm: 0, unknown: 0, unresolved: 0 },
};
const REPORT = {
  start: '2026-11-01T00:00:00Z',
  end: '2026-12-01T00:00:00Z',
  horizon_seconds: 28_800,
  totals: NO_SCORES,
  detectors: [],
  unwatched: [],
  events: [],
  time_to_cause: [],
};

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

// What the browser does with the page's storage, run in the page before anything else. `window.block()`
// blocks it later.
const STORAGE = {
  blocked: () => window.block(),
  none: () => window.block(() => null),
  full: () => {
    Storage.prototype.setItem = () => {
      throw new DOMException('no room', 'QuotaExceededError');
    };
  },
  'blocked later': () => {},
};
const blocker = () => {
  window.block = (get) => {
    for (const name of ['localStorage', 'sessionStorage'])
      Object.defineProperty(window, name, {
        configurable: true,
        get:
          get ??
          (() => {
            throw new DOMException('Access is denied for this document.', 'SecurityError');
          }),
      });
  };
};

// A tab with such storage, and the errors nothing caught in it.
async function openTab(t, storage) {
  const context = await browser.newContext({ reducedMotion: 'reduce' });
  t.after(() => context.close());
  await context.addInitScript(blocker);
  await context.addInitScript(STORAGE[storage]);
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  return { page, errors };
}

async function api(t, options = {}) {
  const fake = createFakeApi({ roles: { 'demo@example.com': 'admin' }, ...options });
  fake.setPerformance(REPORT);
  const url = await fake.listen();
  t.after(() => fake.close());
  return { fake, url, at: (hash) => `${httpBase}?api=${encodeURIComponent(url)}#/${hash}` };
}

// The page `id` is drawn and has what it asked for: nothing loading, nothing failed (the style guide
// shows both as examples).
const drawn = (page, id) =>
  page.waitForFunction(
    (id) =>
      (location.hash.replace(/^#\/?/, '').split(/[?/]/)[0] || 'home') === id &&
      document.querySelector('#view h1') &&
      !document.querySelector('#view [data-page-loading]') &&
      (id === 'styleguide' || !document.querySelector('#view [role=alert], #view [aria-busy=true]')),
    id,
    { timeout: 10_000 },
  );

for (const storage of Object.keys(STORAGE))
  for (const mode of ['with the API', 'in this browser only'])
    test(`every page opens: storage ${storage}, ${mode} (#644)`, async (t) => {
      const tiles = mode === 'with the API' ? await api(t) : { at: (hash) => `${httpBase}#/${hash}` };
      const wrong = [];
      const left = [...PAGES];
      const visit = async () => {
        const { page, errors } = await openTab(t, storage);
        for (let id = left.shift(); id; id = left.shift()) {
          const open = (next) => drawn(page, next).catch(() => wrong.push(`${id}: ${next} doesn't open`));
          await page.goto('about:blank'); // each page loaded anew
          await page.goto(tiles.at(id === 'home' ? '' : id));
          await open(id);
          if (storage === 'blocked later') {
            await page.evaluate(() => window.block());
            for (const next of [id === 'help' ? 'glossary' : 'help', id]) {
              await page.evaluate((h) => (location.hash = `#/${h}`), next === 'home' ? '' : next);
              await open(next);
            }
          }
          if (errors.length) wrong.push(`${id}: ${errors.splice(0).join('; ')}`);
        }
      };
      await Promise.all([visit(), visit(), visit()]); // a few tabs side by side
      assert.deepEqual(wrong, []);
    });

test('with storage blocked or full, what is chosen holds while the page is open, and a removal is sent (#644)', async (t) => {
  for (const storage of ['blocked', 'none', 'full']) {
    const { fake, at } = await api(t);
    const now = new Date().toISOString();
    const about = { peak: 1900, baseline: 1800, threshold: 1850, readings: 1 };
    fake.raiseWarning('dc1.friction', [{ at: now, value: 1900 }], { started_at: now, last_at: now, ...about });
    const { page, errors } = await openTab(t, storage);
    await page.goto(at('preferences'));
    await page.waitForSelector('#preferences');
    await page.selectOption('[name=language]', 'de');
    await page.waitForFunction(() => document.documentElement.lang === 'de');
    await page.selectOption('[name=language]', 'en');
    await page.waitForFunction(() => document.documentElement.lang === 'en');
    await page.selectOption('[name=theme]', 'dark');
    await page.selectOption('[name=density]', 'compact');
    // Another page and back: still chosen.
    await page.evaluate(() => (location.hash = '#/warnings'));
    await page.waitForSelector('.data-table.density-compact');
    await page.evaluate(() => (location.hash = '#/preferences'));
    await page.waitForSelector('#preferences');
    assert.equal(await page.inputValue('[name=theme]'), 'dark', storage);
    assert.equal(await page.inputValue('[name=density]'), 'compact', storage);
    assert.equal(await page.inputValue('[name=language]'), 'en', storage);
    // A batch table deleted: gone at once, and from the API once its Undo toast goes.
    await page.evaluate(() => (location.hash = '#/correlate'));
    await page.setInputFiles('#dataset-form [name=file]', {
      name: 'batches.csv',
      mimeType: 'text/csv',
      buffer: Buffer.from(
        `batch,temp,scrap\n${Array.from({ length: 30 }, (_, i) => `B${i},${600 + i},${i % 2}`).join('\n')}\n`,
      ),
    });
    await page.waitForSelector('[data-chosen-file]');
    await page.click('#dataset-form button[type=submit]');
    await page.waitForSelector('[data-delete-dataset]');
    assert.equal(fake.datasets.length, 1);
    await page.click('[data-delete-dataset]');
    await page.waitForSelector('[data-dataset-list]:has-text("No batch tables yet")');
    await page.click('.toast-item:has-text("batches deleted") .toast-close');
    for (let i = 0; i < 100 && fake.datasets.length; i++) await page.waitForTimeout(50);
    assert.equal(fake.datasets.length, 0, storage);
    assert.deepEqual(errors, [], storage);
  }
});

test('with the tab’s storage blocked or full, signing in says why it can’t, and Tiles stays as it was (#644)', async (t) => {
  for (const storage of ['blocked', 'none', 'full']) {
    const { at } = await api(t, { oidc: true });
    const { page, errors } = await openTab(t, storage);
    await page.goto(at('settings'));
    await page.click('#account [data-sign-in]');
    const said = page.locator('#toast :text("this browser blocks this site’s data, or has no room for it")').first();
    await said.waitFor();
    assert.match(page.url(), /#\/settings$/); // not sent to the provider, who couldn't bring them back signed in
    assert.equal(await page.locator('#account [data-sign-in]').isEnabled(), true);
    assert.deepEqual(errors, [], storage);
  }
});

test('storage blocked after signing in: signed in until the page goes, and signing out signs out (#644)', async (t) => {
  const { url } = await api(t, { oidc: true, requireSignIn: true });
  // As installed: the server names the API, so the page finds it with nothing kept.
  const installed = createTilesServer({ apiUrl: url });
  await new Promise((resolve) => installed.listen(0, '127.0.0.1', resolve));
  t.after(() => (installed.closeAllConnections(), installed.close()));
  const { page, errors } = await openTab(t, 'blocked later');
  await page.goto(`http://127.0.0.1:${installed.address().port}/#/settings`);
  await page.click('#account [data-sign-in]');
  await page.waitForSelector('#account [data-sign-out]');
  await page.evaluate(() => window.block());
  await page.addInitScript(() => window.block()); // and for every page after this one
  await page.evaluate(() => (location.hash = '#/warnings'));
  await drawn(page, 'warnings');
  await page.evaluate(() => (location.hash = '#/settings'));
  await page.click('#account [data-sign-out]');
  await page.waitForSelector('#account [data-sign-in], #view h1:has-text("Home")');
  await page.evaluate(() => (location.hash = '#/settings'));
  await page.waitForSelector('#account [data-sign-in]');
  assert.deepEqual(errors, []);
});
