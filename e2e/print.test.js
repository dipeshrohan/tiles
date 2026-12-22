// Print (U6.05): the records people print (a warning with its chart and activity, an insight with
// its evidence, a change review's diff, the Design Studio's run history and a machine's sheet) on
// A4 and Letter: no menu or controls, nothing cut at the page's edge, the record alone, links with
// their address, charts in black and white with patterns, light even from the dark theme.
// Run with `npm run test:e2e`.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { createTilesServer } from '../server.js';
import { createFakeApi } from './fake-api.js';

let server;
let httpBase;
let browser;
let fake;
let apiBase;
let warningId;

// The width inside the page's margins (css/styles.css's @page: 12 mm each side), in CSS pixels.
const PAPER = { A4: 210, Letter: 215.9 };
const printable = (format) => Math.floor(((PAPER[format] - 24) * 96) / 25.4);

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
      source: { kind: 'signals', signals: [found.signals[0].id], start: readings[0].at, end: readings[29].at },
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
  ['a machine sheet', () => `${httpBase}#/plant/m-dc02`, '.plant-sheet'],
];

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

// Shows the page as printed, and waits until it is drawn so.
async function printMedia(page, options = {}) {
  await page.emulateMedia({ media: 'print', ...options });
  await page.waitForFunction(() => matchMedia('print').matches);
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
}

// What printing the page now would cut or show that it shouldn't, at the printable width.
async function problems(page) {
  return page.evaluate(() => {
    const out = [];
    const shown = (el) => el.checkVisibility();
    const name = (el) =>
      `${el.tagName.toLowerCase()}${el.id ? `#${el.id}` : ''}${el.classList.length ? `.${[...el.classList].join('.')}` : ''}`;
    const width = document.documentElement.clientWidth;
    if (document.documentElement.scrollWidth > width)
      out.push(`the page is ${document.documentElement.scrollWidth - width} px wider than the paper`);
    for (const sel of [
      '.sidebar',
      '.topbar',
      '#view .btn',
      '#view textarea',
      '.split-list',
      '.chart-actions',
      '.table-columns',
    ])
      for (const el of document.querySelectorAll(sel)) if (shown(el)) out.push(`${name(el)} is printed`);
    for (const el of document.querySelectorAll('#view *')) {
      if (!shown(el)) continue;
      const r = el.getBoundingClientRect();
      if (r.width <= 1 || r.height <= 1) continue; // read by screen readers only
      if (r.right > width + 1 || r.left < -1) out.push(`${name(el)} runs off the paper (${r.left}–${r.right})`);
      const css = getComputedStyle(el);
      if (css.overflowX !== 'visible' && el.scrollWidth > el.clientWidth + 1)
        out.push(`${name(el)} cuts ${el.scrollWidth - el.clientWidth} px of its content`);
    }
    return out;
  });
}

for (const format of ['A4', 'Letter'])
  test(`each record prints on ${format} without cut content, menu or controls (U6.05)`, async () => {
    const page = await browser.newPage({ reducedMotion: 'reduce', viewport: { width: 1280, height: 900 } });
    const found = [];
    for (const [label, url, ready] of RECORDS) {
      await open(page, url(), ready);
      await page.evaluate(() => window.dispatchEvent(new Event('beforeprint')));
      await page.setViewportSize({ width: printable(format), height: 1000 });
      await printMedia(page);
      for (const p of await problems(page)) found.push(`${label}: ${p}`);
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
  const page = await browser.newPage({ reducedMotion: 'reduce', colorScheme: 'dark' });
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

test('a printed insight gives each link’s address after its text, once (U6.05)', async () => {
  const page = await browser.newPage({ reducedMotion: 'reduce' });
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
  const page = await browser.newPage({ reducedMotion: 'reduce' });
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
