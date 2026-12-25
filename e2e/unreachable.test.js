// With the Tiles API set but not answering (#587), every page that needs it says so, with a Try again
// that works: down from the start, and gone down after the site loaded. The pages are read from
// js/views/, so a new one is tried too: it needs the API unless it is named here as one that doesn't.
// Run with `npm run test:e2e`.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { createTilesServer } from '../server.js';
import { createFakeApi } from './fake-api.js';

const VIEWS = join(import.meta.dirname, '../js/views');
const SOURCES = readdirSync(VIEWS)
  .map((f) => readFileSync(join(VIEWS, f), 'utf8'))
  .filter((source) => /^export default /m.test(source)); // a page; the other files are parts of one
const ALL = SOURCES.map((source) => ({
  id: /^ {2}id: '([\w-]+)',$/m.exec(source)?.[1],
  needsApi: /^ {2}needsApi: true,$/m.test(source),
}));

// Pages that show the same without the API, and why.
const WITHOUT_API = {
  quality: 'the built-in demo plant',
  physics: 'the built-in demo plant',
  settings: 'where the API is set; a site card is drawn only once there is a site',
  preferences: 'kept in this browser too',
  help: 'the user guide',
  glossary: 'the glossary',
  styleguide: 'examples of the components',
};
// Pages that ask for nothing more once the site has loaded: what loaded stays shown.
const NOTHING_MORE = { ontology: 'the graph comes with the site' };

const PAGES = ALL.map((v) => v.id).filter((id) => !(id in WITHOUT_API));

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
let fake;
let apiUrl;

before(async () => {
  server = createTilesServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  httpBase = `http://127.0.0.1:${server.address().port}/`;
  fake = createFakeApi({ roles: { 'demo@example.com': 'admin' } });
  apiUrl = await fake.listen();
  const node = (id, type, label) => ({ kind: 'addNode', node: { id, type, label, props: {} } });
  fake.commitAs(
    'maria',
    [
      node('l1', 'Line', 'Line 1'),
      node('m1', 'Machine', 'Press 1'),
      { kind: 'addEdge', edge: { id: 'e1', from: 'l1', rel: 'contains', to: 'm1' } },
    ],
    'add line 1',
  );
  fake.requestReviewAs('maria@example.com', [node('m2', 'Machine', 'Press 2')], 'Add press 2');
  fake.setPerformance(REPORT);
  browser = await chromium.launch();
});

after(async () => {
  await browser?.close();
  server?.close();
  fake?.close();
});

// A tab whose API answers, or doesn't (`api.down`), as with nothing at its address.
async function openTab() {
  const page = await browser.newPage({ reducedMotion: 'reduce' });
  const api = { down: true };
  await page.route(`${apiUrl}/**`, (r) => (api.down ? r.abort('connectionrefused') : r.continue()));
  return { page, api };
}
const address = (id) => `${httpBase}?api=${encodeURIComponent(apiUrl)}#/${id === 'home' ? '' : id}`;

// Tries each page in a tab of its own, a few side by side, and gives what is wrong with each.
async function problems(ids, check) {
  const left = [...ids];
  const wrong = [];
  const worker = async () => {
    for (let id = left.shift(); id !== undefined; id = left.shift()) {
      const tab = await openTab();
      try {
        await check(id, tab);
      } catch (e) {
        wrong.push(`${id}: ${String(e.message).split('\n')[0]}`);
      } finally {
        await tab.page.close();
      }
    }
  };
  await Promise.all([worker(), worker(), worker()]);
  return wrong.sort();
}

const ALERT = '#view [role=alert]';
const UNREACHABLE = `${ALERT}:has-text("Can't reach the Tiles API"):has-text("Nothing answered at")`;
// Nothing left failed, loading, or saying to connect to an API that is already set. The Shopfloor's
// heading is its headline once the warnings are in, another while it loads.
async function filled(page) {
  await page.waitForFunction(
    () =>
      !document.querySelector('#view [role=alert], #view [aria-busy=true]') &&
      document.querySelector('#view h1') &&
      (!document.querySelector('#view .floor') || document.querySelector('#view h1.floor-headline')),
    null,
    { timeout: 10_000 },
  );
  assert.equal(await page.locator('#view :text("Connect to the Tiles API")').count(), 0, 'says to connect');
}

test('the pages are found, and those named as working without the API are pages', () => {
  const ids = ALL.map((v) => v.id);
  assert.ok(ids.includes('explorer') && !ids.includes(undefined), `a page without its id: ${ids}`);
  for (const id of [...Object.keys(WITHOUT_API), ...Object.keys(NOTHING_MORE)]) assert.ok(ids.includes(id), id);
  // One marked `needsApi` can't be left out.
  assert.deepEqual(
    ALL.filter((v) => v.needsApi && v.id in WITHOUT_API).map((v) => v.id),
    [],
  );
});

test("every page that needs the API says it can't reach it, and Try again fills it once it answers (#587)", async () => {
  const wrong = await problems(PAGES, async (id, { page, api }) => {
    await page.goto(address(id));
    const card = page.locator(UNREACHABLE);
    await card.waitFor({ timeout: 5000 });
    assert.equal(await page.locator('#view [aria-busy=true]').count(), 0, 'still loading');
    assert.equal(await page.locator('#view :text("Connect to the Tiles API")').count(), 0, 'says to connect');
    // Still down: Try again says so again.
    await card.locator('[data-reconnect]').click();
    await card.waitFor({ timeout: 5000 });
    api.down = false;
    await card.locator('[data-reconnect]').click();
    await filled(page);
    assert.equal(await page.evaluate(() => document.activeElement?.tagName), 'H1', 'Try again lost the focus');
  });
  assert.deepEqual(wrong, []);
});

test('pages that work without the API show as they are while it is down', async () => {
  const wrong = await problems(Object.keys(WITHOUT_API), async (id, { page }) => {
    await page.goto(address(id));
    await page.waitForSelector('#offline:not([hidden])'); // the connection has failed
    assert.ok((await page.locator('#view h1').innerText()).trim());
    assert.equal(await page.locator(UNREACHABLE).count(), 0);
  });
  assert.deepEqual(wrong, []);
});

test('the API gone down after the site loaded: a page says what it could not load, never that there is none, and Try again loads it (#587)', async () => {
  const wrong = await problems(
    PAGES.filter((id) => !(id in NOTHING_MORE)),
    async (id, { page, api }) => {
      api.down = false;
      await page.goto(address('glossary'));
      await page.waitForFunction(() => document.querySelector('#inbox-open')?.checkVisibility());
      await page.waitForLoadState('networkidle');
      api.down = true;
      await page.evaluate((hash) => (location.hash = hash), `#/${id === 'home' ? '' : id}`);
      const again = page.locator(`${ALERT} button:not([data-copy-details])`).first();
      await again.waitFor({ timeout: 5000 });
      assert.equal(await page.locator('#view .empty:has-text("Nothing"), #view :text("All clear")').count(), 0);
      await page.waitForLoadState('networkidle');
      api.down = false;
      await again.click();
      await filled(page);
      assert.equal(await page.evaluate(() => document.activeElement?.tagName), 'H1', 'Try again lost the focus');
    },
  );
  assert.deepEqual(wrong, []);
});

// Goes down with the site loaded, then opens a page: what failed, and what Try again brings.
async function openedLate(route) {
  const { page, api } = await openTab();
  api.down = false;
  await page.goto(address('glossary'));
  await page.waitForFunction(() => document.querySelector('#inbox-open')?.checkVisibility());
  await page.waitForLoadState('networkidle');
  api.down = true;
  await page.evaluate((hash) => (location.hash = hash), route);
  return { page, api };
}

test('each part of a page that failed says so, and one Try again brings them all (#587)', async () => {
  const parts = {
    '#/plant/l1': ['Warnings', 'Coverage', 'Detector templates', 'Remaining life'],
    '#/plant/m1': ['Warnings', 'Remaining life', 'Setpoint recommendations', 'Timeline'],
    '#/reviews/1': ['Change reviews', 'The change request'],
  };
  for (const [route, names] of Object.entries(parts)) {
    const { page, api } = await openedLate(route);
    for (const name of names) await page.waitForSelector(`${ALERT}:has-text("${name}")`, { timeout: 5000 });
    await page.waitForLoadState('networkidle');
    api.down = false;
    await page.locator('#view [data-reconnect]').first().click();
    await filled(page);
    await page.close();
  }
});

test('warnings never read are not counted, nor called clear, and machines are not marked OK (#587)', async () => {
  const warnings = await openedLate('#/warnings');
  await warnings.page.waitForSelector(`${ALERT}:has-text("Warnings could not be loaded")`);
  assert.equal(await warnings.page.locator('#view :text("0 warnings")').count(), 0);
  await warnings.page.close();
  const floor = await openedLate('#/shopfloor');
  await floor.page.waitForSelector(`${ALERT}:has-text("trying again in 30 seconds")`);
  const said = await floor.page.locator('#view').innerText();
  assert.doesNotMatch(said, /All clear|Press 1/);
  const button = await floor.page.locator(`${ALERT} button`).boundingBox();
  assert.ok((button?.height ?? 0) >= 64, 'a button for gloves (U5.08)');
  await floor.page.close();
  const plant = await openedLate('#/plant/l1');
  await plant.page.waitForSelector(`${ALERT}:has-text("Warnings could not be loaded")`);
  const press = plant.page.locator('.place-card:has(b:text-is("Press 1"))');
  await press.waitFor();
  assert.equal(await press.locator('.badge').count(), 0, 'nothing is known of the machine: it has no state');
  await plant.page.close();
});

// A warning whose machine is known only by the catalogue's link from its tag to a Signal node.
async function linkedPlant(t) {
  const plant = createFakeApi();
  t.after(() => plant.close());
  const url = await plant.listen();
  const node = (id, type, label) => ({ kind: 'addNode', node: { id, type, label, props: {} } });
  const has = (from, to) => ({ kind: 'addEdge', edge: { id: `${from}-${to}`, from, rel: 'contains', to } });
  plant.commitAs(
    'maria',
    [
      node('l1', 'Line', 'Line 1'),
      node('m1', 'Machine', 'Press 1'),
      node('s1', 'Signal', 'Force'),
      has('l1', 'm1'),
      has('m1', 's1'),
    ],
    'add line 1',
  );
  plant.addSignal('plc7.db4', { node_id: 's1' });
  plant.raiseWarning('plc7.db4', [], {
    started_at: new Date(Date.now() - 600_000).toISOString(),
    last_at: new Date().toISOString(),
    peak: 9,
    baseline: 1,
    threshold: 3,
    readings: 5,
  });
  const page = await browser.newPage({ reducedMotion: 'reduce' });
  t.after(() => page.close());
  const links = { down: true };
  await page.route(
    (u) => u.href.startsWith(url) && u.searchParams.get('linked') === 'yes',
    (r) => (links.down ? r.abort('connectionrefused') : r.continue()),
  );
  const open = (route) => page.goto(`${httpBase}?api=${encodeURIComponent(url)}${route}`);
  return { page, links, open };
}
const PRESS = {
  '#/shopfloor': '.floor-tile:has(b:text-is("Press 1"))',
  '#/plant/l1': '.place-card:has(b:text-is("Press 1"))',
};

test('a machine is not marked OK while a warning can’t be placed for want of the linked signals (#587)', async (t) => {
  for (const [route, machine] of Object.entries(PRESS)) {
    const { page, links, open } = await linkedPlant(t);
    await open(route);
    const note = page.locator(`${ALERT}:has-text("The linked signals could not be loaded")`);
    await note.waitFor({ timeout: 5000 });
    assert.match(await page.locator(machine).innerText(), /Not known/, route);
    const said = await page.locator('#view').innerText();
    assert.doesNotMatch(said, /not on a machine/i, `${route}: says there is no machine`);
    assert.match(said, /plc7\.db4/, `${route}: the warning itself is shown`);
    if (route === '#/shopfloor') {
      const size = await note.locator('[data-reconnect]').boundingBox();
      assert.ok((size?.height ?? 0) >= 64, 'a button for gloves (U5.08)');
    }
    links.down = false;
    await note.locator('[data-reconnect]').click();
    await page.waitForSelector(`${machine}:has-text("Signal still out"), ${machine}:has-text("signal still out")`);
    await note.waitFor({ state: 'detached' });
  }
});

test('a machine keeps its warning when a refresh of the linked signals fails (#587)', async (t) => {
  for (const [route, machine] of Object.entries(PRESS)) {
    const { page, links, open } = await linkedPlant(t);
    links.down = false;
    await open(route);
    const tile = page.locator(machine);
    await tile.locator(':text("still out")').waitFor({ timeout: 5000 });
    links.down = true;
    const failed = page.waitForEvent('requestfailed', (r) => r.url().includes('linked=yes'));
    await page.click('[data-floor-refresh], [data-plant-refresh]');
    await failed;
    await page.waitForLoadState('networkidle');
    assert.match(await tile.innerText(), /still out/i, route);
    if (route === '#/shopfloor') continue;
    // The machine's own page lists it too.
    await page.evaluate(() => (location.hash = '#/plant/m1'));
    await page.waitForSelector('.plant-warning:has-text("plc7.db4")');
  }
});

test('the Shopfloor asks again by itself for linked signals it could not read (#587)', async (t) => {
  const { page, links, open } = await linkedPlant(t);
  await page.clock.install();
  await open('#/shopfloor');
  await page.waitForSelector(`${ALERT}:has-text("The linked signals could not be loaded")`);
  links.down = false;
  await page.clock.runFor(31_000);
  await page.locator(PRESS['#/shopfloor']).locator(':text("still out")').waitFor({ timeout: 5000 });
});

// Ways the API stops answering after a page has loaded: nothing there, or an answer that is a refusal.
const FAILURES = {
  down: (r) => r.abort('connectionrefused'),
  500: (r) => r.fulfill({ status: 500, json: { detail: 'broken' } }),
  403: (r) => r.fulfill({ status: 403, json: { detail: 'not allowed' } }),
  401: (r) => r.fulfill({ status: 401, json: { detail: 'sign in' } }),
};
// A tab on a plant with no warnings; `api.fail` answers the requests whose address matches `api.only`.
async function quietPlant(t, options = {}) {
  const page = await browser.newPage({ reducedMotion: 'reduce', locale: options.locale ?? 'en-GB' });
  t.after(() => page.close());
  if (options.clock) await page.clock.install();
  const api = { fail: null, only: /./ };
  await page.route(`${apiUrl}/**`, (r) => (api.fail && api.only.test(r.request().url()) ? api.fail(r) : r.continue()));
  // Home with every card that can say nothing is wrong, whatever the role.
  await page.route(`${apiUrl}/**/me/home`, (r) => r.fulfill({ json: { cards: HOME_CARDS } }));
  const go = (route) => page.evaluate((hash) => (location.hash = hash), route);
  await page.goto(address(options.route ?? 'shopfloor'));
  return { page, api, go };
}
const HOME_CARDS = ['my-warnings', 'untaken', 'machines-out', 'shift', 'agents', 'quality'];
const CLEAR = /All clear|\bOK\b|Every open warning has someone|No review waits|Nothing assigned|No machine is out/;
const SHOWN = '#view .badge.good, #view .floor-headline.good, #view .home-figure.good, #view :is(.s-ok)';

test('once a refresh fails, the Shopfloor and Plant no longer say all is well, but what was last known and when (#587)', async (t) => {
  const pages = {
    '#/shopfloor': ['[data-floor-refresh]', '.floor-tile'],
    '#/plant/l1': ['[data-plant-refresh]', '.place-card'],
  };
  for (const [route, [refresh, tile]] of Object.entries(pages))
    for (const [how, fail] of Object.entries(FAILURES)) {
      const { page, api } = await quietPlant(t, { route: route.slice(2) });
      const press = page.locator(`${tile}:has(b:text-is("Press 1"))`);
      await press.locator('.badge.good').waitFor();
      Object.assign(api, { fail, only: /\/warnings/ });
      await page.click(refresh);
      await press.locator(':text("Not known")').waitFor({ timeout: 5000 });
      assert.match(await press.innerText(), /No warnings at \d\d:\d\d/, `${route} ${how}`);
      const said = await page.locator('#view').innerText();
      assert.doesNotMatch(said, CLEAR, `${route} ${how}`);
      assert.equal(await page.locator(SHOWN).count(), 0, `${route} ${how}: green`);
      assert.match(said, route === '#/shopfloor' ? /Not known now: no open warnings at \d\d:\d\d/ : /as of \d\d:\d\d/i);
      api.fail = null;
      await page.click(route === '#/shopfloor' ? refresh : `${ALERT} [data-reconnect]`);
      await press.locator('.badge.good').waitFor({ timeout: 5000 });
      await page.close();
    }
});

test('a refresh that never answers counts as failed after 12 seconds, on the Shopfloor, Plant and Home (#587)', async (t) => {
  for (const route of ['shopfloor', 'plant/l1', 'home']) {
    const { page, api, go } = await quietPlant(t, { route, clock: true });
    await page
      .locator(route === 'home' ? '#view [data-card="untaken"]' : '#view .badge.good')
      .first()
      .waitFor();
    await page.waitForLoadState('networkidle');
    api.fail = () => undefined; // held for good
    if (route === 'home') {
      await go('#/glossary');
      await go('#/');
    } else await page.click('[data-floor-refresh], [data-plant-refresh]');
    await page.clock.runFor(13_000);
    await page.locator('#view :text("last refresh failed")').first().waitFor({ timeout: 5000 });
    const said = (await page.locator('#view').innerText()).replace(/^At \d\d:\d\d: .*$/gm, ''); // what was last known
    assert.doesNotMatch(said, CLEAR, route);
    assert.equal(await page.locator(SHOWN).count(), 0, route);
    await page.close();
  }
});

test('Home, left and returned to while the API fails, says what each card last knew and when (#587)', async (t) => {
  for (const [how, fail] of Object.entries(FAILURES)) {
    const { page, api, go } = await quietPlant(t, { route: 'home' });
    await page.waitForSelector('#view :text("Every open warning has someone")');
    await page.waitForLoadState('networkidle');
    api.fail = fail;
    await go('#/glossary');
    await go('#/');
    const card = page.locator('#view [data-card="untaken"]');
    await card.locator(':text("could not be loaded")').waitFor({ timeout: 5000 });
    assert.match(await card.innerText(), /At \d\d:\d\d: Every open warning has someone/, how);
    await page.waitForLoadState('networkidle');
    // Every card says so: none states a good outcome as if it were now.
    for (const c of await page.locator('#view [data-card]').all()) assert.match(await c.innerText(), /\d\d:\d\d/, how);
    assert.equal(await page.locator(SHOWN).count(), 0, how);
    api.fail = null;
    await card.locator('[data-reconnect]').click();
    await page.waitForSelector('#view [data-card="untaken"] .empty-title:text-is("Every open warning has someone")');
    await page.close();
  }
});

// Each card's title in German, by whether it names one thing: "konnte" or "konnten".
const EIN = { shift: 'Diese Schicht', freshness: 'Datenaktualität', quality: 'Datenqualität' };
const MEHRERE = {
  'my-warnings': 'Meine offenen Warnungen',
  untaken: 'Warnungen, die niemand übernommen hat',
  'machines-out': 'Maschinen außerhalb des Bereichs',
  reviews: 'Prüfungen für mich',
  insights: 'Neueste Erkenntnisse',
  agents: 'Edge-Agents',
};

test('a card of Home that could not be loaded says so of one thing or of several, in German (#645)', async (t) => {
  const { page, api, go } = await quietPlant(t, { route: 'glossary', locale: 'de-DE' });
  const cards = [...Object.keys(EIN), ...Object.keys(MEHRERE)];
  await page.route(`${apiUrl}/**/me/home`, (r) => r.fulfill({ json: { cards } }));
  // No review waits, so that every card has nothing to list, and says so once that is out of date.
  let fail = true;
  await page.route(/\/(reviews|menu-counts)\b/, (r) =>
    fail || r.request().url().includes('/menu-counts') ? FAILURES[500](r) : r.fulfill({ json: [] }),
  );
  await page.waitForLoadState('networkidle');
  const said = async (when, bodies) => {
    for (const [verb, titles, body] of [
      ['konnte', EIN, bodies[0]],
      ['konnten', MEHRERE, bodies[1]],
    ])
      for (const [id, title] of Object.entries(titles)) {
        const card = page.locator(`#view [data-card="${id}"]`);
        const heading = card.locator('.empty-title');
        await card.locator('[data-reconnect]').waitFor({ timeout: 5000 });
        assert.equal(await heading.innerText(), `${title} ${verb} nicht geladen werden`, when);
        assert.match(await card.innerText(), body, `${id}, ${when}`);
      }
  };
  api.fail = FAILURES[500];
  await go('#/');
  await said('never read', [/Die Tiles API hat die Daten nicht gesendet/, /Die Tiles API hat sie nicht gesendet/]);
  // Read, then gone: what was last known.
  api.fail = null;
  fail = false;
  await go('#/glossary');
  await go('#/');
  await page.waitForFunction(
    (n) =>
      document.querySelectorAll('#view [data-card] .empty-title').length === n &&
      !document.querySelector('#view [data-reconnect]'),
    cards.length,
  );
  await page.waitForLoadState('networkidle');
  api.fail = FAILURES[500];
  fail = true;
  await go('#/glossary');
  await go('#/');
  await said('read before', [/Stand \d\d:\d\d: /, /Stand \d\d:\d\d: /]);
});

test('Home keeps the warnings it showed when a refresh fails, marked as of then (#587)', async (t) => {
  const { page, open } = await linkedPlant(t);
  await open('#/');
  const card = page.locator('#view [data-card="untaken"]');
  await card.locator('a:text("plc7.db4")').waitFor();
  await page.waitForLoadState('networkidle');
  await page.route('**/sites/*/**', (r) => r.fulfill({ status: 500, json: { detail: 'broken' } }));
  await page.evaluate(() => (location.hash = '#/glossary'));
  await page.evaluate(() => (location.hash = '#/'));
  await card.locator(':text("As of ")').waitFor({ timeout: 5000 });
  assert.match(await card.innerText(), /plc7\.db4/);
  assert.equal(await card.locator('[data-reconnect]').count(), 1);
});

test('a Shopfloor tablet started while the API is down comes up by itself (#587)', async (t) => {
  const page = await browser.newPage({ reducedMotion: 'reduce' });
  t.after(() => page.close());
  await page.clock.install();
  const api = { down: true };
  await page.route(`${apiUrl}/**`, (r) => (api.down ? r.abort('connectionrefused') : r.continue()));
  await page.goto(address('shopfloor'));
  await page.waitForSelector(UNREACHABLE);
  await page.clock.runFor(31_000); // still down: it says so again
  await page.waitForSelector(UNREACHABLE);
  api.down = false;
  await page.clock.runFor(31_000);
  await page.waitForSelector('#view :text("All clear")', { timeout: 5000 });
});

// ---- what stands as current, and for how long ---------------------------------------------------

const TAB = '#view [data-card="untaken"]';
// Where each page says how things stand: the page, its refresh, what it says when all is well, and
// what it says once that is only what was last known.
const STANDING = {
  shopfloor: ['[data-floor-refresh]', '.floor-headline:text("All clear")', '.floor-headline:text("Not known now")'],
  'plant/l1': ['[data-plant-refresh]', '.place-card .badge.good', `${ALERT}:has-text("Warnings could not be loaded")`],
  home: [null, `${TAB} .empty-title:text("Every open warning has someone")`, `${TAB} :text("Not known since")`],
};
// Reads the page's data again: its button, or, on Home, a new visit.
async function again(page, refresh) {
  if (refresh) return page.click(refresh);
  await page.evaluate(() => (location.hash = '#/glossary'));
  await page.waitForSelector('#view h1:text("Glossary")');
  await page.evaluate(() => (location.hash = '#/'));
}
const seen = (page, selector) => page.locator(selector).first().waitFor({ timeout: 5000 });
// Holds the requests whose address matches, to be answered later in any order, or let go (and those
// after them).
async function hold(page, only) {
  const held = [];
  let holding = true;
  await page.route(
    (u) => only.test(u.href),
    (r) => (holding ? void held.push(r) : r.continue()),
  );
  const until = async (n) => {
    for (let i = 0; held.length < n; i++) {
      assert.ok(i < 100, `${held.length} of ${n} requests came`);
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  };
  const letGo = async () => {
    holding = false;
    for (const r of held.splice(0)) await r.continue();
  };
  return { held, until, letGo };
}
// The answer has reached the page, and the page has had time to draw it.
const settled = (page) =>
  page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
async function answer(page, route, with_) {
  const done = page.waitForEvent(with_ ? 'requestfinished' : 'requestfailed', (r) => r === route.request());
  await (with_ ? route.fulfill(with_) : route.abort('connectionrefused'));
  await done;
  await new Promise((resolve) => setTimeout(resolve, 100));
  await settled(page);
}
const showTab = (page, shown) =>
  page.evaluate((v) => {
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => !v });
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (v ? 'visible' : 'hidden') });
    document.dispatchEvent(new Event('visibilitychange'));
  }, shown);

test('Try again on the Shopfloor keeps the focus on the heading, through the loading one to the headline (#587)', async (t) => {
  for (const only of [/./, /\/warnings/]) {
    const { page, api, go } = await quietPlant(t, { route: 'glossary' });
    await page.waitForLoadState('networkidle');
    Object.assign(api, { fail: FAILURES.down, only });
    if (only.source === '.') await page.goto('about:blank').then(() => page.goto(address('shopfloor')));
    else await go('#/shopfloor');
    const button = page.locator(`${ALERT} [data-reconnect]`);
    await button.waitFor();
    api.fail = null;
    const { until, letGo } = await hold(page, /\/warnings\?/); // the loading state is drawn for sure
    await button.click();
    await until(1);
    await settled(page);
    assert.equal(await page.locator('#view h1.floor-headline').count(), 0, 'the headline is there already');
    assert.equal(await page.evaluate(() => document.activeElement?.tagName), 'H1', 'lost while loading');
    await letGo();
    await seen(page, '#view h1.floor-headline');
    const on = await page.evaluate(() => document.activeElement?.className);
    assert.match(String(on), /floor-headline/, 'the focus is lost when the headline comes');
    await page.close();
  }
});

test('what was read stays current while nothing fails: no late answer is made up (#587)', async (t) => {
  for (const [route, [refresh, well, last]] of Object.entries(STANDING)) {
    const { page } = await quietPlant(t, { route, clock: true });
    await seen(page, well);
    await page.waitForLoadState('networkidle');
    await again(page, refresh);
    await page.waitForLoadState('networkidle');
    await page.clock.runFor(13_000);
    await settled(page);
    assert.equal(await page.locator(last).count(), 0, `${route}: a good read turned old`);
    assert.equal(await page.locator(ALERT).count(), 0, `${route}: says something failed`);
    await seen(page, well);
    await page.close();
  }
});

test('the newest read stands, whatever becomes of an older one: late, answered or failed (#587)', async (t) => {
  // The older read would say that nothing is wrong; the newest has a warning.
  const warned = {
    '#/shopfloor': [
      '[data-floor-refresh]',
      '.floor-headline:text("1 open")',
      `${ALERT}, #view :text("last refresh failed")`,
    ],
    '#/plant/l1': ['[data-plant-refresh]', '.plant-warning:has-text("plc7.db4")', ALERT],
    '#/': [null, `${TAB} a:text("plc7.db4")`, `${TAB} :text("As of ")`],
  };
  const none = (r) => ({ json: r.request().url().includes('linked=yes') ? { signals: [], total: 0 } : [] });
  for (const [route, [refresh, shown, last]] of Object.entries(warned))
    for (const older of ['late', 'answered', 'failed']) {
      const { page, links, open } = await linkedPlant(t);
      links.down = false;
      await page.clock.install();
      await open(route);
      await seen(page, shown);
      await page.waitForLoadState('networkidle');
      const { held, until, letGo } = await hold(page, /\/warnings\?|linked=yes/);
      await again(page, refresh);
      await until(refresh ? 2 : 1);
      await new Promise((resolve) => setTimeout(resolve, 200)); // Home's other cards ask for warnings too
      const old = held.splice(0);
      await page.clock.runFor(5000);
      await again(page, refresh);
      await until(refresh ? 2 : 1);
      await letGo();
      await settled(page);
      if (older === 'late')
        await page.clock.runFor(8000); // 13 s after the older, 8 s after the newest
      else for (const r of old) await answer(page, r, older === 'answered' ? none(r) : null);
      // Drawn again for another reason, the page shows what it holds.
      if (route === '#/shopfloor') await page.click('[data-floor-contrast]');
      if (route === '#/plant/l1') await page.fill('.plant-search input', 'press');
      await page.clock.runFor(300);
      await settled(page);
      await seen(page, shown);
      if (PRESS[route]) assert.match(await page.locator(PRESS[route]).innerText(), /still out/i, `${route}: ${older}`);
      assert.equal(await page.locator(last).count(), 0, `${route}, the older ${older}: the newest is called old`);
      await page.close();
    }
});

test('going offline with a page open, nothing it says stands as current, until read again (#587)', async (t) => {
  for (const [route, [, well]] of Object.entries(STANDING)) {
    const { page } = await quietPlant(t, { route });
    await seen(page, well);
    await page.waitForLoadState('networkidle');
    await page.context().setOffline(true);
    await page.waitForFunction(() => /offline/i.test(document.querySelector('#view').innerText), null, {
      timeout: 5000,
    });
    const now = async (when) => {
      const said = (await page.locator('#view').innerText()).replace(/^At \d\d:\d\d: .*$/gm, '');
      assert.doesNotMatch(said, CLEAR, `${route}: ${when}`);
      assert.equal(await page.locator(SHOWN).count(), 0, `${route}, ${when}: green`);
    };
    await now('offline');
    // Back: still only what was last known, until the API has answered.
    const { until, letGo } = await hold(page, /\/warnings\?/);
    await page.context().setOffline(false);
    await until(1);
    await settled(page);
    if (route !== 'home') await now('back, not read yet');
    else assert.equal(await page.locator(`${TAB} .empty-title:text("Every open")`).count(), 0, 'Home: back');
    await letGo();
    await seen(page, well);
    await page.close();
  }
});

test('a tab shown again reads how things stand at once (#587)', async (t) => {
  for (const [route, [, well, last]] of Object.entries(STANDING)) {
    const { page, api } = await quietPlant(t, { route });
    await seen(page, well);
    await page.waitForLoadState('networkidle');
    await showTab(page, false);
    api.fail = FAILURES.down;
    await showTab(page, true);
    await seen(page, last); // well before the Shopfloor's next 30 seconds
    await page.close();
  }
});

test('linked signals still loading, or with no answer, are not taken as read (#587)', async (t) => {
  for (const [route, machine] of Object.entries(PRESS)) {
    const { page, links, open } = await linkedPlant(t);
    links.down = false;
    await page.clock.install();
    await hold(page, /linked=yes/);
    await open(route);
    await seen(page, '#view :text("plc7.db4")');
    assert.match(await page.locator(machine).innerText(), /Not known/, `${route}: loading`);
    assert.doesNotMatch(await page.locator('#view').innerText(), /not on a machine/i, `${route}: loading`);
    await page.clock.runFor(13_000);
    await seen(page, `${ALERT}:has-text("The linked signals could not be loaded")`);
    await page.close();
  }
});

test('Home shows its cards when what they are has no answer, and takes only the last visit’s (#587)', async (t) => {
  const { page } = await quietPlant(t, { route: 'glossary', clock: true });
  await page.waitForLoadState('networkidle');
  const { held, until } = await hold(page, /\/me\/home$/);
  await page.evaluate(() => (location.hash = '#/'));
  await until(1);
  assert.equal(await page.locator('#view [data-card]').count(), 0);
  await page.clock.runFor(13_000);
  await seen(page, '#view [data-card]'); // the role's
  // Visited again: the newest answer is the one kept, though the older comes after it.
  await again(page, null);
  await until(2);
  await answer(page, held[1], { json: { cards: ['agents'] } });
  await seen(page, '#view [data-card="agents"]');
  await answer(page, held[0], { json: { cards: ['quality'] } });
  assert.deepEqual(
    await page.locator('#view [data-card]').evaluateAll((els) => els.map((e) => e.dataset.card)),
    ['agents'],
    'an older visit’s cards',
  );
});

test('Home’s Try again keeps what was last known until the answer comes (#587)', async (t) => {
  const { page, api } = await quietPlant(t, { route: 'home' });
  await seen(page, STANDING.home[1]);
  await page.waitForLoadState('networkidle');
  api.fail = FAILURES.down;
  await again(page, null);
  const card = page.locator(TAB);
  await seen(page, STANDING.home[2]);
  await page.waitForLoadState('networkidle');
  api.fail = null;
  const { until } = await hold(page, /\/warnings\?/);
  await card.locator('[data-reconnect]').click();
  await until(1);
  await settled(page);
  assert.match(await card.innerText(), /At \d\d:\d\d: Every open warning has someone/);
});

test('the banner’s Try again asks again for what failed too', async () => {
  const { page, api } = await openTab();
  api.down = false;
  await page.goto(address('glossary'));
  await page.waitForLoadState('networkidle');
  api.down = true;
  await page.evaluate(() => (location.hash = '#/work-orders'));
  await page.waitForSelector(ALERT);
  api.down = false;
  await page.click('#offline [data-offline-retry]');
  await filled(page);
  assert.equal(await page.evaluate(() => document.activeElement?.tagName), 'H1', 'Try again lost the focus');
  await page.close();
});

test('without an API set, the Correlation finder and Import data still say to connect one (#587)', async () => {
  const page = await browser.newPage({ reducedMotion: 'reduce' });
  await page.goto(`${httpBase}?api=local#/correlate`);
  await page.waitForSelector('#view :text("Connect to the Tiles API")');
  assert.equal(await page.locator('#view [data-reconnect]').count(), 0);
  await page.goto(`${httpBase}?api=local#/import`);
  await page.waitForSelector('#view :text("Imports go into the Tiles API")');
  assert.equal(await page.locator('#view [data-reconnect]').count(), 0);
  await page.close();
});
