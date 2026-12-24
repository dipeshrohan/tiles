// Display faults of #653: the record lists' room, what a phone cuts off, words that stay in another
// language. Each is tried with a plant's data on the page. Run with `npm run test:e2e`.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { isDeepStrictEqual } from 'node:util';
import { chromium } from 'playwright';
import { createTilesServer } from '../server.js';
import { createFakeApi } from './fake-api.js';
import { seedPlant, seedRecords } from './print-seed.js';

let browser;
let server;
let httpBase;
let fake;
let api;
let warning;

before(async () => {
  browser = await chromium.launch();
  server = createTilesServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  httpBase = `http://127.0.0.1:${server.address().port}/`;
  fake = createFakeApi({ roles: { 'demo@example.com': 'admin' }, timezone: 'Europe/Berlin' });
  api = await fake.listen();
  const seeded = seedPlant(fake, { detectors: 4, events: 12 });
  warning = seeded.warningIds[0];
  const { site, signal } = await seedRecords(api, seeded);
  for (const n of [1, 2, 3])
    fake.requestReviewAs(
      'maria@example.com',
      [{ kind: 'addNode', node: { id: `line-${n}`, type: 'Line', label: `Line ${n}`, props: {} } }],
      `Add line ${n}`,
    );
  for (const title of ['Friction and porosity rise together on DC-01', 'The vacuum drops before scrap'])
    await fetch(`${api}${site}/insights`, {
      method: 'POST',
      headers: { 'x-tiles-user': 'maria@example.com', 'content-type': 'application/json' },
      body: JSON.stringify({
        title,
        summary: 'Seen over two shifts.',
        actions: ['Check the seal'],
        source: { kind: 'series', signals: [signal.id], start: seeded.start, end: seeded.end },
      }),
    });
});

after(async () => {
  await browser?.close();
  server?.close();
  await fake?.close();
});

async function open(t, hash, { url = api, lang = '', ...options } = {}) {
  const context = await browser.newContext({ reducedMotion: 'reduce', ...options });
  t.after(() => context.close());
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const query = new URLSearchParams({ ...(url ? { api: url } : {}), ...(lang ? { lang } : {}) });
  await page.goto(`${httpBase}?${query}#/${hash}`);
  return { page, errors };
}

const LISTS = {
  reviews: { rows: '[data-review-list] [data-review]', name: 'Change reviews' },
  insights: { rows: '[data-insight-list] [data-insight]', name: 'Insights' },
  documents: { rows: '[data-doc-list] [data-doc]', name: 'Documents' },
};
for (const [id, { rows, name }] of Object.entries(LISTS))
  for (const width of [960, 1280])
    test(`${name}: the list has the whole width until a record is open; the focus goes back to its row (${width} px)`, async (t) => {
      const { page, errors } = await open(t, id, { viewport: { width, height: 800 } });
      await page.waitForFunction((r) => document.querySelectorAll(r).length >= 3, rows);
      const keys = await page.locator(rows).evaluateAll((els) => els.map((e) => e.dataset.key));
      const at = () =>
        page.evaluate((r) => {
          const split = document.querySelector('.split');
          return {
            open: document.querySelector(`${r.split(' ')[0]} .sel`)?.dataset.key ?? null,
            focus: document.activeElement.closest(r)?.dataset.key ?? null,
            whole: split.querySelector('.split-list').getBoundingClientRect().width / split.clientWidth > 0.99,
            record: Boolean(split.querySelector('.split-record')),
          };
        }, rows);
      const settles = async (key, focus = key) => {
        const all = { open: key, focus, whole: key === null, record: key !== null };
        for (let i = 0; i < 60 && !isDeepStrictEqual(await at(), all); i++) await page.waitForTimeout(50);
        assert.deepEqual(await at(), all);
      };
      await settles(null);
      // What state each is in is seen without scrolling the table sideways.
      const frame = await page.locator(`${rows.split(' ')[0]} .table-wrap`).boundingBox();
      if (id !== 'documents') {
        const status = await page.locator(`${rows} .badge`).first().boundingBox();
        assert.ok(status.x + status.width <= frame.x + frame.width, 'the status is cut off');
      }
      await page.locator(`${rows} .row-open`).nth(1).click();
      await settles(keys[1]);
      await page.keyboard.press('j');
      await settles(keys[2]);
      await page.click('.split-back');
      await settles(null, keys[2]);
      await page.locator(`${rows} .row-open`).first().click();
      await settles(keys[0]);
      await page.goBack();
      await settles(null, keys[0]);
      await page.goForward();
      await page.waitForSelector(`${rows}.sel[data-key="${keys[0]}"]`);
      // A long title leaves the breadcrumbs no room at 960 px; the menu's link is the list too.
      await page.click(width < 1280 ? `#nav a[href="#/${id}"]` : `#crumbs a:has-text("${name}")`);
      await settles(null, keys[0]);
      assert.deepEqual(errors, []);
    });

// What is within `sel` and runs out of it at the sides.
const cut = (page, sel, parts) =>
  page.evaluate(
    ([s, p]) =>
      [...document.querySelectorAll(s)].flatMap((box) => {
        const b = box.getBoundingClientRect();
        return [...box.querySelectorAll(p)]
          .filter((e) => {
            const r = e.getBoundingClientRect();
            return r.width > 0 && (r.right > b.right + 1 || r.left < b.left - 1);
          })
          .map((e) => e.textContent.trim());
      }),
    [sel, parts],
  );

for (const width of [320, 390]) {
  const phone = { viewport: { width, height: 800 }, isMobile: true, hasTouch: true };
  test(`a German phone shows every filter tab of a list (${width} px)`, async (t) => {
    for (const [hash, ready] of [
      ['warnings', '[data-warning-list] [data-warning]'],
      ['insights', LISTS.insights.rows],
      ['reviews', LISTS.reviews.rows],
    ]) {
      const { page } = await open(t, hash, { ...phone, lang: 'de' });
      await page.waitForSelector(ready);
      assert.ok((await page.locator('#view .tabs button').count()) >= 2, hash);
      assert.deepEqual(await cut(page, '#view .tabs', 'button'), [], hash);
    }
  });

  test(`a phone shows similar past warnings and a document's details whole (${width} px)`, async (t) => {
    // Without the API: the sample plant's warnings have similar ones.
    const sample = await open(t, 'warnings', { ...phone, url: null });
    await sample.page.locator('[data-warning-list] .row-open').first().click();
    const similar = sample.page.locator('[data-similar]');
    await similar.locator('td').first().waitFor();
    assert.deepEqual(await cut(sample.page, '[data-similar]', 'td, td *'), []);
    // A block per row: each value under its column's name.
    const names = await similar.locator('thead th').evaluateAll((els) => els.map((e) => e.textContent.trim()));
    const row = similar.locator('tbody tr').first().locator('td');
    const shown = await row.evaluateAll((els) =>
      els.map((e) => getComputedStyle(e, '::before').content.replace(/^"|"$/g, '')),
    );
    assert.deepEqual(shown, names);
    assert.deepEqual(sample.errors, []);

    const { page } = await open(t, 'documents/1', { ...phone, lang: 'de' });
    await page.waitForSelector('[data-doc-record] td');
    const wrap = page.locator('[data-doc-record] .table-wrap');
    assert.ok(await wrap.evaluate((el) => el.scrollWidth <= el.clientWidth), 'the details run out of their card');
  });
}

test('words that follow each other are kept apart: a warning’s detector and its machine’s place', async (t) => {
  const { page } = await open(t, 'warnings', { url: null });
  await page.locator('[data-warning-list] .row-open').first().click();
  await page.waitForSelector('[data-warning-detail] .chart');
  assert.match(await page.locator('[data-warning-detail]').innerText(), /DC-0\d die-casting machine · Die casting › /);
});

test('German pages say their statistical terms in German', async (t) => {
  const terms = (page) => page.locator('#view .term').evaluateAll((els) => els.map((e) => e.textContent.trim()));
  const shown = [];
  for (const [hash, ready, url] of [
    ['performance', '#view table', api],
    [`warnings?warning=${warning}`, '[data-warning-detail] .chart', api],
    ['physics', '#view svg.chart', null],
    ['quality', '#view svg.chart', null],
  ]) {
    const { page } = await open(t, hash, { url, lang: 'de' });
    await page.waitForSelector(ready);
    await page.waitForSelector('#view .term');
    shown.push(...(await terms(page)));
  }
  const english =
    /^(baseline|detectors?|events?|median|outcome|persistence|precision|recall|residual|robust σ|threshold|virtual sensor|warning time|warnings?|wear)$/;
  assert.deepEqual(
    shown.filter((w) => english.test(w) && w !== 'Median'),
    [],
  );
  for (const word of ['Trefferquote', 'Genauigkeit', 'Vorwarnzeit', 'Detektor', 'Persistenz', 'Residuum'])
    assert.ok(shown.includes(word), `${word} in ${shown.join(', ')}`);
});

test('Home names whose cards they are in German, by the role', async (t) => {
  const own = createFakeApi({ roles: { 'demo@example.com': 'engineer' } });
  const url = await own.listen();
  t.after(() => own.close());
  const { page } = await open(t, '', { url, lang: 'de' });
  await page.waitForSelector('#view [data-card]');
  assert.match(await page.locator('#view').innerText(), /Karten für die Rolle Engineer\. Mit „Anpassen“/);
});

test('an account in another language than the browser: Settings’ parts filled before it was known are in it too', async (t) => {
  const own = createFakeApi({ roles: { 'demo@example.com': 'admin' } });
  const url = await own.listen();
  t.after(() => own.close());
  const site = '11111111-1111-1111-1111-111111111111';
  const kept = {
    theme: 'system',
    density: 'comfortable',
    motion: 'system',
    language: 'de',
    numbers: 'auto',
    time_zone: 'site',
    shortcuts: true,
  };
  const put = await fetch(`${url}/sites/${site}/me/preferences`, {
    method: 'PUT',
    headers: { 'x-tiles-user': 'demo@example.com', 'content-type': 'application/json' },
    body: JSON.stringify(kept),
  });
  assert.equal(put.status, 200);
  const context = await browser.newContext({ locale: 'en-GB', reducedMotion: 'reduce' });
  t.after(() => context.close());
  const page = await context.newPage();
  // The account's language comes once the page's parts are there.
  let answer;
  const filled = new Promise((resolve) => (answer = resolve));
  await page.route('**/me/preferences', async (r) => {
    await filled;
    await r.continue();
  });
  await page.goto(`${httpBase}?api=${encodeURIComponent(url)}#/settings`);
  await page.waitForSelector('#feedback:has-text("No feedback yet")');
  await page.waitForSelector('[data-ux-setting]:has-text("Record UX analytics")');
  answer();
  await page.waitForSelector('html[lang=de]');
  await page.waitForSelector('#feedback:has-text("Noch kein Feedback")', { timeout: 5000 });
  await page.waitForSelector('[data-ux-setting]:has-text("UX-Analyse an den Standorten")', { timeout: 5000 });
  assert.equal(await page.locator('#feedback:has-text("No feedback yet")').count(), 0);
});
