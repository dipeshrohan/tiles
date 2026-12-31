// Print (U6.05): the records people print (a warning with its chart and activity, an insight with
// its evidence, a change review's diff, the Design Studio's run history and a machine's sheet) on
// A4 and Letter: no menu or controls, nothing cut at the page's edge, the record alone, links with
// their address, charts in black and white with patterns, light even from the dark theme. And every
// page in js/views/, full of a plant's data (print-seed.js), within the paper's width.
// Run with `npm run test:e2e`.

import { test, before, after, mock } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { createTilesServer } from '../server.js';
import { createFakeApi } from './fake-api.js';
import { seedPlant, seedRecords } from './print-seed.js';

let server;
let httpBase;
let browser;
let fake;
let apiBase;
let warningId;

// The width inside the page's margins (css/styles.css's @page: 12 mm each side), in CSS pixels.
const PAPER = { A4: 210, Letter: 215.9 };
const printable = (format) => Math.floor(((PAPER[format] - 24) * 96) / 25.4);

// The time of day, here and in the pages: what a page holds, and so where its sheets end, goes by it
// (Home's This shift lists the warnings since the shift began). An hour and a quarter into a shift,
// when Home has the most on it.
const NOW = new Date('2026-12-23T15:18:00Z');
mock.timers.enable({ apis: ['Date'], now: NOW });

before(async () => {
  server = createTilesServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  httpBase = `http://127.0.0.1:${server.address().port}/`;
  browser = await chromium.launch();
  fake = createFakeApi({ roles: { 'demo@example.com': 'admin' } });
  const apiUrl = await fake.listen();
  apiBase = `${httpBase}?api=${encodeURIComponent(apiUrl)}`;
  const now = Date.now();
  const readings = Array.from({ length: 30 }, (_, i) => ({
    at: new Date(now - (30 - i) * 60_000).toISOString(),
    value: 1800 + i,
  }));
  warningId = fake.raiseWarning('dc1.friction', readings, {
    started_at: readings[5].at,
    last_at: readings[29].at,
    peak: 1829,
    baseline: 1800,
    threshold: 1820,
    readings: 24,
  });
  const long = 'PLC for press 9 with a name long enough to wrap: '.repeat(4);
  fake.requestReviewAs(
    'maria@example.com',
    [
      { kind: 'addNode', node: { id: 'machine-press-9', type: 'Machine', label: 'Press 9', props: {} } },
      { kind: 'addNode', node: { id: 'plc-press-9', type: 'PLC', label: long, props: {} } },
    ],
    'Add press 9',
  );
  fake.auditAs(
    'signal.update',
    { tag: 'oven.temp', description: 'Zone 1' },
    { tag: 'oven.temp', description: `Zone1:${'x'.repeat(300)}` },
  );
  // An insight on the warning's signal, saved as the Data explorer saves one.
  const headers = { 'x-tiles-user': 'demo@example.com', 'content-type': 'application/json' };
  const sites = await (await fetch(`${apiUrl}/sites`, { headers })).json();
  const site = (sites.sites ?? sites)[0].id;
  const found = await (await fetch(`${apiUrl}/sites/${site}/signals?q=dc1.friction`, { headers })).json();
  const res = await fetch(`${apiUrl}/sites/${site}/insights`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      title: 'Friction rises before scrap',
      summary: 'Friction on DC-01 rose for 25 minutes before the scrap.',
      actions: ['Check the plunger tip'],
      source: { kind: 'series', signals: [found.signals[0].id], start: readings[0].at, end: readings[29].at },
    }),
  });
  assert.equal(res.status, 201);
});

after(async () => {
  await browser?.close();
  server?.close();
  await fake?.close();
});

const RECORDS = [
  ['a warning', () => `${apiBase}#/warnings?show=all&warning=${warningId}`, '[data-warning-detail] .chart'],
  ['an insight', () => `${apiBase}#/insights/1`, '[data-insight-detail] [data-evidence-series]'],
  ['a change review', () => `${apiBase}#/reviews/1`, '[data-review-detail] .review-diff'],
  ['the run history', () => `${httpBase}#/design`, '[data-run]'],
  ['an audit entry', () => `${apiBase}#/settings`, '#audit [data-key^="changes-"]'],
  ['a machine sheet', () => `${httpBase}#/plant/dc-03`, '[data-timeline] svg.chart'],
];

// The app asks for Inter, which it doesn't ship: most people print in their system's sans-serif. The
// pages are read in DejaVu Sans, wider than Inter (Ubuntu's default, on CI's runner and here), as the
// layout-shift guard reads them, so a page must fit when its words take more room.
const FONT = 'DejaVu Sans';
async function tab(options, font = FONT) {
  const page = await browser.newPage({ bypassCSP: true, ...options });
  await page.clock.setFixedTime(NOW);
  if (font)
    await page.addInitScript((name) => {
      document.addEventListener('DOMContentLoaded', () => {
        const style = document.createElement('style');
        style.textContent = `:root { --font: '${name}', sans-serif; }`;
        document.head.append(style);
      });
    }, font);
  return page;
}

// Opens a record as it is on screen (with runs saved, for the Design Studio).
async function open(page, url, ready) {
  await page.emulateMedia({ media: 'screen' });
  await page.goto('about:blank');
  await page.goto(url);
  await page.waitForSelector('#view > *');
  if (url.endsWith('#/design'))
    for (const note of ['Thicker anode, '.repeat(12), 'Baseline']) {
      await page.fill('#run-form input[name="note"]', note);
      await page.click('#run-form button[type="submit"]');
      await page.waitForSelector(`[data-run]:nth-child(${note === 'Baseline' ? 2 : 1})`);
    }
  if (url.endsWith('#/settings')) await page.click('#audit .row-open');
  await page.waitForSelector(ready);
  await page.waitForLoadState('networkidle');
}

// Shows the page as printed, and waits until it is drawn so. Less motion makes every change of style
// a transition of 0.01 ms, and one still pending (on a busy machine) reads as the screen's colours.
async function printMedia(page, options = {}) {
  await page.emulateMedia({ media: 'print', ...options });
  await page.waitForFunction(
    () => matchMedia('print').matches && document.getAnimations().every((a) => a.playState !== 'running'),
  );
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
}

// What printing the page now would cut, at the printable width.
async function cuts(page) {
  return page.evaluate(() => {
    const out = [];
    const name = (el) =>
      `${el.tagName.toLowerCase()}${el.id ? `#${el.id}` : ''}${el.classList.length ? `.${[...el.classList].join('.')}` : ''}`;
    const width = document.documentElement.clientWidth;
    if (document.documentElement.scrollWidth > width)
      out.push(`the page is ${document.documentElement.scrollWidth - width} px wider than the paper`);
    for (const el of document.querySelectorAll('#view *')) {
      if (!el.checkVisibility()) continue;
      const r = el.getBoundingClientRect();
      if (r.width <= 1 || r.height <= 1) continue; // read by screen readers only
      if (r.right > width + 1 || r.left < -1) out.push(`${name(el)} runs off the paper (${r.left}–${r.right})`);
      // A chart's words stay in their card, on nothing beside them.
      const box = el.matches('.chart text') && el.closest('.card')?.getBoundingClientRect();
      if (box && (r.left < box.left - 1 || r.right > box.right + 1))
        out.push(`the chart's "${el.textContent}" runs out of its card`);
      const css = getComputedStyle(el);
      if (css.overflowX !== 'visible' && el.scrollWidth > el.clientWidth + 1)
        out.push(`${name(el)} cuts ${el.scrollWidth - el.clientWidth} px of its content's width`);
      if (css.overflowY !== 'visible' && el.scrollHeight > el.clientHeight + 1)
        out.push(`${name(el)} cuts ${el.scrollHeight - el.clientHeight} px of its content's height`);
      // A menu folded on screen would print open, over what is under it.
      if (el.matches('.menu-panel')) out.push(`${name(el)} is printed over the page`);
      // Chromium leaves a button's box out of the headings it repeats on each page.
      if (el.matches('th button')) out.push(`the heading "${el.textContent.trim()}" is missing after the first page`);
    }
    // A column squeezed to a few letters a line breaks its words. Nothing may split a number, a
    // heading's word, or any word of twelve letters or fewer: a tag's, a name's or an email's parts
    // among them ("accumulator-charge" breaks at its hyphen, "power_residual" after its underscore,
    // "maria@example.com" after its @). Read across elements, so a <wbr> inside a number counts.
    const NUMBER = /(?<![\p{L}\p{N}_:-])[-\u2212+]?\d+(?:[.,\u202f\u00a0]\d+)*(?![\p{L}\p{N}_:-])/gu;
    const BLOCK = 'td, th, p, li, dd, dt, h1, h2, h3, h4, div, label, legend, summary, pre, section, form';
    const blocks = new Map();
    const walk = document.createTreeWalker(document.querySelector('#view'), NodeFilter.SHOW_TEXT);
    while (walk.nextNode()) {
      const el = walk.currentNode.parentElement;
      if (el.closest('svg, select, textarea, style') || !el.checkVisibility()) continue;
      if (el.getBoundingClientRect().width <= 1) continue; // read by screen readers only
      const block = el.closest(BLOCK);
      if (block) blocks.set(block, [...(blocks.get(block) ?? []), walk.currentNode]);
    }
    for (const [block, nodes] of blocks) {
      let text = '';
      const starts = nodes.map((n) => {
        // Two elements beside each other are two words; a <wbr> is inside one.
        if (n.previousSibling?.nodeName !== 'WBR') text += ' ';
        text += n.data;
        return text.length - n.data.length;
      });
      const at = (index) => {
        const k = starts.findLastIndex((start) => start <= index);
        return [nodes[k], index - starts[k]];
      };
      const cell = block.closest('td, th');
      const heading = cell?.matches('th:not(.file th)');
      const numbers = [...text.matchAll(NUMBER)];
      const words = [...numbers, ...text.matchAll(heading ? /[^\s-]+/g : /[\p{L}\p{N}]+-?/gu)];
      for (const [i, word] of words.entries()) {
        const number = i < numbers.length;
        const range = document.createRange();
        range.setStart(...at(word.index));
        const [node, last] = at(word.index + word[0].length - 1);
        range.setEnd(node, last + 1);
        const said = text.trim().replace(/\s+/g, ' ').slice(0, 60);
        if (cell && range.getBoundingClientRect().right > cell.getBoundingClientRect().right + 1)
          out.push(`"${said}" runs into the next column`);
        if (!number && !heading && word[0].length > 13) continue;
        const lines = [...range.getClientRects()].filter((r) => r.width > 0).map((r) => Math.round(r.bottom / 4));
        if (new Set(lines).size > 1) out.push(`"${said}" breaks inside "${word[0]}"`);
      }
    }
    for (const cell of document.querySelectorAll('#view :is(th, td)')) {
      if (!cell.checkVisibility() || cell.getBoundingClientRect().width <= 1) continue;
      // A column with nothing in it (its buttons left out) takes room the others need.
      if (cell.matches('th') && !cell.innerText.trim()) out.push('an empty column is printed');
    }
    // A table of blocks has every column, each value under its name.
    for (const table of document.querySelectorAll('#view .many')) {
      const room = table.parentElement.clientWidth - 2;
      for (const row of table.querySelectorAll('tbody tr:not(.spacer), td[colspan]'))
        if (row.checkVisibility() && row.offsetWidth < room)
          out.push(`a block takes ${row.offsetWidth} px of the ${room} it has`);
      const names = [...table.querySelectorAll('th:not(.select-col, :has(> .sr-only))')].map((th) =>
        th.textContent.trim(),
      );
      for (const tr of table.querySelectorAll('tbody tr:not(.spacer, :has(> [colspan]))')) {
        const shown = [...tr.querySelectorAll('td > .on-paper')]
          .filter((b) => b.checkVisibility())
          .map((b) => b.textContent);
        if (shown.join() !== names.join()) out.push(`a row prints ${shown.length} of its ${names.length} columns`);
      }
    }
    return out;
  });
}

// Where the sheets split a page: its content laid out in columns the size of the paper, which
// Chromium breaks by the same rules (`break-inside`, `break-after`), started a line lower each time,
// so that a break falls at every line of the page.
async function splits(page, format) {
  const height = Math.floor(({ A4: 297, Letter: 279 }[format] - 28) * (96 / 25.4));
  return page.evaluate((height) => {
    const view = document.querySelector('#view');
    const width = view.clientWidth;
    const style = document.createElement('style');
    style.textContent = `#view { display: block; width: ${width}px; height: ${height}px; columns: ${width}px auto; column-gap: 100px; column-fill: auto; }`;
    document.head.append(style);
    const above = document.createElement('div');
    above.className = 'page-head'; // which prints above a record too
    view.prepend(above);
    const out = new Set();
    const WHOLE =
      'tbody tr:not(.spacer), li, p, a, .comment, .change, .chart-box, [data-evidence-series], .place-card, .floor-tile, .card:not(:has(table), .split-record *, .page-head + * > :first-child, .home-card)';
    const start = (px) => {
      above.style.cssText = `height: ${px}px; padding: 0; margin: 0; transition: none !important`;
    };
    const rects = (el) => [...el.getClientRects()].filter((r) => r.width > 1 && r.height > 1);
    const sheet = (r) => Math.floor((r.left - view.getBoundingClientRect().left + 50) / (width + 100));
    // The sheet an element's first box is on (or its last, -1). Where a sheet ends just above a card,
    // Chromium can give its heading a box with no height, though it prints whole: it is there too.
    const on = (el, i = 0) => sheet((rects(el).length ? rects(el) : [...el.getClientRects()]).at(i));
    const tall = (el) => rects(el).reduce((sum, r) => sum + r.height, 0) > height * 0.9;
    const name = (el) => `${el.tagName.toLowerCase()} "${el.textContent.trim().replace(/\s+/g, ' ').slice(0, 40)}"`;
    const all = [...view.querySelectorAll('*')].filter(
      (el) => el !== above && el.checkVisibility() && rects(el).length,
    );
    // What a reader sees first of an element: its first words, picture or field.
    const says = (el) =>
      el.matches('svg, img, input, select, textarea') ||
      [...el.childNodes].some((n) => n.nodeType === 3 && n.data.trim());
    const said = all.filter((el) => says(el) && !el.closest('svg svg, svg *'));
    const whole = all.filter((el) => el.matches(WHOLE) && !el.parentElement.closest('tbody tr') && !tall(el));
    // A heading or a term stands on the sheet of what follows it, and so does the line that leads a
    // table or a list, with its first row (a row of filter buttons isn't a line).
    const pairs = new Map();
    for (const h of all.filter((el) => el.matches('h1, h2, h3, dt'))) {
      const head = h.closest('.card-head') ?? h;
      const next = said.find((el) => head.compareDocumentPosition(el) & 4 && !head.contains(el));
      if (next) pairs.set(h, next.closest('tbody') ? next.closest('tr') : next);
    }
    for (const list of all.filter((el) => el.matches('table, ul, ol') && !el.closest('tr, li'))) {
      const first = all.find((el) => list.contains(el) && el.matches('tbody tr:not(.spacer), li'));
      const lead = said.findLast((el) => el.compareDocumentPosition(list) & 4 && !el.contains(list));
      const thead = said.find((el) => list.contains(el) && el.closest('thead'));
      // (Charts above a table don't lead it: a sheet they fill ends between the two.)
      if (
        first &&
        lead &&
        !lead.closest('tr, li, button, [data-fit]') &&
        lead.closest('.card') === list.closest('.card')
      )
        pairs.set(lead, first);
      if (first && thead) pairs.set(thead, first);
    }
    // And so does the line that leads a chart, also one in a place of its own.
    for (const chart of all.filter((el) => el.matches('p + :is(svg.chart, .chart-box, [data-fit])')))
      pairs.set(chart.previousElementSibling, chart);
    // The title, and what comes first under it, are always at the top of a sheet: nothing prints above.
    const opening = said.find((el) => !el.closest('.page-head'))?.parentElement;
    for (const head of pairs.keys())
      if (view.querySelector('.page-head h1') && (head.closest('.page-head') || opening.contains(head)))
        pairs.delete(head);
    // A page starts under its title, not on the next sheet.
    start(0);
    const top = all.find((el) => !el.closest('.page-head') && view.querySelector('.page-head h1'));
    if (top && on(top) > 0) out.add('the title has a sheet to itself');
    let last = 0;
    for (let px = 0; px < height; px += 14) {
      start(px);
      last = Math.max(last, on(all.at(-1), -1));
      for (const el of whole)
        if (new Set(rects(el).map(sheet)).size > 1) out.add(`${name(el)} is split between two sheets`);
      for (const [head, next] of pairs)
        if (on(next) !== on(head))
          out.add(`${name(head)} is left at the foot of a sheet, without ${name(next)} @${px}`);
    }
    above.remove();
    style.remove();
    return { out: [...out], sheets: last + 1 };
  }, height);
}

// And what a record prints that it shouldn't: the menu, the controls, the list beside it.
async function problems(page) {
  const controls = await page.evaluate(() =>
    ['.sidebar', '.topbar', '#view .btn', '#view textarea', '.split-list', '.chart-actions', '.table-columns'].filter(
      (sel) => [...document.querySelectorAll(sel)].some((el) => el.checkVisibility()),
    ),
  );
  return [...(await cuts(page)), ...controls.map((sel) => `${sel} is printed`)];
}

// Every page (a machine's sheet, a line and each kind of record too), with the demo's data and the API's.
const PAGES = [
  '', // with every card someone can add
  'home', // as an admin first has it
  'chat',
  'shopfloor',
  'plant',
  'plant/line-hpdc',
  'plant/cell-dc01',
  'ontology',
  'reviews',
  'reviews/1',
  'warnings',
  'performance',
  'work-orders',
  'maintenance',
  'quality',
  'physics',
  'design',
  'signals',
  'explorer',
  'correlate',
  'correlate?dataset=33333333-3333-3333-3333-333333333333', // 24 columns, more than the paper has room for
  'insights',
  'insights/1',
  'apps',
  'apps/new',
  'apps/1',
  'documents',
  'documents/1',
  'import',
  'onboarding',
  'settings',
  'preferences',
  'styleguide',
  'help',
  'help/warnings',
  'glossary',
];

test('every page is printed (U6.05)', () => {
  const views = join(import.meta.dirname, '../js/views');
  const ids = readdirSync(views)
    .flatMap((f) => [...readFileSync(join(views, f), 'utf8').matchAll(/^ {2}id: '([\w-]+)',$/gm)].map((m) => m[1]))
    .map((id) => (id === 'home' ? '' : id));
  assert.ok(ids.length > 20, `${ids.length} pages found`);
  assert.deepEqual(
    ids.filter((id) => !PAGES.includes(id)),
    [],
  );
});

// No page count here: a page too wide is shrunk by Chromium to fit more on each sheet, so Warning
// performance printed fewer pages cut off (10) than whole (14). What made it long, columns squeezed
// to a few letters a line, is checked itself.
for (const [lang, font] of [
  ['en', FONT],
  ['de', FONT],
  ['en', null], // the machine's own
  ['de', null],
])
  test(`every page prints within A4 and Letter, nothing cut (${lang}, ${font ?? 'own font'}, U6.05)`, async (t) => {
    const plant = createFakeApi({ roles: { 'demo@example.com': 'admin' } });
    const apiUrl = await plant.listen();
    t.after(() => plant.close());
    const seeded = seedPlant(plant);
    await seedRecords(apiUrl, seeded);
    const found = [];
    const print = async (route, local) => {
      const page = await tab({ reducedMotion: 'reduce', viewport: { width: 1280, height: 900 } }, font);
      const label = `${route === 'home' ? 'home, the role’s cards' : route || 'home'}${local ? ' (this browser)' : ''}`;
      // Columns someone dragged wider than any paper (Signals' widths are kept), in one of the fonts.
      if (route === 'signals' && font)
        await page.addInitScript(
          (key) => localStorage.setItem(key, JSON.stringify({ widths: { tag: 800, description: 800 } })),
          'tiles:table:signals',
        );
      if (route === 'home')
        await page.route('**/me/home', (r) => r.fulfill({ json: { cards: null, updated_at: null } }));
      await page.goto(`${httpBase}?lang=${lang}${local ? '' : `&api=${encodeURIComponent(apiUrl)}`}#/${route}`);
      await page.waitForSelector('#view:not(:has([data-page-loading])) h1');
      await page.waitForLoadState('networkidle');
      // The style guide shows skeletons as examples: they never finish.
      if (route !== 'styleguide')
        await page.waitForFunction(() => !document.querySelector('#view [aria-busy="true"]'), null, {
          timeout: 15_000,
        });
      if (route === 'performance' && !local) {
        assert.equal(await page.locator('[data-detector-row]').count(), 16);
        await page.click('#roi-form button[type="submit"]');
        await page.waitForSelector('[data-roi-machines]');
      }
      if (route === 'signals' && !local) {
        await page.waitForSelector(font ? 'table.sized' : 'table:not(.sized) [data-quality]');
        // A signal's quality report, under its row.
        await page.locator('[data-quality]').first().dispatchEvent('click');
        await page.waitForSelector('.quality-row');
        // And one being edited: its rate is read rounded, and edited and exported as it is.
        const row = page.locator('tr[data-row]', { hasText: /\s5\smin/ }).first();
        assert.match(await row.innerText(), lang === 'de' ? /alle\s5\smin/ : /every\s5\smin/);
        const whole = lang === 'de' ? '11.025 Hz' : '11,025 Hz';
        assert.ok((await page.locator('[data-table]').first().innerText()).includes(whole));
        const id = await row.getAttribute('data-row');
        await page.locator(`[data-edit="${id}"]`).dispatchEvent('click');
        assert.equal(await page.inputValue('#signal-form [name="rate"]'), String(1 / 300));
        const [file] = await Promise.all([page.waitForEvent('download'), page.click('[data-table-csv]')]);
        assert.ok(readFileSync(await file.path(), 'utf8').includes(String(1 / 300)));
      }
      if (route.startsWith('correlate?') && !local)
        assert.equal(await page.locator('#view details th').count(), seeded.names.length);
      // Files on their way in, a few long column names and many.
      const files = route === 'import' && !local ? [seeded.names.slice(0, 7), seeded.names, 'jobs'] : [null];
      // A conversation longer than the screen.
      if (route === 'chat')
        for (let i = 1; i <= 6; i++) {
          await page.locator('[data-tour="chat-examples"] button').first().click();
          await page.waitForFunction((n) => document.querySelectorAll('.msg.user').length === n, i);
        }
      for (const names of files) {
        if (names === 'jobs') {
          // A maintenance system's export, its first rows and the columns to check (T13.06).
          const export_ = readFileSync(
            join(import.meta.dirname, '../data/sample-plants/die-casting/cmms/work-orders.csv'),
          );
          await page.setInputFiles('[data-import-file]', {
            name: 'work-orders.csv',
            mimeType: 'text/csv',
            buffer: export_,
          });
          await page.waitForSelector('#import-mapping [name="work_order"]');
        } else if (names) {
          const row = `2026-10-01T08:00:00Z,${names.map((_, i) => 140.25 + i).join(',')}`;
          const buffer = Buffer.from(`time,${names.join(',')}\n${row}\n`);
          await page.setInputFiles('[data-import-file]', { name: 'mes.csv', mimeType: 'text/csv', buffer });
          await page.waitForFunction(
            (n) => document.querySelectorAll('#import-mapping [name^="tag-"]').length >= n,
            names.length,
          );
        }
        await page.emulateMedia({ media: 'screen' });
        // What is only for paper isn't on the screen.
        assert.equal(await page.locator('#view .on-paper:visible').count(), 0, `${label} shows what is only for paper`);
        await printMedia(page);
        // Printed with its details as they are, folded, and opened by the reader.
        for (const opened of [false, true]) {
          if (opened && !(await page.locator('#view details:not([open])').count())) continue;
          if (opened)
            await page.evaluate(() => document.querySelectorAll('#view details').forEach((d) => (d.open = true)));
          for (const format of ['A4', 'Letter']) {
            const where = `${label}${opened ? ', details open,' : ''} on ${format}`;
            await page.setViewportSize({ width: printable(format), height: 1000 });
            for (const p of await cuts(page)) found.push(`${where}: ${p}`);
            const split = await splits(page, format);
            for (const p of split.out) found.push(`${where}: ${p}`);
            if (route === 'performance' && !local) {
              assert.ok(split.sheets > 3, `${split.sheets} sheets`);
              // A detector's asset is a field on screen, and words on paper.
              const assets = await page.locator('[data-detector-row] .on-paper').allInnerTexts();
              assert.equal(assets.filter((a) => /^(–|DC-0\d|TRIM-PRESS-07)$/.test(a)).length, 16);
            }
          }
        }
      }
      await page.close();
    };
    const todo = PAGES.flatMap((route) => [[route, false], ...(lang === 'en' ? [[route, true]] : [])]);
    await Promise.all(
      [0, 1, 2].map(async () => {
        for (let next = todo.shift(); next; next = todo.shift()) await print(...next);
      }),
    );
    assert.deepEqual(found.sort(), []);
  });

// Few columns stay side by side, more print as blocks: neither may be pushed off the paper by the
// names, which are a historian's full tags, or one long word.
test('a file whose columns are full tags prints within the paper, few or many (U6.05)', async (t) => {
  const plant = createFakeApi({ roles: { 'demo@example.com': 'admin' } });
  const apiUrl = await plant.listen();
  t.after(() => plant.close());
  const tags = [
    'accumulator.precharge_pressure',
    'accumulator.intensification_pressure',
    'plunger.friction_force_residual',
    'hydraulics.oil_temperature',
    'die.cooling_flow_moving_half',
    'furnace.metal_bath_temperature',
  ].map((tag) => `kesselbach.hall2.dc01.${tag}`);
  const files = [
    ...[2, 6, 7].map((n) => ['timestamp', ...tags].slice(0, n)),
    ['timestamp', ...Array.from({ length: 5 }, (_, i) => `AccumulatorPrechargePressureBeforeIntensification${i}`)],
    ['timestamp', ...['Accumulator', 'Hydraulics', 'Furnace', 'Plunger', 'Die'].map((s) => s.padEnd(24, 'pressure'))],
  ];
  const found = [];
  const check = async (page, label) => {
    await printMedia(page);
    for (const format of ['A4', 'Letter']) {
      await page.setViewportSize({ width: printable(format), height: 1000 });
      for (const p of await cuts(page)) found.push(`${label} on ${format}: ${p}`);
    }
    await page.close();
  };
  for (const font of [FONT, null])
    for (const [k, names] of files.entries()) {
      const label = `${names.length} columns (${k}, ${font ?? 'own font'})`;
      const row = Object.fromEntries(names.map((name, i) => [name, i ? 140.25 + i : '2026-10-01T08:00:00Z']));
      const id = `44444444-4444-4444-4444-44444444444${k}`;
      if (font)
        plant.datasets.push({
          id,
          name: 'Historian export',
          description: '',
          columns: names.map((name, i) => ({ name, kind: i ? 'number' : 'text' })),
          rows: Array.from({ length: 5 }, () => row),
          created_by: 'ana',
          created_at: '2026-10-01T08:00:00Z',
        });
      const correlate = await tab({ reducedMotion: 'reduce' }, font);
      await correlate.goto(`${httpBase}?api=${encodeURIComponent(apiUrl)}#/correlate?dataset=${id}`);
      await correlate.waitForSelector('#view details th', { state: 'attached' });
      await check(correlate, `the correlation finder, ${label}`);
      const load = await tab({ reducedMotion: 'reduce' }, font);
      await load.goto(`${httpBase}?api=${encodeURIComponent(apiUrl)}#/import`);
      await load.waitForSelector('[data-import-file]:not([disabled])');
      const buffer = Buffer.from(`${names.join(',')}\n${Object.values(row).join(',')}\n`);
      await load.setInputFiles('[data-import-file]', { name: 'historian.csv', mimeType: 'text/csv', buffer });
      await load.waitForSelector('#import-card .file');
      // A signal renamed prints as it is typed, before its field is left, and so does its unit, whole.
      for (const [field, typed] of [
        ['tag-1', 'dc01.renamed'],
        ['unit-1', 'bar, absolute, at the accumulator'],
      ]) {
        await load.fill(`[name="${field}"]`, typed);
        assert.equal(await load.locator(`[name="${field}"] + .on-paper`).textContent(), typed);
      }
      await check(load, `the import, ${label}`);
    }
  assert.deepEqual(found.sort(), []);
});

test('a list prints its links without their addresses, which would fill its columns (U6.05)', async (t) => {
  const plant = createFakeApi();
  const apiUrl = await plant.listen();
  t.after(() => plant.close());
  seedPlant(plant);
  const page = await tab({ reducedMotion: 'reduce' });
  await page.goto(`${httpBase}?api=${encodeURIComponent(apiUrl)}#/signals`);
  await page.waitForSelector('.table-frame td a[href^="#"]');
  await printMedia(page);
  const after = await page.evaluate(() => [
    ...new Set(
      [...document.querySelectorAll('.table-frame td a[href]')].map((a) => getComputedStyle(a, '::after').content),
    ),
  ]);
  assert.deepEqual(after, ['none']);
  await page.close();
});

for (const format of ['A4', 'Letter'])
  test(`each record prints on ${format} without cut content, menu or controls (U6.05)`, async () => {
    const page = await tab({ reducedMotion: 'reduce', viewport: { width: 1280, height: 900 } });
    const found = [];
    for (const [label, url, ready] of RECORDS) {
      await open(page, url(), ready);
      await page.evaluate(() => window.dispatchEvent(new Event('beforeprint')));
      await page.setViewportSize({ width: printable(format), height: 1000 });
      await printMedia(page);
      for (const p of [...(await problems(page)), ...(await splits(page, format)).out]) found.push(`${label}: ${p}`);
      // And it prints: Chromium's own layout of the paper.
      const pdf = await page.pdf({ format, printBackground: true });
      assert.ok((pdf.toString('latin1').match(/\/Type\s*\/Page\b/g) ?? []).length >= 1, `${label} printed no page`);
      await page.evaluate(() => window.dispatchEvent(new Event('afterprint')));
      await page.setViewportSize({ width: 1280, height: 900 });
    }
    await page.close();
    assert.deepEqual(found, []);
  });

test('a printed warning: its chart in black and white with patterns, its payload open, light from the dark theme (U6.05)', async () => {
  const page = await tab({ reducedMotion: 'reduce', colorScheme: 'dark' });
  await open(page, `${apiBase}#/warnings?show=all&warning=${warningId}`, '[data-warning-detail] .chart');
  const payload = page.locator('[data-warning-detail] details');
  const unfolded = () => payload.evaluate((d) => d.querySelector(':scope > :not(summary)').checkVisibility());
  assert.equal(await unfolded(), false);
  await page.evaluate(() => window.dispatchEvent(new Event('beforeprint')));
  await printMedia(page, { colorScheme: 'dark' });
  const look = await page.evaluate(() => {
    const ink = getComputedStyle(document.body).color;
    const chart = document.querySelector('[data-warning-detail] .chart');
    const line = chart.querySelector('path[data-part="line"]');
    const span = chart.querySelector('.span');
    const level = chart.querySelector('.level');
    return {
      ink,
      background: getComputedStyle(document.body).backgroundColor,
      line: getComputedStyle(line).stroke,
      span: getComputedStyle(span).fill,
      level: [getComputedStyle(level).stroke, getComputedStyle(level).strokeDasharray],
    };
  });
  const light = (rgb) =>
    rgb
      .match(/\d+/g)
      .slice(0, 3)
      .every((v) => Number(v) > 200);
  assert.ok(light(look.background), `printed on ${look.background}`);
  assert.equal(look.line, look.ink);
  assert.match(look.span, /url\("?#print-hatch"?\)/);
  assert.equal(look.level[0], look.ink);
  assert.notEqual(look.level[1], 'none');
  // Its payload is printed open, and folded again after.
  assert.equal(await unfolded(), true);
  await page.evaluate(() => window.dispatchEvent(new Event('afterprint')));
  await page.emulateMedia({ media: 'screen' });
  assert.equal(await unfolded(), false);
  await page.close();
});

test('a sample plant’s pages say on paper that they are sample data: the warnings, one open, the signals, a machine, the shopfloor, the past jobs (#654)', async () => {
  const page = await tab({ reducedMotion: 'reduce' });
  await open(page, `${httpBase}#/warnings`, '[data-warning-list] [data-warning]');
  const printed = async (what) => {
    await page.setViewportSize({ width: printable('A4'), height: 1000 });
    await printMedia(page);
    assert.equal(await page.locator('[data-sample]').isVisible(), true, what);
    // The words alone: the way to connect a site is for the screen.
    assert.match(
      await page.locator('[data-sample]').innerText(),
      /^Sample data\s+A made-up .* (browser|own file)\.$/,
      what,
    );
    assert.deepEqual(await cuts(page), [], what);
    await page.emulateMedia({ media: 'screen' });
    await page.setViewportSize({ width: 1280, height: 900 });
  };
  await printed('the list');
  await page.click('[data-warning-list] .row-open');
  await page.waitForSelector('[data-warning-detail] svg[data-chart]');
  await printed('a warning open');
  await open(page, `${httpBase}#/signals`, '[data-signal-results] [data-row]');
  await printed('the signals');
  await open(page, `${httpBase}#/plant/dc-03`, '[data-timeline] svg.chart');
  await printed('a machine');
  await open(page, `${httpBase}#/shopfloor`, '.floor-card');
  await printed('the shopfloor');
  await open(page, `${httpBase}#/maintenance`, '#view tbody tr b.mono');
  await printed('the past jobs');
  await page.close();
});

test('a card with one row is kept whole on paper, but not one with charts or a longer table beside it (#654)', async () => {
  const page = await tab({ reducedMotion: 'reduce' });
  await open(page, `${httpBase}#/plant/dc-03`, '[data-timeline] svg.chart');
  await printMedia(page);
  const whole = (html) =>
    page.evaluate((inner) => {
      const card = Object.assign(document.createElement('div'), { className: 'card', innerHTML: inner });
      document.querySelector('#view').append(card);
      return getComputedStyle(card).breakInside;
    }, html);
  const table = (rows) =>
    `<div class="table-wrap"><table><tbody>${'<tr><td>a</td></tr>'.repeat(rows)}</tbody></table></div>`;
  assert.equal(await whole(table(1)), 'avoid');
  assert.equal(await whole(table(3)), 'auto');
  // Taller than a sheet with its charts: kept whole, it would leave the sheet before it empty.
  assert.equal(await whole(`<svg class="chart"></svg><div class="chart-box"></div>${table(1)}`), 'auto');
  assert.equal(await whole(`${table(1)}${table(3)}`), 'auto');
  await page.close();
});

test('the line that leads a chart stays with it on paper, also one drawn to fit its card (#653)', async () => {
  const page = await tab({ reducedMotion: 'reduce' });
  await open(page, `${httpBase}#/plant/dc-03`, '[data-timeline] svg.chart');
  await printMedia(page);
  for (const chart of ['<svg class="chart"></svg>', '<div data-fit="x"><svg class="chart"></svg></div>'])
    assert.equal(
      await page.evaluate((html) => {
        const card = Object.assign(document.createElement('div'), { className: 'card', innerHTML: `<p>A</p>${html}` });
        document.querySelector('#view').append(card);
        return getComputedStyle(card.firstElementChild).breakAfter;
      }, chart),
      'avoid',
      chart,
    );
  // And charts may leave the table under them to the next sheet: held together, a full sheet would end
  // within the table's first row. What else leads a table stays with it.
  const before = (html) =>
    page.evaluate((html) => {
      const card = Object.assign(document.createElement('div'), {
        className: 'card',
        innerHTML: `${html}<div class="table-wrap"><table><tbody><tr><td>a</td></tr></tbody></table></div>`,
      });
      document.querySelector('#view').append(card);
      return getComputedStyle(card.firstElementChild).breakAfter;
    }, html);
  assert.equal(await before('<div data-fit="x"><svg class="chart"></svg></div>'), 'auto');
  assert.equal(await before('<p>A</p>'), 'avoid');
  await page.close();
});

test('a printed insight gives each link’s address after its text, once (U6.05)', async () => {
  const page = await tab({ reducedMotion: 'reduce' });
  await open(page, `${apiBase}#/insights/1`, '[data-insight-detail] [data-evidence-series]');
  await printMedia(page);
  // What the link reads as on paper: its text and what the stylesheet writes after it.
  const read = (sel) => page.locator(`[data-insight-detail] ${sel}`).first().ariaSnapshot();
  const explorer = await page.locator('[data-insight-detail] a[href*="#/explorer"]').first().getAttribute('href');
  assert.match(
    await read('a[href*="#/explorer"]'),
    new RegExp(`\\(${escape(httpBase)}\\?api=[^)]*${escape(explorer)}\\)`),
  );
  // The insight's own link reads as its address already.
  const self = await read('a[data-link]');
  assert.equal(self.match(/http:/g)?.length, 1, self);
  await page.close();
});

const escape = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

test('a chart with several lines prints each with its own dash, and its legend says which (U6.05)', async () => {
  const page = await tab({ reducedMotion: 'reduce' });
  // Printing from the start: Chromium 156 doesn't always restyle an SVG drawn on screen when the
  // media changes to print after it, though paper would get it fresh.
  await page.emulateMedia({ media: 'print' });
  await page.goto(`${httpBase}#/physics`);
  await page.waitForSelector('#view svg[data-chart] [data-part="s1"]');
  await printMedia(page);
  const dashes = await page.evaluate(() => {
    const chart = document.querySelector('#view svg[data-chart]:has([data-part="s1"])');
    const parts = [
      ...new Set([...chart.querySelectorAll('[data-part^="s"]:not([data-part="spans"])')].map((p) => p.dataset.part)),
    ];
    const box = chart.closest('.chart-box');
    return parts.map((part) => ({
      part,
      stroke: getComputedStyle(chart.querySelector(`[data-part="${part}"]`)).stroke,
      dash: getComputedStyle(chart.querySelector(`[data-part="${part}"]`)).strokeDasharray,
      key: getComputedStyle(box.querySelector(`[data-chart-toggle="${part}"] .chart-swatch`)).backgroundImage,
    }));
  });
  // The shaded windows hatched, the markers in ink.
  const marks = await page.evaluate(() => ({
    shade: [...document.querySelectorAll('#view .chart .shade')].map((r) => getComputedStyle(r).fill),
    marker: [...document.querySelectorAll('#view .chart line.marker')].map((l) => getComputedStyle(l).stroke),
  }));
  const ink = await page.evaluate(() => getComputedStyle(document.body).color);
  assert.ok(dashes.length >= 2, JSON.stringify(dashes));
  for (const d of dashes) assert.equal(d.stroke, ink, d.part);
  assert.equal(dashes[0].dash, 'none'); // the first line solid, whatever its dash on screen
  assert.equal(new Set(dashes.map((d) => d.dash)).size, dashes.length, JSON.stringify(dashes));
  assert.equal(new Set(dashes.map((d) => d.key)).size, dashes.length, JSON.stringify(dashes));
  assert.ok(marks.shade.length && marks.marker.length, JSON.stringify(marks));
  for (const f of marks.shade) assert.match(f, /url\("?#print-hatch"?\)/);
  for (const c of marks.marker) assert.equal(c, ink);
  await page.close();
});
