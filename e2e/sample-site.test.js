// The sample site (#654): without the Tiles API, Warnings, Signals, the Data explorer, Plant, Shopfloor and Maintenance history show a
// sample plant's, from the web and from disk, worked on in this browser only; with the API, none of it is loaded.
// Run with `npm run test:e2e`.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { chromium } from 'playwright';
import { createTilesServer } from '../server.js';
import { createFakeApi } from './fake-api.js';

const fileBase = pathToFileURL(join(import.meta.dirname, '../index.html')).href;
let browser;
let server;
let httpBase;

before(async () => {
  browser = await chromium.launch();
  server = createTilesServer({});
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  httpBase = `http://127.0.0.1:${server.address().port}/`;
});

after(async () => {
  await browser?.close();
  await new Promise((resolve) => server?.close(resolve));
});

async function open(t, url, options = {}) {
  const context = await browser.newContext({ reducedMotion: 'reduce', ...options });
  t.after(() => context.close());
  const page = await context.newPage();
  const errors = [];
  const files = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  page.on('request', (r) => files.push(r.url()));
  await page.goto(url);
  return { page, errors, files };
}

const ROWS = '[data-warning-list] [data-warning]';
async function saveView(page, name, look = async () => {}) {
  await page.click('[data-views-menu] summary');
  await page.click('[data-view-save]');
  await look(page.locator('[data-save-view]'));
  await page.fill('[data-save-view] [name=name]', name);
  await page.click('[data-save-view] [type=submit]');
  await page.waitForSelector('[data-save-view]', { state: 'detached' });
}
const toast = (page, words) => page.waitForSelector(`#toast:has-text("${words}")`);

for (const [from, base] of [
  ['the web', () => httpBase],
  ['disk', () => fileBase],
])
  test(`a sample warning is read and worked, and stays so after a reload (from ${from})`, async (t) => {
    const { page, errors, files } = await open(t, `${base()}#/warnings`);
    await page.waitForSelector(ROWS);
    // Each of its files is asked for by what is in it, so an update never mixes old data and new code (#640).
    const its = files.filter((url) => url.includes('page-sample'));
    assert.equal(its.length, 3);
    for (const url of its) assert.match(url, /\?v=[0-9a-f]{12}$/);
    // Marked once as sample data, with the way to a real site.
    assert.equal(await page.locator('[data-sample]').count(), 1);
    assert.match(await page.locator('[data-sample]').innerText(), /Sample data.*made-up/s);
    assert.equal(await page.locator('[data-sample] .head-text').isVisible(), false);
    assert.equal(await page.locator('[data-sample] a').getAttribute('href'), '#/settings');

    // A filter with nothing in it yet, then a warning open: its chart, and the warnings like it.
    await page.click('[data-show=acknowledged]');
    await page.waitForSelector('[data-warning-list]:has-text("No warnings match")');
    await page.click('[data-show=raised]');
    await page.click(`${ROWS} .row-open`);
    await page.waitForSelector('[data-warning-detail] svg[data-chart]');
    await page.waitForSelector('[data-similar] table, [data-similar] p');
    const id = new URLSearchParams(new URL(page.url()).hash.split('?')[1]).get('warning');
    // No link leads off the sample plant: its machine and its work orders are there too.
    const links = await page
      .locator('[data-warning-detail] a')
      .evaluateAll((as) => as.map((a) => a.getAttribute('href')));
    assert.ok(
      links.every((href) => /^#\/(warnings|work-orders\?from=warning|plant\/dc-0[1-4]$|correlate)/.test(href)),
      links.join(' '),
    );

    // Acknowledged, assigned, commented on and resolved.
    await page.click('[data-act=acknowledge]');
    await toast(page, 'Acknowledged');
    await page.click('[data-act=assign-me]');
    await toast(page, 'Assigned to you');
    await page.fill('#warning-form textarea', 'Checked the seal');
    await page.click('[data-act=comment]');
    await page.waitForSelector('.thread:has-text("Checked the seal")');
    await page.selectOption('[name=outcome]', 'true_alarm');
    await page.click('[data-act=resolve]');
    await page.waitForSelector('[data-warning-detail] [data-act=reopen]');

    await page.goto('about:blank');
    await page.goto(`${base()}#/warnings?show=resolved&warning=${id}`);
    await page.waitForSelector(`${ROWS}[data-warning="${id}"]`);
    await page.waitForSelector('.thread:has-text("Checked the seal")');
    assert.equal(await page.locator(ROWS).count(), 1);
    await page.click('[data-act=reopen]');
    await toast(page, 'Reopened');

    // Offline changes nothing here: no banner says that changes can't be sent, and they are kept.
    await page.context().setOffline(true);
    await page.fill('#warning-form textarea', 'Noted offline');
    await page.click('[data-act=comment]');
    await page.waitForSelector('.thread:has-text("Noted offline")');
    assert.equal(await page.locator('#offline').isVisible(), false);
    await page.context().setOffline(false);
    await saveView(page, 'Mine');

    // Reset clears it, the saved view too.
    await page.evaluate(() => (location.hash = '#/settings'));
    await page.click('[data-reset]');
    await page.fill('dialog input[name=typed]', 'reset');
    await page.press('dialog input[name=typed]', 'Enter');
    await toast(page, 'Demo data reset');
    // Without a reload: every warning as it came, and none of the steps taken.
    await page.evaluate((w) => (location.hash = `#/warnings?show=all&warning=${w}`), id);
    await page.waitForSelector('[data-warning-detail] .thread');
    assert.equal(await page.locator('.thread .comment').count(), 1);
    assert.match(await page.locator('.thread').innerText(), /Raised by the detector/);
    assert.deepEqual(new Set(await page.locator(`${ROWS} .badge`).allInnerTexts()), new Set(['New']));
    await page.click('[data-show=acknowledged]');
    await page.waitForSelector('[data-warning-list]:has-text("No warnings match")');
    await page.click('[data-views-menu] summary');
    await page.waitForSelector('[data-views-menu] :text("No saved views")');

    assert.deepEqual(errors, []);
    const own = new URL(base()).origin;
    assert.ok(
      files.every((f) => f === 'about:blank' || new URL(f).origin === own),
      'something was asked of elsewhere',
    );
  });

for (const width of [960, 1280])
  test(`the list has the whole width until a warning is open; the focus stays on its row (${width} px)`, async (t) => {
    const { page, errors } = await open(t, `${httpBase}#/settings`, { viewport: { width, height: 800 } });
    await page.evaluate(() => (location.hash = '#/warnings?who=none'));
    await page.waitForSelector(ROWS);
    const at = () =>
      page.evaluate(() => {
        const list = document.querySelector('.split-list').getBoundingClientRect();
        const active = document.activeElement.closest('[data-warning]');
        const row = active?.getBoundingClientRect();
        const frame = active?.closest('.table-wrap').getBoundingClientRect();
        return {
          open: document.querySelector('[data-warning-list] .sel')?.dataset.warning ?? null,
          focus: active?.dataset.warning ?? null,
          seen: Boolean(row && row.top < frame.bottom && row.bottom > frame.top),
          whole: list.width / document.querySelector('.split').clientWidth > 0.99,
          sideways: document.documentElement.scrollWidth > innerWidth,
        };
      });
    const settles = async (expected) => {
      const all = { seen: true, sideways: false, whole: expected.open === null, ...expected };
      for (let i = 0; i < 40 && !isDeepStrictEqual(await at(), all); i++) await page.waitForTimeout(50);
      assert.deepEqual(await at(), all);
    };
    const ids = await page.locator(ROWS).evaluateAll((rows) => rows.map((r) => r.dataset.warning));
    // Its status is seen without scrolling the table sideways.
    const frame = await page.locator('[data-warning-list] .table-wrap').boundingBox();
    const status = await page.locator(`${ROWS} .badge`).first().boundingBox();
    assert.ok(status.x + status.width <= frame.x + frame.width);

    const hash = () => new URL(page.url()).hash;
    const list = hash();
    await page.locator(`${ROWS} .row-open`).nth(4).click();
    await settles({ open: ids[4], focus: ids[4] });
    await page.keyboard.press('j');
    await settles({ open: ids[5], focus: ids[5] });
    await page.keyboard.press('k');
    await settles({ open: ids[4], focus: ids[4] });
    // One step Back from any of them is the list; Forward opens it again.
    await page.goBack();
    await settles({ open: null, focus: ids[4] });
    assert.equal(hash(), list);
    await page.goForward();
    await page.waitForSelector(`${ROWS}.sel[data-warning="${ids[4]}"]`);
    await page.click('.split-back');
    await settles({ open: null, focus: ids[4] });
    assert.equal(hash(), list);
    await page.locator(ROWS).nth(1).locator('td').last().click(); // anywhere in the row
    await settles({ open: ids[1], focus: ids[1] });
    await page.click('#crumbs a:has-text("Warnings")');
    await settles({ open: null, focus: ids[1] });
    assert.deepEqual(errors, []);
  });

for (const [from, base] of [
  ['the web', () => httpBase],
  ['disk', () => fileBase],
])
  test(`the sample’s signals are searched and filtered, their quality read (from ${from})`, async (t) => {
    const { page, errors, files } = await open(t, `${base()}#/signals`);
    const RESULTS = '[data-signal-results]';
    const count = (n) => page.waitForSelector(`[data-signal-count]:has-text("${n} signal")`);
    await count(171);
    // Marked as sample data, and in the menu without the plug of a page that needs a server.
    assert.equal(await page.locator('[data-sample]').count(), 1);
    assert.equal(await page.locator('#nav a[href="#/signals"] .sr-only:has-text("needs the Tiles API")').count(), 0);
    // Its warnings aren't loaded for it.
    assert.equal(files.filter((f) => /page-sample-/.test(f)).length, 1);

    // What models work out isn't imported.
    await page.selectOption('#signal-search [name=source]', 'import');
    await count(111);
    await page.selectOption('#signal-search [name=source]', '');
    await page.fill('#signal-search [name=q]', 'ACCUMULATOR_pressure');
    await count(4);
    await page.selectOption('#signal-search [name=quality]', 'bad');
    await page.click(`${RESULTS} [data-quality] >> nth=0`);
    await page.waitForSelector('.quality-row:has-text("outside the expected range (60 to 200 bar)")');
    assert.equal(new URL(page.url()).hash, '#/signals?q=ACCUMULATOR_pressure&quality=bad');
    await page.fill('#signal-search [name=q]', 'no such tag');
    await page.click(`${RESULTS} [data-clear-search]`);
    await count(171);

    // Its links lead to its readings alone, and a selection can only be plotted.
    const links = await page.$$eval(`${RESULTS} td a`, (all) => all.map((a) => a.getAttribute('href').split('?')[0]));
    assert.deepEqual([...new Set(links)], ['#/explorer']);
    await page.click(`${RESULTS} tbody [data-table-row] >> nth=0`);
    assert.deepEqual(
      await page.$$eval(`${RESULTS} [data-table-action]`, (all) => all.map((b) => b.dataset.tableAction)),
      ['plot'],
    );
    await page.click(`${RESULTS} [data-table-clear]`);
    const download = page.waitForEvent('download');
    await page.click('[data-table-csv]');
    assert.equal((await download).suggestedFilename(), 'sample-signals.csv');
    assert.deepEqual(errors, []);
  });

test('a button of the sample that needs a server says so, pointed at, focused or used, and does nothing', async (t) => {
  const { page, errors } = await open(t, `${httpBase}#/signals`);
  await page.waitForSelector('[data-signal-results] [data-edit]');
  for (const button of ['[data-check-quality]', '[data-signal-results] [data-edit] >> nth=0', '[data-suggest]']) {
    const it = page.locator(button);
    assert.equal(await it.getAttribute('aria-disabled'), 'true');
    await it.focus();
    await page.waitForSelector('#tooltip:visible:has-text("This needs a Tiles server")');
    await page.keyboard.press('Enter');
    await page.waitForSelector('#tooltip', { state: 'hidden' }); // the message says the same
    const said = page.locator('#toast .toast-item:has-text("This needs a Tiles server")');
    await said.waitFor();
    await said.locator('.toast-close').press('Enter'); // by key, so that the next focus shows
    await said.waitFor({ state: 'detached' });
  }
  await page.locator('[data-check-quality]').click({ force: true });
  await toast(page, 'This needs a Tiles server');
  assert.equal(await page.locator('#signal-form').count(), 0);
  assert.equal(await page.locator('[data-mapping-results]').innerText(), '');
  assert.deepEqual(errors, []);
});

test('the sample’s signals that cannot be loaded say so in the sample’s words, and Try again loads them', async (t) => {
  const context = await browser.newContext({ reducedMotion: 'reduce' });
  t.after(() => context.close());
  const page = await context.newPage();
  await page.route(/page-sample-plant/, (r) => r.abort());
  await page.goto(`${httpBase}#/signals`);
  await page.waitForSelector('#view [role=alert]:has-text("couldn’t be loaded")');
  assert.doesNotMatch(await page.locator('#view').innerText(), /Tiles API/);
  await page.unroute(/page-sample-plant/);
  await page.click('[data-reconnect]');
  await page.waitForSelector('[data-signal-count]:has-text("171 signals")');
});

test('the Shopfloor names no plant while there is none to name', async (t) => {
  const { page } = await open(t, 'about:blank');
  await page.route(/page-sample-plant/, (r) => r.abort());
  const eyebrow = page.locator('.floor-head .eyebrow');
  for (const [lang, alone, named] of [
    ['en', 'Operations', /^Operations · \S/],
    ['de', 'Betrieb', /^Betrieb · \S/],
  ]) {
    await page.goto(`${httpBase}?lang=${lang}#/shopfloor`);
    await page.waitForSelector('#view [role=alert]');
    assert.equal(await eyebrow.textContent(), alone);
    await page.unroute(/page-sample-plant/);
    await page.click('[data-reconnect]');
    await page.waitForSelector('.floor-tile');
    assert.match(await eyebrow.textContent(), named);
    await page.route(/page-sample-plant/, (r) => r.abort());
  }
});

test('a saved view of the sample is kept in this browser, and sharing one isn’t offered', async (t) => {
  const { page, errors } = await open(t, `${httpBase}#/warnings?who=none`);
  await page.waitForSelector(ROWS);
  await saveView(page, 'Untaken', async (form) => {
    assert.equal(await form.locator('[name=shared]').count(), 0);
    assert.match(await form.innerText(), /sharing a view needs a Tiles server/);
  });
  await page.reload();
  await page.waitForSelector('[data-views-menu] summary:has-text("Untaken")');
  await page.click('[data-views-menu] summary');
  await page.waitForSelector('[data-view-delete]');
  assert.equal(await page.locator('[data-view-share]').count(), 0);
  assert.deepEqual(errors, []);
});

const PLOT = '[data-plot] svg[data-chart]';
for (const [from, base] of [
  ['the web', () => httpBase],
  ['disk', () => fileBase],
])
  test(`the sample’s readings are plotted and checked for wear (from ${from})`, async (t) => {
    const { page, errors, files } = await open(t, 'about:blank');
    await page.clock.setFixedTime('2026-12-24T12:00:00Z');
    await page.goto(`${base()}#/explorer`);
    const parts = () => [...new Set(files.map((f) => f.match(/page-sample-([\w-]+)\.js/)?.[1]).filter(Boolean))].sort();
    // It starts with a signal that raised a warning, not with an empty chart.
    await page.waitForSelector('[data-start]:has-text("raised a warning on")');
    assert.equal(await page.locator('[data-sample]').count(), 1);
    assert.deepEqual(parts(), ['plant', 'warnings']);
    await page.click('[data-start] button');
    await page.waitForSelector(PLOT);
    assert.match(await page.locator('[data-sample-ends]').innerText(), /readings end on 21 Dec 2026, 00:00/);
    // Only its machine's week was needed.
    assert.equal(parts().length, 3);
    assert.match(parts().at(-1), /^week-dc0\d$/);

    // A week is too long for the check: why, and a range that works.
    await page.click('[data-wear-form] button');
    await page.waitForSelector(
      '[data-refused]:has-text("up to two days near the end of its readings, 21 Dec 2026, 00:00")',
    );
    await page.click('[data-refused] button');
    await page.waitForSelector('[data-refused]', { state: 'detached' });
    await page.waitForSelector(PLOT);
    await page.click('[data-wear-form] button');
    await page.waitForSelector('[data-wear-result]:has-text("Wearing")');

    // A month, from one more file: every reading, as it was read once an hour. The preset ends with the readings.
    await page.click('[data-preset="30d"]');
    await page.waitForSelector('[data-series-note]:text-is("500 readings")'); // not as averages of 1 h
    await page.focus('[data-plot] svg[data-chart]');
    await page.keyboard.press('End');
    // A reading's own time, not the start of its hour.
    await page.waitForSelector('#announcer:text("20 Dec 2026, 23:59 CET")', { state: 'attached' });
    assert.match(await page.locator('[data-range-reads-as]').innerText(), /21 Nov 2026, 00:00.*21 Dec 2026, 00:00/s);
    assert.match(page.url(), /[?&]sample=29\b/);
    assert.equal(parts().length, 4);
    assert.deepEqual(errors, []);
  });

test('a link to the sample’s readings shows the same ones weeks later', async (t) => {
  const { page, errors } = await open(t, 'about:blank');
  await page.clock.setFixedTime('2026-12-24T12:00:00Z');
  await page.goto(`${httpBase}#/signals`);
  await page.click('[data-signal-results] a:has-text("dc02.cycle_time")');
  await page.waitForSelector(PLOT);
  await page.click('[data-preset="24h"]');
  await page.waitForFunction(() => location.hash.includes('from='));
  await page.waitForSelector(PLOT);
  const read = () => page.locator('[data-plot]').innerText();
  const link = page.url();
  const shown = await read();
  assert.match(shown, /20 Dec/);

  const later = await open(t, 'about:blank');
  await later.page.clock.setFixedTime('2027-02-04T12:00:00Z'); // six weeks on
  await later.page.goto(link);
  await later.page.waitForSelector(PLOT);
  const [then, now] = [shown, await later.page.locator('[data-plot]').innerText()];
  const dates = /\d+ (Dec|Jan|Feb)( 202\d)?/g;
  assert.match(now, /31 Jan/);
  assert.equal(now.replace(dates, ''), then.replace(dates, ''));
  assert.match(later.page.url(), /[?&]sample=35\b/);
  assert.deepEqual([...errors, ...later.errors], []);
});

test('few averages of many readings are not hardly a reading: no other day is offered', async (t) => {
  const { page, errors } = await open(t, 'about:blank');
  await page.clock.setFixedTime('2026-12-24T12:00:00Z');
  for (const [tag, from, to, note] of [
    ['dc01.accumulator_pressure', '2026-12-02T10:00:00Z', '2026-12-02T12:00:00Z', /^24 readings, as 2 averages of 1 h/],
    ['dc01.shot.ph', '2026-12-10T11:00:00Z', '2026-12-10T12:00:00Z', /^2,\d{3} readings/],
  ]) {
    const id = await idOf(page, tag);
    await page.goto(`${httpBase}#/explorer?signals=${id}&from=${from}&to=${to}&sample=29`);
    await page.waitForFunction(
      (n) => new RegExp(n).test(document.querySelector('[data-series-note]')?.innerText ?? ''),
      note.source,
    );
    await page.waitForTimeout(500); // the offer comes with an answer of its own
    assert.equal(await page.locator('[data-busy-day]').count(), 0, tag);
  }
  assert.deepEqual(errors, []);
});

test('a range with hardly a reading says so and leads to the signal’s latest busy day', async (t) => {
  const { page, errors } = await open(t, 'about:blank');
  await page.clock.setFixedTime('2026-12-24T12:00:00Z');
  await page.goto(`${httpBase}#/explorer`);
  await page.click('[data-start] button');
  await page.waitForSelector(PLOT);
  assert.equal(await page.locator('[data-busy-day]').count(), 0);
  // The plant stands still on Sunday: one reading, at its very end.
  await page.click('[data-preset="24h"]');
  await page.waitForSelector('[data-busy-day]:has-text("almost no readings in this range")');
  // Two such ranges have nothing to draw: the sentence alone.
  await page.click('[data-compare-mode=ranges]');
  await page.waitForSelector('[data-compare-summary]');
  assert.equal(await page.locator('[data-compare-result] svg[data-chart]').count(), 0);
  assert.match(await page.locator('[data-compare-summary]').innerText(), /^[A-Z]/);
  const day = (await page.locator('[data-busy-day] button').innerText()).replace(/^Show /, '');
  await page.click('[data-busy-day] button');
  await page.waitForSelector('[data-busy-day]', { state: 'detached' });
  await page.waitForSelector(PLOT);
  assert.ok((await page.locator('[data-range-reads-as]').innerText()).startsWith(`From ${day}, 00:00`));
  // Compared with the week before, its hourly readings join to lines.
  await page.waitForSelector('[data-compare-result] svg[data-chart]');
  for (const path of await page.$$eval('[data-compare-result] path[data-part]', (all) =>
    all.map((x) => x.getAttribute('d')),
  ))
    assert.match(path, /L/);
  assert.ok(Number((await page.locator('[data-series-note]').innerText()).match(/^\d+/)[0]) >= 10);
  assert.deepEqual(errors, []);
});

// A sample signal's id, by its tag.
const idOf = async (page, tag) => {
  await page.goto(`${httpBase}#/signals`);
  await page.fill('input[name=q]', tag); // the table draws the rows in sight
  const found = await page.waitForFunction(
    (tag) =>
      [...document.querySelectorAll('[data-signal-results] a[href*="signal="]')].find(
        (a) => a.textContent.trim() === tag,
      )?.href,
    tag,
  );
  return (await found.jsonValue()).split('signal=')[1];
};
const drawn = (page) =>
  page.$$eval('[data-compare-result] path[data-part]', (all) => all.map((x) => /L/.test(x.getAttribute('d'))));

test('a link to a comparison opens it in a browser that never saw it, also weeks later', async (t) => {
  const { page, errors } = await open(t, 'about:blank');
  await page.clock.setFixedTime('2026-12-24T12:00:00Z');
  const id = await idOf(page, 'dc01.cycle_time');
  const at = (day, hour) => `2026-12-${day}T${hour}:00:00.000Z`;
  const link = `${httpBase}#/explorer?signals=${id}&from=${at(18, 11)}&to=${at(18, 13)}&sample=29&compare=ranges&cs=${id}&against=custom&cstart=${at(17, 11)}`;
  for (const [clock, start] of [
    ['2026-12-24T12:00:00Z', '2026-12-17T12:00'],
    ['2027-02-04T12:00:00Z', '2027-01-28T12:00'],
  ]) {
    const fresh = await open(t, 'about:blank');
    await fresh.page.clock.setFixedTime(clock);
    await fresh.page.goto(link);
    await fresh.page.waitForSelector('[data-compare-summary]');
    assert.equal(await fresh.page.inputValue('#compare-form [name=start]'), start);
    const lines = await drawn(fresh.page);
    assert.ok(lines.length === 3 && lines.every(Boolean), `${clock}: ${lines}`);
    assert.deepEqual(fresh.errors, []);
  }
  assert.deepEqual(errors, []);
});

test('what the sample keeps by the hour: which hours are shown, and what is compared', async (t) => {
  const { page, errors } = await open(t, 'about:blank');
  await page.clock.setFixedTime('2026-12-24T12:00:00Z');
  const cycle = await idOf(page, 'dc01.cycle_time');
  const shot = await idOf(page, 'dc01.shot.ph');
  const show = async (id, from, to, rest = '') => {
    await page.goto('about:blank');
    await page.goto(`${httpBase}#/explorer?signals=${id}&from=${from}:00.000Z&to=${to}:00.000Z&sample=29${rest}`);
    await page.waitForSelector(PLOT);
  };
  const week = (id) => `&compare=ranges&cs=${id}&against=week`;

  // Not on the hour, weeks back: the whole hours in it, named.
  await show(cycle, '2026-12-02T10:45', '2026-12-02T13:45');
  assert.match(
    await page.locator('[data-plot] [data-whole-hours]').innerText(),
    /from 2 Dec 2026, 12:00 CET to 2 Dec 2026, 14:00 CET/,
  );
  await page.waitForSelector('[data-plot]:has-text("averages of 1 h")');
  await show(cycle, '2026-12-02T10:00', '2026-12-02T13:00');
  assert.equal(await page.locator('[data-whole-hours]').count(), 0);

  // Two hours against a week earlier: a line; the same whole hours of both.
  await show(cycle, '2026-12-18T10:45', '2026-12-18T13:45', week(cycle));
  await page.waitForSelector('[data-compare-summary]:has-text("over 2 points")');
  assert.deepEqual(await drawn(page), [true, true, true]);
  assert.match(
    await page.locator('[data-compare]').innerText(),
    /shown from 18 Dec 2026, 12:00 CET to 18 Dec 2026, 14:00/,
  );
  assert.match(
    await page.locator('[data-compare]').innerText(),
    /other range: 11 Dec 2026, 12:00 CET to 11 Dec 2026, 14:00/,
  );
  // One hour has one average of each: no chart of a single point, its numbers in words.
  await show(cycle, '2026-12-18T11:00', '2026-12-18T12:00', week(cycle));
  await page.waitForSelector('[data-compare-summary]:has-text("over 1 point")');
  assert.deepEqual(await drawn(page), []);

  // Too short for the week before: why, and no button that would change nothing.
  await page.goto(`${httpBase}#/explorer?signals=${shot}&from=2026-12-10T11:05:00Z&to=2026-12-10T11:35:00Z&sample=29`);
  await page.click('[data-plot] [data-refused] button');
  await page.waitForSelector(PLOT);
  await page.click('[data-compare-mode=ranges]');
  await page.waitForSelector('[data-compare-result] [data-refused]:has-text("holds no whole hour")');
  assert.equal(await page.locator('[data-compare-result] button').count(), 0);
  assert.deepEqual(errors, []);
});

test('a range left in the tab moves on with the sample’s readings', async (t) => {
  const { page, errors } = await open(t, 'about:blank');
  await page.clock.setFixedTime('2026-12-24T12:00:00Z');
  await page.goto(`${httpBase}#/explorer`);
  await page.click('[data-start] button');
  await page.waitForSelector(PLOT);
  const read = async () => (await page.locator('[data-plot] [data-series-note]').innerText()).trim();
  const was = await read();
  await page.goto(`${httpBase}#/signals`);
  await page.waitForSelector('[data-signal-results] a');
  await page.clock.setFixedTime('2027-02-04T12:00:00Z');
  await page.reload();
  await page.waitForSelector('[data-signal-results] a');
  await page.click('nav a[href="#/explorer"]');
  await page.waitForSelector(PLOT);
  assert.match(await page.locator('[data-range-reads-as]').innerText(), /25 Jan 2027, 00:00.*1 Feb 2027, 00:00/s);
  assert.equal(await read(), was);
  assert.match(page.url(), /[?&]sample=35\b/);
  assert.deepEqual(errors, []);
});

test('readings that fail to load say so, and Try again loads them', async (t) => {
  const { page } = await open(t, `${httpBase}#/explorer`);
  await page.waitForSelector('[data-start]');
  await page.route(/page-sample-week/, (r) => r.abort());
  await page.click('[data-start] button');
  await page.waitForSelector('[data-plot] [data-reconnect]');
  assert.equal(await page.locator('[data-plot] svg.chart').count(), 0);
  await page.unroute(/page-sample-week/);
  await page.click('[data-plot] [data-reconnect]');
  await page.waitForSelector(PLOT);

  // Without Try again too: once the file is there, choosing the range again shows it.
  await page.route(/page-sample-hours/, (r) => r.abort());
  await page.click('[data-preset="30d"]');
  await page.waitForSelector('[data-plot] [data-reconnect]');
  await page.unroute(/page-sample-hours/);
  await page.click('[data-preset="24h"]');
  await page.waitForSelector(PLOT);
  const day = await page.innerText('[data-series-note]');
  await page.click('[data-preset="30d"]');
  await page.waitForFunction((was) => {
    const plot = document.querySelector('[data-plot]');
    const said = plot?.querySelector('[data-series-note]')?.innerText;
    return plot?.querySelector('[data-reconnect]') || (said && said !== was);
  }, day);
  assert.equal(await page.locator('[data-plot] [data-reconnect]').count(), 0);
});

test('charts are drawn for a phone’s width, a comparison’s times apart', async (t) => {
  const { page, errors } = await open(t, `${httpBase}#/explorer`, { viewport: { width: 390, height: 844 } });
  await page.click('[data-start] button');
  await page.waitForSelector(PLOT);
  await page.click('[data-compare-mode=ranges]');
  await page.waitForSelector('[data-compare-summary]');
  const charts = await page.$$eval('#view svg[data-chart]', (all) =>
    all.map((svg) => ({
      scale: svg.getBoundingClientRect().width / svg.viewBox.baseVal.width,
      labels: [...svg.querySelectorAll('text')].map((x) => {
        const { left, right, top, bottom } = x.getBoundingClientRect();
        return { text: x.textContent, left, right, top, bottom };
      }),
    })),
  );
  assert.ok(charts.length >= 3);
  for (const { scale, labels } of charts) {
    assert.ok(scale > 0.85, `drawn at ${scale} of its size`);
    for (const [i, a] of labels.entries())
      for (const b of labels.slice(i + 1))
        assert.ok(
          a.right <= b.left || b.right <= a.left || a.bottom <= b.top + 3 || b.bottom <= a.top + 3, // letters, not their line's height
          `${JSON.stringify(a)} runs into ${JSON.stringify(b)}`,
        );
  }
  assert.deepEqual(errors, []);
});

test('a sample signal’s latest reading is the plant’s own, with its unit, on the day it is moved to', async (t) => {
  const { page, errors } = await open(t, 'about:blank');
  // The readings end at midnight on 31 May 2026 in Kesselbach: 29 whole weeks on, the last one before this day.
  await page.clock.setFixedTime('2026-12-24T12:00:00Z');
  await page.goto(`${httpBase}#/signals`);
  const row = (tag) => page.locator('[data-signal-results] tbody tr', { has: page.getByText(tag, { exact: true }) });
  const reading = async (tag) => (await row(tag).innerText()).replace(/\s+/g, ' ');
  await row('cp01.header_pressure').waitFor();
  assert.match(await reading('cp01.header_pressure'), / bar .* 6\.84 bar · 20 Dec 2026, 23:55 (CET|GMT\+1)/);
  assert.match(await reading('dc01-furnace-heater.bath_deficit'), / [−-]0\.3 °C · 20 Dec 2026, 23:55 (CET|GMT\+1)/);
  // In the CSV too: the tag alone, what it is about in columns of its own, a negative reading as it is.
  const download = page.waitForEvent('download');
  await page.click('[data-table-csv]');
  const lines = readFileSync(await (await download).path(), 'utf8').split('\r\n');
  assert.match(lines[0], /^Tag,Events,Asset,Description,Unit,/);
  const line = (tag) => lines.find((l) => l.startsWith(`${tag},`));
  assert.match(line('cp01.header_pressure'), /^cp01\.header_pressure,,CP-01,.*,"6\.84 bar · 20 Dec 2026, 23:55 /);
  assert.match(line('mes.cnc01.downtime'), /^mes\.cnc01\.downtime,downtime,CNC-01,/);
  assert.match(line('dc01-furnace-heater.bath_deficit'), /,"-0\.3 °C · 20 Dec 2026, 23:55 /);
  assert.deepEqual(errors, []);
});

for (const width of [390, 1024])
  test(`an open quality report is read whole at ${width} px, however far the table is scrolled`, async (t) => {
    const { page } = await open(t, `${httpBase}#/signals?quality=bad`, { viewport: { width, height: 800 } });
    await page.click('[data-signal-results] [data-quality] >> nth=0'); // in the last column: scrolled to
    const report = page.locator('.quality-row td > *');
    await report.waitFor();
    const frame = page.locator('[data-signal-results] .table-frame');
    assert.ok(await frame.evaluate((el) => el.scrollLeft > 0));
    for (const to of [null, 0, 9999]) {
      if (to !== null) await frame.evaluate((el, left) => (el.scrollLeft = left), to);
      const [seen, box] = [await frame.boundingBox(), await report.boundingBox()];
      assert.ok(
        box.x >= seen.x && box.x + box.width <= seen.x + seen.width + 0.5,
        `${to}: ${JSON.stringify([seen, box])}`,
      );
    }
  });

test('the sample is on its plant’s clock, whatever this browser’s, and its CSV says it is sample data', async (t) => {
  const { page, errors } = await open(t, `${httpBase}#/warnings`, { timezoneId: 'America/New_York' });
  await page.waitForSelector(ROWS);
  await page.click('[data-sample] summary'); // the rest is behind its badge
  assert.match(await page.locator('[data-sample]').innerText(), /Times are the plant’s \(Kesselbach, Germany\)\. What/);
  const download = page.waitForEvent('download');
  await page.click('[data-table-csv]');
  assert.equal((await download).suggestedFilename(), 'sample-warnings.csv');
  await page.click(`${ROWS} .row-open`);
  await page.waitForSelector('[data-warning-detail] svg[data-chart]');
  // The latest warning: raised at 10:59 in Kesselbach, before dawn in New York, in any week.
  assert.match(await page.locator('[data-warning-detail]').innerText(), /dc01-accumulator-charge · started .*, 10:59/);
  for (const kind of ['csv', 'png']) {
    const chart = page.waitForEvent('download');
    await page.click(`[data-warning-detail] [data-chart-${kind}]`);
    assert.match((await chart).suggestedFilename(), new RegExp(`^sample-dc01-.*\\.${kind}$`));
  }
  // The other pages keep this browser's.
  await page.evaluate(() => (location.hash = '#/preferences'));
  await page.waitForSelector('#view h1:has-text("preferences")');
  assert.match(await page.locator('#view').innerText(), /New.York/);
  // This device's clock chosen: the page doesn't call it the plant's.
  await page.selectOption('#view select:has(option[value=device])', 'device');
  await page.evaluate(() => (location.hash = '#/warnings'));
  await page.waitForSelector('[data-sample]');
  if (!(await page.locator('[data-sample] .head-text').isVisible())) await page.click('[data-sample] summary');
  assert.match(await page.locator('[data-sample]').innerText(), /What you change stays/);
  assert.doesNotMatch(await page.locator('[data-sample]').innerText(), /Times are/);
  assert.deepEqual(errors, []);
});

test('Reset gives the sample as a first visit has it, its dates too, without a reload', async (t) => {
  const { page, errors } = await open(t, `${httpBase}#/warnings`);
  const started = () => page.locator(ROWS).evaluateAll((rows) => rows.map((r) => r.innerText));
  await page.waitForSelector(ROWS);
  const first = await started();
  // A first visit two weeks ago: its dates stay where they were then.
  await page.evaluate(() => {
    const kept = JSON.parse(localStorage.getItem('tiles:sample'));
    localStorage.setItem('tiles:sample', JSON.stringify({ ...kept, weeks: kept.weeks - 2 }));
  });
  await page.reload();
  await page.waitForSelector(ROWS);
  assert.notDeepEqual(await started(), first);
  await page.evaluate(() => (location.hash = '#/settings'));
  await page.click('[data-reset]');
  await page.fill('dialog input[name=typed]', 'reset');
  await page.press('dialog input[name=typed]', 'Enter');
  await toast(page, 'Demo data reset');
  await page.evaluate(() => (location.hash = '#/warnings'));
  await page.waitForSelector(ROWS);
  assert.deepEqual(await started(), first);
  assert.deepEqual(errors, []);
});

for (const name of ['plant', 'warnings'])
  test(`a sample file from before an update (${name}) asks for a reload, not to try again`, async (t) => {
    const context = await browser.newContext({ reducedMotion: 'reduce' });
    t.after(() => context.close());
    const page = await context.newPage();
    const now = readFileSync(join(import.meta.dirname, `../js/page-sample-${name}.js`), 'utf8');
    const body = now.replace(/build: '[0-9a-f]+'/, "build: '000000000000'");
    assert.notEqual(body, now);
    await page.route(new RegExp(`page-sample-${name}`), (route) =>
      route.fulfill({ contentType: 'text/javascript', body }),
    );
    await page.goto(`${httpBase}#/warnings`);
    await page.waitForSelector('#view [role=alert]:has-text("version from before")');
    assert.equal(await page.locator('#view [data-reconnect]').count(), 0);
    await page.unroute(new RegExp(`page-sample-${name}`));
    await page.click('#view [role=alert] button');
    await page.waitForSelector(ROWS);
  });

test('the sample that cannot be loaded says so, and Try again loads it', async (t) => {
  const context = await browser.newContext({ reducedMotion: 'reduce' });
  t.after(() => context.close());
  const page = await context.newPage();
  await page.route(/page-sample-plant/, (r) => r.abort());
  await page.goto(`${httpBase}#/warnings`);
  await page.waitForSelector('#view [role=alert]:has-text("couldn’t be loaded")');
  assert.doesNotMatch(await page.locator('#view').innerText(), /Tiles API/);
  await page.unroute(/page-sample-plant/);
  // Then its warnings: the page is there, its list isn't.
  await page.route(/page-sample-warnings/, (r) => r.abort());
  await page.click('[data-reconnect]');
  await page.waitForSelector('[data-warning-list] [role=alert]:has-text("Check your connection")');
  assert.doesNotMatch(await page.locator('#view').innerText(), /Tiles API/);
  await page.unroute(/page-sample-warnings/);
  await page.click('[data-warning-list] [data-reconnect]');
  await page.waitForSelector(ROWS);
});

for (const name of ['sample', 'sample-plant', 'sample-warnings'])
  test(`a broken answer a cache keeps (${name}) is asked for past it by Try again`, async (t) => {
    const { page } = await open(t, `${httpBase}#/settings`);
    // The cache has an answer for the file's address, cut short; one never asked for reaches the server.
    await page.route(new RegExp(`page-${name}\\.js\\?v=[0-9a-f]+$`), (r) =>
      r.fulfill({ contentType: 'text/javascript', body: '// cut short' }),
    );
    await page.evaluate(() => (location.hash = '#/warnings'));
    await page.waitForSelector('#view [role=alert]');
    await page.click('#view [data-reconnect]');
    await page.waitForSelector(ROWS);
  });

test('on a phone the way back has the focus as a warning takes the list’s place, and its row on the way back', async (t) => {
  const { page, errors } = await open(t, `${httpBase}#/warnings`, { viewport: { width: 390, height: 844 } });
  await page.locator(`${ROWS} .row-open`).nth(3).click();
  await page.waitForSelector('.split-back:focus');
  await page.waitForSelector('[data-warning-detail] svg[data-chart]');
  assert.equal(await page.locator('.split-back:focus').count(), 1);
  await page.keyboard.press('Enter');
  await page.waitForSelector('[data-warning-list] [data-warning]:nth-child(4) :focus');
  assert.deepEqual(errors, []);
});

test('with the API, nothing of the sample is loaded or shown', async (t) => {
  const fake = createFakeApi();
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  const { page, errors, files } = await open(t, `${httpBase}?api=${encodeURIComponent(apiUrl)}#/warnings`);
  await page.waitForSelector('[data-warning-list]:not([data-page-loading]) .empty');
  assert.equal(await page.locator('[data-sample]').count(), 0);
  assert.deepEqual(
    files.filter((f) => /page-sample/.test(f)),
    [],
  );
  assert.deepEqual(errors, []);
});

test('what was filtered on the sample stays there when a server is connected in the same tab, and comes back with it', async (t) => {
  const fake = createFakeApi();
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  fake.addSignal('press1.temperature', { unit: '°C' });
  const { page, errors } = await open(t, `${httpBase}#/signals`);
  const go = (to) => page.evaluate((hash) => (location.hash = hash), to);
  const use = async (mode) => {
    await go('#/settings');
    await page.check(`#datasource [name=mode][value=${mode}]`);
    if (mode === 'api') await page.fill('#datasource [name=apiUrl]', apiUrl);
    await page.click('#datasource button[type=submit]');
  };
  await page.waitForSelector('[data-signal-count]:has-text("171 signals")');
  await page.fill('#signal-search [name=q]', 'dc01');
  await page.waitForSelector('[data-signal-results]:not(:has-text("cp01.header_pressure"))');
  await go('#/warnings');
  await page.click('[data-show="resolved"]');
  await page.waitForFunction(() => location.hash.includes('show=resolved'));

  await use('api');
  await go('#/signals');
  await page.waitForSelector('[data-signal-count]:has-text("1 signal.")');
  assert.equal(await page.inputValue('#signal-search [name=q]'), '');
  await go('#/warnings');
  await page.waitForSelector('[data-show]');
  assert.equal(await page.getAttribute('[data-show="resolved"]', 'aria-pressed'), 'false');

  await use('local');
  await go('#/signals');
  await page.waitForSelector('[data-sample]');
  assert.equal(await page.inputValue('#signal-search [name=q]'), 'dc01');
  assert.deepEqual(errors, []);
});

test('the breadcrumbs keep the focus when the sample arrives', async (t) => {
  const { page, errors } = await open(t, `${httpBase}#/settings`);
  await page.waitForSelector('#view h1');
  let release;
  const held = new Promise((resolve) => (release = resolve));
  await page.route('**/page-sample*.js*', async (route) => {
    await held;
    await route.continue();
  });
  await page.goto(`${httpBase}#/warnings`);
  await page.waitForSelector('#view [data-page-loading]', { state: 'attached' });
  await page.focus('#crumbs a');
  release();
  await page.waitForSelector(ROWS);
  assert.equal(await page.evaluate(() => Boolean(document.activeElement.closest('#crumbs'))), true);
  assert.deepEqual(errors, []);
});

test('the count above the signals is said once and never runs under a button (#653)', async (t) => {
  for (const width of [390, 360, 320, 1400]) {
    const { page } = await open(t, `${httpBase}?lang=de#/signals`, { viewport: { width, height: 844 } });
    await page.waitForSelector('[data-signal-count]:has-text("171 Signale")');
    const seen = await page.evaluate(() => {
      const range = document.createRange();
      range.selectNodeContents(document.querySelector('[data-signal-count]'));
      const words = range.getBoundingClientRect();
      const under = [...document.querySelectorAll('.table-tools .btn')].filter((b) => {
        const r = b.getBoundingClientRect();
        return r.left < words.right && words.left < r.right && r.top < words.bottom && words.top < r.bottom;
      });
      const lines = new Set([...range.getClientRects()].map((r) => Math.round(r.top))).size;
      return { under: under.length, lines, bar: document.querySelector('[data-filter-count]').textContent };
    });
    assert.deepEqual(seen, { under: 0, lines: 1, bar: '' }, `${width} px`);
  }
});

// ---- Plant and Shopfloor ----

for (const [from, base] of [
  ['the web', () => httpBase],
  ['disk', () => fileBase],
])
  test(`the sample plant is walked down to a machine and its timeline (from ${from})`, async (t) => {
    const { page, errors } = await open(t, `${base()}#/plant`);
    // It opens on the enterprise's only site.
    await page.waitForSelector('#view h1:has-text("Kesselbach plant")');
    await page.waitForSelector('.place-card:has-text("Die casting"):has-text("8 warnings")');
    assert.equal(await page.locator('[data-sample]').count(), 1);
    assert.equal(await page.locator('[data-plant-switch]').count(), 0); // nobody's own plant here
    await page.click('.place-card:has-text("Die casting")');
    await page.waitForSelector('[data-coverage] tbody tr');
    // Only the line with detectors is ever OK; the other is not watched.
    await page.waitForSelector('.place-card[data-unwatched]:has-text("Die-casting line 1"):has-text("Not watched")');
    await page.waitForSelector(
      '.place-card.s-new:has-text("Die-casting line 2"):has-text("21 of 25 machines not watched")',
    );
    await page.click('.place-card:has-text("Die-casting line 2")');
    await page.waitForSelector('#view h1:has-text("Die-casting line 2")');
    // As the server says it: the four with detectors on their models have all, the others what they lack.
    await page.waitForSelector('[data-coverage-summary]:text-matches("^4 of 25 machines fully watched")');
    await page.waitForSelector('[data-coverage] tr[data-key="hf-03"] .badge.warn:text-is("No detector")');
    await page.click('[data-coverage] tr[data-key="dc-03"] a');
    await page.waitForSelector('#view h1:has-text("DC-03 die-casting machine")');
    await page.waitForSelector('tr:has-text("dc03.plunger_pressure_1st"):has-text("36")');
    await page.waitForSelector('[data-timeline] svg.chart');
    assert.ok((await page.locator('[data-timeline] svg').count()) > 5);
    // The latest ten of its list, all of it when asked.
    const listed = page.locator('[data-timeline] tbody tr');
    assert.equal(await listed.count(), 10);
    const all = Number((await page.innerText('[data-timeline-all]')).match(/^Show (\d+) items$/)[1]);
    await page.click('[data-timeline-all]');
    await page.waitForSelector('[data-timeline-all][aria-expanded=true]:has-text("Show the latest 10")');
    assert.equal(await listed.count(), all);
    await page.click('[data-timeline-all]');
    await page.waitForSelector('[data-timeline-all][aria-expanded=false]');
    assert.equal(await listed.count(), 10);
    // Its component heading for its limit has a way to a work order.
    assert.match(
      await page.getAttribute('[data-life] a:has-text("Draft")', 'href'),
      /^#\/work-orders\?from=component&id=/,
    );
    // A signal's readings, in the Data explorer.
    await page.click('tr:has-text("dc03.cycle_time") a:has-text("Plot")');
    await page.waitForSelector('[data-plot] svg.chart');
    assert.deepEqual(errors, []);
  });

for (const [from, base] of [
  ['the web', () => httpBase],
  ['disk', () => fileBase],
])
  test(`the sample’s past maintenance jobs are read from their machine, searched and paged (from ${from})`, async (t) => {
    const { page, errors } = await open(t, `${base()}#/plant/dc-03`);
    await page.click('.page-head a:text-is("Past jobs")');
    await page.waitForSelector('#view h1:has-text("Maintenance history")');
    await page.waitForSelector('[data-sample]:has-text("order numbers stay as in the plant’s own file")');
    await page.waitForSelector('#maintenance-filters select[name=asset] option:checked:has-text("DC-03")', {
      state: 'attached',
    });
    const rows = page.locator('#view tbody tr');
    const count = async () => Number((await page.innerText('#view [role=status]')).replace(/[^0-9]/g, ''));
    await rows.first().waitFor();
    const its = await count();
    assert.ok(its > 50);
    assert.equal(await rows.count(), 50);
    for (const text of await rows.allInnerTexts()) assert.match(text, /DC-03/);
    await page.fill('#maintenance-filters [name=q]', 'plunger');
    await page.press('#maintenance-filters [name=q]', 'Enter');
    await page.waitForFunction(
      (n) => Number(document.querySelector('#view [role=status]')?.textContent.replace(/[^0-9]/g, '')) < n,
      its,
    );
    assert.match(page.url(), /q=plunger/);
    await page.click('[data-maintenance-clear]');
    await page.waitForFunction(
      (n) => Number(document.querySelector('#view [role=status]')?.textContent.replace(/[^0-9]/g, '')) > n,
      its,
    );
    const first = await rows.first().innerText();
    await page.click('[data-maintenance-page="2"]');
    await page.waitForFunction((was) => document.querySelector('#view tbody tr').innerText !== was, first);
    assert.match(await page.innerText('.table-paging'), /^51/);
    // A job leads back to its machine.
    await page.locator('#view tbody a').first().click();
    await page.waitForSelector('.plant-sheet');
    assert.deepEqual(errors, []);
  });

test('past jobs are offered on a machine alone, not on a place, its equipment or a PLC', async (t) => {
  const { page } = await open(t, `${httpBase}#/plant/dc-03`);
  const jobs = page.locator('#view a[href^="#/maintenance"]');
  await jobs.waitFor();
  for (const id of ['kesselbach', 'die-casting', 'line-2', 'cell-dc03', 'plc-dc03', 'sig-dc01-biscuit-length']) {
    const was = await page.innerText('#view h1');
    await page.evaluate((to) => (location.hash = `#/plant/${to}`), id);
    await page.waitForFunction((h) => document.querySelector('#view h1')?.innerText !== h, was);
    await page.waitForSelector('#view [aria-busy="true"]', { state: 'detached' });
    assert.equal(await jobs.count(), 0, id);
  }
});

test('a link to the sample’s past jobs between two days shows the same ones weeks later', async (t) => {
  const { page } = await open(t, 'about:blank');
  await page.clock.setFixedTime('2026-12-25T12:00:00Z');
  await page.goto(`${httpBase}#/maintenance`);
  const orders = page.locator('#view tbody tr b.mono');
  await orders.first().waitFor();
  await page.fill('#maintenance-filters [name=from]', '2026-11-02');
  await page.fill('#maintenance-filters [name=to]', '2026-11-08');
  await page.click('#maintenance-filters button[type=submit]');
  await page.waitForURL(/from=2026-11-02.*sample=\d+/);
  await page.waitForSelector('#view [aria-busy]', { state: 'detached' });
  const shown = await orders.allInnerTexts();
  assert.ok(shown.length > 5);
  const later = await open(t, 'about:blank');
  await later.page.clock.setFixedTime('2027-03-05T12:00:00Z'); // ten weeks on
  await later.page.goto(page.url());
  await later.page.waitForURL(/from=2027-01-11&to=2027-01-17/);
  await later.page.locator('#view tbody tr b.mono').first().waitFor();
  assert.deepEqual(await later.page.locator('#view tbody tr b.mono').allInnerTexts(), shown);
});

test('the sample’s past jobs that can’t be loaded say so, and Try again loads them', async (t) => {
  const { page } = await open(t, `${httpBase}#/help`);
  const broken = (r) => r.abort();
  await page.route('**/page-sample-maintenance.js*', broken);
  await page.goto(`${httpBase}#/maintenance`);
  await page.waitForSelector('#view button:has-text("Try again")');
  assert.equal(await page.locator('#view tbody tr').count(), 0);
  assert.doesNotMatch(await page.locator('#view').innerText(), /\bAPI\b/); // there is none
  await page.unroute('**/page-sample-maintenance.js*', broken);
  await page.click('#view button:has-text("Try again")');
  await page.waitForSelector('#view tbody tr b.mono');
});

for (const [from, base] of [
  ['the web', () => httpBase],
  ['disk', () => fileBase],
])
  test(`the sample’s work order by Tiles is approved, exported and closed, and others are drafted (from ${from})`, async (t) => {
    const { page, errors } = await open(t, `${base()}#/work-orders`);
    const rows = page.locator('[data-work-orders] tbody tr');
    await rows.first().waitFor();
    assert.equal(await page.locator('[data-sample]:has-text("60 days before a predicted wear limit")').count(), 1);
    // Tiles' own, why, its machine and its readings, and what to do with it, in sight at once.
    assert.equal(await rows.count(), 1);
    assert.match(await rows.innerText(), /DC-03.*19\.555 bar.*limit 36 bar.*Next planned stop.*Drafted by Tiles/s);
    assert.equal(await rows.locator('a').first().getAttribute('href'), '#/plant/dc-03');
    assert.match(await rows.locator('a').nth(1).getAttribute('href'), /^#\/explorer\?signal=/);
    assert.ok((await page.locator('[data-work-order-act=approve]').boundingBox()).y < page.viewportSize().height);
    // How early Tiles drafts them needs a server.
    await page.click('#auto-drafts [data-needs-server]', { force: true });
    await toast(page, 'Tiles server');
    await page.click('[data-work-order-act=approve]');
    await page.waitForSelector('[data-work-orders] .badge:text-is("Approved")');
    const [file] = await Promise.all([page.waitForEvent('download'), page.click('[data-work-orders-export]')]);
    assert.match(file.suggestedFilename(), /^tiles-work-orders-\d{8}-\d{6}-\d{3}-1\.csv$/);
    await page.waitForSelector('[data-work-orders] .badge:text-is("Exported")');
    await page.click('[data-work-order-act=done]');
    // Nothing open: a way to draft one. What one drafts someone else approves.
    await page.waitForSelector('[data-work-orders]:has-text("No work orders here")');
    await page.click('[data-draft-manual]');
    await page.fill('#work-order-form [name=title]', 'Grease the press');
    await page.click('#work-order-form button[type=submit]');
    await page.waitForSelector('[data-work-orders] tr[data-key="2"]:has-text("You drafted it: someone else")');
    assert.equal(await page.locator('[data-work-order-act=approve]').count(), 0);
    // From a warning: for its machine, and once.
    await page.goto('about:blank');
    await page.goto(`${base()}#/warnings`);
    await page.click(`${ROWS} .row-open`);
    await page.click('[data-draft-work-order]');
    await page.click('#work-order-form button[type=submit]');
    const row = '[data-work-orders] tr[data-key="3"]';
    await page.waitForSelector(`${row} a[href^="#/plant/dc-0"]`);
    await page.click(`${row} a[href^="#/warnings"]`);
    await page.click('[data-draft-work-order]');
    await page.click('#work-order-form button[type=submit]');
    await toast(page, 'Work order 3 is already open for this warning.');
    // Kept for the next visit.
    await page.goto('about:blank');
    await page.goto(`${base()}#/work-orders?show=all`);
    await page.waitForSelector('[data-work-orders] tr[data-key="1"]:has-text("Closed")');
    assert.equal(await rows.count(), 3);
    assert.deepEqual(errors, []);
  });

test('the sample’s work order by Tiles, cancelled, is drafted again at its job’s next run', async (t) => {
  const { page, errors } = await open(t, `${httpBase}#/help`);
  await page.clock.install({ time: Date.parse('2026-12-29T09:05:00Z') });
  await page.goto('about:blank');
  await page.goto(`${httpBase}#/work-orders`);
  await page.click('[data-work-order-act=cancel]');
  await page.click('dialog button:has-text("Cancel work order")');
  await page.waitForSelector('[data-work-orders]:has-text("No work orders here")');
  const visit = async () => {
    await page.click('#nav a[href="#/signals"]');
    await page.waitForSelector('#view h1:has-text("Signals")');
    await page.click('#nav a[href="#/work-orders"]');
  };
  await visit();
  await page.waitForSelector('[data-work-orders]:has-text("No work orders here")');
  await page.clock.fastForward('10:00');
  await visit();
  await page.waitForSelector('[data-work-orders] tr[data-key="2"]:has-text("Drafted by Tiles")');
  assert.deepEqual(errors, []);
});

test('the sample’s work orders that can’t be loaded say so, and Try again loads them', async (t) => {
  const { page } = await open(t, `${httpBase}#/help`);
  const broken = (r) => r.abort();
  await page.route('**/page-sample-floor.js*', broken);
  await page.goto(`${httpBase}#/work-orders`);
  await page.waitForSelector('[data-work-orders] button:has-text("Try again")');
  assert.doesNotMatch(await page.locator('#view').innerText(), /\bAPI\b|No work orders/);
  await page.unroute('**/page-sample-floor.js*', broken);
  await page.click('[data-work-orders] button:has-text("Try again")');
  await page.waitForSelector('[data-work-order-act=approve]');
});

test('the sample’s warnings are taken on the Shopfloor, and stay so on Warnings', async (t) => {
  const { page, errors } = await open(t, `${httpBase}#/shopfloor`);
  await page.waitForSelector('.floor-headline:has-text("8 open warnings: 8 nobody has taken")');
  assert.equal(await page.locator('.floor-card').count(), 8);
  await page.locator('.floor-card button:has-text("I\'m on it")').first().click();
  await page.waitForSelector('.floor-headline:has-text("7 nobody has taken")');
  // It is here, whatever the network does.
  await page.context().setOffline(true);
  await page.click('[data-floor-refresh]');
  await page.locator('.floor-card button:has-text("I\'m on it")').first().click();
  await page.waitForSelector('.floor-headline:has-text("6 nobody has taken")');
  await page.context().setOffline(false);
  await page.evaluate(() => (location.hash = '#/warnings'));
  await page.waitForFunction(
    (rows) => [...document.querySelectorAll(rows)].filter((r) => /Demo User/.test(r.textContent)).length === 2,
    ROWS,
  );
  assert.deepEqual(errors, []);
});

const SWITCH = '[data-plant-switch]';
const chosen = (page) => page.locator(`${SWITCH} [aria-pressed=true]`).innerText();
async function outline(page, line, machine) {
  await page.goto(`${httpBase}#/onboarding`);
  await page.click('button[data-step="outline"]');
  await page.fill('#outline [name=line]', line);
  await page.fill('#outline [name=machines]', machine);
  await page.click('#outline button[type=submit]');
  await page.waitForSelector(`#toast:has-text("${line} added to the ontology")`);
}

test('a change to the demo plant is one’s own plant: switched to by its name, on both pages', async (t) => {
  const { page, errors } = await open(t, `${httpBase}#/ontology`);
  // Staged only, not committed: a change all the same.
  await page.fill('#node-form [name=label]', 'Press P-77');
  await page.selectOption('#node-form [name=type]', 'Machine');
  await page.click('#node-form button[type=submit]');
  await page.waitForSelector('#commit-form');
  await page.evaluate(() => (location.hash = '#/plant'));
  await page.waitForSelector('.place-card:has-text("Die casting")');
  assert.equal(await chosen(page), 'Sample plant');
  await page.click(`${SWITCH} button:has-text("Demo Cell Plant")`);
  await page.waitForSelector('.place-card:has-text("Press P-77")');
  // Named by the place that holds others: a machine in none doesn't lengthen it.
  assert.equal(await chosen(page), 'Your plant: Demo Cell Plant');
  assert.equal(await page.locator('[data-sample]').count(), 0);
  assert.match(page.url(), /#\/plant\?plant=own$/);
  // The plant shown last is shown again, on the other page and after a reload.
  await page.click('#nav a[href="#/shopfloor"]');
  await page.waitForSelector('.floor-tile:has-text("Press P-77")', { state: 'attached' }); // folded: not watched
  await page.reload();
  await page.waitForSelector('.floor-tile:has-text("Press P-77")', { state: 'attached' });
  // A sample's record leads to the sample's machine all the same.
  await page.evaluate(() => (location.hash = '#/plant/dc-03'));
  await page.waitForSelector('#view h1:has-text("DC-03 die-casting machine")');
  await page.waitForFunction(() => location.hash === '#/plant/dc-03?plant=sample');
  assert.deepEqual(errors, []);
});

test('a place both plants have by the same id opens in the plant its link names', async (t) => {
  const { page, errors } = await open(t, 'about:blank');
  await outline(page, '1', 'Press of mine'); // line-1, as the sample's Die-casting line 1
  await page.goto(`${httpBase}#/plant/line-1?plant=own`);
  await page.waitForSelector('.place-card:has-text("Press of mine")');
  // Its places keep naming it: into the machine, and up by the breadcrumbs.
  await page.click('.place-card:has-text("Press of mine")');
  await page.waitForSelector('#view h1:has-text("Press of mine")');
  assert.match(page.url(), /\?plant=own$/);
  await page.click('#crumbs a[href="#/plant/line-1?plant=own"]');
  await page.waitForSelector('.place-card:has-text("Press of mine")');
  await page.goto(`${httpBase}#/plant/line-1`);
  await page.waitForSelector('#view h1:has-text("Die-casting line 1")');
  // From before the sample was here: a place only one's own plant has opens there.
  const mine = await page.evaluate(
    () =>
      Object.values(JSON.parse(localStorage.getItem('tiles:state-v2')).repo.head.nodes).find(
        (n) => n.label === 'Press of mine',
      ).id,
  );
  await page.goto(`${httpBase}#/plant/${mine}`);
  await page.waitForSelector('#view h1:has-text("Press of mine")');
  assert.match(page.url(), /\?plant=own$/);
  assert.deepEqual(errors, []);
});

test('the plant shown last is opened next, however it was opened', async (t) => {
  const { page, errors } = await open(t, 'about:blank');
  await outline(page, '1', 'Press of mine');
  // By a link, with no switch pressed.
  await page.goto(`${httpBase}#/plant/line-1?plant=own`);
  await page.waitForSelector('.place-card:has-text("Press of mine")');
  await page.click('#nav a[href="#/shopfloor"]');
  await page.waitForSelector('.floor-tile:has-text("Press of mine")', { state: 'attached' }); // folded: not watched
  await page.click('#nav a[href="#/plant"]');
  await page.waitForSelector(`${SWITCH} [aria-pressed=true]:has-text("Your plant")`);
  // From the sample's machine, to the sample's Shopfloor.
  await page.evaluate(() => (location.hash = '#/plant/dc-03'));
  await page.waitForSelector('#view h1:has-text("DC-03 die-casting machine")');
  await page.click('#view a[href="#/shopfloor"]');
  await page.waitForSelector('.floor-tile:has-text("DC-03 die-casting machine")');
  assert.equal(await chosen(page), 'Sample plant');
  assert.deepEqual(errors, []);
});

test('the sample’s warnings that couldn’t be read say nothing of one’s own plant', async (t) => {
  const { page } = await open(t, 'about:blank');
  await outline(page, '1', 'Press of mine');
  await page.route(/page-sample-warnings/, (r) => r.abort());
  for (const [name, mine] of [
    ['shopfloor', '.floor-tile'],
    ['plant', '.place-card'],
  ]) {
    await page.goto(`${httpBase}#/${name}?plant=sample`);
    await page.waitForSelector('#view [role=alert]');
    await page.click(`${SWITCH} button:has-text("Your plant")`);
    // The sample's own places stand under its alert: the other plant is here once its switch is on.
    await page.waitForSelector(`${SWITCH} [aria-pressed=true]:has-text("Your plant")`);
    await page.waitForSelector(`#view ${mine}`);
    assert.equal(await page.locator('#view [role=alert]').count(), 0);
  }
});

test('a part of Plant or the Shopfloor that fails to load is said in the sample’s own words, not an API’s', async (t) => {
  const says = {
    en: 'Check your connection and try again.',
    de: 'Prüfen Sie Ihre Verbindung und versuchen Sie es erneut.',
  };
  for (const lang of ['en', 'de'])
    for (const [part, route, sel] of [
      ['floor', 'plant/dc-03', '[data-life]'],
      ['floor', 'plant/line-2', '[data-coverage]'],
      ['events', 'plant/dc-03', '[data-timeline]'],
      ['warnings', 'plant/dc-03', null],
      ['warnings', 'shopfloor', null],
    ]) {
      const { page } = await open(t, 'about:blank');
      await page.route(new RegExp(`page-sample-${part}`), (r) => r.abort());
      await page.goto(`${httpBase}?lang=${lang}#/${route}`);
      await page.waitForSelector(`${sel ?? '#view'} [role=alert]`);
      await page.waitForFunction(() => !document.querySelector('#view [aria-busy=true]'));
      const at = `${part} on ${route} in ${lang}`;
      assert.doesNotMatch(await page.locator('#view').innerText(), /\bAPI\b/, at);
      if (sel) assert.ok((await page.locator(`${sel} [role=alert]`).innerText()).includes(says[lang]), at);
      await page.close();
    }
});

test('a machine’s page goes from what is wrong now to what is asked for least (#654)', async (t) => {
  const { page } = await open(t, `${httpBase}#/plant/dc-03`);
  await page.waitForSelector('#view [data-recs]');
  await page.waitForFunction(() => !document.querySelector('#view [aria-busy=true]'));
  const heads = (await page.locator('#view h2').allInnerTexts()).map((h) => h.trim());
  const want = ['Open warnings', 'Remaining life', 'Timeline', 'About', 'Signals', 'Setpoint recommendations'];
  assert.deepEqual(
    heads.filter((h) => want.includes(h)),
    want,
  );
  assert.equal(heads[0], want[0]);
  assert.equal(heads.at(-1), want.at(-1));
});

test('a Plant card whose file couldn’t be loaded is asked for again on its own', async (t) => {
  const { page } = await open(t, 'about:blank');
  await page.route(/js\/page-cards\.js/, (r) => r.abort());
  await page.goto(`${httpBase}#/plant/line-2`);
  const card = page.locator('[data-templates]');
  await card.locator('[role=alert]').waitFor();
  assert.match(await card.innerText(), /Check your connection and try again\./);
  assert.doesNotMatch(await card.innerText(), /API/);
  // In vain, then there: the rest of the page stays as it is.
  await card.locator('button:has-text("Try again")').click();
  await card.locator('[role=alert]').waitFor();
  await page.unroute(/js\/page-cards\.js/);
  await card.locator('button:has-text("Try again")').click();
  await card.locator('summary:has-text("New template")').waitFor();
  assert.equal(await page.locator('[data-coverage] tbody tr').count(), 25);
  assert.equal(await page.locator('#view [role=alert]').count(), 0);
});

test('the ROI report whose file couldn’t be loaded says so in its place, and is asked for again on its own', async (t) => {
  const { page } = await open(t, 'about:blank');
  await page.route(/js\/page-roi\.js/, (r) => r.abort());
  await page.goto(`${httpBase}#/performance`);
  const card = page.locator('#roi');
  await card.locator('[role=alert]').waitFor();
  assert.match(await card.innerText(), /^ROI report\n/);
  assert.equal(await page.locator('[data-events] tbody tr').count(), 4); // the rest is there
  await card.locator('button:has-text("Try again")').click();
  await card.locator('[role=alert]').waitFor();
  await page.unroute(/js\/page-roi\.js/);
  await card.locator('button:has-text("Try again")').click();
  await page.waitForSelector('#roi-form');
  assert.equal(await page.locator('#view [role=alert]').count(), 0);
});

test('the sample plant opens on its site, with the machine in no place on a card of its own', async (t) => {
  const { page, errors } = await open(t, `${httpBase}#/plant`);
  await page.waitForSelector('#view h1:has-text("Kesselbach plant")');
  await page.waitForSelector('[data-loose] h2:text-is("Not in a place of the plant")');
  assert.equal(await page.locator('[data-loose] .place-card').count(), 1);
  assert.match(await page.locator('#crumbs').innerText(), /Aldermoor Castings/);
  // All here, so that nothing moves while it is measured.
  await page.waitForSelector('.place-card:has-text("Die casting") :text("machines not watched")');
  await page.waitForFunction(() => !document.querySelector('#view .card [aria-busy=true]'));
  const [loose, next] = await Promise.all(
    ['[data-loose]', '[data-loose] + *'].map((sel) => page.locator(sel).boundingBox()),
  );
  assert.ok(next.y - (loose.y + loose.height) >= 12, 'the cards don’t touch');
  // How many of a line's machines aren't watched stands under its badge, whole.
  const line = page.locator('.place-card:has-text("Die casting")');
  const [badge, count] = await Promise.all(
    [line.locator('.badge'), line.locator(':text("machines not watched")')].map((l) => l.boundingBox()),
  );
  assert.ok(count.y >= badge.y + badge.height);
  assert.deepEqual(errors, []);
});

test('a machine with more events than a timeline lists shows the latest, and says from when', async (t) => {
  const { page, errors } = await open(t, `${httpBase}#/plant/dc-06`);
  await page.click('[data-timeline-range="month"]');
  const note = page.locator('[data-left-out]');
  await note.waitFor();
  assert.match(
    await note.innerText(),
    /^Stops, scrap and other events: the latest 500 are shown\. Those before .+ are left out\.$/,
  );
  assert.equal(await page.locator('[data-timeline] svg.lanes .lane-cut').count(), 2); // stops, other events
  // The newest listed is of the range's last day or two, not its first weeks.
  const newest = await page.locator('[data-timeline] tbody tr:has-text("Scrap") td').first().innerText();
  const to = await page.locator('[data-timeline] svg.lanes').getAttribute('aria-label');
  // Read out as its axis is drawn: on the plant's clock, not in UTC.
  const end = Date.parse(/ to (\d+ \w+ \d{4}), \d\d:\d\d CES?T/.exec(to)?.[1] ?? '');
  assert.ok(end - Date.parse(newest.split(',')[0]) <= 3 * 86_400_000, `${newest}, of ${to.slice(0, 90)}`);
  assert.deepEqual(errors, []);
});

test('a machine nothing watches says so on its own page, with what that means', async (t) => {
  const { page } = await open(t, `${httpBase}#/plant/tp-01`);
  await page.waitForSelector('#view [data-unwatched]:has-text("No detector watches this machine")');
  await page.evaluate(() => (location.hash = '#/plant/dc-03'));
  await page.waitForSelector('#view h1:has-text("DC-03")');
  await page.waitForSelector('.plant-warning');
  assert.equal(await page.locator('#view [data-unwatched]').count(), 0);
});

test('every control of the sample’s Shopfloor is for gloves, the way to a real site too', async (t) => {
  const { page } = await open(t, `${httpBase}#/shopfloor`);
  await page.waitForSelector('.floor-quiet summary');
  for (const [what, height] of await page
    .locator('.floor :is(button, a[href], summary)')
    .evaluateAll((els) =>
      els.filter((e) => e.checkVisibility()).map((e) => [e.textContent, e.getBoundingClientRect().height]),
    ))
    assert.ok(height >= 64, `${what}: ${height}px`);
});

test('all of a timeline’s list is asked for with one press, whichever range was shown whole before', async (t) => {
  const { page } = await open(t, `${httpBase}#/plant/dc-03`);
  const all = page.locator('[data-timeline-all]');
  await all.click();
  await page.waitForSelector('[data-timeline-all][aria-expanded=true]');
  await page.click('[data-timeline-range="month"]');
  await page.waitForSelector('[data-timeline-all][aria-expanded=false]');
  await all.click();
  await page.waitForSelector('[data-timeline-all][aria-expanded=true]', { timeout: 3000 });
});

test('the wizard’s last links open the plant it made', async (t) => {
  const { page, errors } = await open(t, `${httpBase}#/onboarding`);
  await page.click('button[data-step="agent"]');
  await page.click('[data-demo-agent]');
  await page.click('button[data-step="mapping"]');
  await page.click('[data-map-all]');
  await page.waitForSelector('#toast:has-text("Tags mapped")');
  await page.click('button[data-step="dashboard"]');
  await page.click('#view a:has-text("Shopfloor view")');
  await page.waitForSelector('.floor-tile:has-text("Die-caster DC-02")');
  await page.goBack();
  await page.click('a:has-text("Open Die-caster DC-02")');
  await page.waitForSelector('#view h1:has-text("Die-caster DC-02")');
  assert.deepEqual(errors, []);
});

test('a link to a plant kept in another browser says so, and offers the sample', async (t) => {
  for (const page_ of ['plant', 'plant/line-1', 'shopfloor']) {
    const { page, errors } = await open(t, `${httpBase}#/${page_}?plant=own`);
    await page.waitForSelector('#view :text("This plant isn’t in this browser")');
    assert.match(page.url(), /\?plant=own$/); // as it was sent
    assert.equal(await page.locator('.place-card, .floor-card, .floor-tile').count(), 0);
    // Nothing of the sample's stands for it: its names, its breadcrumbs, a search of its places.
    assert.match(await page.locator('#view h1').innerText(), page_ === 'shopfloor' ? /^Shopfloor$/ : /^Plant$/);
    assert.doesNotMatch(await page.locator('#view').innerText(), /Aldermoor|Kesselbach|Die-casting/);
    assert.doesNotMatch(await page.locator('#crumbs').innerText(), /Aldermoor|Kesselbach|Die-casting/);
    assert.equal(await page.locator('[data-plant-search]').count(), 0);
    await page.click('a:has-text("Open the sample plant")');
    if (page_ === 'shopfloor') await page.waitForSelector('.floor-tile:has-text("DC-03")');
    else await page.waitForSelector('#view h1:has-text("Kesselbach plant")');
    assert.ok(page.url().includes(page_ === 'shopfloor' ? '#/shopfloor' : '#/plant'));
    assert.deepEqual(errors, []);
  }
  // Someone's own plant here, another than the link's.
  const { page } = await open(t, 'about:blank');
  await outline(page, 'Line of mine', 'Press of mine');
  await page.goto(`${httpBase}#/plant/m-elsewhere?plant=own`);
  await page.waitForSelector('#view :text("This place isn’t in your plant")');
});

test('a machine’s timeline that cannot be loaded says so, and Try again loads it', async (t) => {
  const { page } = await open(t, `${httpBase}#/plant`);
  await page.waitForSelector('.place-card');
  await page.route(/page-sample-week/, (r) => r.abort());
  await page.evaluate(() => (location.hash = '#/plant/dc-03'));
  await page.waitForSelector('[data-timeline] [data-reconnect]');
  await page.unroute(/page-sample-week/);
  await page.click('[data-timeline] [data-reconnect]');
  await page.waitForSelector('[data-timeline] svg.chart');
});

for (const [from, base] of [
  ['the web', () => httpBase],
  ['disk', () => fileBase],
])
  test(`what fails the sample’s shots is found, saved as an insight and kept (from ${from})`, async (t) => {
    const { page, errors, files } = await open(t, `${base()}#/insights`);
    // Nothing is there until someone saves it, and the page says who can accept one.
    await page.waitForSelector('[data-insight-list]:has-text("Nothing waits for review")');
    await page.click('[data-sample] summary'); // the rest is behind its badge
    assert.match(await page.locator('[data-sample]').innerText(), /Accepting an insight takes another engineer/);
    await page.click('[data-insight-list] a[href="#/correlate"]');
    await page.waitForSelector('[data-dataset]');
    assert.equal(await page.locator('[data-dataset]').count(), 4);
    if (!(await page.locator('[data-sample] .head-text').isVisible())) await page.click('[data-sample] summary');
    assert.match(await page.locator('[data-sample]').innerText(), /Four of the plant’s twelve batch tables/);
    const tables = () => files.filter((url) => url.includes('sample-table'));
    assert.equal(tables().length, 0); // the list needs no rows

    // No file can be sent: the button says so, and there is no field to fill in for nothing.
    assert.equal(await page.locator('#dataset-form, [type=file]').count(), 0);
    await page.click('[data-dataset-list] ~ div [data-needs-server]', { force: true });
    await toast(page, 'This needs a Tiles server');

    await page.click('[data-dataset]:has-text("DC-01")');
    await page.waitForSelector('#correlate-form');
    assert.equal(tables().length, 1);
    assert.equal(await page.inputValue('#correlate-form [name=outcome]'), 'result');
    assert.equal(await page.inputValue('#correlate-form [name=ng]'), 'NG');
    // What is a result itself isn't compared until someone asks for it.
    assert.deepEqual(await page.$$eval('[name=variable]:not(:checked)', (els) => els.map((el) => el.value)), [
      'porosity',
      'xray_grade',
      'parts',
      'scrapped',
    ]);
    await page.click('#correlate-form [type=submit]');
    await page.waitForSelector('[data-explanations]:has-text("failed batches ran die_temp_fixed lower")');
    assert.equal(await page.locator('[data-result] tbody tr').count(), 14);
    // Not split: no column saying “all” in each row, and each interval is on one line.
    assert.equal(await page.locator('[data-result] thead th').first().innerText(), 'Variable');
    assert.ok(await page.$eval('[data-result] .table-wrap', (el) => el.scrollWidth <= el.clientWidth)); // at 1280 px
    const lines = await page.$$eval('[data-result] td .one-line', (els) => els.map((el) => el.getClientRects().length));
    assert.ok(lines.length >= 14 && lines.every((n) => n === 1), lines.join());
    // Its headings wrap, or the longest language's would not fit.
    assert.equal(await page.$eval('[data-result] th', (el) => getComputedStyle(el).whiteSpace), 'normal');
    // On a phone both means show at once, and a row is as tall as what is seen of it: its name's lines.
    const onPhone = async (what, good) => {
      await page.setViewportSize({ width: 390, height: 844 });
      const seen = await page.$eval(
        '[data-result] .table-wrap',
        (wrap, good) => {
          const edge = wrap.getBoundingClientRect().right;
          const rows = [...wrap.querySelectorAll('tbody tr')];
          const heights = rows.map((r) => r.offsetHeight);
          return {
            means: rows.every((r) => r.cells[good].getBoundingClientRect().right <= edge),
            tallest: Math.max(...heights),
            lowest: Math.min(...heights),
            tall: rows.flatMap((r) => {
              const words = document.createRange(); // its name, in the column before the means
              words.selectNodeContents(r.cells[good - 2]);
              return r.offsetHeight > words.getBoundingClientRect().height + 24 ? r.innerText : [];
            }),
            joined: rows.map((r) => r.innerText).filter((text) => /\d\(/.test(text)),
          };
        },
        good,
      );
      assert.deepEqual(seen.tall, [], 'no row taller than its name');
      assert.deepEqual(seen.joined, [], 'a space between the interval and “(could be 0)”');
      assert.ok(seen.means && seen.tallest < 60 && seen.lowest < 40, `${what}: ${JSON.stringify(seen)}`);
      await page.setViewportSize({ width: 1280, height: 800 });
    };
    await onPhone('not split', 2);
    await page.selectOption('#correlate-form [name=split]', 'defect');
    await page.click('#correlate-form [type=submit]');
    await page.waitForSelector('[data-result] thead th:has-text("Segment")');
    // Good shots have no defect: said in words, and what nothing could be measured of is no 0.
    const cells = await page.$$eval('[data-result] tbody tr', (rows) =>
      rows.map((r) => [...r.cells].map((c) => c.innerText.replace(/\s+/g, ' ').trim())),
    );
    assert.ok(cells.some((c) => c[0] === '(none)') && cells.every((c) => c[0] !== ''));
    for (const c of cells.filter((c) => c[2] === '–' || c[3] === '–'))
      assert.deepEqual(c.slice(4, 7), ['–', '–', '–'], c.join(' | '));
    assert.ok(cells.some((c) => c[3] === '–'));
    await onPhone('split', 3);
    await page.selectOption('#correlate-form [name=split]', '');
    await page.click('#correlate-form [type=submit]');
    await page.waitForSelector('[data-result] thead th:first-child:has-text("Variable")');

    await page.click('[data-save-insight]');
    await page.fill('#insight-save [name=actions]', 'Warm the die before the first shots');
    await page.click('#insight-save [type=submit]');
    await page.waitForSelector('[data-insight-detail]:has-text("#1 die_temp_fixed separates failed batches")');
    assert.match(await page.locator('[data-insight-detail]').innerText(), /15,129 batches.*380 failed, 14,749 good/s);
    assert.equal(await page.locator('#insight-review').count(), 0); // nobody accepts their own

    // Kept over a reload, edited, and deleted.
    await page.goto('about:blank');
    await page.goto(`${base()}#/insights/1`);
    await page.waitForSelector('[data-insight-detail] .forest');
    await page.click('[data-edit]');
    await page.fill('#insight-edit [name=title]', 'Cold dies fail');
    await page.click('#insight-edit [type=submit]');
    await page.waitForSelector('[data-insight-list]:has-text("Cold dies fail")');
    await page.click('[data-remove]');
    await page.click('dialog[open] .btn.destructive, [role=alertdialog] .btn.destructive');
    await page.waitForSelector('[data-insight-list]:has-text("Nothing waits for review")');
    assert.deepEqual(errors, []);
  });

for (const [from, base] of [
  ['the web', () => httpBase],
  ['disk', () => fileBase],
])
  test(`how the sample’s warnings did: the failures its detectors watch first, then anything (from ${from})`, async (t) => {
    const { page, errors } = await open(t, `${base()}#/performance`);
    const kpis = () => page.locator('[data-kpis]').innerText();
    await page.waitForSelector('[data-kpis]:has-text("4 of 4")');
    // What is counted, and why, is said on the page and set in its form.
    await page.click('[data-sample] summary'); // the rest is behind its badge
    assert.match(
      await page.locator('[data-sample]').innerText(),
      /three failures its detectors watch.*DT-HYD.*left out/s,
    );
    assert.equal(await page.inputValue('#performance-form [name=codes]'), 'DT-HYD, DT-FUR, DT-DIE');
    assert.equal(await page.locator('#performance-form [name=horizon] option:checked').innerText(), '14 days');
    assert.match(await page.locator('[data-sample-ends]').innerText(), /readings end on/);

    await page.selectOption('#performance-form [name=days]', '90');
    await page.click('#performance-form [type=submit]');
    await page.waitForSelector('[data-kpis]:has-text("7 of 11")');
    await page.selectOption('#performance-form [name=days]', '30');
    await page.selectOption('#performance-form [name=horizon]', '8');
    await page.fill('#performance-form [name=codes]', '');
    await page.click('#performance-form [type=submit]');
    await page.waitForSelector('[data-kpis]:has-text("2,580")');
    assert.match(await kpis(), /31 of 2,580/);
    assert.match(await page.locator('[data-events]').innerText(), /The latest 200 of 2,580\./);

    // The planned stops left out, the ten nearest to now until someone asks for all 483.
    assert.equal(await page.locator('[data-planned] tbody tr').count(), 10);
    await page.click('[data-whole=planned]');
    await page.waitForFunction(() => document.querySelectorAll('[data-planned] tbody tr').length === 483);
    await page.click('[data-whole=planned]');
    await page.waitForFunction(() => document.querySelectorAll('[data-planned] tbody tr').length === 10);
    // Nothing would keep a change: no field to fill in for nothing.
    assert.equal(await page.locator('#planned-form, #planned-codes, [data-detector-asset]').count(), 0);
    // Why stands beside the button, once: no tooltip and no message that repeat it.
    const button = page.locator('[data-planned] [data-needs-server]');
    const why = page.locator(`#${await button.getAttribute('aria-describedby')}`);
    assert.match(await why.innerText(), /^This needs a Tiles server/);
    await button.hover({ force: true });
    await button.click({ force: true });
    await page.waitForTimeout(600); // longer than a tooltip waits
    assert.equal(await page.getByText('This needs a Tiles server').filter({ visible: true }).count(), 1);
    // No hint that leads nowhere here: nobody sets an asset or marks a signal on the sample.
    assert.match(await page.locator('[data-unwatched]').innerText(), /so they aren’t counted/);
    await page.fill('#performance-form [name=codes]', '</textarea><b id="typed">X</b>');
    await page.click('#performance-form [type=submit]');
    await page.waitForSelector('[data-events]:has-text("has these codes")');
    assert.equal(await page.locator('#typed').count(), 0);
    assert.equal(await page.inputValue('#performance-form [name=codes]'), '</textarea><b id="typed">X</b>');
    assert.equal(await page.locator('[data-events] a').count(), 0);
    assert.deepEqual(errors, []);
  });

for (const [from, base] of [
  ['the web', () => httpBase],
  ['disk', () => fileBase],
])
  test(`the sample’s ROI report: its last 30 days against the 90 before, its file marked as made up (from ${from})`, async (t) => {
    const { page, errors } = await open(t, `${base()}#/performance`);
    await page.waitForSelector('#roi-form');
    assert.match(
      await page.locator('#roi').innerText(),
      /ran no pilot: its last 30 days stand in[^]*Among the avoided figures[^]*below 0 means there was more/,
    );
    // Up to the last day of its readings, whatever day it is; no cost is made up for the reader.
    const day = (name) => page.inputValue(`#roi-form [name=${name}]`).then((v) => Date.parse(v) / 86_400_000);
    const [bFrom, bTo, pFrom, pTo] = await Promise.all(['baselineFrom', 'baselineTo', 'pilotFrom', 'pilotTo'].map(day));
    assert.deepEqual([bTo - bFrom, pFrom - bTo, pTo - pFrom], [89, 1, 29]);
    const ends = await page.locator('[data-sample-ends]').innerText();
    const last = new Date(pTo * 86_400_000 + 86_400_000);
    assert.ok(ends.includes(`${last.getUTCDate()} `), `${ends} ${last.toISOString()}`);
    for (const name of ['hoursPerStop', 'costPerHour', 'costPerScrap', 'currency'])
      assert.equal(await page.inputValue(`#roi-form [name=${name}]`), '');

    await page.fill('#roi-form [name=hoursPerStop]', '721');
    await page.click('#roi-form [type=submit]');
    await page.waitForSelector('#roi-form [name=hoursPerStop][aria-invalid=true]');
    await page.fill('#roi-form [name=hoursPerStop]', '0.75');
    await page.fill('#roi-form [name=costPerHour]', '2000');
    await page.fill('#roi-form [name=currency]', 'EUR');
    await page.focus('#roi-form [type=submit]');
    await page.keyboard.press('Enter');
    await page.waitForSelector('[data-roi-result]');
    await page.waitForSelector('#roi-form [type=submit]:focus'); // where the person left it
    const said = await page.locator('[data-roi-result]').innerText();
    assert.match(said, /Stops warned of\s+42\.8%\s+100\.0%/);
    assert.match(said, /dc01-accumulator-charge\s+2\s+50%/);
    assert.doesNotMatch(said, /−0\.0\b|\s-\d/); // a true minus, and none before a zero
    const digest = await page.locator('[data-roi-digest]').innerText();
    const [file] = await Promise.all([page.waitForEvent('download'), page.click('[data-roi-download]')]);
    const text = readFileSync(await file.path(), 'utf8');
    assert.match(text, /^# ROI report\n\n> Sample data: .*made-up/);
    assert.ok(text.includes(digest));
    // Nothing in either period.
    await page.fill('#performance-form [name=codes]', 'NONE');
    await page.click('#performance-form [type=submit]');
    await page.waitForSelector('[data-kpis]:has-text("0 of 0")');
    assert.deepEqual(errors, []);
  });

test('a cause recorded on Warnings is counted on Warning performance; a file that can’t be loaded is asked for again', async (t) => {
  const { page } = await open(t, `${httpBase}#/performance`);
  await page.waitForSelector('[data-cause]:has-text("No causes recorded")');
  const named = await page.locator('[data-events] tbody tr:has-text("warned")').first().innerText();
  const detector = /by (\S+)/.exec(named)[1];
  await page.evaluate(() => (location.hash = '#/warnings?show=all'));
  await page.waitForSelector('tr[data-warning]');
  // Each warning of that detector, so the one that warned of the stop too.
  const ids = await page.$$eval(
    'tr[data-warning]',
    (rows, d) => rows.filter((r) => r.textContent.includes(d)).map((r) => r.dataset.warning),
    detector,
  );
  for (const id of ids) {
    await page.evaluate((id) => (location.hash = `#/warnings?show=all&warning=${id}`), id);
    await page.waitForSelector(`#warning-form [name=outcome]`);
    await page.selectOption('#warning-form [name=outcome]', 'true_alarm');
    await page.click('[data-act=resolve]');
    await page.waitForSelector('#warning-form [name=outcome]', { state: 'detached' });
  }
  await page.evaluate(() => (location.hash = '#/performance'));
  await page.waitForSelector('[data-cause] tbody tr');

  const other = await open(t, 'about:blank');
  await other.page.route(/page-sample-events/, (r) => r.abort());
  await other.page.goto(`${httpBase}#/performance`);
  await other.page.waitForSelector('#view [data-reconnect]');
  // In words for a file, not for a server.
  assert.match(await other.page.locator('#view [role=alert]').innerText(), /Check your connection and try again\./);
  assert.doesNotMatch(await other.page.locator('#view').innerText(), /API/);
  await other.page.unroute(/page-sample-events/);
  await other.page.click('#view [data-reconnect]');
  await other.page.waitForSelector('[data-kpis]:has-text("4 of 4")');
});

test('the sample’s charts are saved as an insight, whose link shows the same readings', async (t) => {
  const { page, errors } = await open(t, `${httpBase}#/explorer`);
  await page.click('[data-start] button');
  await page.waitForSelector('svg[data-chart]');
  await page.click('[data-save-insight]');
  await page.click('#insight-save [type=submit]');
  await page.waitForSelector('[data-insight-detail] [data-evidence-series] svg[data-chart]');
  await toast(page, 'Insight saved');
  const shown = await page.locator('[data-evidence-series] svg[data-chart]').getAttribute('aria-label');
  assert.ok(shown);
  assert.match(await page.getAttribute('[data-source] a', 'href'), /&sample=\d+$/); // shown weeks later too
  await page.click('[data-source] a');
  await page.waitForSelector('[data-plot] svg[data-chart]');
  assert.match(page.url(), /#\/explorer\?.*sample=\d+/);
  assert.equal(await page.locator('[data-plot] svg[data-chart]').getAttribute('aria-label'), shown);
  assert.deepEqual(errors, []);
});

test('a batch table of the sample that cannot be loaded says so, and Try again loads it', async (t) => {
  const { page } = await open(t, `${httpBase}#/correlate`);
  await page.waitForSelector('[data-dataset]');
  await page.route(/page-sample-table/, (route) => route.abort());
  await page.click('[data-dataset]');
  await page.waitForSelector('[data-dataset-retry]');
  await page.unroute(/page-sample-table/);
  await page.click('[data-dataset-retry]');
  await page.waitForSelector('#correlate-form');
});

test('the list of insights keeps its place while it is read again', async (t) => {
  const fake = createFakeApi();
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  const at = new Date().toISOString();
  const base = {
    summary: '',
    actions: [],
    kind: 'series',
    status: 'proposed',
    author: 'eng',
    author_id: 'demo@example.com',
  };
  for (const number of [1, 2])
    fake.insights.push({
      ...{ ...base, number, title: `Finding ${number}`, created_at: at, updated_at: at },
      ...{ reviewer: null, reviewed_at: null, review_note: '', query: { kind: 'series', signals: [] }, evidence: {} },
    });
  const { page, errors } = await open(t, `${httpBase}?api=${encodeURIComponent(apiUrl)}#/insights/1`);
  await page.waitForSelector('[data-insight-detail]:has-text("Finding 1")');
  await page.waitForSelector('[data-insight="2"]');
  fake.slowNext('GET', /\/insights$/, 1200);
  await page.evaluate(() => (location.hash = '#/insights'));
  await page.waitForSelector('[data-insight-detail]', { state: 'detached' });
  await page.waitForTimeout(500); // longer than a skeleton waits to show
  assert.equal(await page.locator('[data-insight-list] [data-insight]').count(), 2);
  // One deleted is out of the count too, before the list is read again.
  await page.click('[data-insight="2"] a');
  await page.waitForSelector('[data-insight-detail] [data-remove]');
  const held = [1, 2].map(() => fake.holdNext('GET', /\/insights$/)); // on deleting, and on going to the list
  await page.click('[data-remove]');
  await page.click('dialog[open] .btn.destructive, [role=alertdialog] .btn.destructive');
  await page.waitForSelector('[data-insight="2"]', { state: 'detached' });
  assert.doesNotMatch(await page.locator('#view').innerText(), /newest/);
  for (const h of held) h.release();
  assert.deepEqual(errors, []);
});

test('a warning names every batch table of its machine, and links the one the sample has', async (t) => {
  const { page, errors } = await open(t, `${httpBase}#/warnings?show=all&warning=f6ab98236d55`);
  const tables = page.locator('[data-similar] li:has-text("X-ray results DC-01")');
  await tables.nth(2).waitFor();
  const links = await tables.evaluateAll((els) =>
    els.map((el) => [el.textContent.match(/month \d/)[0], !!el.querySelector('a')]),
  );
  assert.deepEqual(links.sort(), [
    ['month 1', false],
    ['month 2', false],
    ['month 3', true],
  ]);
  await tables.locator('a').click();
  await page.waitForSelector('#correlate-form');
  assert.deepEqual(errors, []);
});

test('an insight the sample can’t work out any more says so, and is still deleted', async (t) => {
  const { page, errors } = await open(t, `${httpBase}#/explorer`);
  await page.click('[data-start] button');
  await page.waitForSelector('svg[data-chart]');
  await page.click('[data-save-insight]');
  assert.equal(await page.inputValue('#insight-save [name=summary]'), ''); // no dates that will have moved on
  await page.click('#insight-save [type=submit]');
  await page.waitForSelector('[data-insight-detail] [data-evidence-series]');
  await page.evaluate(() => {
    const kept = JSON.parse(localStorage.getItem('tiles:sample'));
    kept.insights.all[0].query.signals = ['of-another-recording'];
    localStorage.setItem('tiles:sample', JSON.stringify(kept));
  });
  await page.reload();
  await page.waitForSelector('[data-evidence-gone]');
  await page.click('[data-remove]');
  await page.click('dialog[open] .btn.destructive, [role=alertdialog] .btn.destructive');
  await page.waitForSelector('[data-insight-list]:has-text("Nothing waits for review")');
  assert.deepEqual(errors, []);
});

// The sample opened `days` later in another tab, which moves its dates on: closed once it has, not as soon as
// any are kept, which this tab's are.
async function movedOn(page, hash, days = 42) {
  const weeks = () => JSON.parse(localStorage.getItem('tiles:sample') ?? '{}').weeks;
  const before = await page.evaluate(weeks);
  const later = await page.context().newPage();
  await later.clock.setFixedTime(Date.now() + days * 24 * 3_600_000);
  await later.goto(`${httpBase}#/${hash}`);
  await later.waitForFunction((was) => {
    const now = JSON.parse(localStorage.getItem('tiles:sample') ?? '{}').weeks;
    return now && now !== was;
  }, before);
  await later.close();
}

const staysOrLoads = async (page) => {
  await page.evaluate(() => (window.same = true));
  return {
    same: async () => {
      await page.waitForTimeout(600);
      assert.equal(await page.evaluate(() => window.same), true);
    },
    again: async (act) => {
      const now = () =>
        page.evaluate(() => ({
          at: location.hash,
          same: window.same ?? 'gone: loaded already',
          weeks: JSON.parse(localStorage.getItem('tiles:sample') ?? '{}').weeks,
          page: document.querySelector('#view').innerText.slice(0, 300),
        }));
      const before = await now();
      const loaded = page.waitForEvent('load', { timeout: 10_000 }).catch(async () => {
        assert.fail(`not loaded again. Before: ${JSON.stringify(before)}. After: ${JSON.stringify(await now())}`);
      });
      await act();
      await loaded;
      assert.equal(await page.evaluate(() => window.same), undefined);
    },
  };
};

test('a tab left behind loads again once another record is opened, not as a filter or a search changes', async (t) => {
  // A warning: the note being typed stays as the list is filtered.
  const { page } = await open(t, `${httpBase}#/warnings?show=all`);
  const rows = page.locator(ROWS);
  await page.locator(`${ROWS} .row-open`).first().click();
  await page.waitForSelector('#warning-form textarea');
  await page.fill('#warning-form textarea', 'Typed here');
  await movedOn(page, 'warnings');
  const warning = await staysOrLoads(page);
  await page.click('[data-show=raised]');
  await page.waitForURL(/show=raised|#\/warnings\?warning=/);
  await page.click('[data-show=all]');
  await page.waitForURL(/show=all/);
  await warning.same();
  assert.equal(await page.inputValue('#warning-form textarea'), 'Typed here');
  // Closed by its page's own link, nothing is opened: only another one loads it again.
  await page.evaluate(() => (location.hash = '#/warnings'));
  await page.waitForSelector('[data-warning-detail]', { state: 'detached' });
  await warning.same();
  await warning.again(() => page.locator(`${ROWS} .row-open`).nth(1).click());
  await page.waitForSelector('#warning-form textarea');
  await page.click('[data-warning-detail] [data-act=acknowledge]');
  await page.waitForSelector('[data-warning-detail]:has-text("Acknowledged")'); // its dates are the plant's again

  // A batch table, and what a work order is drafted from.
  const ids = await rows.evaluateAll((els) => els.map((el) => el.dataset.warning));
  const draft = (id) => `#/work-orders?from=warning&id=${id}&title=Look`;
  let days = 42;
  for (const [hash, shown, next] of [
    ['correlate', '#correlate-form', () => page.locator('[data-dataset]').nth(1).click()],
    [draft(ids[2]).slice(2), '[data-work-orders]', () => page.evaluate((to) => (location.hash = to), draft(ids[3]))],
  ]) {
    await page.evaluate((to) => (location.hash = `#/${to}`), hash);
    if (hash === 'correlate') await page.locator('[data-dataset]').first().click();
    await page.waitForSelector(shown);
    await movedOn(page, 'warnings', (days += 42));
    await (await staysOrLoads(page)).again(next);
    await page.waitForSelector(shown);
  }

  // A second draft by link, while the dates were still this tab's, is the one being typed.
  for (const id of [ids[1], ids[2]]) await page.evaluate((to) => (location.hash = to), draft(id));
  await page.waitForURL(new RegExp(`id=${ids[2]}`));
  await page.fill('#work-order-form [name=title]', 'Typed here');
  await movedOn(page, 'warnings', (days += 42));
  const second = await staysOrLoads(page);
  await page.click('[data-work-orders-show=all]');
  await second.same();
  assert.equal(await page.inputValue('#work-order-form [name=title]'), 'Typed here');
  await page.reload();

  // A search, which is in the address too.
  await page.evaluate(() => (location.hash = '#/signals'));
  await page.waitForSelector('[data-signal-results] tbody tr');
  await movedOn(page, 'warnings', days + 42);
  const search = await staysOrLoads(page);
  await page.fill('#signal-search [name=q]', 'plunger');
  await page.keyboard.press('Enter');
  await page.waitForURL(/q=plunger/);
  await search.same();

  // Connected to a server, no link loads the app again: what it shows is the server's.
  const fake = createFakeApi();
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  await page.evaluate(() => (location.hash = '#/settings'));
  await page.check('#datasource [name=mode][value=api]');
  await page.fill('#datasource [name=apiUrl]', apiUrl);
  await page.click('#datasource button[type=submit]');
  const connected = await staysOrLoads(page);
  await page.evaluate(() => (location.hash = '#/warnings?warning=1'));
  await page.waitForSelector('#view h1:has-text("Warnings")');
  await connected.same();
});

test('a tab left open while another moves the sample’s dates on refuses changes, then loads again', async (t) => {
  const { page } = await open(t, `${httpBase}#/explorer`);
  await page.click('[data-start] button');
  await page.waitForSelector('svg[data-chart]');
  await page.click('[data-save-insight]');
  await page.fill('#insight-save [name=summary]', 'Typed here');
  const later = await page.context().newPage();
  await later.clock.setFixedTime(Date.now() + 42 * 24 * 3_600_000);
  await later.goto(`${httpBase}#/insights`);
  await later.waitForSelector('[data-insight-list]:has-text("Nothing waits for review")');
  const weeks = () => later.evaluate(() => JSON.parse(localStorage.getItem('tiles:sample')).weeks);
  const moved = await weeks();
  await page.click('#insight-save [type=submit]');
  await toast(page, 'Another tab has moved the sample’s dates on');
  assert.equal(await page.inputValue('#insight-save [name=summary]'), 'Typed here');
  const reloaded = page.waitForEvent('load');
  await page.evaluate(() => (location.hash = '#/insights'));
  await reloaded;
  await page.waitForSelector('[data-insight-list]:has-text("Nothing waits for review")');
  assert.equal(await weeks(), moved);
});
