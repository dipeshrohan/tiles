// A chart's row labels stay in the chart (#607), also in a wider font than Inter, which the app asks
// for but doesn't ship: DejaVu Sans, Ubuntu's default. Whole, whatever the language, and whatever a
// batch table's columns are called. Run with `npm run test:e2e`.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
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

// The stylesheet with its font changed, there from the first drawing (as a computer without Inter).
const css = readFileSync(new URL('../css/styles.css', import.meta.url), 'utf8');
async function open(width, font, query, hash) {
  const page = await browser.newPage({ reducedMotion: 'reduce', viewport: { width, height: 900 } });
  const body = css.replace(/--font: [^;]+;/, `--font: '${font}', sans-serif;`);
  assert.notEqual(body, css);
  await page.route('**/css/styles.css*', (r) => r.fulfill({ contentType: 'text/css', body }));
  await page.goto(`${httpBase}${query}#/${hash}`);
  return page;
}

// Texts out of their chart or over each other, and every row's label as it reads.
const read = (page) =>
  page.evaluate(() => {
    const wrong = [];
    const labels = [];
    for (const svg of document.querySelectorAll('#view svg.chart')) {
      const chart = svg.getBoundingClientRect();
      const texts = [...svg.querySelectorAll('text')].map((el) => ({ el, box: el.getBoundingClientRect() }));
      for (const { el, box } of texts) {
        const out = Math.max(chart.left - box.left, box.right - chart.right, chart.top - box.top);
        if (out > 1) wrong.push(`${el.textContent}: ${Math.round(out)} px out of its chart`);
        if (el.getAttribute('text-anchor') === 'end') {
          const lines = [...el.querySelectorAll('tspan')].map((l) => l.textContent);
          labels.push({ lines: lines.length || 1, text: lines.join('') || el.textContent });
        }
      }
      texts.forEach((a, i) => {
        for (const b of texts.slice(i + 1)) {
          const w = Math.min(a.box.right, b.box.right) - Math.max(a.box.left, b.box.left);
          const h = Math.min(a.box.bottom, b.box.bottom) - Math.max(a.box.top, b.box.top);
          if (w > 2 && h > 4) wrong.push(`${a.el.textContent} over ${b.el.textContent}`);
        }
      });
    }
    return { wrong, labels };
  });

for (const font of ['DejaVu Sans', 'Inter'])
  test(`chart labels stay in their charts in ${font}, in English and German (#607)`, async () => {
    const wrong = [];
    for (const lang of ['en', 'de', 'en-XA'])
      for (const width of [1280, 390])
        for (const route of ['quality', 'design', 'physics']) {
          const page = await open(width, font, `?lang=${lang}`, route);
          await page.waitForSelector('#view svg.chart');
          const found = await read(page);
          wrong.push(...found.wrong.map((w) => `${route} ${lang} at ${width} px: ${w}`));
          // The longest is all there, on two lines rather than cut.
          if (route === 'design' && lang === 'de')
            assert.ok(
              found.labels.some((l) => l.text.replace(/\s/g, '') === 'VorspannungdesStapels' && l.lines === 2),
              JSON.stringify(found.labels),
            );
          await page.close();
        }
    assert.deepEqual(wrong, []);
  });

test('a batch table’s long column names are whole beside the forest plot (#607)', async (t) => {
  const fake = createFakeApi({ roles: { 'demo@example.com': 'engineer' } });
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  const names = [
    'intermediate_dry_room_dew_point_at_the_notching_cutter_inlet_after_the_filter_change_c',
    'Front stock tension measured at the unwinder before the splice table, second shift only',
    'Bandzugspannungsmesswertaufzeichnungsgeraetekalibrierungsabweichungsprotokollnummernkreis',
    'speed',
  ];
  fake.datasets.push({
    id: '22222222-2222-2222-2222-222222222201',
    name: 'Long names',
    description: '',
    columns: [...names.map((name) => ({ name, kind: 'number' })), { name: 'ng', kind: 'bool' }],
    rows: Array.from({ length: 60 }, (_, i) => ({
      ...Object.fromEntries(names.map((name, k) => [name, 100 + ((i * (k + 3)) % 11) + (i % 3 ? 0 : 5)])),
      ng: i % 3 === 0,
    })),
    created_by: 'ana',
    created_at: new Date().toISOString(),
  });
  for (const font of ['DejaVu Sans', 'Inter']) {
    const page = await open(
      1280,
      font,
      `?api=${encodeURIComponent(apiUrl)}`,
      `correlate?dataset=${fake.datasets[0].id}`,
    );
    await page.click('#correlate-form button[type=submit]');
    await page.waitForSelector('#view svg.forest');
    const { wrong, labels } = await read(page);
    assert.deepEqual(wrong, [], font);
    const said = labels.map((l) => l.text.replace(/\s/g, ''));
    for (const name of names) assert.ok(said.includes(name.replace(/\s/g, '')), `${name} in ${said.join(' | ')}`);
    await page.close();
  }
});
