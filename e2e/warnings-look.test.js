// How Warnings and Shopfloor are laid out (#687): what is wrong first and in words, one quiet row of
// controls, and on a phone the first warning on the first screen. On the sample plant, English and German.
// Run with `npm run test:e2e`.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { chromium } from 'playwright';
import { createTilesServer } from '../server.js';
import { createFakeApi } from './fake-api.js';
import { seedPlant } from './print-seed.js';

let browser;
let server;
let base;

before(async () => {
  browser = await chromium.launch();
  server = createTilesServer({});
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${server.address().port}/`;
});

after(async () => {
  await browser?.close();
  await new Promise((resolve) => server?.close(resolve));
});

async function open(t, hash, { lang = 'en', width = 1280, height = 844, api = '' } = {}) {
  const context = await browser.newContext({ reducedMotion: 'reduce', viewport: { width, height } });
  t.after(() => context.close());
  const page = await context.newPage();
  await page.goto(`${base}?lang=${lang}${api && `&api=${encodeURIComponent(api)}`}#/${hash}`);
  await page.waitForSelector(hash.startsWith('shopfloor') ? '.floor-card' : '[data-warning]');
  return page;
}
const LANGS = ['en', 'de'];
const WIDTHS = [1280, 1024, 820, 390, 320];
const sideways = (page) => page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
// How many rows boxes stand in: each starts below the middle of the one before.
const lines = (locator) =>
  locator.evaluateAll((els) => {
    const middles = els
      .filter((e) => e.checkVisibility())
      .map((e) => e.getBoundingClientRect())
      .map((r) => (r.top + r.bottom) / 2)
      .sort((a, b) => a - b);
    return middles.filter((m, i) => i === 0 || m - middles[i - 1] > 12).length;
  });

test('a warning’s row leads with its machine and what is wrong; the tag is second, the rest under Columns', async (t) => {
  for (const [lang, what] of [
    ['en', 'DC-01 die-casting machine Shot accumulator: pressure builds up too slowly'],
    ['de', 'DC-01 die-casting machine Druckspeicher: Druck baut sich zu langsam auf'],
  ]) {
    const page = await open(t, 'warnings', { lang });
    const row = page.locator('[data-warning]').first();
    assert.equal((await row.locator('.row-open').innerText()).replace(/\s+/g, ' '), what);
    const weight = (selector) => row.locator(selector).evaluate((e) => Number(getComputedStyle(e).fontWeight));
    assert.ok((await weight('.row-open b')) > (await weight('.mono')));
    const shown = () =>
      page.locator('[data-warning-list] [data-sort]').evaluateAll((els) => els.map((e) => e.dataset.sort));
    assert.deepEqual(await shown(), ['warning', 'status', 'started', 'out', 'signal']);
    // The CSV has every column, those off too.
    const [file] = await Promise.all([page.waitForEvent('download'), page.click('[data-table-csv]')]);
    const header = readFileSync(await file.path(), 'utf8').split('\n')[0];
    for (const name of lang === 'en' ? ['Machine', 'Detector', 'Outcome'] : ['Maschine', 'Detektor', 'Ergebnis'])
      assert.ok(header.includes(name), `${name} in ${header}`);
    // A column off at first can be chosen, and stays chosen.
    await page.click('.table-columns summary');
    await page
      .locator('.table-columns label')
      .nth(5)
      .click({ position: { x: 60, y: 10 } }); // its words
    assert.equal(await page.locator('.table-columns[open]').count(), 1);
    await page.reload();
    await page.waitForSelector('[data-warning]');
    assert.ok((await shown()).includes('detector'), (await shown()).join());
  }
});

test('a date, and how long it was out, stay on one line at every width', async (t) => {
  for (const lang of LANGS)
    for (const width of WIDTHS) {
      const page = await open(t, 'warnings', { lang, width });
      const broken = await page
        .locator('[data-warning] .one-line')
        .evaluateAll((els) => els.filter((e) => e.offsetHeight > 30).map((e) => e.textContent));
      assert.deepEqual(broken, [], `${lang}, ${width} px`);
      assert.ok((await sideways(page)) <= 0, `${lang}, ${width} px: sideways`);
      await page.context().close();
    }
});

test('the list’s controls are one row, on a phone with a row to select and sort; the first warning is on the first screen', async (t) => {
  for (const lang of LANGS)
    for (const width of WIDTHS) {
      const page = await open(t, 'warnings', { lang, width });
      const controls = page.locator('.quiet .table-tools :is(.btn, select, .tabs)');
      assert.equal(await lines(controls), 1, `${lang}, ${width} px`);
      const row = await page.locator('[data-warning]').first().boundingBox();
      assert.ok(row.y + row.height <= 500, `${lang}, ${width} px: the first warning ends at ${row.y + row.height}`);
      await page.context().close();
    }
});

test('the list’s menus open within the screen; a filter set is counted on Filters', async (t) => {
  for (const width of [1280, 820, 320]) {
    const page = await open(t, 'warnings', { lang: 'de', width });
    for (const menu of ['[data-filters-menu]', '[data-views-menu]', width < 640 ? '.table-more' : '.table-columns']) {
      await page.click(`${menu} > summary`);
      const box = await page.locator(`${menu} .menu-panel`).boundingBox();
      assert.ok(box.x >= 0 && box.x + box.width <= width, `${menu} at ${width} px: ${box.x} to ${box.x + box.width}`);
      // It lies over the rows: Escape closes it, the focus back on its button, and so does a press elsewhere.
      await page.keyboard.press('Escape');
      assert.equal(await page.locator(`${menu}[open]`).count(), 0, `${menu} after Escape`);
      assert.ok(await page.locator(`${menu} > summary`).evaluate((e) => e === document.activeElement));
      await page.click(`${menu} > summary`);
      await page.click('.topbar h1, .topbar', { position: { x: 2, y: 2 } });
      assert.equal(await page.locator(`${menu}[open]`).count(), 0, `${menu} after a press elsewhere`);
    }
    await page.click('[data-filters-menu] > summary');
    await page.selectOption('[data-filter=signal]', { index: 1 });
    await page.waitForSelector('.filter-chip');
    assert.equal(await page.locator('[data-filters-menu] .badge').innerText(), '1');
    await page.context().close();
  }
});

test('Shopfloor: a warning’s buttons, and the page’s own, are in one row, 64 px or more, their words inside', async (t) => {
  for (const lang of LANGS)
    for (const width of WIDTHS) {
      const page = await open(t, 'shopfloor', { lang, width });
      const what = `${lang}, ${width} px`;
      assert.equal(await lines(page.locator('.floor-tools > .btn')), 1, `the page’s own: ${what}`);
      assert.equal(await lines(page.locator('.floor-card').first().locator('.btn')), 1, `a warning’s: ${what}`);
      for (const [words, w, h, out] of await page
        .locator('.floor .btn')
        .evaluateAll((els) =>
          els.map((e) => [e.textContent.trim(), e.offsetWidth, e.offsetHeight, e.scrollWidth - e.clientWidth]),
        ))
        assert.ok(w >= 64 && h >= 64 && out <= 0, `${words}: ${w}×${h}, ${out} px out (${what})`);
      assert.ok((await sideways(page)) <= 0, `${what}: sideways`);
      await page.context().close();
    }
});

test('Shopfloor: on a phone the line under the headline, however long, stands clear of the buttons', async (t) => {
  const fake = createFakeApi({ roles: { 'demo@example.com': 'admin' } });
  t.after(() => fake.close());
  const api = await fake.listen();
  seedPlant(fake, { detectors: 2, events: 2 });
  for (const lang of LANGS)
    for (const width of [390, 320]) {
      const page = await open(t, 'shopfloor', { lang, width, api });
      const gap = await page.evaluate(() => {
        const words = document.createRange();
        words.selectNodeContents(document.querySelector('.floor-line'));
        return (
          document.querySelector('.floor-tools').getBoundingClientRect().top - words.getBoundingClientRect().bottom
        );
      });
      assert.ok(gap >= 8, `${gap} px (${lang}, ${width} px)`);
      await page.context().close();
    }
});

test('Shopfloor: the headline is a sentence, before the buttons, that follows what people do', async (t) => {
  for (const [lang, none, one, take] of [
    ['en', '8 warnings, none taken yet', '8 warnings, 7 not taken yet', "I'm on it"],
    ['de', '8 Warnungen, noch keine übernommen', '8 Warnungen, 7 noch nicht übernommen', 'Übernehmen'],
  ]) {
    const page = await open(t, 'shopfloor', { lang, width: 390 });
    const headline = page.locator('.floor-headline');
    assert.equal(await headline.innerText(), none);
    const [head, tools] = [await headline.boundingBox(), await page.locator('.floor-tools').boundingBox()];
    assert.ok(head.y + head.height <= tools.y);
    await page.locator('.floor-card .btn', { hasText: take }).first().click();
    await page.waitForSelector(`.floor-headline:text-is("${one}")`);
  }
});

// A plant of the fake API with a signal still out and one back.
async function outAndBack(t) {
  const fake = createFakeApi({ timezone: 'Europe/Berlin' });
  const api = await fake.listen();
  t.after(() => fake.close());
  const at = (hours) => new Date(Date.now() - hours * 3_600_000).toISOString();
  const common = { peak: 3000, baseline: 1800, threshold: 2200, readings: 9 };
  fake.raiseWarning('press.still', [], { ...common, started_at: at(1.9), last_at: at(0), ended_at: null });
  fake.raiseWarning('press.back', [], { ...common, started_at: at(340), last_at: at(300), ended_at: at(300) });
  return api;
}

test('a warning says in words whether its signal is still out or back, in the list, beside a record and on the Shopfloor', async (t) => {
  const api = await outAndBack(t);
  for (const [lang, still, back, floorStill, floorBack] of [
    [
      'en',
      /Still out, 2 h/,
      /Back since \d+ \w+, was out 2 days/,
      /Still out for 1 h 5\d min/,
      /Back since .*, was out 2 days/,
    ],
    [
      'de',
      /Noch außerhalb, 2 h/,
      /Zurück seit \d+\. \S+, war 2 Tage außerhalb/,
      /Noch außerhalb, seit 1 h 5\d min/,
      /Zurück seit .*, war 2 Tage außerhalb/,
    ],
  ]) {
    const page = await open(t, 'warnings', { lang, api });
    const row = (tag) => page.locator('[data-warning]', { hasText: tag });
    assert.match((await row('press.still').innerText()).replace(/\s+/g, ' '), still);
    assert.match((await row('press.back').innerText()).replace(/\s+/g, ' '), back);
    // On paper (A4 between its margins) a length of time keeps its unit beside it.
    await page.emulateMedia({ media: 'print' });
    await page.setViewportSize({ width: 680, height: 960 });
    const split = await page
      .locator('[data-warning] .one-line')
      .evaluateAll((els) => els.filter((e) => e.getClientRects().length > 1).map((e) => e.innerText));
    assert.deepEqual(split, [], lang);
    assert.ok((await sideways(page)) <= 0, `${lang}: wider than the paper`);
    await page.emulateMedia({ media: null });
    await page.setViewportSize({ width: 1280, height: 844 });
    await row('press.still').locator('.row-open').click();
    await page.waitForSelector('.has-record [data-warning-detail] h2');
    const beside = (await page.locator('[data-warning-list]').innerText()).replace(/\s+/g, ' ');
    assert.match(beside, still);
    assert.match(beside, lang === 'en' ? /Back since \d/ : /Zurück seit \d/);
    const floor = await open(t, 'shopfloor', { lang, api });
    const words = await floor.locator('.floor-cards').innerText();
    assert.match(words, floorStill);
    assert.match(words, floorBack);
  }
});

test('on a phone the list’s tools are named in one menu, and work from it', async (t) => {
  const page = await open(t, 'warnings', { width: 390 });
  await page.click('.table-more > summary');
  const menu = page.locator('.table-more .menu-panel');
  for (const name of ['Refresh', 'Compact', 'Export CSV', 'Columns', 'Detector'])
    assert.ok(await menu.getByText(name, { exact: true }).isVisible(), name);
  await menu.locator('[data-table-density]').click();
  await page.waitForSelector('.density-compact');
  await menu.getByText('Detector', { exact: true }).click();
  await page.waitForSelector('[data-warning] :text-is("dc01-accumulator-charge")');
  assert.equal(await menu.locator('[data-table-col=detector]').evaluate((e) => e === document.activeElement), true);
  const [file] = await Promise.all([page.waitForEvent('download'), menu.locator('[data-table-csv]').click()]);
  assert.equal(file.suggestedFilename(), 'sample-warnings.csv');
  assert.equal(await page.locator('.stacks-sort label').innerText(), 'Select all 8');
});

test('the machine’s name shows it opens the warning, under the pointer and with the focus; the row opens it too', async (t) => {
  const page = await open(t, 'warnings');
  const second = page.locator('[data-warning]').nth(1);
  const line = () => second.locator('.row-open b').evaluate((e) => getComputedStyle(e).textDecorationLine);
  assert.equal(await line(), 'none');
  await second.locator('.mono').hover();
  assert.equal(await line(), 'underline');
  await page.mouse.move(0, 0);
  await page.locator('[data-warning]').first().locator('.row-open').focus();
  for (let i = 0; i < 2; i++) await page.keyboard.press('Tab'); // the next row's box, then its name
  assert.equal(await line(), 'underline');
  await second.locator('.mono').click();
  await page.waitForSelector('.has-record [data-warning-detail]');
});

test('on a phone a record’s chart begins on the first screen, its actions above it within the card', async (t) => {
  for (const lang of LANGS)
    for (const width of [390, 320]) {
      const page = await open(t, 'warnings', { lang, width });
      await page.locator('[data-warning] .row-open').first().click();
      await page.waitForSelector('[data-warning-detail] svg[data-chart]');
      const card = await page.locator('[data-warning-detail]').boundingBox();
      for (const control of await page.locator('#warning-form :is(textarea, select, .btn)').all()) {
        const box = await control.boundingBox();
        assert.ok(box.x + box.width <= card.x + card.width, `${await control.innerText()} at ${width} px, ${lang}`);
        assert.ok(box.width >= 60, `${await control.innerText()} is cut at ${width} px, ${lang}`);
      }
      const chart = await page.locator('[data-warning-detail] svg[data-chart]').boundingBox();
      if (width === 390) assert.ok(chart.y < 744, `${lang}: the chart begins at ${chart.y}`);
      // A list and its button share a line, however long the names in the list are.
      if (width === 390)
        for (const row of await page.locator('#warning-form .row:has(> label)').all()) {
          const [list, button] = [row.locator('select'), row.locator(':scope > .btn')];
          const [a, b] = [await list.boundingBox(), await button.boundingBox()];
          assert.ok(b.y < a.y + a.height, `${await button.innerText()} is under its list, ${lang}`);
        }
      await page.context().close();
    }
});

test('a ticked row is said to be selected and tinted, paler than the open one; forced colours draw it', async (t) => {
  const api = await outAndBack(t);
  for (const width of [1280, 390])
    for (const colorScheme of ['light', 'dark']) {
      const page = await open(t, 'warnings', { api, width });
      await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
      const row = (n) => page.locator('[data-warning]').nth(n);
      // The colour behind a row's words: its cells', or on a phone the block's.
      const behind = (n) =>
        row(n).evaluate((e) => {
          const cell = getComputedStyle(e.querySelector('td:not(.select-col)')).backgroundColor;
          return cell === 'rgba(0, 0, 0, 0)' ? getComputedStyle(e).backgroundColor : cell;
        });
      const plain = await behind(1);
      const top = (await row(1).boundingBox()).height;
      assert.equal(await row(1).getAttribute('aria-selected'), 'false');
      if (width === 1280) await row(0).locator('.row-open').click();
      await row(1).locator('[data-table-row]').check();
      await page.waitForSelector('[data-warning][aria-selected="true"]');
      const ticked = await behind(1);
      const where = `${width} px, ${colorScheme}`;
      assert.notEqual(ticked, plain, where);
      if (width === 1280) assert.notEqual(ticked, await behind(0), `${where}: as the open row`);
      else {
        assert.equal((await row(1).boundingBox()).height, top, where);
        continue;
      }
      await page.emulateMedia({ forcedColors: 'active' });
      const line = await row(1).evaluate((e) => [...e.cells].map((c) => getComputedStyle(c, '::after').borderTopStyle));
      assert.deepEqual([...new Set(line)], ['dashed'], where);
      await page.context().close();
    }
});

test('Shopfloor: the line under the headline stands on one baseline', async (t) => {
  for (const lang of LANGS)
    for (const width of [1280, 820]) {
      const page = await open(t, 'shopfloor', { lang, width });
      const stands = await page.evaluate(() => {
        const pen = document.createElement('canvas').getContext('2d');
        return ['.floor-line > span', '.floor-line .badge', '.floor-line .head-note > a'].map((sel) => {
          const el = document.querySelector(sel);
          const style = getComputedStyle(el);
          const words = document.createRange();
          words.selectNodeContents(el);
          pen.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
          return words.getBoundingClientRect().bottom - pen.measureText('x').fontBoundingBoxDescent;
        });
      });
      assert.ok(Math.max(...stands) - Math.min(...stands) < 0.6, `${lang}, ${width} px: ${stands}`);
      await page.context().close();
    }
});

test('an open warning says its machine’s name once; on a phone the bar’s arrow leads back to its row', async (t) => {
  const words = {
    en: ['Warnings', 'Back to the warnings', 'Shot accumulator: pressure builds up too slowly'],
    de: ['Warnungen', 'Zurück: Warnungen', 'Druckspeicher: Druck baut sich zu langsam auf'],
  };
  const NAME = 'DC-01 die-casting machine';
  for (const lang of LANGS)
    for (const width of WIDTHS) {
      const [title, back, what] = words[lang];
      const page = await open(t, 'warnings', { lang, width, height: 600 });
      const row = page.locator('[data-warning]', { hasText: what }).first();
      await row.scrollIntoViewIfNeeded();
      const [key, at] = [await row.getAttribute('data-key'), await page.evaluate(() => scrollY)];
      // Whether the page's own heading is ever shown while the warning opens.
      await page.evaluate(() => {
        new MutationObserver(() => (window.named ||= document.body.classList.contains('name-on-page'))).observe(
          document.body,
          { attributes: true },
        );
      });
      await row.locator('.row-open').click();
      await page.waitForSelector('.record-head h2');
      const where = `${lang}, ${width} px`;
      const said = await page.evaluate((name) => {
        const bar = document.querySelector('.topbar').innerText;
        const record = document.querySelector('[data-warning-detail] .record-head').innerText;
        return (bar + record).split(name).length - 1;
      }, NAME);
      assert.equal(said, 1, where);
      assert.equal(await page.locator('#crumbs [aria-current=page]').innerText(), title, where);
      assert.equal(await page.title(), `${NAME}: ${what} · ${title} · Tiles`, where);
      const phone = width <= 640;
      assert.equal(await page.locator('.split-back').isVisible(), !phone, `${where}: the way back above the record`);
      const arrow = page.locator('#crumbs a', { hasText: back });
      assert.equal(await arrow.count(), phone ? 1 : 0, `${where}: the arrow`);
      assert.equal(await page.evaluate(() => window.named ?? false), false, `${where}: the heading stays in the bar`);
      await (phone ? arrow : page.locator('.split-back')).click();
      await page.waitForFunction((k) => document.activeElement?.closest('[data-key]')?.dataset.key === k, key);
      assert.equal(await page.locator('.has-record').count(), 0, where);
      assert.equal(await page.title(), `${title} · Tiles`, where);
      const seen = await page
        .locator(`[data-key="${key}"]`)
        .evaluate((e) => e.getBoundingClientRect().top >= 0 && e.getBoundingClientRect().bottom <= innerHeight);
      assert.ok(seen, `${where}: its row is in view`);
      if (phone) assert.ok(Math.abs((await page.evaluate(() => scrollY)) - at) < 300, `${where}: where the list was`);
      await page.context().close();
    }
});

test('the rows come once, in their final words; when the links don’t answer, the list waits two seconds, not for ever', async (t) => {
  const fake = createFakeApi({ roles: { 'demo@example.com': 'engineer' } });
  const api = await fake.listen();
  t.after(() => fake.close());
  seedPlant(fake, { detectors: 6, events: 12 });
  const names = (page) => page.locator('[data-warning] .row-open').allInnerTexts();
  const links = fake.holdNext('GET', /\/signals$/);
  const context = await browser.newContext({ viewport: { width: 1280, height: 844 } });
  t.after(() => context.close());
  const page = await context.newPage();
  const list = page.waitForResponse((r) => /\/warnings\b/.test(new URL(r.url()).pathname));
  await page.goto(`${base}?api=${encodeURIComponent(api)}#/warnings`);
  await Promise.all([links.arrived, list]);
  // The list is there, and its rows wait for what they will say.
  await page.waitForSelector('[data-warning-list][data-page-loading]');
  assert.equal(await page.locator('[data-warning]').count(), 0);
  await page.waitForSelector('[data-warning]', { timeout: 10_000 });
  const before = await names(page);
  links.release();
  await page.waitForFunction(
    (was) => [...document.querySelectorAll('[data-warning] .row-open')].map((e) => e.innerText).join() !== was,
    before.join(),
  );
  const after = await names(page);
  // With the links at once, no row says anything else first.
  await page.reload();
  await page.waitForSelector('[data-warning]');
  assert.deepEqual(await names(page), after);
});
