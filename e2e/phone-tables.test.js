// Tables on a phone (#653): a block per row, headed by the record's name, and nothing to scroll
// sideways. Tried with a plant's data on the page. Run with `npm run test:e2e`.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { createTilesServer } from '../server.js';
import { createFakeApi } from './fake-api.js';
import { settled } from './held.js';
import { seedPlant, seedRecords } from './print-seed.js';

let browser;
let server;
let base;
let fake;
let api;
let warning;

before(async () => {
  browser = await chromium.launch();
  server = createTilesServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${server.address().port}/`;
  fake = createFakeApi({ roles: { 'demo@example.com': 'admin' }, timezone: 'Europe/Berlin' });
  api = await fake.listen();
  const seeded = seedPlant(fake, { detectors: 4, events: 12 });
  warning = seeded.warningIds[0];
  await seedRecords(api, seeded);
  for (let i = 0; i < 3; i++) fake.auditAs('site.review_policy', { required: false }, { required: true });
});

after(async () => {
  await browser?.close();
  server?.close();
  await fake?.close();
});

async function open(t, hash, { url = api, lang = 'en', width = 390, init, ...options } = {}) {
  const context = await browser.newContext({
    reducedMotion: 'reduce',
    viewport: { width, height: 844 },
    ...options,
  });
  if (init) await context.addInitScript(init);
  t.after(() => context.close());
  const page = await context.newPage();
  await page.goto(`${base}?${new URLSearchParams({ ...(url ? { api: url } : {}), lang })}#/${hash}`);
  return page;
}

// Each page with tables, and something in the last of them to come.
const PAGES = {
  reviews: '[data-review-list] td',
  warnings: '[data-warning-list] td',
  documents: '[data-doc-list] td',
  insights: '[data-insight-list] td',
  maintenance: '[data-maintenance-list] ~ * td',
  'work-orders': '[data-work-orders] td',
  performance: '[data-cause] td',
  'plant/line-hpdc': '[data-life] td',
  'plant/cell-dc01': '[data-rec-limits] td',
  physics: 'td',
  settings: '[data-audit-rows] td',
};
for (const [width, lang] of [
  [390, 'en'],
  [375, 'de'],
  [360, 'de'],
  [320, 'de'],
])
  test(`every record is read without scrolling its table sideways (${width} px, ${lang})`, async (t) => {
    for (const [hash, last] of [...Object.entries(PAGES), [`warnings?warning=${warning}`, '[data-similar] td']]) {
      const page = await open(t, hash, { lang, width, url: hash === 'physics' ? null : api });
      await page.locator(last).first().waitFor({ state: 'attached' });
      await settled(page);
      const faults = await page.evaluate(() => {
        for (const d of document.querySelectorAll('#view details')) d.open = !d.matches('.table-columns, .menu-wrap');
        const tables = [...document.querySelectorAll('#view .table-wrap')].filter((w) => w.offsetWidth);
        const cells = tables
          .flatMap((w) => [...w.querySelectorAll('.stacks :is(td, th)')])
          .filter((c) => c.offsetWidth);
        return [
          tables.length ? '' : 'no table',
          document.documentElement.scrollWidth > innerWidth ? 'the page scrolls sideways' : '',
          ...tables
            .filter((w) => w.scrollWidth > w.clientWidth && !w.querySelector('.first-stays'))
            .map((w) => `a table scrolls sideways: ${w.innerText.slice(0, 60)}`),
          ...cells.filter((c) => c.scrollWidth > c.clientWidth + 1).map((c) => `cut: ${c.innerText.slice(0, 60)}`),
        ].filter(Boolean);
      });
      assert.deepEqual(faults, [], hash);
      await page.close();
    }
  });

test('a record’s name heads its block, its column’s name only for screen readers; the others’ are shown', async (t) => {
  const page = await open(t, 'documents');
  await page.waitForSelector('[data-doc-list] tbody tr');
  const cells = await page.locator('[data-doc-list] tbody tr:first-child td').evaluateAll((tds) =>
    tds.map((td) => {
      const { content, clipPath, fontSize } = getComputedStyle(td, '::before');
      return { name: content.replaceAll('"', ''), shown: clipPath === 'none', small: fontSize };
    }),
  );
  assert.deepEqual(
    cells.slice(0, 5).map((c) => [c.name, c.shown]),
    [
      ['Title', false],
      ['Pages', true],
      ['Size', true],
      ['Uploaded by', true],
      ['Uploaded', true],
    ],
  );
});

test('what follows a table stands apart from its last block', async (t) => {
  const page = await open(t, 'plant/line-hpdc');
  await page.waitForSelector('[data-coverage] td');
  const gap = await page.locator('[data-coverage] .table-wrap').evaluate((wrap) => {
    return wrap.nextElementSibling.getBoundingClientRect().top - wrap.getBoundingClientRect().bottom;
  });
  assert.ok(gap >= 10, `${gap} px`);
});

test('a name in a later column heads the block; the columns keep their order', async (t) => {
  for (const [hash, box, order, head] of [
    ['settings', '[data-audit-rows]', ['When', 'What', 'Who'], 'What'],
    ['work-orders', '[data-work-orders]', ['No.', 'Work order'], 'Work order'],
  ]) {
    const page = await open(t, hash);
    await page.waitForSelector(`${box} tbody td`);
    const cells = await page
      .locator(`${box} tbody tr:first-child td[data-label]`)
      .evaluateAll((tds) =>
        tds.map((td) => ({ label: td.dataset.label, top: td.getBoundingClientRect().top, name: 'name' in td.dataset })),
      );
    const labels = cells.map((c) => c.label);
    assert.deepEqual(labels.slice(0, order.length), order, hash);
    assert.equal(cells.find((c) => c.name).label, head, hash);
    assert.equal([...cells].sort((a, b) => a.top - b.top)[0].label, head, hash);
    await page.close();
  }
});

test('short values stand two to a line; one alone, and a date with its zone, beside its column’s name', async (t) => {
  const page = await open(t, 'documents');
  await page.waitForSelector('[data-doc-list] tbody tr');
  const at = (n) =>
    page.locator(`[data-doc-list] tbody tr:first-child td:nth-child(${n})`).evaluate((td) => {
      const r = td.getBoundingClientRect();
      const words = document.createRange();
      words.selectNodeContents(td);
      return { x: r.x, y: r.y, lines: words.getClientRects().length, height: Math.round(r.height) };
    });
  const [pages, size, by, uploaded] = [await at(2), await at(3), await at(4), await at(5)];
  assert.equal(pages.y, size.y);
  assert.ok(size.x > pages.x);
  assert.equal(by.x, pages.x);
  assert.ok(uploaded.y > by.y);
  assert.equal(uploaded.lines, 1); // not "25 Dec 2026, 03:56" and "CET" below it
  assert.ok(by.height < pages.height && uploaded.height < pages.height); // name and value on one line
});

for (const width of [390, 320])
  test(`Warnings: the box to select a warning stands beside its name, and takes a tap (${width} px)`, async (t) => {
    const page = await open(t, 'warnings', { width, hasTouch: true });
    const row = page.locator('[data-warning-list] tbody tr').first();
    const box = row.locator('[data-table-row]');
    await box.tap();
    assert.equal(await box.isChecked(), true);
    const [b, n] = [await box.boundingBox(), await row.locator('.row-open').boundingBox()];
    assert.ok(Math.abs(b.y + b.height / 2 - (n.y + n.height / 2)) <= 6, `${b.y} ${n.y}`);
    assert.ok(b.x + b.width <= n.x, 'the name isn’t under the box');
  });

for (const width of [390, 320])
  test(`the list of columns opens within the screen (${width} px)`, async (t) => {
    const page = await open(t, 'documents', { width, lang: 'de' });
    await page.click('.table-columns summary');
    const menu = await page.locator('.table-columns .menu-panel').boundingBox();
    assert.ok(menu.x >= 0 && menu.x + menu.width <= width, `${menu.x} to ${menu.x + menu.width}`);
  });

test('the blocks are sorted by a list above them, as the headers do; it is kept', async (t) => {
  const page = await open(t, 'documents');
  const titles = () => page.locator('[data-doc-list] tbody .row-open').allInnerTexts();
  await page.waitForSelector('[data-doc-list] tbody tr');
  const listed = await titles();
  const sort = page.getByLabel('Sort by');
  await sort.selectOption({ label: 'Title, ascending' });
  const up = await titles();
  assert.deepEqual(up, [...listed].sort());
  await sort.selectOption({ label: 'Title, descending' });
  assert.deepEqual(await titles(), up.toReversed());
  await page.reload();
  await page.waitForSelector('[data-doc-list] tbody tr');
  assert.deepEqual(await titles(), up.toReversed());
  await page.setViewportSize({ width: 1280, height: 800 });
  assert.equal(await sort.isVisible(), false); // the headers are there
});

test('Warning performance: a detector’s name stays in view as its table scrolls sideways on a phone', async (t) => {
  const page = await open(t, 'performance');
  const table = page.locator('.table-wrap:has(.first-stays)');
  await table.waitFor();
  const name = table.locator('tbody td').first();
  const before = await name.boundingBox();
  await table.evaluate((w) => w.scrollTo(400, 0));
  assert.ok((await table.evaluate((w) => w.scrollLeft)) > 100);
  assert.equal((await name.boundingBox()).x, before.x);
  assert.ok(before.width < 390 / 2, `${before.width}`); // with room for the rest
});

test('a box to tick stays beside its words, however long (320 px, German)', async (t) => {
  const beside = (label) =>
    label.evaluate((el) => {
      const box = el.querySelector('input').getBoundingClientRect();
      const words = document.createRange();
      words.selectNodeContents(el);
      const first = [...words.getClientRects()].find((r) => r.width > box.width + 8);
      return first.top < box.bottom && first.left >= box.right;
    });
  const reviews = await open(t, 'reviews', { lang: 'de', width: 320 });
  const policy = reviews.locator('label:has([data-policy])');
  await policy.waitFor();
  assert.equal(await beside(policy), true);
});

test('on a Mac the Ontology’s Undo and Redo name ⌘, elsewhere Ctrl; the list of shortcuts too', async (t) => {
  const mac = () => Object.defineProperty(navigator, 'platform', { get: () => 'MacIntel' });
  for (const [init, lang, undo, redo] of [
    [mac, 'en', '⌘\u00a0Z', '⌘\u00a0Shift\u00a0Z'],
    [undefined, 'de', 'Strg\u00a0Z', 'Strg\u00a0Umschalt\u00a0Z'],
  ]) {
    const page = await open(t, 'ontology', { init, lang, width: 1280 });
    const tip = (what) => page.getAttribute(`[data-${what}]`, 'data-tooltip');
    assert.ok((await tip('undo')).endsWith(`(${undo})`), await tip('undo'));
    assert.ok((await tip('redo')).endsWith(`(${redo})`), await tip('redo'));
    await page.focus('#view h1');
    await page.keyboard.press('?');
    const list = page.locator('dialog.dialog[open]');
    await list.waitFor();
    const rows = (await list.innerText()).replaceAll(/[\u00a0\s]+/g, ' ');
    assert.ok(rows.includes(undo.replaceAll('\u00a0', ' ')), rows);
    assert.equal(rows.includes('⌘'), Boolean(init));
  }
});
