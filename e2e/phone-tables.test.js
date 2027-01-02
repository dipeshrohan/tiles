// Tables on a phone (#653): a block per row, headed by the record's name, and nothing to scroll
// sideways. Tried with a plant's data on the page. Run with `npm run test:e2e`.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { createTilesServer } from '../server.js';
import { createFakeApi } from './fake-api.js';
import { settled } from './held.js';
import { seedPlant, seedRecords } from './print-seed.js';
import { seedJobs } from './maintenance-seed.js';

let browser;
let server;
let base;
let fake;
let api;
let warning;
let dataset;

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
  dataset = fake.datasets[0].id;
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
  import: '[data-import-history] td',
  correlate: '[data-result] td',
  design: '[data-run] td',
  onboarding: '.wizard-panel td',
  settings: '[data-audit-rows] td',
};
// What a person does before a page has its table.
const FIRST = {
  import: (page) =>
    page.setInputFiles('[data-import-file]', {
      name: 'readings.csv',
      mimeType: 'text/csv',
      buffer: Buffer.from(
        `time,${Array.from({ length: 12 }, (_, i) => `dc01.accumulator_pressure_${i}`)}\n2026-09-01T06:00:00Z${',160.5'.repeat(12)}`,
      ),
    }),
  correlate: async (page) => {
    await page.evaluate((id) => (location.hash = `#/correlate?dataset=${id}`), dataset);
    await page.click('#correlate-form [type=submit]');
    await page.locator('details:has(.file) summary').click();
  },
  design: (page) => page.click('form:has([name=note]) [type=submit]'),
  onboarding: async (page) => {
    await page.click('[data-step=agent]');
    await page.click('.wizard-panel button.primary');
    await page.click('[data-step=mapping]');
  },
};
for (const [width, lang] of [
  [390, 'en'],
  [375, 'de'],
  [360, 'de'],
  [320, 'de'],
])
  test(`every record is read without scrolling its table sideways (${width} px, ${lang})`, async (t) => {
    for (const [hash, last] of [...Object.entries(PAGES), [`warnings?warning=${warning}`, '[data-similar] td']]) {
      const page = await open(t, hash, {
        lang,
        width,
        url: ['physics', 'design', 'onboarding'].includes(hash) ? null : api,
      });
      await FIRST[hash]?.(page);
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
  // The planned stops' list is in a box of its own: the form under it stands apart as much.
  const at = (h) => new Date(Date.now() + h * 3_600_000).toISOString();
  fake.setPlannedStops([{ id: 'p1', asset: 'DC-01', reason: '', starts_at: at(24), ends_at: at(26) }]);
  t.after(() => fake.setPlannedStops([]));
  const performance = await open(t, 'performance');
  await performance.waitForSelector('[data-planned-remove]');
  const apart = await performance.locator('#planned-form').evaluate((form) => {
    return form.getBoundingClientRect().top - form.previousElementSibling.getBoundingClientRect().bottom;
  });
  assert.ok(apart >= 20, `${apart} px`);
});

test('Remaining life: the component heads its block, on a place and on a machine', async (t) => {
  for (const [hash, labels] of [
    ['plant/line-hpdc', ['Machine', 'Component']],
    ['plant/cell-dc01', ['Component', 'Now / limit']],
  ]) {
    const page = await open(t, hash);
    const row = page.locator('[data-life] tbody tr').first();
    await row.waitFor();
    const cells = await row.evaluate((r) => [...r.cells].slice(0, 2).map((c) => c.dataset.label));
    assert.deepEqual(cells, labels, hash);
    assert.equal(await row.locator('[data-name]').getAttribute('data-label'), 'Component', hash);
    await page.close();
  }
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
  assert.equal(await page.locator('[data-doc-list] tbody tr:first-child td:nth-child(5)[data-line]').count(), 1);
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
    const [b, n] = [
      await box.boundingBox(),
      await row.locator('.row-open').evaluate((a) => {
        const words = document.createRange();
        words.selectNodeContents(a);
        const { x, y, height } = words.getClientRects()[0]; // its first line: a long name takes two
        return { x, y, height };
      }),
    ];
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

test('on a phone, the next page of a table starts at its first row, under the top bar', async (t) => {
  for (let i = 0; i < 60; i++) fake.auditAs('site.review_policy', { required: false }, { required: i % 2 === 0 });
  const page = await open(t, 'settings');
  await page.waitForSelector('[data-audit-rows] tbody tr');
  await page.locator('[data-audit-rows] [data-table-page="1"]').click();
  const first = page.locator('[data-audit-rows] tbody tr').first();
  const { y } = await first.boundingBox();
  assert.ok(y >= 52 && y < 300, `${y}`);
  assert.equal(await page.evaluate(() => document.activeElement.hasAttribute('data-table-page')), true);
  // Sorted, it starts again at the first page, and the choice keeps the focus.
  const sort = page.locator('[data-audit-rows] [data-table-sort]');
  await sort.selectOption({ index: 1 });
  assert.equal(await page.locator('[data-audit-rows] [data-table-page="-1"]').isDisabled(), true);
  assert.equal(await sort.evaluate((s) => s === document.activeElement), true);
});

test('Warnings on a phone: every row is selected above the list; the actions stay in view; clearing keeps the focus', async (t) => {
  const page = await open(t, 'warnings', { hasTouch: true });
  const list = page.locator('[data-warning-list]');
  await list.locator('[data-table-row]').first().waitFor();
  const rows = await list.locator('[data-table-row]').count();
  assert.ok(rows > 5);
  await page.getByLabel('Select every row', { exact: true }).and(page.locator(':visible')).check();
  assert.equal(await list.locator('[data-table-row]:checked').count(), rows);
  const onEvery = () => page.evaluate(() => document.activeElement.matches('[data-table-every]'));
  assert.equal(await onEvery(), true);
  // Safari doesn't focus a box it is tapped on: the list does.
  for (const checked of [false, true]) {
    await list.locator('[data-table-every]').evaluate((box, to) => {
      box.blur();
      box.checked = to;
      box.dispatchEvent(new Event('change', { bubbles: true }));
    }, checked);
    assert.equal(await list.locator('[data-table-row]:checked').count(), checked ? rows : 0);
    assert.equal(await onEvery(), true);
  }
  await list.locator('tbody tr').last().scrollIntoViewIfNeeded();
  const bar = await list.locator('.bulk-bar').boundingBox();
  assert.ok(bar.y >= 51 && bar.y < 200, `${bar.y}`);
  await list.locator('[data-table-clear]').click();
  assert.equal(await list.locator('[data-table-row]:checked').count(), 0);
  assert.equal(await onEvery(), true);
  // The boxes pass under the top bar: a tap on its arrow goes back.
  await list.locator('[data-table-row]').evaluateAll((boxes) => scrollBy(0, boxes[4].getBoundingClientRect().top - 14));
  const back = await page.locator('#crumbs li:nth-last-child(2) a').boundingBox();
  await page.touchscreen.tap(back.x + back.width / 2, back.y + back.height / 2);
  await page.waitForFunction(() => location.hash === '#/', null, { timeout: 5000 });
});

test('Sort by names the column a list is sorted by, hidden or not', async (t) => {
  const page = await open(t, 'documents', {
    init: () =>
      localStorage.setItem(
        'tiles:table:documents',
        JSON.stringify({ sort: { key: 'size', dir: 'desc' }, hidden: ['size'] }),
      ),
  });
  await page.waitForSelector('[data-doc-list] tbody tr');
  const sort = page.getByLabel('Sort by');
  const said = () => sort.evaluate((s) => s.selectedOptions[0].text);
  assert.equal(await said(), 'Size, descending');
  await sort.selectOption({ label: 'As listed' });
  assert.equal(await said(), 'As listed');
});

test('Compact draws the blocks closer', async (t) => {
  const page = await open(t, 'documents');
  const row = page.locator('[data-doc-list] tbody tr').first();
  await row.waitFor();
  const before = await row.evaluate((r) => r.offsetHeight);
  await page.click('[data-table-density]');
  // With less motion a style takes one frame more (a transition of 0.01 ms).
  await page.waitForFunction(
    (most) =>
      document.querySelector('.density-compact [data-doc-list] tbody tr, [data-doc-list] .density-compact tbody tr')
        ?.offsetHeight < most,
    before - 24,
    { timeout: 5000 },
  );
});

test('Sort by isn’t printed, on narrow paper either', async (t) => {
  const page = await open(t, 'documents');
  await page.waitForSelector('[data-doc-list] tbody tr');
  assert.equal(await page.locator('.stacks-sort').isVisible(), true);
  await page.emulateMedia({ media: 'print' });
  assert.equal(await page.locator('.stacks-sort').isVisible(), false);
  // What stands before it is kept with the table after it.
  const kept = await page.locator('.stacks-sort').evaluate((s) => {
    const p = document.createElement('p');
    s.before(p);
    return getComputedStyle(p).breakAfter;
  });
  assert.equal(kept, 'avoid');
});

test('Coverage on a phone shows ten machines and a button for the rest; what a badge says isn’t said again', async (t) => {
  const own = createFakeApi({ roles: { 'demo@example.com': 'admin' } });
  t.after(() => own.close());
  const url = await own.listen();
  own.commitAs(
    'maria',
    [
      { kind: 'addNode', node: { id: 'line-1', type: 'Line', label: 'Line 1', props: {} } },
      { kind: 'addNode', node: { id: 'm1', type: 'Machine', label: 'Machine 1', props: {} } },
      { kind: 'addEdge', edge: { id: 'e1', from: 'line-1', rel: 'contains', to: 'm1' } },
    ],
    'The line',
  );
  const machine = (i) => ({
    id: `m${i}`,
    label: `Machine ${i}`,
    asset: `M-${i}`,
    signal_nodes: 4,
    signals: 3,
    detectors: i === 2 ? 1 : 0,
    models: 0,
    event_streams: [],
    missing: i === 2 ? [] : ['detector'],
  });
  own.setCoverage({
    place: 'line-1',
    machines: Array.from({ length: 14 }, (_, i) => machine(i + 1)),
    totals: { machines: 14, covered: 1, with_signals: 14, with_detectors: 1, with_events: 0 },
  });
  const page = await open(t, 'plant/line-1', { url });
  const rows = page.locator('[data-coverage] tbody tr');
  await rows.first().waitFor();
  const shown = () => rows.evaluateAll((all) => all.filter((r) => r.offsetHeight).length);
  assert.equal(await shown(), 10);
  await page.emulateMedia({ media: 'print' });
  assert.equal(await shown(), 14); // paper has no button: it has them all
  await page.emulateMedia({ media: 'screen' });
  const labels = (n) =>
    rows.nth(n).evaluate((r) => [...r.cells].filter((c) => c.offsetHeight).map((c) => c.dataset.label));
  assert.deepEqual(await labels(0), ['Machine', 'Missing', 'Signals', 'Event streams']);
  assert.deepEqual(await labels(1), ['Machine', 'Missing', 'Signals', 'Detectors', 'Models', 'Event streams']);
  const all = page.getByRole('button', { name: 'Show all 14 machines' });
  await all.click();
  assert.equal(await shown(), 14);
  const fewer = page.getByRole('button', { name: 'Show the first 10 machines' });
  assert.equal(await fewer.evaluate((b) => b === document.activeElement), true);
  await fewer.click();
  assert.equal(await shown(), 10);
  await page.setViewportSize({ width: 1280, height: 800 });
  assert.equal(await shown(), 14);
  assert.equal(await all.isVisible(), false);
});

test('Coverage folded again on a phone: its button is in view, below the top bar, with the focus', async (t) => {
  for (const width of [390, 320, 639]) {
    const page = await open(t, 'plant', { url: null, width, hasTouch: true });
    const button = page.locator('[data-coverage-all]');
    for (const press of [() => button.tap(), () => page.keyboard.press('Enter')]) {
      await button.tap();
      assert.equal(await button.getAttribute('aria-expanded'), 'true');
      await press();
      assert.equal(await button.getAttribute('aria-expanded'), 'false');
      const { y, height } = await button.boundingBox();
      assert.ok(y >= 52 && y + height <= 844, `${y} at ${width} px`);
      assert.equal(await button.evaluate((b) => b === document.activeElement), true);
    }
    await page.close();
  }
});

test('a machine’s signal: Plot stands beside its reading (390 px, 320 px)', async (t) => {
  for (const width of [390, 320]) {
    const page = await open(t, 'plant/cell-dc01', { width });
    const row = page.locator('.reads tbody tr:has(.one-line)').first();
    await row.waitFor();
    const [reading, plot] = [await row.locator('td').nth(1).boundingBox(), await row.locator('.btn').boundingBox()];
    assert.ok(plot.x >= reading.x + reading.width, `${width} px`);
    assert.ok(plot.y < reading.y + reading.height && reading.y < plot.y + plot.height, `${width} px`);
  }
});

test('Warning performance: a block per detector on a phone, those with warnings first, without figures of nothing', async (t) => {
  for (const [lang, words] of [
    ['en', ['Events warned of', 'Followed by an event', 'False per day', 'Warning time', 'Resolved as']],
    [
      'de',
      ['Gewarnte Ereignisse', 'Mit folgendem Ereignis', 'Fehl\u00adalarme pro Tag', 'Vorwarnzeit', 'Abgeschlossen als'],
    ],
  ]) {
    const page = await open(t, 'performance', { url: null, lang, hasTouch: true });
    await page.locator('[data-detector-row]').first().waitFor();
    // Those with nothing to count are under one line, which says how many and opens by keyboard.
    const rows = page.locator('[data-detector-row]').filter({ visible: true });
    assert.equal(await rows.count(), 9, lang);
    const fold = page.locator('[data-whole=quiet]');
    assert.match(await fold.innerText(), /\b3 (?:detectors with nothing to count|Detektoren ohne Werte)/);
    assert.equal(await fold.getAttribute('aria-expanded'), 'false');
    await fold.focus();
    await page.keyboard.press('Enter');
    await page.waitForSelector('[data-whole=quiet][aria-expanded=true]:focus');
    assert.equal(await rows.count(), 12, lang);
    const blocks = await page.locator('[data-detector-row]').evaluateAll((rows) =>
      rows.map((row) => {
        const shown = [...row.cells].filter((c) => c.checkVisibility());
        return {
          name: row.querySelector('b').textContent,
          warnings: Number(row.cells[2].textContent),
          events: !row.cells[3].textContent.includes('/\u00a00 '),
          // Each value is under its label, none beside it.
          under: shown.slice(1).every((c) => getComputedStyle(c).display === 'block'),
          labels: shown.slice(1).map((c) => c.dataset.label),
          inside: shown.every((c) => c.getBoundingClientRect().right <= innerWidth && c.scrollWidth <= c.clientWidth),
        };
      }),
    );
    assert.equal(blocks.length, 12);
    const quiet = blocks.findIndex((b) => !b.warnings);
    assert.equal(quiet, 3, lang);
    assert.deepEqual(
      blocks.slice(quiet).map((b) => b.events),
      [...Array(6).fill(true), ...Array(3).fill(false)],
    );
    for (const part of [blocks.slice(0, 3), blocks.slice(3, 9), blocks.slice(9)]) {
      const names = part.map((b) => b.name);
      assert.deepEqual(names, [...names].sort(), lang);
    }
    assert.ok(
      blocks.slice(quiet).every((b) => !b.warnings && b.labels.length <= 3),
      lang,
    );
    // What a label means can be looked up on the first block, once.
    const terms = await page.locator('.block-label .term').evaluateAll((all) => all.map((e) => e.dataset.term));
    assert.deepEqual(terms, ['asset', 'false-per-day', 'warning-time', 'percentile', 'outcome'], lang);
    await page.locator('.block-label [data-term=false-per-day]').tap();
    await page.waitForSelector('#tooltip:visible');
    for (const [i, word] of words.entries()) assert.ok(blocks[0].labels[i + 2].startsWith(word), `${lang}: ${word}`);
    assert.ok(
      blocks.every((b) => b.inside && b.under),
      lang,
    );
  }
});

test('Warning performance: three planned stops on a phone, ten on a wider screen, until all are asked for', async (t) => {
  const page = await open(t, 'performance', { url: null });
  const rows = page.locator('[data-planned] tbody tr').filter({ visible: true });
  const said = page.locator('[data-planned] p', { hasText: 'nearest to now' }).filter({ visible: true });
  await rows.first().waitFor();
  assert.equal(await rows.count(), 3);
  assert.equal(await said.innerText(), 'The 3 nearest to now, of 483.');
  assert.equal(await page.locator('[data-planned] tbody [data-line]').count(), 0);
  // What needs a server says so without being pointed at.
  assert.match(await page.locator('[data-planned]').innerText(), /This needs a Tiles server/);
  await page.setViewportSize({ width: 1280, height: 844 });
  assert.equal(await rows.count(), 10);
  assert.equal(await said.innerText(), 'The 10 nearest to now, of 483.');
  assert.equal(await page.locator('[data-whole=quiet]').isVisible(), true); // on every screen
  // No row of four noughts, and why a detector answers for stops it doesn't watch for.
  const quiet = page.locator('[data-detector-row]').nth(3).locator('td');
  assert.equal(await quiet.last().innerText(), '–');
  assert.match(await page.locator('#view').innerText(), /every stop and scrap event of its asset/);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.click('[data-whole=planned]');
  await page.waitForFunction(() => document.querySelectorAll('[data-planned] tbody tr').length === 483);
  assert.equal(await rows.count(), 483);
});

test('a long button in a phone’s list takes two lines at 320 px, and a short one’s word stays whole (#654)', async (t) => {
  const page = await open(t, 'performance', { lang: 'de' });
  const lines = (button) =>
    button.evaluate((b) => {
      const range = document.createRange();
      range.selectNodeContents(b);
      return new Set([...range.getClientRects()].map((r) => Math.round(r.top))).size;
    });
  const set = page.locator('[data-asset-form] button').first();
  await set.waitFor();
  assert.equal(await lines(set), 1);
  const long = page.locator('.stacks td .btn').first();
  await long.evaluate((b) => (b.textContent = 'Detektoren ohne Warnungen und ohne Ereignisse anzeigen'));
  await page.setViewportSize({ width: 320, height: 800 });
  assert.ok((await lines(long)) > 1);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 320);
});

test('the focus around a planned stop’s Remove is drawn whole on a phone, nothing cutting it at its side', async (t) => {
  const at = (h) => new Date(Date.now() + h * 3_600_000).toISOString();
  fake.setPlannedStops([{ id: 'p1', asset: 'DC-01', reason: '', starts_at: at(24), ends_at: at(26) }]);
  t.after(() => fake.setPlannedStops([]));
  const page = await open(t, 'performance');
  const remove = page.locator('[data-planned-remove]:visible').first();
  await remove.waitFor();
  await remove.focus();
  const cut = await remove.evaluate((el) => {
    const { outlineWidth, outlineOffset } = getComputedStyle(el);
    const edge = el.getBoundingClientRect().left - parseFloat(outlineWidth) - parseFloat(outlineOffset);
    const by = [];
    for (let box = el.parentElement; box !== document.body; box = box.parentElement)
      if (getComputedStyle(box).overflowX !== 'visible' && box.getBoundingClientRect().left > edge)
        by.push(box.className);
    return edge < 0 ? [...by, 'the window'] : by;
  });
  assert.deepEqual(cut, []);
});

test('Warning performance: a list opened or closed by keyboard keeps the focus on its button', async (t) => {
  const page = await open(t, 'performance', { url: null });
  const keeps = async (width, lists) => {
    await page.setViewportSize({ width, height: 844 });
    for (const list of lists)
      for (const key of ['Enter', 'Space'])
        for (const open of ['true', 'false']) {
          const button = `[data-whole=${list}]`;
          await page.focus(button);
          await page.keyboard.press(key);
          await page.waitForSelector(`${button}[aria-expanded=${open}]:focus`);
        }
  };
  await page.waitForSelector('[data-whole=planned]');
  for (const width of [390, 1024, 1280]) await keeps(width, ['quiet', 'planned']);
  // Every event: more than a phone shows at first.
  await page.fill('#performance-form [name=codes]', '');
  await page.click('#performance-form [type=submit]');
  await page.waitForSelector('[data-whole=events]', { state: 'attached' });
  await keeps(390, ['events', 'planned']);
});

test('Warning performance: ten events on a phone until all are asked for, so the planned stops are near', async (t) => {
  const page = await open(t, 'performance', { url: null });
  await page.locator('[data-detector-row]').first().waitFor();
  const all = page.locator('[data-whole=events]');
  assert.equal(await all.count(), 0); // four events: nothing to ask for
  await page.fill('#performance-form [name=codes]', '');
  await page.click('#performance-form [type=submit]');
  await all.waitFor();
  const rows = page.locator('[data-events] tbody tr').filter({ visible: true });
  assert.equal(await rows.count(), 10);
  assert.equal(await all.innerText(), 'Show all 200 events');
  await all.press('Enter');
  await page.waitForSelector('[data-whole=events][aria-expanded=true]:focus');
  assert.equal(await rows.count(), 200);
  await all.click();
  await page.waitForSelector('[data-whole=events][aria-expanded=false]');
  assert.equal(await rows.count(), 10);
  await page.setViewportSize({ width: 1280, height: 844 });
  assert.equal(await rows.count(), 200);
  assert.equal(await all.isVisible(), false);
});

test('Warning performance: between a phone and a desktop every figure is in view, under its name', async (t) => {
  for (const [lang, url] of [
    ['en', null],
    ['de', null],
    ['de', undefined], // a site whose assets can be set
  ])
    for (const width of [640, 700, 900, 1024, 1279]) {
      const page = await open(t, 'performance', { url, lang, width });
      await page.locator('[data-detector-row]').first().waitFor();
      if (url === null) await page.click('[data-whole=quiet]');
      if (url === null) await page.waitForSelector('[data-whole=quiet][aria-expanded=true]');
      // No asset, date or short code is broken.
      const events = page.locator('[data-events] tbody tr').first().locator('td');
      for (const n of url === null ? [0, 1, 3] : [0, 1])
        assert.ok(
          (await events.nth(n).evaluate((c) => {
            const range = document.createRange();
            range.selectNodeContents(c);
            return range.getBoundingClientRect().height;
          })) < 24,
          `${lang} ${width}: ${n}`,
        );
      const rows = await page.locator('[data-detector-row]').evaluateAll((all) =>
        all.map((row) => {
          const cells = [...row.cells];
          const edge = row.getBoundingClientRect().right;
          return {
            shown: cells.every((c) => c.checkVisibility()),
            inside: cells.every((c) => c.getBoundingClientRect().right <= edge + 0.5 && c.scrollWidth <= c.clientWidth),
            field: [...row.querySelectorAll('input')].every((x) => x.clientWidth >= 70), // room for DC-01
            named: cells.slice(1).every((c) => c.dataset.label || c.colSpan > 1),
            // One grid: the asset under the name, and the second line's figures under the first's.
            grid: cells.map((c) => {
              const box = c.getBoundingClientRect();
              return [Math.round(box.left), Math.round(box.top)];
            }),
            // The button beside its field, level with it, inside its column.
            beside: [...row.querySelectorAll('form')].every((f) => {
              const [field, button] = [...f.children].map((x) => x.getBoundingClientRect());
              const level = Math.abs(field.top + field.bottom - button.top - button.bottom) <= 2;
              return (
                level &&
                button.height < 32 &&
                button.left > field.right &&
                button.right <= f.parentElement.getBoundingClientRect().right
              );
            }),
          };
        }),
      );
      assert.ok(rows.length >= 4);
      assert.ok(
        rows.every((x) => x.shown && x.inside && x.field && x.named && x.beside),
        `${lang} ${width}: ${JSON.stringify(rows)}`,
      );
      for (const { grid } of rows.filter((x) => x.grid.length === 8)) {
        const [name, asset, ...figures] = grid;
        const [above, below] = [figures.slice(0, 3), figures.slice(3)];
        const lefts = (cells) => cells.map(([left]) => left);
        assert.deepEqual(lefts(above), lefts(below), `${lang} ${width}`);
        assert.equal(name[0], asset[0], `${lang} ${width}`);
        assert.ok(
          above.every(([, top]) => top === name[1]) && below.every(([, top]) => top === asset[1]),
          `${lang} ${width}`,
        );
      }
      assert.equal(await page.locator('.flat-heads').evaluate((x) => x.scrollWidth - x.parentElement.clientWidth), 0);
      await page.close();
    }
});

test('Warning performance: every code chosen can be read on a phone, and Enter shows the report', async (t) => {
  const page = await open(t, 'performance', { url: null });
  const codes = page.locator('#performance-form [name=codes]');
  await page.locator('[data-detector-row]').first().waitFor();
  const before = (await codes.boundingBox()).height;
  await codes.fill('DT-HYD, DT-FUR, DT-DIE, DT-ELE, DT-TOOL, SC-POR, SC-FLA');
  assert.ok((await codes.boundingBox()).height > before);
  assert.ok(await codes.evaluate((c) => c.scrollWidth <= c.clientWidth && c.scrollHeight <= c.clientHeight));
  await codes.fill('DT-HYD');
  await codes.press('Enter');
  await page.waitForSelector('[data-kpis]:not(:has-text("4 of 4"))');
  assert.equal(await codes.inputValue(), 'DT-HYD');
  // The planned stops' too, on a site whose codes can be set.
  const site = await open(t, 'performance');
  const planned = site.locator('#planned-codes [name=codes]');
  await planned.fill('PL-DIE, PL-PM, PL-SHD, PL-TIP, PL-TRL, CHANGEOVER');
  assert.ok((await planned.boundingBox()).height > 40);
  assert.ok(await planned.evaluate((c) => c.scrollWidth <= c.clientWidth && c.scrollHeight <= c.clientHeight));
  const sent = site.waitForRequest((r) => r.method() === 'PUT' && r.url().endsWith('/planned-codes'));
  await planned.press('Enter');
  assert.equal((await sent).postDataJSON().codes.length, 6);
});

test('Warning performance: its detectors fit at 1280 px, and Show is level with the codes', async (t) => {
  for (const lang of ['en', 'de']) {
    const page = await open(t, 'performance', { lang, width: 1280 });
    const table = page.locator('.table-wrap:has(.first-stays)');
    await table.waitFor();
    assert.equal(await table.evaluate((w) => w.scrollWidth - w.clientWidth), 0, lang);
    const form = page.locator('#performance-form');
    for (const width of [1440, 1280, 1024]) {
      await page.setViewportSize({ width, height: 844 });
      // No wider than the window: the German button under the planned stops was.
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${lang} ${width} px`);
      const [codes, show] = [
        await form.locator('[name=codes]').boundingBox(),
        await form.locator('[type=submit]').boundingBox(),
      ];
      const middle = (b) => b.y + b.height / 2;
      assert.ok(Math.abs(middle(codes) - middle(show)) <= 1, `${lang} ${width} px`);
      assert.ok(codes.width >= 200, `${lang} ${width} px: ${codes.width}`);
    }
  }
});

test('a long file name chosen to upload breaks within its card (390 px and 1280 px)', async (t) => {
  const file = {
    name: `${'Xray_results_of_every_casting_machine_'.repeat(5)}.csv`,
    mimeType: 'text/csv',
    buffer: Buffer.from('time,a\n2026-01-01T00:00:00Z,1\n'),
  };
  for (const [route, input, said] of [
    ['correlate', '[name=file]', '[data-chosen-file]'],
    ['import', '[data-import-file]', 'p:has-text("Xray_results")'],
  ]) {
    const page = await open(t, route);
    for (const width of [390, 1280]) {
      await page.setViewportSize({ width, height: 844 });
      await page.setInputFiles(input, file);
      const over = await page
        .locator(said)
        .first()
        .evaluate((p) => p.scrollWidth - p.clientWidth);
      assert.equal(over, 0, `${route} ${width} px`);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${route} ${width} px`);
    }
  }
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

test('Plant’s tables stay within their cards between a phone and a wide window; a button holds its words', async (t) => {
  for (const [hash, url] of [
    ['plant/line-hpdc', api],
    ['plant/cell-dc01', api],
    ['plant/dc-03', null],
    ['plant/line-2', null],
  ])
    for (const lang of ['en', 'de']) {
      const page = await open(t, hash, { url, lang, width: 700 });
      await page.locator('[data-life] td').first().waitFor();
      await settled(page);
      for (const width of [640, 700, 820, 821, 900, 1000, 1100, 1280]) {
        await page.setViewportSize({ width, height: 844 });
        const faults = await page.evaluate(() => {
          for (const d of document.querySelectorAll('#view details')) d.open = true;
          const said = (e) => (e.closest('.card')?.querySelector('h2') ?? e).innerText;
          return [
            ...[...document.querySelectorAll('#view .table-wrap')]
              .filter((w) => w.scrollWidth > w.clientWidth)
              .map((w) => `${said(w)}: ${w.scrollWidth - w.clientWidth} px wider than its card`),
            ...[...document.querySelectorAll('#view td .btn')]
              .filter((b) => b.scrollHeight > b.clientHeight || b.offsetHeight < 24)
              .map((b) => `cut or low: ${b.innerText}`),
          ];
        });
        assert.deepEqual(faults, [], `${hash} ${lang} at ${width} px`);
      }
      await page.close();
    }
});

test('Shopfloor: a long machine name breaks rather than widening the page (320 px, German)', async (t) => {
  const page = await open(t, 'shopfloor', { lang: 'de', width: 320 });
  await page.waitForSelector('.floor-card h2');
  // Set by hand: the longest the plant's data gives, whatever the font.
  const over = await page.evaluate(() => {
    document.querySelector('.floor-card h2').textContent = 'Kaltkammerdruckgussmaschine DC-04';
    const tag = document.querySelector('.floor-card .floor-tag');
    if (tag) tag.textContent = 'dc04.intensification_pressure_buildup_time';
    return document.documentElement.scrollWidth - innerWidth;
  });
  assert.equal(over, 0);
});

test('a machine’s timeline names the signal above each chart, with its tag', async (t) => {
  const page = await open(t, 'plant/dc-03', { url: null });
  await page.waitForSelector('[data-timeline] .chart-box');
  const names = () =>
    page.locator('[data-timeline] .chart-box').evaluateAll((all) => all.map((c) => c.previousElementSibling.innerText));
  const said = await names();
  assert.equal(said.length, 6);
  assert.equal(said[0], 'DC-03 shot accumulator pressure, recharged dc03.accumulator_pressure');
  assert.equal(new Set(said).size, 6);
});

test('a timeline’s times stand apart, above and under every chart, on a narrow phone and a wide window (#653)', async (t) => {
  for (const width of [320, 390, 1280]) {
    const page = await open(t, 'plant/dc-03', { url: null, width });
    await page.waitForSelector('[data-timeline] svg.lanes');
    for (const range of await page
      .locator('[data-timeline-range]')
      .evaluateAll((all) => all.map((b) => b.dataset.timelineRange))) {
      await page.click(`[data-timeline-range="${range}"]`);
      await page.waitForSelector(`[data-timeline-range="${range}"][aria-pressed="true"]`);
      await page.waitForSelector('[data-timeline] svg.lanes');
      const near = await page.locator('[data-timeline] svg.chart').evaluateAll((charts) =>
        charts.flatMap((c) => {
          const times = [...c.querySelectorAll('text.tick[text-anchor="middle"]')].map((x) => [
            x.textContent,
            x.getBoundingClientRect(),
          ]);
          if (times.length < 2) return [`only ${times.length} times`];
          return times.flatMap(([text, b], i) => {
            const next = times[i + 1];
            return next && next[1].left - b.right < 4 ? [`${text} | ${next[0]}`] : [];
          });
        }),
      );
      assert.deepEqual(near, [], `${range} at ${width} px`);
    }
  }
});

test('past jobs on a phone: ten of a page, and said so above Next, or all of them, page after page', async (t) => {
  const own = createFakeApi({ roles: { 'demo@example.com': 'viewer' } });
  t.after(() => own.close());
  seedJobs(own);
  const page = await open(t, 'maintenance', { url: await own.listen() });
  const rows = page.locator('[data-table=maintenance] tbody tr');
  await rows.first().waitFor();
  const shown = () => rows.evaluateAll((all) => all.filter((r) => r.offsetHeight).length);
  assert.equal(await shown(), 10);
  const said = page.getByText('The first 10 of the 50 jobs on this page are shown.');
  const next = page.locator('.table-paging button:text-is("Next")');
  assert.ok((await said.boundingBox()).y < (await next.boundingBox()).y);
  await page.emulateMedia({ media: 'print' });
  assert.equal(await shown(), 50); // paper has them all, and no button
  assert.equal(await said.isVisible(), false);
  await page.emulateMedia({ media: 'screen' });
  // The next ten of another page, then all of it, and of the one after.
  await next.click();
  await page.waitForSelector('.table-paging:has-text("51–100 of")');
  assert.equal(await shown(), 10);
  await page.getByRole('button', { name: 'Show all 50 jobs' }).click();
  assert.equal(await shown(), 50);
  assert.equal(await said.count(), 0);
  await next.click();
  await page.waitForSelector('.table-paging:has-text("101–150 of")');
  assert.equal(await shown(), 50);
  const fewer = page.getByRole('button', { name: 'Show the first 10 jobs' });
  await fewer.click();
  assert.equal(await shown(), 10);
  const button = page.locator('[data-maintenance-all]');
  assert.equal(await button.evaluate((b) => b === document.activeElement), true);
  const { y, height } = await button.boundingBox();
  assert.ok(y >= 52 && y + height <= 844, `${y}`);
  // Ten or fewer have no button; a wider screen shows them all.
  await page.setViewportSize({ width: 1280, height: 800 });
  assert.equal(await shown(), 50);
  assert.equal(await button.isVisible(), false);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.fill('[name=q]', [...own.maintenance.keys()][0]);
  await page.press('[name=q]', 'Enter');
  await page.waitForSelector('#view [role=status]:text-is("1 job")');
  assert.equal(await button.count(), 0);
});

test('past jobs on a phone: all of a page open where it stood, and Back from a machine returns to its job', async (t) => {
  const page = await open(t, 'maintenance', { url: null });
  const row = (n) => page.locator('[data-table=maintenance] tbody tr').nth(n - 1);
  await row(1).waitFor();
  const shown = () =>
    page.locator('[data-table=maintenance] tbody tr').evaluateAll((all) => all.filter((r) => r.offsetHeight).length);
  const top = (n) => row(n).evaluate((r) => Math.round(r.getBoundingClientRect().top));
  const near = async (n, was) => {
    await page.waitForFunction(
      ([i, y]) => {
        const r = document.querySelectorAll('[data-table=maintenance] tbody tr')[i - 1];
        return r && Math.abs(r.getBoundingClientRect().top - y) < 3;
      },
      [n, was],
    );
    await page.waitForTimeout(1000); // and it stays so
    assert.ok(Math.abs((await top(n)) - was) < 3, `job ${n} at ${await top(n)}, not ${was}`);
  };
  // To a job's machine and back, twice: where it was, each time.
  const there = async (n) => {
    await row(n).evaluate((r) => r.scrollIntoView({ block: 'center' }));
    await page.waitForTimeout(200);
    const was = await top(n);
    for (let i = 0; i < 2; i++) {
      await row(n)
        .locator('a')
        .first()
        .evaluate((a) => a.click());
      await page.waitForSelector('#view .plant-sheet');
      await page.goBack();
      await near(n, was);
    }
  };
  await there(8);
  assert.equal(await shown(), 10);
  const button = page.getByRole('button', { name: 'Show all 50 jobs' });
  await button.scrollIntoViewIfNeeded();
  const [y, tenth] = [await page.evaluate(() => scrollY), await top(10)];
  await button.click();
  assert.equal(await shown(), 50);
  assert.ok(Math.abs((await page.evaluate(() => scrollY)) - y) < 3);
  assert.ok(Math.abs((await top(10)) - tenth) < 3);
  assert.equal(await row(11).evaluate((r) => r === document.activeElement), true);
  await there(30);
  assert.equal(await shown(), 50);
  // The menu's link starts another visit, with ten; Back is the one before it.
  const menuTo = async (id) => {
    await page.click('#menu');
    await page.click(`#nav a[href="#/${id}"]`);
  };
  await menuTo('signals');
  await page.waitForSelector('#view h1:has-text("Signals")');
  await menuTo('maintenance');
  await row(1).waitFor();
  assert.equal(await shown(), 10);
  await page.goBack();
  await page.waitForSelector('#view h1:has-text("Signals")');
  await page.goBack();
  await row(1).waitFor();
  assert.equal(await shown(), 50);
  // A reload is the same visit.
  await page.reload();
  await row(50).waitFor();
  assert.equal(await shown(), 50);
  // Folded from the keyboard with the list's top on the screen: its button comes into view.
  const fewer = page.getByRole('button', { name: 'Show the first 10 jobs' });
  await fewer.focus();
  await page.waitForTimeout(1000); // the reload's place is put back by now
  await page.evaluate(() => scrollTo(0, 0));
  await page.keyboard.press('Enter');
  assert.equal(await shown(), 10);
  const box = await button.boundingBox();
  assert.ok(box.y >= 52 && box.y + box.height <= 844, `${box.y}`);
});
