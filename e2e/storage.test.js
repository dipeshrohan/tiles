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
  if (location.origin !== 'null') window.kept = window.sessionStorage; // the browser's own; about:blank has none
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

// Signed in on Settings, then the storage blocked. As installed: the server names the API, so the page
// finds it with nothing kept.
async function signedInThenBlocked(t, options) {
  const { url } = await api(t, { oidc: true, requireSignIn: true, ...options });
  const installed = createTilesServer({ apiUrl: url });
  await new Promise((resolve) => installed.listen(0, '127.0.0.1', resolve));
  t.after(() => (installed.closeAllConnections(), installed.close()));
  const { page, errors } = await openTab(t, 'blocked later');
  const home = `http://127.0.0.1:${installed.address().port}/`;
  await page.goto(`${home}#/settings`);
  await page.click('#account [data-sign-in]');
  await page.waitForSelector('#account [data-sign-out]');
  await page.evaluate(() => window.block());
  return { page, errors, home };
}
const tokens = (page) => page.evaluate(() => window.kept.getItem('tiles:oidc-session'));
const CLOSE_TAB = 'dialog:has-text("Signing out isn’t finished yet")';

test('storage blocked after signing in: signed in until the page goes; signing out says how to finish (#644)', async (t) => {
  const { page, errors } = await signedInThenBlocked(t);
  await page.addInitScript(() => window.block()); // and for every page after this one
  await page.evaluate(() => (location.hash = '#/warnings'));
  await drawn(page, 'warnings');
  await page.evaluate(() => (location.hash = '#/settings'));
  await page.click('#account [data-sign-out]');
  // The browser won't delete the tokens, and this is said before the provider's page is shown.
  await page.waitForSelector(
    `${CLOSE_TAB}:has-text("Choose Continue to sign out with your sign-in provider too, then close this tab")`,
  );
  // The page behind it shows nobody signed in.
  await page.waitForSelector('#account [data-sign-in]');
  assert.equal(await page.locator('#account [data-sign-out]').count(), 0);
  // What it asks the API for is refused, which isn't said to someone signing out.
  await page.waitForSelector('#org-sign-in:has-text("could not be loaded")', { state: 'attached' });
  assert.equal(await page.locator('#toast .toast-item[data-type=error]').count(), 0);
  assert.ok(await tokens(page));
  const back = page.waitForEvent('load');
  await page.click(`${CLOSE_TAB} button:text-is("Continue")`);
  await back;
  await page.evaluate(() => (location.hash = '#/settings'));
  await page.waitForSelector('#account [data-sign-in]');
  assert.ok(await tokens(page)); // as it said
  assert.deepEqual(errors, []);
});

test('storage allowed again before the page goes: the sign-out is finished then (#644)', async (t) => {
  const { page, errors, home } = await signedInThenBlocked(t, { endSession: false });
  await page.click('#account [data-sign-out]');
  await page.waitForSelector(`${CLOSE_TAB}:has-text("Close this tab to finish")`); // no provider's page to go on to
  await page.waitForSelector('#account [data-sign-in]');
  assert.equal(await page.locator('#toast :text("Signed out")').count(), 0); // the tokens are still there
  await page.click(`${CLOSE_TAB} button:text-is("Close this message")`);
  assert.ok(await tokens(page));
  await page.evaluate(() => window.block(() => window.kept));
  await page.goto('about:blank');
  await page.goto(`${home}#/settings`);
  await page.waitForSelector('#account [data-sign-in]');
  assert.equal(await tokens(page), null);
  assert.deepEqual(errors, []);
});

test('once the dialog is closed, a session refused is said again, though the provider’s page never comes (#644)', async (t) => {
  const { page, errors } = await signedInThenBlocked(t);
  await page.evaluate(() =>
    window.navigation.addEventListener('navigate', (e) => {
      if (e.destination.url.includes('/idp/logout')) e.preventDefault(); // the page stays
    }),
  );
  await page.click('#account [data-sign-out]');
  await page.waitForSelector('#account [data-sign-in]');
  assert.equal(await page.locator('#toast .toast-item[data-type=error]').count(), 0);
  await page.click(`${CLOSE_TAB} button:text-is("Continue")`);
  await page.waitForSelector(CLOSE_TAB, { state: 'detached' });
  await page.evaluate(() => (location.hash = '#/warnings'));
  await page.waitForSelector('#toast :text("Your session has ended")');
  assert.deepEqual(errors, []);
});

test('signing out deletes the tokens where the browser lets it, and says only that (#644)', async (t) => {
  const { page } = await signedInThenBlocked(t, { endSession: false });
  await page.evaluate(() => window.block(() => window.kept));
  await page.click('#account [data-sign-out]');
  await page.waitForSelector('#toast :text("Signed out")');
  assert.equal(await tokens(page), null);
  assert.equal(await page.locator('dialog[open]').count(), 0);
});

test('a choice this tab couldn’t keep gives way to one made later in another tab (#644)', async (t) => {
  const context = await browser.newContext({ reducedMotion: 'reduce' });
  t.after(() => context.close());
  const open = async () => {
    const page = await context.newPage();
    await page.goto(`${httpBase}#/preferences`);
    await page.waitForSelector('#preferences');
    return page;
  };
  const [a, b] = [await open(), await open()];
  await a.evaluate(() => {
    window.setItem = Storage.prototype.setItem;
    Storage.prototype.setItem = () => {
      throw new DOMException('no room', 'QuotaExceededError');
    };
  });
  await a.selectOption('[name=density]', 'compact'); // not kept
  await a.evaluate(() => (Storage.prototype.setItem = window.setItem));
  await b.selectOption('[name=theme]', 'dark');
  await a.waitForFunction(() => document.querySelector('[name=theme]').value === 'dark');
  assert.equal(await a.inputValue('[name=density]'), await b.inputValue('[name=density]'));
  await a.close({ runBeforeUnload: false });
  await b.reload();
  await b.waitForSelector('#preferences');
  assert.equal(await b.inputValue('[name=theme]'), 'dark'); // nor put back as that tab went
});
