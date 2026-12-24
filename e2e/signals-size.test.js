// Signals remembers how long its list was, per API and site, for the next visit's skeleton (#618;
// the layout shift itself is measured in e2e/perf/layout-shift-sites.test.js). Run with `npm run test:e2e`.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { createTilesServer } from '../server.js';
import { createFakeApi } from './fake-api.js';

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

const at = new Date(Date.now() - 60_000).toISOString();
async function site(t, count) {
  const fake = createFakeApi({ roles: { 'demo@example.com': 'engineer' } });
  const url = await fake.listen();
  t.after(() => fake.close());
  fake.addSignals(
    Array.from({ length: count }, (_, i) => ({
      tag: `dc01.sensor_${String(i).padStart(2, '0')}`,
      readings: [{ at, value: i }],
    })),
  );
  return { fake, url };
}
async function person(t, init) {
  const context = await browser.newContext({ reducedMotion: 'reduce', viewport: { width: 1280, height: 900 } });
  if (init) await context.addInitScript(init);
  t.after(() => context.close());
  return context;
}
const open = async (context, url, query = '') => {
  const page = await context.newPage();
  page.errors = [];
  page.on('pageerror', (e) => page.errors.push(e.message));
  await page.goto(`${httpBase}?api=${encodeURIComponent(url)}#/signals${query}`);
  return page;
};
const rows = (page, n) =>
  page.waitForFunction((k) => document.querySelectorAll('[data-signal-results] tbody tr[data-row]').length === k, n);
const height = (page) => page.evaluate(() => document.querySelector('[data-signal-results]').offsetHeight);
const settle = (page) =>
  page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
const kept = (page) =>
  page.evaluate(() =>
    Object.fromEntries(Object.entries(localStorage).filter(([k]) => k.startsWith('tiles:signals-size:'))),
  );
// The skeleton's height, with the list held back.
async function skeletonHeight(context, { fake, url }) {
  fake.slowSearch('', 1500);
  const page = await open(context, url);
  await page.waitForSelector('[data-signal-results] .loading-table', { state: 'attached' });
  const tall = await height(page);
  await page.close();
  fake.slowSearch('', 0);
  return tall;
}
const FULL = 70 * 9 + 44; // 70vh of the window, and the tools

test('the skeleton is as tall as the list was, each API its own (#618)', async (t) => {
  const few = await site(t, 3);
  const many = await site(t, 60);
  const context = await person(t);
  assert.equal(await skeletonHeight(context, few), FULL); // never seen: a full table's
  let page = await open(context, few.url);
  await rows(page, 3);
  await settle(page);
  const list = await height(page);
  assert.ok(list < 350, `${list} px for three signals`);
  await page.close();
  assert.equal(await skeletonHeight(context, few), list);
  assert.equal(await skeletonHeight(context, many), FULL); // the other API's list isn't this one's
  // Another density is another height.
  page = await open(context, few.url);
  await rows(page, 3);
  await page.click('[data-table-density]');
  await settle(page);
  const compact = await height(page);
  assert.ok(compact < list);
  await page.close();
  assert.equal(await skeletonHeight(context, few), compact);
});

test('a search shrinks the list, and its length is not remembered (#618)', async (t) => {
  const { url } = await site(t, 60);
  const context = await person(t);
  // A visit whose address has a search: nothing is kept.
  let page = await open(context, url, '?q=sensor_07');
  await rows(page, 1);
  await settle(page);
  assert.deepEqual(await kept(page), {});
  await page.close();

  page = await open(context, url);
  await rows(page, 60);
  await settle(page);
  const before = await kept(page);
  // The site's own, and the one a visit goes by before the site has loaded (none chosen: the first).
  const id = (await (await fetch(`${url}/sites`)).json())[0].id;
  assert.deepEqual(Object.keys(before).sort(), [`tiles:signals-size:${url}|`, `tiles:signals-size:${url}|${id}`]);
  const tall = await height(page);
  await page.fill('#signal-search [name=q]', 'sensor_07');
  await rows(page, 1);
  await settle(page);
  const short = await height(page);
  assert.ok(short < tall - 300, `${tall} px, then ${short} px`);
  assert.deepEqual(await kept(page), before);
  assert.deepEqual(page.errors, []);
});

test('a list that could not be read is not remembered (#618)', async (t) => {
  const few = await site(t, 3);
  const context = await person(t);
  few.fake.failNext('GET', /\/signals$/, 500, 'It broke');
  const page = await open(context, few.url);
  await page.waitForSelector('[data-signal-results] [role=alert]');
  await settle(page);
  assert.deepEqual(await kept(page), {});
  await page.close();
  assert.equal(await skeletonHeight(context, few), FULL);
});

test('in another window the skeleton keeps to that window’s frame (#618)', async (t) => {
  const many = await site(t, 60);
  const context = await person(t);
  const visit = async (high) => {
    const page = await context.newPage();
    await page.setViewportSize({ width: 1280, height: high });
    await page.goto(`${httpBase}?api=${encodeURIComponent(many.url)}#/signals`);
    await rows(page, 60);
    await settle(page);
    const tall = await height(page);
    await page.close();
    return tall;
  };
  const list = await visit(900); // the window skeletonHeight opens
  // Seen in a low window, then opened in a higher one: the rows below the frame's edge count.
  await visit(500);
  assert.equal(await skeletonHeight(context, many), list);
  // And the other way round: never taller than 70% of the window.
  await visit(1200);
  assert.equal(await skeletonHeight(context, many), list);
});

test('the site that opens has its own size, not the one of the site last opened (#618)', async (t) => {
  const [few, many] = [await site(t, 3), await site(t, 60)];
  const context = await person(t);
  // One API with two sites, `many` the second: whoever chose none is given the first listed.
  const OTHER = '22222222-2222-2222-2222-222222222222';
  const [first] = await (await fetch(`${few.url}/sites`)).json();
  let sites = [first, { ...first, id: OTHER, slug: 'plant-2', name: 'Plant 2' }];
  await context.route(
    (u) => u.href.startsWith(few.url),
    (route) => {
      const url = route.request().url();
      const closed = () => {}; // the page left before its answer came
      if (url === `${few.url}/sites`)
        return route
          .fetch()
          .then((response) => route.fulfill({ response, json: sites }))
          .catch(closed);
      if (!url.includes(OTHER)) return route.fallback();
      const there = url.replace(few.url, many.url).replace(OTHER, first.id);
      return route
        .fetch({ url: there })
        .then((response) => route.fulfill({ response }))
        .catch(closed);
    },
  );
  let page = await open(context, few.url);
  await rows(page, 3);
  await settle(page);
  assert.ok((await height(page)) < 350);
  await page.close();
  // The other site is listed first now, and has not been seen here.
  sites = [...sites].reverse();
  const held = many.fake.holdNext('GET', /\/signals$/);
  page = await open(context, few.url);
  await held.arrived; // the site is open, its list on the way
  await settle(page);
  assert.equal(await height(page), FULL);
  held.release();
  await rows(page, 60);
});

test('a form, a report or the bulk actions in the list don’t count as its length (#618)', async (t) => {
  const { url } = await site(t, 3);
  const [{ id }] = await (await fetch(`${url}/sites`)).json();
  const checked = await fetch(`${url}/sites/${id}/signals/quality`, {
    method: 'POST',
    headers: { 'x-tiles-user': 'demo@example.com', 'content-type': 'application/json' },
    body: '{}',
  });
  assert.equal(checked.status, 200);
  const page = await open(await person(t), url);
  await rows(page, 3);
  await settle(page);
  const [before, list] = [await kept(page), await height(page)];
  await page.locator('[data-signal-results] [data-edit]').first().click();
  await page.waitForSelector('#signal-form');
  await settle(page);
  assert.ok((await height(page)) > list);
  assert.deepEqual(await kept(page), before);
  await page.click('[data-cancel-edit]');
  await page.waitForSelector('#signal-form', { state: 'detached' });
  // A signal's quality report opens under its row.
  await page.locator('[data-signal-results] [data-quality]').first().click();
  await page.waitForSelector('[data-quality][aria-expanded=true]');
  await settle(page);
  assert.ok((await height(page)) > list);
  assert.deepEqual(await kept(page), before);
  await page.locator('[data-signal-results] [data-quality]').first().click();
  await page.waitForSelector('[data-quality][aria-expanded=true]', { state: 'detached' });
  await page.locator('[data-signal-results] tbody input[type=checkbox]').first().click();
  await page.waitForSelector('.bulk-bar');
  await settle(page);
  assert.ok((await height(page)) > list);
  assert.deepEqual(await kept(page), before);
});

test('Signals works when the browser keeps nothing, or kept nonsense (#618)', async (t) => {
  const few = await site(t, 3);
  const blocked = await person(t, () => {
    for (const method of ['getItem', 'setItem'])
      Storage.prototype[method] = () => {
        throw new DOMException('denied', 'SecurityError');
      };
  });
  for (let visit = 0; visit < 2; visit++) {
    assert.equal(await skeletonHeight(blocked, few), FULL);
    const page = await open(blocked, few.url);
    await rows(page, 3);
    await settle(page);
    assert.deepEqual(page.errors, []);
    await page.close();
  }
  for (const nonsense of ['{"a":1}', '["x",null]', '[-5,20]', '[100]', '[999999,999999]', 'not JSON']) {
    const context = await person(t);
    const page = await open(context, few.url);
    await rows(page, 3);
    await settle(page);
    await page.evaluate((v) => {
      for (const k of Object.keys(localStorage)) if (k.startsWith('tiles:signals-size:')) localStorage.setItem(k, v);
    }, nonsense);
    await page.close();
    assert.equal(await skeletonHeight(context, few), FULL, nonsense);
  }
});
