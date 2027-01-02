// Display faults of #653: the record lists' room, what a phone cuts off, words that stay in another
// language. Each is tried with a plant's data on the page. Run with `npm run test:e2e`.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { readdirSync, readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { isDeepStrictEqual } from 'node:util';
import { chromium } from 'playwright';
import { createTilesServer } from '../server.js';
import { createFakeApi } from './fake-api.js';
import { holdAnswer, settled } from './held.js';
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

async function open(t, hash, { url = api, lang = '', init, ...options } = {}) {
  const context = await browser.newContext({ reducedMotion: 'reduce', ...options });
  if (init) await context.addInitScript(init);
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
            compact: split.querySelectorAll('.split-list thead th').length === 1,
          };
        }, rows);
      const settles = async (key, focus = key) => {
        const all = { open: key, focus, whole: key === null, record: key !== null, compact: key !== null };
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
      // The breadcrumbs' names above give way to a long title (Documents) or a narrow bar: the menu's
      // link is the list too.
      await page.click(width < 1280 || id === 'documents' ? `#nav a[href="#/${id}"]` : `#crumbs a:has-text("${name}")`);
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
  assert.match(
    await page.locator('[data-warning-detail]').innerText(),
    /DC-0\d die-casting machine[\s\S]*Die casting › Die-casting line \d › Cell DC-0\d · Started .*\s+dc0\d[-.\w]+ · Detector dc0\d-/,
  );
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
    await page.waitForSelector('#view .term', { state: 'attached' }); // some behind About this page
    shown.push(...(await terms(page)));
  }
  const english =
    /^(baseline|detectors?|events?|median|outcome|persistence|precision|recall|residual|robust σ|threshold|virtual sensor|warning time|warnings?|wear)$/;
  assert.deepEqual(
    shown.filter((w) => english.test(w) && w !== 'Median'),
    [],
  );
  for (const word of ['Trefferquote', 'Präzision', 'Vorwarnzeit', 'Detektor', 'Persistenz', 'Residuum'])
    assert.ok(shown.includes(word), `${word} in ${shown.join(', ')}`);
});

test('Home names whose cards they are in German, by the role', async (t) => {
  const own = createFakeApi({ roles: { 'demo@example.com': 'engineer' } });
  const url = await own.listen();
  t.after(() => own.close());
  const { page } = await open(t, '', { url, lang: 'de' });
  await page.waitForSelector('#view [data-card]');
  await page.click('.head-about summary');
  assert.match(await page.locator('#view').innerText(), /Karten für die Rolle Engineer; „Anpassen“ ändert sie\./);
});

const SITE = '11111111-1111-1111-1111-111111111111';
const AS = { 'x-tiles-user': 'demo@example.com', 'content-type': 'application/json' };

async function sendFeedback(url, messages) {
  for (const message of messages) {
    const sent = await fetch(`${url}/sites/${SITE}/feedback`, {
      method: 'POST',
      headers: AS,
      body: JSON.stringify({
        mood: 'happy',
        text: message,
        page: 'warnings',
        version: '1.1.0',
        browser: 'a test',
        named: false,
        screenshot: null,
      }),
    });
    assert.ok(sent.ok, await sent.text());
  }
}

// Settings in English, whose account's language (German) comes when `toGerman` is called.
async function settingsInEnglish(t, seed = async () => {}) {
  const own = createFakeApi({ roles: { 'demo@example.com': 'admin' } });
  const url = await own.listen();
  t.after(() => own.close());
  const kept = {
    theme: 'system',
    density: 'comfortable',
    motion: 'system',
    language: 'de',
    numbers: 'auto',
    time_zone: 'site',
    shortcuts: true,
  };
  const put = await fetch(`${url}/sites/${SITE}/me/preferences`, {
    method: 'PUT',
    headers: AS,
    body: JSON.stringify(kept),
  });
  assert.equal(put.status, 200);
  await seed(url, own);
  const context = await browser.newContext({ locale: 'en-GB', reducedMotion: 'reduce' });
  t.after(() => context.close());
  const page = await context.newPage();
  let answer;
  const filled = new Promise((resolve) => (answer = resolve));
  t.after(() => answer());
  await page.route('**/me/preferences', async (r) => {
    await filled;
    await r.continue().catch(() => undefined); // the page may be closed by now
  });
  await page.goto(`${httpBase}?api=${encodeURIComponent(url)}#/settings`);
  await page.waitForSelector('[data-ux-setting]:has-text("Record UX analytics")');
  const toGerman = async () => {
    answer();
    await page.waitForSelector('html[lang=de]');
  };
  return { page, own, toGerman };
}

test('an account in another language than the browser: Settings’ parts filled before it was known are in it too', async (t) => {
  const { page, toGerman } = await settingsInEnglish(t);
  await page.waitForSelector('#feedback:has-text("No feedback yet")');
  await toGerman();
  await page.waitForSelector('#feedback:has-text("Noch kein Feedback")', { timeout: 5000 });
  await page.waitForSelector('[data-ux-setting]:has-text("UX-Analyse an den Standorten")', { timeout: 5000 });
  assert.equal(await page.locator('#feedback:has-text("No feedback yet")').count(), 0);
});

test('a language that changes while Settings is used keeps what was typed, a new token, a change on its way and Undo', async (t) => {
  const { page, own, toGerman } = await settingsInEnglish(t, async (url) => {
    await sendFeedback(url, ['The first', 'The second']);
  });
  // A token shown once, then a name typed for another, and a provider half filled in.
  await page.fill('#scim-token-form [name=name]', 'Entra');
  await page.click('#scim-token-form button[type=submit]');
  const token = await page.locator('[data-scim-token] pre').innerText();
  await page.fill('#scim-token-form [name=name]', 'Another');
  await page.fill('#org-provider-form [name=issuer]', 'https://id.example.com');
  // The switch is on its way, held at the API; one piece of feedback is deleted, its Undo open.
  const saving = own.holdNext('PUT', /ux-analytics/);
  await page.locator('[data-ux-enabled]').click();
  await saving.arrived;
  await page.waitForSelector('[data-feedback] >> nth=1');
  await page.locator('[data-feedback-delete]').first().click();
  await page.waitForFunction(() => document.querySelectorAll('[data-feedback]').length === 1);
  await page.locator('#org-provider-form [name=clientId]').focus();
  await page.keyboard.type('tiles-');
  await toGerman();
  await page.waitForSelector('#org-sign-in h2:has-text("Anmeldung der Organisation")');
  await page.waitForSelector('#org-provider-form:has-text("Speichern")');
  await page.keyboard.type('web'); // the focus and the caret are where they were
  const value = (name) => page.locator(name).inputValue();
  assert.equal(await value('#org-provider-form [name=clientId]'), 'tiles-web');
  assert.equal(await value('#org-provider-form [name=issuer]'), 'https://id.example.com');
  assert.equal(await value('#scim-token-form [name=name]'), 'Another');
  assert.equal(await page.locator('[data-scim-token] pre').innerText(), token);
  // The switch waits for its answer, then says it.
  assert.equal(await page.locator('[data-ux-enabled]').isDisabled(), true);
  saving.release();
  await page.waitForSelector('[data-ux-enabled]:not(:disabled)');
  assert.equal(await page.locator('[data-ux-enabled]').isChecked(), true);
  // The feedback deleted stays away, and comes back with Undo.
  assert.equal(await page.locator('[data-feedback]').count(), 1);
  await page.locator('#toast button:has-text("Undo"), #toast button:has-text("Rückgängig")').first().click();
  await page.waitForFunction(() => document.querySelectorAll('[data-feedback]').length === 2);
});

// Long lists: 45 records on each page, and 230 documents, of which only those in view are drawn.
for (const [id, count] of [...Object.keys(LISTS).map((k) => [k, 45]), ['documents', 230]])
  test(`a long list of ${count} ${id}: the row opened is seen in it, by a click, j and k or its address; its order stays`, async (t) => {
    const { rows } = LISTS[id];
    const virtual = count > 200;
    const own = createFakeApi({ roles: { 'demo@example.com': 'admin' } });
    const url = await own.listen();
    t.after(() => own.close());
    const post = async (path, body, type = 'application/json') => {
      const sent = await fetch(`${url}/sites/${SITE}${path}`, {
        method: 'POST',
        headers: { ...AS, 'content-type': type },
        body,
      });
      assert.ok(sent.ok, `${path}: ${sent.status}`);
    };
    if (id === 'insights') seedPlant(own, { detectors: 1, events: 1 });
    const { signals } = await (await fetch(`${url}/sites/${SITE}/signals`, { headers: AS })).json();
    const end = new Date().toISOString();
    const start = new Date(Date.now() - 3_600_000).toISOString();
    for (let n = 1; n <= count; n++) {
      const title = `Record ${String((n * 7) % count).padStart(3, '0')}`;
      if (id === 'reviews')
        own.requestReviewAs(
          'maria@example.com',
          [{ kind: 'addNode', node: { id: `line-${n}`, type: 'Line', label: `Line ${n}`, props: {} } }],
          title,
        );
      else if (id === 'insights')
        await post(
          '/insights',
          JSON.stringify({ title, source: { kind: 'series', signals: [signals[0].id], start, end } }),
        );
      else await post(`/documents?title=${encodeURIComponent(title)}&filename=a.txt`, title, 'text/plain');
    }
    const { page } = await open(t, id, { url, viewport: { width: 1280, height: 800 } });
    await page.waitForFunction((r) => document.querySelectorAll(r).length >= 30, rows);
    // Sorted the other way round than it comes: the list beside a record keeps that order.
    const sort = page.locator(`${rows.split(' ')[0]} thead button`).first();
    const order = () => page.locator(rows).evaluateAll((els) => els.map((e) => e.dataset.key));
    const before = await order();
    await sort.click();
    if (`${await order()}` === `${before}`) await sort.click();
    const sorted = await order();
    assert.notDeepEqual(sorted, before);
    const seen = (key) =>
      page.waitForFunction(
        ([r, k]) => {
          const row = document.querySelector(`${r.split(' ')[0]} .sel`);
          if (row?.dataset.key !== k) return false;
          const [b, f] = [row.getBoundingClientRect(), row.closest('.table-frame').getBoundingClientRect()];
          const head = row.closest('table').querySelector('th').getBoundingClientRect().bottom; // its cells stay in place
          return b.top >= head - 1 && b.bottom <= f.bottom + 1 && b.top < innerHeight && b.bottom > 0;
        },
        [rows, key],
        { timeout: 5000 },
      );
    if (virtual) {
      // Far down, where the list beside the record would draw none of it by itself.
      await page.locator('[data-doc-list] .table-frame').evaluate((el) => (el.scrollTop = el.scrollHeight * 0.7));
      await page.waitForFunction((k) => !document.querySelector(`[data-key="${k}"]`), sorted[0]);
    }
    const at = virtual ? 14 : 28;
    const near = virtual ? await order() : sorted;
    const focused = (key) =>
      page.waitForFunction(([r, k]) => document.activeElement.closest(r)?.dataset.key === k, [rows, key], {
        timeout: 5000,
      });
    await page.locator(`${rows} .row-open`).nth(at).click();
    await seen(near[at]);
    await focused(near[at]);
    if (!virtual) assert.deepEqual(await order(), sorted);
    await page.keyboard.press('j');
    await seen(near[at + 1]);
    await focused(near[at + 1]);
    await page.keyboard.press('k');
    await seen(near[at]);
    await focused(near[at]);
    // The row before it begins under the table's head: a click on the rest of it shows all of it.
    const rest = await page.locator(`${rows}.sel`).evaluate((row) => {
      const above = row.previousElementSibling;
      const head = row.closest('table').querySelector('th').getBoundingClientRect().bottom;
      const { top } = above.getBoundingClientRect();
      row.closest('.table-frame').scrollTop += top + 15 - head;
      const { right, bottom } = above.getBoundingClientRect();
      return { x: right - 12, y: bottom - 6 };
    });
    await settled(page);
    await page.mouse.click(rest.x, rest.y);
    await seen(near[at - 1]);
    await page.keyboard.press('j');
    await seen(near[at]);
    const address = await page.evaluate(() => location.hash);
    // Closed, the focus is on its row in the whole list.
    await page.click('.split-back');
    await page.waitForSelector('.split:not(.has-record)');
    await focused(near[at]);
    const other = await open(t, address.slice(2), { url, viewport: { width: 1280, height: 1000 } });
    await other.page.waitForSelector(`${rows}.sel`);
    await other.page.waitForFunction(
      (r) => {
        const row = document.querySelector(`${r.split(' ')[0]} .sel`);
        const [b, f] = [row.getBoundingClientRect(), row.closest('.table-frame').getBoundingClientRect()];
        return b.top >= f.top && b.bottom <= f.bottom + 1;
      },
      rows,
      { timeout: 5000 },
    );
  });

test('a record closed before its list has come: the focus stays with a reader who has moved on', async (t) => {
  const context = await browser.newContext({ reducedMotion: 'reduce', viewport: { width: 1280, height: 800 } });
  t.after(() => context.close());
  const page = await context.newPage();
  const list = await holdAnswer(t, page, '/reviews');
  await page.goto(`${httpBase}?api=${encodeURIComponent(api)}#/reviews/1`);
  await list.taken();
  await page.waitForSelector('[data-review-detail] .review-diff');
  await page.click('.split-back');
  await page.waitForFunction(() => location.hash === '#/reviews');
  await page.waitForSelector('.split:not(.has-record)');
  await page.focus('#nav a[href="#/insights"]');
  list.deliver();
  await page.waitForSelector(LISTS.reviews.rows);
  await settled(page);
  assert.equal(await page.evaluate(() => document.activeElement.getAttribute('href')), '#/insights');
});

test('a warning closed before its list has come: the focus goes to its row once it has', async (t) => {
  const context = await browser.newContext({ reducedMotion: 'reduce', viewport: { width: 1280, height: 800 } });
  t.after(() => context.close());
  const page = await context.newPage();
  const list = await holdAnswer(t, page, '/warnings');
  await page.goto(`${httpBase}?api=${encodeURIComponent(api)}#/warnings?show=all&warning=${warning}`);
  await list.taken();
  await page.waitForSelector('[data-warning-detail] .chart');
  await page.click('.split-back');
  await page.waitForSelector('.split:not(.has-record)');
  list.deliver();
  await page.waitForSelector('[data-warning-list] [data-warning]');
  await page.waitForFunction(
    (w) => document.activeElement.closest('[data-warning-list] [data-warning]')?.dataset.warning === String(w),
    warning,
    { timeout: 5000 },
  );
  // The list beside a warning is one column, as the other pages' are.
  await page.locator('[data-warning-list] .row-open').first().click();
  await page.waitForSelector('.split.has-record');
  assert.equal(await page.locator('[data-warning-list] thead th:not(.select-col)').count(), 1);
});

test('a node’s type is told from its name: in brackets in the Ontology, apart in Plant’s lists, no stray sign', async (t) => {
  for (const width of [1280, 390]) {
    const { page } = await open(t, 'ontology', { url: null, viewport: { width, height: 900 } });
    await page.waitForSelector('[data-canvas] [data-node]');
    await page.locator('[data-canvas] [data-node]').nth(0).click();
    await page
      .locator('[data-canvas] [data-node]')
      .nth(1)
      .click({ modifiers: ['Shift'] });
    await page.waitForSelector('.pick-list li >> nth=1');
    const types = await page.locator('.pick-list li[data-key] > a + span').allInnerTexts();
    assert.equal(types.length, 2);
    for (const type of types) assert.match(type, /^\([A-Z]\w+\)$/);
    const plant = (await open(t, 'plant', { url: null, viewport: { width, height: 900 } })).page;
    await plant.fill('#view input[type=search]', 'DC-0');
    const row = plant.locator('[data-plant-results] li').first();
    await row.waitFor();
    assert.match(await row.locator('span').innerText(), /^Machine · /);
    assert.match(await row.evaluate((li) => li.textContent), /\S Machine · /); // two words, read out or copied
    // Apart: at the row's other end, or on the next line.
    const gap = await row.evaluate((li) => {
      const [name, type] = [li.querySelector('a'), li.querySelector('span')].map((e) => e.getBoundingClientRect());
      return Math.max(type.left - name.right, type.top - name.bottom);
    });
    assert.ok(gap >= 4, `${gap} px between the name and the type`);
  }
});

test('a machine’s page: the type of what feeds it, what it feeds and its parts is a word of its own', async (t) => {
  const own = createFakeApi({ roles: { 'demo@example.com': 'admin' } });
  t.after(() => own.close());
  const node = (id, type) => ({ kind: 'addNode', node: { id, type, label: id, props: {} } });
  const edge = (from, rel, to) => ({ kind: 'addEdge', edge: { id: `${from}-${rel}-${to}`, from, rel, to } });
  own.commitAs(
    'demo@example.com',
    [
      node('Press 1', 'Machine'),
      node('Press 2', 'Machine'),
      node('Press 3', 'Machine'),
      node('Pump 1', 'Material'),
      edge('Press 1', 'feeds', 'Press 2'),
      edge('Press 2', 'feeds', 'Press 3'),
      edge('Press 2', 'contains', 'Pump 1'),
    ],
    'Three presses in a row',
  );
  const { page } = await open(t, `plant/${encodeURIComponent('Press 2')}`, { url: await own.listen() });
  await page.waitForSelector('.plant-list');
  const items = await page.locator('.plant-list li').evaluateAll((all) => all.map((li) => li.textContent));
  assert.deepEqual(items, ['Press 1 Machine', 'Press 3 Machine', 'Pump 1 Material']);
});

test('Warning performance: each headline figure is explained by its own term', async (t) => {
  const { page } = await open(t, 'performance');
  await page.waitForSelector('#view .kpi .term');
  const said = await page
    .locator('#view .kpi .term')
    .evaluateAll((els) => els.map((e) => [e.dataset.term, e.textContent.trim().toLowerCase()]));
  assert.deepEqual(said, [
    ['recall', 'recall'],
    ['precision', 'precision'],
    ['warning-time', 'warning time'],
  ]);
});

// In the page: the levels' names in a chart, and what they are drawn over or out of.
const levelNames = (el) => {
  const box = (e) => e.getBoundingClientRect();
  const texts = [...el.querySelectorAll('[data-part=levels] text')];
  const others = [...el.querySelectorAll('.level, .span, [data-part=line], [data-part=band], text')];
  const over = [];
  for (const text of texts)
    for (const other of others) {
      if (other === text) continue;
      const [a, b] = [box(text), box(other)];
      if (Math.min(a.right, b.right) - Math.max(a.left, b.left) > 0.5)
        if (Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 3)
          over.push(`${text.textContent} over ${other.dataset.part ?? other.textContent}`);
      if (a.right > box(el).right + 1) over.push(`${text.textContent} out of the chart`);
    }
  return { names: texts.map((e) => e.textContent), over };
};

// A level's name on its line, on the readings or on the shading can't be read, on paper least.
for (const lang of ['en', 'de'])
  for (const width of [1280, 390])
    test(`a warning’s threshold and baseline are named clear of the lines, the readings and the shading (${lang}, ${width} px)`, async (t) => {
      const { page } = await open(t, `warnings?show=all&warning=${warning}`, {
        lang,
        viewport: { width, height: 900 },
      });
      const svg = page.locator('[data-warning-detail] svg.chart');
      await svg.locator('[data-part=levels] text').first().waitFor();
      for (const media of ['screen', 'print']) {
        await page.emulateMedia({ media });
        const { names, over } = await svg.evaluate(levelNames);
        // A phone's chart keeps its width: the names are in a key below, with their values.
        const [low, high] = lang === 'de' ? ['Basislinie', 'Schwellenwert'] : ['baseline', 'threshold'];
        const values = lang === 'de' ? ['1.810', '1.830'] : ['1,810', '1,830'];
        assert.deepEqual(names.sort(), width > 480 ? [low, high] : [`${low} ${values[0]}`, `${high} ${values[1]}`]);
        const dashes = await svg
          .locator('.level')
          .evaluateAll((els) => els.map((e) => getComputedStyle(e).strokeDasharray));
        assert.equal(new Set(dashes).size, 2, dashes.join(' | ')); // told apart by their pattern
        assert.deepEqual(over, [], media);
        const plot = await svg.evaluate((el) => {
          const [line, all] = [el.querySelector('.level'), el].map((e) => e.getBoundingClientRect().width);
          return line / all;
        });
        assert.ok(plot > 0.75, `the plot takes ${plot} of the chart`);
      }
    });

for (const lang of ['en', 'de'])
  for (const width of [1280, 390])
    test(`an app’s chart is as wide as its card: its text can be read and its limits are named (${lang}, ${width} px)`, async (t) => {
      const { page } = await open(t, 'apps/1', { lang, viewport: { width, height: 900 } });
      const svg = page.locator('[data-app-detail] svg.chart');
      const check = async (keyed) => {
        const { names, over } = await svg.evaluate(levelNames);
        assert.deepEqual(over, []);
        const dot = lang === 'de' ? ',' : '.';
        const values = keyed ? [` 100${dot}5`, ` 97${dot}8`, ` 103${dot}2`] : ['', '', ''];
        assert.deepEqual(
          names.sort(),
          ['centre', 'lower limit', 'upper limit'].map((name, i) => name + values[i]),
        );
        const px = await svg.evaluate((el) =>
          Math.min(
            ...[...el.querySelectorAll('text')].map(
              (e) =>
                parseFloat(getComputedStyle(e).fontSize) *
                (el.getBoundingClientRect().width / el.viewBox.baseVal.width),
            ),
          ),
        );
        assert.ok(px >= 9, `text ${px} px high`);
      };
      await svg.locator('[data-part=levels] text').first().waitFor();
      await check(width < 480);
      if (width > 480) return;
      // Turned or widened: drawn again at the new width, and shown at it (with reduced motion the old
      // chart's widest size, 1.5 times its drawn width, holds for one frame more).
      await page.setViewportSize({ width: 800, height: 900 });
      await page.waitForFunction(
        () => {
          const svg = document.querySelector('[data-app-detail] svg.chart');
          const drawn = svg.viewBox.baseVal.width;
          return drawn > 500 && Math.abs(svg.getBoundingClientRect().width - drawn) <= 1;
        },
        null,
        { timeout: 5000 },
      );
      await check(false);
    });

for (const lang of ['en', 'de'])
  for (const width of [1280, 390])
    test(`the wear check’s baseline and limit are named, on a phone in a key with their values (${lang}, ${width} px)`, async (t) => {
      const { page } = await open(t, 'explorer', { url: null, lang, viewport: { width, height: 900 } });
      await page.click('[data-start] button');
      await page.waitForSelector('[data-plot] svg.chart');
      await page.click('[data-wear-form] button');
      await page.click('[data-refused] button'); // a week is too long for it: the range it offers
      await page.waitForSelector('[data-refused]', { state: 'detached' });
      await page.waitForSelector('[data-plot] svg.chart');
      await page.fill('[data-wear-form] [name=limit]', '100');
      await page.click('[data-wear-form] button');
      const svg = page.locator('[data-wear-result] svg.chart');
      await svg.locator('[data-part=levels] text').first().waitFor();
      const { names, over } = await svg.evaluate(levelNames);
      assert.deepEqual(over, []);
      assert.equal(names.length, 2);
      const [baseline, limit] = lang === 'de' ? ['Basislinie', 'Grenzwert'] : ['baseline', 'limit'];
      const said =
        width < 480 ? [new RegExp(`^${baseline} [\\d.,]+$`), new RegExp(`^${limit} 100$`)] : [baseline, limit];
      names.sort().forEach((name, i) => assert.match(name, new RegExp(said[i])));
    });

test('Signals: what a row opens stays in view on a phone, however far the columns are scrolled (#654)', async (t) => {
  const { page } = await open(t, 'signals', { viewport: { width: 390, height: 800 } });
  await page.locator('[data-edit]').first().click();
  const form = page.locator('.edit-row form');
  await form.waitFor();
  await settled(page);
  const at = async (scrolled) => {
    const got = await page.evaluate((x) => {
      const inner = document.querySelector('.edit-row td > *');
      const frame = inner.closest('.table-frame');
      frame.scrollLeft = x;
      const [a, b] = [inner, frame].map((e) => e.getBoundingClientRect());
      return { scrolled: frame.scrollLeft, left: a.left - b.left, right: b.right - a.right };
    }, scrolled);
    assert.equal(got.scrolled, scrolled);
    assert.ok(got.left >= 0 && got.right >= 0, JSON.stringify(got));
  };
  await at(0);
  await at(300);
});

// A list past 200 rows draws only those in view: j and k go by the list's order, whatever is drawn.
const LONG = {
  'documents as they come': { page: 'documents' },
  'documents by title': { page: 'documents', sorted: true },
  warnings: { page: 'warnings' },
  'filtered warnings': { page: 'warnings', query: '&signal=open' },
};
for (const [name, { page: id, sorted, query = '' }] of Object.entries(LONG))
  test(`j and k in 230 ${name} open the next and the previous one, from row 81 and row 6`, async (t) => {
    const own = createFakeApi({ roles: { 'demo@example.com': 'admin' } });
    const url = await own.listen();
    t.after(() => own.close());
    const label = (n) => String(n).padStart(3, '0');
    let expected = [];
    if (id === 'documents') {
      for (let n = 1; n <= 230; n++) {
        const title = `Record ${label((n * 7) % 230)}`;
        expected.unshift(title); // the newest first
        const sent = await fetch(`${url}/sites/${SITE}/documents?title=${encodeURIComponent(title)}&filename=a.txt`, {
          method: 'POST',
          headers: { ...AS, 'content-type': 'text/plain' },
          body: title,
        });
        assert.ok(sent.ok, String(sent.status));
      }
      if (sorted) expected = [...expected].sort();
    } else
      for (let n = 259; n >= 0; n--) {
        const at = (minutes) => new Date(Date.now() - minutes * 60_000).toISOString();
        const ended = n % 9 === 4; // 29 of them
        own.raiseWarning(`line.tag_${label(n)}`, [], {
          started_at: at(10 + n),
          last_at: at(5),
          ended_at: ended ? at(4) : null,
          peak: 2,
          baseline: 1,
          threshold: 1.5,
          readings: 3,
        });
        // A row's words: what is wrong, by its detector (#687).
        if (!query || !ended) expected.unshift(`Line tag ${label(n)} detector: higher than usual`);
      }
    const { page } = await open(t, id === 'warnings' ? `warnings?show=all${query}` : id, {
      url,
      viewport: { width: 1280, height: 800 },
    });
    const list = id === 'warnings' ? '[data-warning-list]' : '[data-doc-list]';
    await page.waitForSelector(`${list} .row-open`);
    for (let more = 0; id === 'warnings' && more < 2; more++) {
      const count = () => page.locator(`${list} table`).getAttribute('aria-rowcount');
      const had = await page.locator(`${list} .row-open`).count();
      await page.click('[data-more-warnings]');
      await page.waitForFunction(
        ([l, n]) =>
          document.querySelectorAll(`${l} .row-open`).length > n || document.querySelector(`${l} table[aria-rowcount]`),
        [list, had],
      );
      if (more) assert.equal(Number(await count()) - 1, expected.length);
    }
    if (sorted) await page.locator(`${list} thead button`).first().click();
    // A row's button; a warning's leads with what is wrong, its tag in a column of its own (#687).
    const named = (text) => page.locator(`${list} tbody tr`, { hasText: text }).locator('.row-open');
    // Scrolls the list until the row is drawn.
    const find = async (text) => {
      const frame = page.locator(`${list} .table-frame`);
      await frame.evaluate((el) => (el.scrollTop = 0));
      await settled(page); // the rows at the top are drawn
      for (let i = 0; i < 80 && !(await named(text).count()); i++) {
        await frame.evaluate((el) => (el.scrollTop += el.clientHeight / 2));
        await page.waitForTimeout(50);
      }
      return named(text);
    };
    const isOpen = (text) =>
      page
        .waitForFunction(
          ([l, name]) => {
            const row = document.querySelector(`${l} .sel`);
            if (!row?.textContent.includes(name)) return false;
            const [b, f] = [row, row.closest('.table-frame')].map((e) => e.getBoundingClientRect());
            const head = row.closest('table').querySelector('th').getBoundingClientRect().bottom;
            return b.top >= head - 1 && b.bottom <= f.bottom + 1 && row.contains(document.activeElement);
          },
          [list, text],
          { timeout: 5000 },
        )
        .catch(async () => {
          const now = await page
            .locator(`${list} .sel`)
            .allInnerTexts()
            .then((texts) => texts.join());
          assert.fail(`${text} isn't open, in view and focused: ${now || 'none drawn'}`);
        });
    // Back to the list, its row focused and in view.
    const close = async () => {
      const key = await page.locator(`${list} .sel`).getAttribute('data-key');
      await page.click('.split-back');
      await page.waitForSelector('.split:not(.has-record)');
      await page.waitForFunction((k) => document.activeElement.closest('[data-key]')?.dataset.key === k, key, {
        timeout: 5000,
      });
      await settled(page);
    };
    for (const at of [80, 5]) {
      await (await find(expected[at])).click();
      await isOpen(expected[at]);
      for (const [key, to] of [
        ['j', at + 1],
        ['j', at + 2],
        ['k', at + 1],
        ['k', at],
        ['k', at - 1],
      ]) {
        await page.keyboard.press(key);
        await isOpen(expected[to]);
      }
      // Scrolled away from the row open, a page drawn again stays there, and j goes on from the row open.
      const frame = page.locator(`${list} .table-frame`);
      const away = await frame.evaluate((el) => (el.scrollTop = el.scrollHeight));
      assert.ok(away > 1000);
      await page.waitForFunction((l) => !document.querySelector(`${l} .sel`), list);
      const before = await frame.evaluate((el) => el.scrollTop);
      await page.context().setOffline(true);
      await page.waitForSelector('#offline:not([hidden])');
      await settled(page);
      assert.equal(await frame.evaluate((el) => el.scrollTop), before);
      await page.context().setOffline(false);
      await page.waitForSelector('#offline', { state: 'hidden' });
      await settled(page);
      await page.evaluate(() => document.activeElement.blur());
      await page.keyboard.press('j');
      await isOpen(expected[at]);
      // Pressed right after the click.
      await close();
      await (await find(expected[at])).click();
      await page.keyboard.press('j');
      await isOpen(expected[at + 1]);
      await close();
    }
    // Opened by its address in a narrow window: in view once the window is wide enough for the list.
    if (id === 'documents') {
      const { page: narrow } = await open(t, 'documents/60', { url, viewport: { width: 800, height: 800 } });
      await narrow.waitForSelector('[data-doc-record] td');
      await narrow.setViewportSize({ width: 1280, height: 800 });
      await narrow.waitForFunction(
        () => {
          const row = document.querySelector('[data-doc-list] .sel');
          if (!row) return false;
          const [b, f] = [row, row.closest('.table-frame')].map((e) => e.getBoundingClientRect());
          return b.top >= f.top && b.bottom <= f.bottom + 1;
        },
        null,
        { timeout: 5000 },
      );
    }
  });

test('the feedback list in another language: a failure stays one, and the focus stays on its button', async (t) => {
  const failing = await settingsInEnglish(t, async (_url, own) => own.failNext('GET', /\/feedback$/, 500, 'Down'));
  await failing.page.waitForSelector('[data-feedback-list]:has-text("could not")');
  await failing.toGerman();
  await failing.page.waitForFunction(
    () => !/could not/.test(document.querySelector('[data-feedback-list]').textContent),
    null,
    { timeout: 5000 },
  );
  assert.match(
    await failing.page.locator('[data-feedback-list]').innerText(),
    /Das Feedback konnte nicht geladen werden/,
  );

  const { page, toGerman } = await settingsInEnglish(t, (url) => sendFeedback(url, ['The first', 'The second']));
  const button = page.locator('[data-feedback-delete]').nth(1);
  await button.focus();
  await button.evaluate((el) => (el.mine = true));
  await toGerman();
  await page.waitForSelector('[data-feedback-delete]:has-text("Löschen")');
  assert.equal(await page.evaluate(() => document.activeElement.mine === true), true);
});

// ---- words and layout -------------------------------------------------------------------------

const PHONE = { viewport: { width: 320, height: 800 } };
const box = (page, selector) =>
  page
    .locator(selector)
    .first()
    .evaluate((el) => {
      const { left, right, top, bottom, height } = el.getBoundingClientRect();
      return { left, right, top, bottom, height, middle: (top + bottom) / 2 };
    });

test('German keyboards’ key names are shown; aria-keyshortcuts keeps the names the standard gives', async (t) => {
  const { page } = await open(t, '', { lang: 'de' });
  await page.waitForSelector('[data-home-edit]');
  const search = page.locator('.search-btn');
  assert.equal(await search.locator('kbd').innerText(), 'Strg K');
  assert.match(await search.getAttribute('aria-keyshortcuts'), /^Control\+K Meta\+K/);
  await page.keyboard.press('?');
  const list = page.locator('.sheet, .dialog').filter({ hasText: 'Strg' }).first();
  await list.waitFor();
  const keys = (await list.locator('kbd').allInnerTexts()).join(' ');
  assert.match(keys, /Strg/);
  assert.match(keys, /Umschalt/);
  assert.doesNotMatch(await list.innerText(), /Ctrl|Shift/);
});

test('the types of places are named in the page’s language on Plant', async (t) => {
  const { page } = await open(t, 'plant', { lang: 'de' });
  await page.waitForSelector('[data-place]');
  await page.fill('#view input[type=search]', 'DC-01');
  await page.waitForSelector('[data-place]:has-text("DC-01")');
  await settled(page);
  assert.match(await page.locator('#view').innerText(), /Maschine\b/);
  await page.evaluate(() => (location.hash = '#/plant/line-hpdc'));
  await page.waitForSelector('[data-coverage]');
  assert.match(await page.locator('.page-head .head-kind').innerText(), /^Linie$/); // the page's own head
  assert.doesNotMatch(
    await page
      .locator('#view .small.soft')
      .allInnerTexts()
      .then((all) => all.join('|')),
    /\bMachine\b/,
  );
});

test('Warning performance on a German phone: brackets keep their word, words stay in their card, numbers are German', async (t) => {
  const { page } = await open(t, 'performance', { lang: 'de', ...PHONE });
  await page.waitForSelector('[data-tour] .kpi, .kpi');
  await settled(page);
  const found = await page.evaluate(() => {
    const out = [];
    for (const kpi of document.querySelectorAll('.kpi')) {
      if (kpi.scrollWidth > kpi.clientWidth) out.push(`too wide: ${kpi.innerText}`);
    }
    // The headings aren't shown on a phone: each block says its columns' names.
    const terms = [...document.querySelectorAll('.kpi .term, th .term')].filter(
      (el) => el.checkVisibility() && el.previousSibling?.textContent.endsWith('('),
    );
    for (const el of terms) {
      const r = document.createRange();
      r.setStart(el.previousSibling, el.previousSibling.length - 1);
      r.setEnd(el.previousSibling, el.previousSibling.length);
      if (Math.abs(r.getBoundingClientRect().bottom - el.getClientRects()[0].bottom) > 6)
        out.push(`split: ${el.innerText}`);
    }
    return { out, terms: terms.length };
  });
  assert.deepEqual(found.out, []);
  assert.ok(found.terms >= 2, `${found.terms} terms in brackets`);
  // In the table's head too, which wraps on paper: the bracket and its word as one.
  await page.emulateMedia({ media: 'print' });
  const heads = await page.locator('th').evaluateAll((all) =>
    all.flatMap((th) => {
      const open = [...th.querySelectorAll('.term')].filter((el) => el.previousSibling?.textContent.endsWith('('));
      return open.map((el) => getComputedStyle(el.parentElement).whiteSpace);
    }),
  );
  assert.deepEqual(heads, ['nowrap', 'nowrap', 'nowrap', 'nowrap']); // recall, precision, p10 to p90, outcome
  await page.emulateMedia({ media: 'screen' });
  const cells = await page.locator('#view table').first().locator('td').allInnerTexts();
  assert.ok(cells.includes('0,00') || cells.some((c) => /^\d+,\d\d$/.test(c)), cells.join('|'));
  assert.ok(!cells.some((c) => /^\d+\.\d\d$/.test(c)), cells.join('|'));
});

test('Organisation sign-in: a label with a code word in it reads as one sentence, and fits a phone', async (t) => {
  const { page } = await open(t, 'settings', { viewport: { width: 1280, height: 800 } });
  await page.waitForSelector('label.field:has(> code)');
  const labels = page.locator('label.field:has(> code)');
  for (let i = 0; i < (await labels.count()); i++) {
    const [first, code, control] = await labels.nth(i).evaluate((el) => {
      const r = document.createRange();
      r.selectNodeContents(el.firstChild);
      return [r, el.querySelector('code'), el.querySelector('input, textarea')].map((x) => {
        const b = x.getBoundingClientRect();
        return { top: b.top, bottom: b.bottom };
      });
    });
    assert.ok(code.top < first.bottom && code.bottom > first.top, `label ${i}: its code word is on a line of its own`);
    assert.ok(control.top >= code.bottom - 1, `label ${i}: the field is under it`);
  }
  await page.setViewportSize({ width: 320, height: 800 });
  const wide = await labels.evaluateAll((els) => els.filter((el) => el.scrollWidth > el.clientWidth + 1).length);
  assert.equal(wide, 0);
});

test('Home on a phone: the menu’s icon is level with its neighbours, no gap above Customise, the card picker fits', async (t) => {
  const own = createFakeApi({ roles: { 'demo@example.com': 'admin' } }); // no cards chosen: some to add
  t.after(() => own.close());
  const { page } = await open(t, '', { url: await own.listen(), viewport: { width: 390, height: 800 } });
  await page.waitForSelector('[data-home-edit]');
  await settled(page);
  const [menu, help] = [await box(page, '#menu svg'), await box(page, '#help-open svg')];
  assert.ok(Math.abs(menu.middle - help.middle) <= 0.5, `menu ${menu.middle}, help ${help.middle}`);
  const gap = await page.evaluate(() => {
    const lead = document.querySelector('.head-about summary');
    const r = document.createRange();
    r.selectNodeContents(lead);
    return document.querySelector('[data-home-edit]').getBoundingClientRect().top - r.getBoundingClientRect().bottom;
  });
  assert.ok(gap <= 24, `${gap} px above Customise`);
  await page.click('[data-home-edit]');
  await page.waitForSelector('.home-edit select');
  const [select, card] = [await box(page, '.home-edit select'), await box(page, '.home-edit')];
  assert.ok(select.right <= card.right, `the list ends at ${select.right}, its card at ${card.right}`);
});

// The pieces of a word as its lines show them. A letter first on its line has a box at the end of the
// line before too: the last one counts.
const pieces = ([selector, word]) => {
  for (const el of document.querySelectorAll(selector)) {
    const text = el.firstChild?.data ?? '';
    const at = text.replaceAll('\u00ad', '').indexOf(word) < 0 ? -1 : text.indexOf(word.slice(0, 6));
    if (at < 0) continue;
    const lines = new Map();
    for (let i = at; i < text.length && !/\s/.test(text[i]); i++) {
      const r = document.createRange();
      r.setStart(el.firstChild, i);
      r.setEnd(el.firstChild, i + 1);
      const box = [...r.getClientRects()].at(-1);
      if (box?.width && text[i] !== '\u00ad') lines.set(box.top, (lines.get(box.top) ?? '') + text[i]);
    }
    return [...lines.values()];
  }
  return null;
};
test('long German words break between their parts: in the menu and in a card on a small phone', async (t) => {
  const { page } = await open(t, 'plant', { lang: 'de' });
  await page.waitForSelector('.nav-link .badge');
  await settled(page);
  const menu = await page.evaluate(pieces, ['.nav-label', 'Änderungsprüfungen']);
  // One line where the font is narrow enough for it.
  assert.ok(['Änderungs|prüfungen', 'Änderungsprüfungen'].includes(menu?.join('|')), String(menu));
  const small = await open(t, 'physics', { lang: 'de', viewport: { width: 320, height: 800 } });
  await small.page.waitForSelector('.kpi .note');
  await settled(small.page);
  const note = await small.page.evaluate(pieces, ['.kpi .note', 'Schmierungscodes']);
  assert.deepEqual(note, ['Schmierungs', 'codes']);
  // Broken by the browser, not by a soft hyphen in the words, which a copy would take along.
  assert.doesNotMatch(await small.page.locator('#view').innerText(), /\u00ad/);
  // The browser alone breaks this one within "ereignis", without room for a hyphen.
  const events = await open(t, 'performance', { lang: 'de', viewport: { width: 320, height: 800 } });
  await events.page.waitForSelector('.kpi .note:has-text("Stillstands")');
  await settled(events.page);
  assert.deepEqual(await events.page.evaluate(pieces, ['.kpi .note', 'Ausschussereignissen']), [
    'Ausschuss',
    'ereignissen',
  ]);
});

test('on a Mac the search button says ⌘K, in German and after a change of language', async (t) => {
  const { page } = await open(t, 'preferences', {
    lang: 'de',
    url: null,
    init: () => Object.defineProperty(navigator, 'platform', { get: () => 'MacIntel' }),
  });
  const keys = () => page.locator('#palette-open kbd').innerText();
  const choose = async (code, h1) => {
    await page.selectOption('[name=language]', code);
    await page.waitForSelector(`#view h1:text-is("${h1}")`);
    return keys();
  };
  await page.waitForSelector('[name=language]');
  const [de, en] = ['Ihre Einstellungen', 'Your preferences'];
  assert.equal(await page.locator('#view h1').innerText(), de);
  assert.equal(await keys(), '⌘K');
  assert.equal(await choose('en', en), '⌘K');
  assert.equal(await choose('de', de), '⌘K');
  await page.focus('#view h1');
  await page.keyboard.press('?');
  const list = page.locator('dialog.dialog[open]');
  await list.waitFor();
  assert.match(await list.innerText(), /⌘\s+K\s+Befehlspalette öffnen/);
  assert.doesNotMatch(await list.innerText(), /Strg\s+K/);
});

test('the menu in German: a long name breaks, the icons and counts stay in line', async (t) => {
  const { page } = await open(t, 'plant', { lang: 'de' });
  await page.waitForSelector('.nav-link .badge');
  await settled(page);
  const { icons, sizes, ends, over } = await page.evaluate(() => {
    const links = [...document.querySelectorAll('.nav-link')].filter((l) => l.offsetParent);
    const round = (n) => Math.round(n * 2) / 2;
    return {
      icons: [...new Set(links.map((l) => round(l.querySelector('.ico').getBoundingClientRect().left)))],
      sizes: [...new Set(links.map((l) => round(l.querySelector('.ico').getBoundingClientRect().width)))],
      ends: [
        ...new Set(
          links.flatMap((l) => [...l.querySelectorAll('.badge')]).map((b) => round(b.getBoundingClientRect().right)),
        ),
      ],
      over: links.filter((l) => l.scrollWidth > l.clientWidth).map((l) => l.innerText),
    };
  });
  assert.deepEqual(
    [icons.length, sizes.length, ends.length, over],
    [1, 1, 1, []],
    JSON.stringify({ icons, sizes, ends, over }),
  );
});

test('the menu in German: no row moves or grows as the counts arrive, pinned or not (#687)', async (t) => {
  for (const height of [768, 900])
    for (const pinned of [false, true])
      for (const reviews of [3, 12]) {
        const { page } = await open(t, 'help', { lang: 'de', url: null, viewport: { width: 1280, height } });
        let give;
        const held = new Promise((r) => (give = r));
        await page.route('**/menu-counts', async (route) => {
          await held;
          await route.fulfill({
            json: { open_warnings: 4, reviews_waiting: reviews },
            headers: { 'access-control-allow-origin': '*' },
          });
        });
        await page.goto(`${httpBase}?api=${encodeURIComponent(api)}&lang=de#/help`);
        const name = page.locator('[data-key=nav-menu-reviews]');
        await name.waitFor();
        await settled(page);
        // Pinned, they are measured in the click itself: what pinning changes is there at once.
        const rows = (pin = false) =>
          page.evaluate((pin) => {
            if (pin) document.querySelector('[data-key=nav-menu-reviews] [data-nav-pin]').click();
            return [...document.querySelectorAll('#nav .nav-row')].map((r) => {
              const { top, height } = r.getBoundingClientRect();
              return [r.dataset.key, top, height];
            });
          }, pin);
        const before = await rows(pinned);
        assert.equal(
          before.some(([key]) => key === 'nav-pinned-reviews'),
          pinned,
        );
        give();
        await page.waitForSelector(`[data-key=nav-menu-reviews] .badge:text-is("${reviews}")`);
        const says = `${height} px high, ${reviews} reviews${pinned ? ', pinned' : ''}`;
        assert.deepEqual(await rows(), before, says);
        // Not pinned, the name has one line beside its count.
        const [review, warning] = ['reviews', 'warnings'].map(
          (id) => before.find(([key]) => key === `nav-menu-${id}`)[2],
        );
        if (!pinned) assert.equal(review, warning, says);
      }
});

test('on the icon rail every icon stands in one line, with counts and without (#687)', async (t) => {
  for (const [warnings, reviews] of [
    [0, 0],
    [4, 120],
  ]) {
    const { page } = await open(t, 'help', { url: null, viewport: { width: 1280, height: 900 } });
    await page.route('**/menu-counts', (route) =>
      route.fulfill({
        json: { open_warnings: warnings, reviews_waiting: reviews },
        headers: { 'access-control-allow-origin': '*' },
      }),
    );
    const counted = page.waitForResponse('**/menu-counts');
    await page.goto(`${httpBase}?api=${encodeURIComponent(api)}#/help`);
    await counted;
    await page.click('[data-nav-rail]');
    await page.waitForSelector('body.nav-rail');
    await settled(page);
    const middles = await page.evaluate(() =>
      [...document.querySelectorAll('#nav .nav-link')]
        .filter((l) => l.offsetParent)
        .map((l) => {
          const at = l.querySelector('.ico').getBoundingClientRect();
          return [l.getAttribute('href'), Math.round((at.left + at.right) / 2)];
        }),
    );
    assert.ok(middles.length > 15, String(middles.length));
    const line = middles[0][1];
    assert.deepEqual(
      middles.filter(([, x]) => x !== line),
      [],
      `${warnings} warnings, ${reviews} reviews; the others at ${line}`,
    );
  }
});

test('on the icon rail a count of up to three figures leaves its icon to be read (#687)', async (t) => {
  for (const colorScheme of ['light', 'dark'])
    for (const [warnings, reviews] of [
      [4, 9],
      [12, 45],
      [120, 120],
    ]) {
      const { page } = await open(t, 'help', { url: null, viewport: { width: 1280, height: 900 }, colorScheme });
      await page.route('**/menu-counts', (route) =>
        route.fulfill({
          json: { open_warnings: warnings, reviews_waiting: reviews },
          headers: { 'access-control-allow-origin': '*' },
        }),
      );
      await page.goto(`${httpBase}?api=${encodeURIComponent(api)}#/warnings`);
      await page.waitForSelector('[data-key="nav-menu-warnings"] .badge', { state: 'attached' });
      await page.click('[data-nav-rail]');
      await page.waitForSelector('body.nav-rail');
      await settled(page);
      const seen = await page.evaluate(() => {
        const side = document.querySelector('.sidebar');
        return {
          sideways: side.scrollWidth - side.clientWidth,
          counts: ['warnings', 'reviews'].map((id) => {
            const row = document.querySelector(`[data-key="nav-menu-${id}"]`);
            const badge = row.querySelector('.badge');
            const [n, i] = [badge, row.querySelector('.ico svg')].map((e) => e.getBoundingClientRect());
            const over = (a, b, c, d) => Math.max(0, Math.min(b, d) - Math.max(a, c));
            return {
              id,
              text: badge.textContent,
              covered:
                (over(n.left, n.right, i.left, i.right) * over(n.top, n.bottom, i.top, i.bottom)) /
                (i.width * i.height),
              past: n.right - side.getBoundingClientRect().left - side.clientWidth,
            };
          }),
        };
      });
      const says = `${colorScheme}: ${JSON.stringify(seen)}`;
      assert.deepEqual(
        seen.counts.map((c) => c.text),
        [warnings, reviews].map((n) => (n > 99 ? '99+' : String(n))),
        says,
      );
      for (const c of seen.counts) {
        assert.ok(c.covered <= 0.1, `${c.id} covered: ${says}`);
        assert.ok(c.past <= 0, `${c.id} cut off: ${says}`);
      }
      assert.ok(seen.sideways <= 0, says);
    }
});

test('the style guide on a phone: a token’s value has a line of its own', async (t) => {
  const { page } = await open(t, 'styleguide', PHONE);
  await page.waitForSelector('[data-sg-value]');
  const [value, row] = [await box(page, '[data-sg-value]'), await box(page, 'tr:has(> [data-sg-value])')];
  assert.ok(value.right - value.left >= row.right - row.left - 2, 'the value has the row’s width');
  assert.ok(value.height < 60, `${value.height} px high`);
});

test('on a phone the way back is an arrow however long its name, and this page has the rest of the bar', async (t) => {
  const own = createFakeApi();
  t.after(() => own.close());
  const node = (id, type, label) => ({ kind: 'addNode', node: { id, type, label, props: {} } });
  own.commitAs(
    'maria',
    [
      node('cell', 'Cell', 'Die-casting cell DC-01 in hall 3'),
      node('line', 'Line', 'High-pressure die-casting line 2'),
      node('machine', 'Machine', 'Cold-chamber die-casting machine DC-01'),
      { kind: 'addEdge', edge: { id: 'e0', from: 'line', rel: 'contains', to: 'cell' } },
      { kind: 'addEdge', edge: { id: 'e1', from: 'cell', rel: 'contains', to: 'machine' } },
    ],
    'A line, its cell and its machine',
  );
  const url = await own.listen();
  for (const width of [390, 320]) {
    const { page } = await open(t, 'plant/machine', { url, viewport: { width, height: 800 } });
    await page.waitForSelector('#view h1:has-text("Cold-chamber")');
    assert.equal(await page.locator('#crumbs li:nth-last-child(2)').innerText(), 'Die-casting cell DC-01 in hall 3');
    assert.equal(await page.locator('.crumb-more').count(), 0); // the way back is there
    const back = await box(page, '#crumbs li:nth-last-child(2)');
    const here = await box(page, '#crumbs li:last-child');
    assert.ok(back.right - back.left <= 32, `the arrow takes ${back.right - back.left} px at ${width}`);
    assert.ok(here.left - back.right <= 12, `${here.left - back.right} px empty before the name`);
    await page.close();
  }
});

test('a long record’s name gives way in the breadcrumbs before the pages above it; a short one takes its own width', async (t) => {
  const own = createFakeApi({ roles: { 'demo@example.com': 'admin' } });
  t.after(() => own.close());
  const url = await own.listen();
  const title = 'SOP-DC-01: replacing the plunger tip and honing the shot sleeve '.repeat(3).trim();
  const sent = await fetch(`${url}/sites/${SITE}/documents?${new URLSearchParams({ title, filename: 'sop.txt' })}`, {
    method: 'POST',
    headers: { 'content-type': 'text/plain', 'x-tiles-user': 'demo@example.com' },
    body: 'The text.',
  });
  assert.equal(sent.status, 201);
  own.requestReviewAs(
    'maria',
    [{ kind: 'addNode', node: { id: 'p9', type: 'Machine', label: 'Press 9', props: {} } }],
    'Add press 9',
  );
  const names = (page) =>
    page.locator('#crumbs li').evaluateAll((all) =>
      all.map((li) => {
        const el = li.querySelector('a, b');
        const words = document.createRange();
        words.selectNodeContents(el);
        const { paddingLeft, paddingRight, borderLeftWidth } = getComputedStyle(el);
        const room = el.getBoundingClientRect().width - parseFloat(paddingLeft) - parseFloat(paddingRight);
        return {
          // By a fraction of a pixel too: it ends in "…".
          // By a line, where it has more than one.
          cut:
            words.getBoundingClientRect().width > room - 2 * parseFloat(borderLeftWidth) + 0.02 ||
            el.scrollHeight > el.clientHeight + 1,
          width: Math.round(el.getBoundingClientRect().width),
          spare: Math.round(li.getBoundingClientRect().right - el.getBoundingClientRect().right),
        };
      }),
    );
  const long = await open(t, 'documents/1', { url, lang: 'de', viewport: { width: 1045, height: 800 } });
  await long.page.waitForSelector('[data-doc-record]');
  assert.deepEqual(
    (await names(long.page)).map((n) => n.cut),
    [false, false, true],
  ); // Start, Dokumente, the document
  // Between a phone and a wide window it keeps room enough to be told by.
  for (const width of [822, 900, 960, 1024]) {
    await long.page.setViewportSize({ width, height: 800 });
    const [start, documents, record] = await names(long.page);
    assert.deepEqual([start.cut, documents.cut], [false, false], `${width} px`);
    assert.ok(record.width >= 8 * 13, `${record.width} px at ${width}`); // 8em, whatever the font
  }
  const short = await open(t, 'reviews/1', { url, lang: 'de', viewport: { width: 900, height: 800 } });
  await short.page.waitForSelector('#crumbs :text-is("#1")');
  assert.deepEqual(
    (await names(short.page)).map(({ cut, spare }) => ({ cut, spare })),
    Array(3).fill({ cut: false, spare: 0 }),
  );
});

test('the places a long trail leaves out are listed within the window, however long their names', async (t) => {
  const own = createFakeApi();
  t.after(() => own.close());
  const long =
    'High-pressure die casting, hall 3, with the melt shop, the trimming presses and everything between them';
  own.commitAs(
    'maria',
    [
      ...['Site', 'Workcenter', 'Line', 'Machine'].map((type, i) => ({
        kind: 'addNode',
        node: { id: `n${i}`, type, label: `${long} ${i}`, props: {} },
      })),
      ...[0, 1, 2].map((i) => ({
        kind: 'addEdge',
        edge: { id: `e${i}`, from: `n${i}`, rel: 'contains', to: `n${i + 1}` },
      })),
    ],
    'The plant',
  );
  const url = await own.listen();
  const { page } = await open(t, 'plant/n3', { url, viewport: { width: 822, height: 800 } });
  await page.click('.crumb-more button');
  const list = page.locator('#crumb-list');
  await list.waitFor();
  const at = await box(page, '#crumb-list');
  assert.ok(at.right <= 822 - 8, JSON.stringify(at));
  const cut = await list.locator('a').evaluateAll((all) => all.filter((a) => a.scrollWidth > a.clientWidth).length);
  assert.equal(cut, 0);
});

test('a long trail leaves out the places between, behind a button that lists them; a wide window shows all', async (t) => {
  const own = createFakeApi();
  t.after(() => own.close());
  const places = [
    ['enterprise', 'Enterprise', 'Aldermoor Castings'],
    ['site', 'Site', 'Kesselbach'],
    ['hall', 'Workcenter', 'High-pressure die casting, hall 3'],
    ['line', 'Line', 'HPDC line'],
    ['cell', 'Cell', 'Die-casting cell DC-01'],
    ['machine', 'Machine', 'Cold-chamber machine DC-01'],
  ];
  own.commitAs(
    'maria',
    [
      ...places.map(([id, type, label]) => ({ kind: 'addNode', node: { id, type, label, props: {} } })),
      ...places.slice(1).map(([to], i) => ({
        kind: 'addEdge',
        edge: { id: `e${i}`, from: places[i][0], rel: 'contains', to },
      })),
      // Two long names right under the page.
      { kind: 'addNode', node: { id: 'line-9', type: 'Line', label: 'High-pressure die casting, line 9', props: {} } },
      { kind: 'addNode', node: { id: 'm-9', type: 'Machine', label: 'Cold-chamber machine DC-09', props: {} } },
      { kind: 'addEdge', edge: { id: 'e9', from: 'line-9', rel: 'contains', to: 'm-9' } },
    ],
    'The plant',
  );
  const url = await own.listen();
  const { page, errors } = await open(t, 'plant/machine', { url, lang: 'de', viewport: { width: 1280, height: 800 } });
  await page.waitForSelector('#crumbs b:has-text("Cold-chamber")');
  const shown = () =>
    page.locator('#crumbs > ol > li').evaluateAll((all) =>
      all.map((li) => {
        const el = li.querySelector('a, b, button');
        return `${el.textContent}${el.scrollWidth > el.clientWidth ? ' (cut)' : ''}`;
      }),
    );
  const names = places.map(([, , label]) => label);
  const folded = ['Start', 'Werk', '…', 'Die-casting cell DC-01', 'Cold-chamber machine DC-01'];
  assert.deepEqual(await shown(), folded);

  // By keyboard: opened, the places in order, Escape back to the button.
  const button = page.getByRole('button', { name: '4 Orte dazwischen anzeigen' });
  const list = page.locator('#crumb-list');
  assert.equal(await list.isVisible(), false);
  await button.focus();
  await page.keyboard.press('Enter');
  await list.waitFor();
  assert.deepEqual(await list.getByRole('listitem').allInnerTexts(), names.slice(0, 4));
  // As a screen reader is told.
  const cdp = await page.context().newCDPSession(page);
  const { nodes } = await cdp.send('Accessibility.getFullAXTree');
  const told = nodes.find((n) => n.name?.value === '4 Orte dazwischen anzeigen');
  assert.equal(told.properties.find((p) => p.name === 'expanded')?.value.value, true);
  const focused = () => page.evaluate(() => document.activeElement.textContent);
  await page.keyboard.press('Tab');
  assert.equal(await focused(), 'Aldermoor Castings');
  await page.keyboard.press('Escape');
  await list.waitFor({ state: 'hidden' });
  assert.equal(await focused(), '…');

  // The list stands under its button; a place in it opens, and the trail follows.
  await button.click();
  const [under, at] = [await box(page, '#crumb-list'), await box(page, '.crumb-more button')];
  assert.ok(under.top >= at.bottom && Math.abs(under.left - at.left) <= 1, JSON.stringify({ under, at }));
  await list.getByRole('link', { name: 'HPDC line' }).click();
  await page.waitForSelector('#crumbs b:text-is("HPDC line")');
  assert.equal(await page.locator('#crumb-list:popover-open').count(), 0);
  await page.goBack();
  await page.waitForSelector('#crumbs b:has-text("Cold-chamber")');

  // Two long names under Home and the page: the first of them goes behind the button.
  await page.setViewportSize({ width: 822, height: 800 });
  await page.evaluate(() => (location.hash = '#/plant/m-9'));
  await page.waitForSelector('#crumbs b:has-text("DC-09")');
  await page.getByRole('button', { name: '1 Ort dazwischen anzeigen' }).waitFor(); // in the frame after
  assert.deepEqual(await shown(), ['Start', 'Werk', '…', 'Cold-chamber machine DC-09']);
  await page.goBack();
  await page.waitForSelector('#crumbs b:has-text("Cold-chamber")');

  // Narrower, Home and the page stay whole; wider, all are there, and the focus stays in the trail.
  assert.deepEqual(await shown(), [...folded.slice(0, 3), 'Cold-chamber machine DC-01']);
  const whole = await page.locator('#crumbs').evaluate((nav) => {
    const right = (el) => el.getBoundingClientRect().right;
    return right(nav.querySelector('b')) <= right(nav) + 0.5;
  });
  assert.equal(whole, true, 'the name runs out of the bar');
  await page.getByRole('button', { name: '5 Orte dazwischen anzeigen' }).focus();
  await page.setViewportSize({ width: 1920, height: 800 });
  await page.waitForSelector('.crumb-more', { state: 'detached' });
  assert.deepEqual(await shown(), ['Start', 'Werk', ...names]);
  await page.focus('#crumbs a:text-is("HPDC line")');
  await page.setViewportSize({ width: 1280, height: 800 });
  await button.waitFor();
  assert.equal(await focused(), '…');
  // A phone has the way back and this page.
  await page.setViewportSize({ width: 390, height: 800 });
  await page.waitForSelector('.crumb-more', { state: 'detached' });
  assert.deepEqual(errors, []);
});

test('charts are drawn at the width of their card, their words at full size and within them', async (t) => {
  const measure = (page) =>
    page.locator('#view svg.chart').evaluateAll((charts) =>
      charts.map((c) => {
        const box = c.getBoundingClientRect();
        return {
          scale: Math.round((100 * box.width) / c.viewBox.baseVal.width) / 100,
          out: [...c.querySelectorAll('text')]
            .filter((x) => {
              const b = x.getBoundingClientRect();
              return b.width && (b.left < box.left - 3 || b.right > box.right + 3);
            })
            .map((x) => x.textContent),
        };
      }),
    );
  for (const [hash, n, url] of [
    ['physics', 3, null],
    ['quality', 3, null],
    ['design', 2, null],
    ['plant/dc-03', 7, null],
    ['insights/1', 1, api],
  ])
    for (const width of [320, 390, 1280]) {
      const { page, errors } = await open(t, hash, { url, lang: 'de', viewport: { width, height: 800 } });
      await page.waitForFunction((k) => document.querySelectorAll('#view svg.chart').length >= k, n);
      for (const chart of await measure(page)) assert.deepEqual(chart, { scale: 1, out: [] }, `${hash} at ${width} px`);
      assert.deepEqual(errors, []);
      await page.context().close();
    }
});

test('a chart drawn again for a window of another width keeps the focus', async (t) => {
  const { page } = await open(t, 'physics', { url: null, viewport: { width: 1280, height: 800 } });
  await page.focus('#run-chart svg.chart');
  const width = () => page.locator('#run-chart svg.chart').evaluate((c) => c.viewBox.baseVal.width);
  const before = await width();
  await page.setViewportSize({ width: 700, height: 800 });
  await page.waitForFunction((w) => document.querySelector('#run-chart svg.chart').viewBox.baseVal.width < w, before);
  assert.equal(await page.evaluate(() => document.activeElement === document.querySelector('#run-chart svg')), true);
});

test('a change request that wasn’t there is asked for again when its link is followed again', async (t) => {
  const own = createFakeApi({ roles: { 'demo@example.com': 'admin' } });
  t.after(() => own.close());
  const { page } = await open(t, 'reviews/1', { url: await own.listen() });
  await page.waitForSelector('[data-review-missing]');
  own.requestReviewAs(
    'maria',
    [{ kind: 'addNode', node: { id: 'p9', type: 'Machine', label: 'Press 9', props: {} } }],
    'Add press 9',
  );
  await page.click('[data-review-missing] a'); // to the list, on the same page
  await page.waitForSelector('[data-review-missing]', { state: 'detached' });
  await page.evaluate(() => (location.hash = '#/reviews/1'));
  await page.waitForSelector('[data-review-detail]:has-text("Add press 9")');
});

test('a link to a change request the site doesn’t have says so, with the way to all of them', async (t) => {
  const { page } = await open(t, 'reviews/999');
  await page.waitForSelector('[data-review-missing]');
  assert.match(await page.locator('[data-review-missing]').innerText(), /There is no change request #999 on this site/);
  // Said once, by the page: no toast over it, in the API's words. An insight's page the same.
  assert.equal(await page.locator('.toast-item').count(), 0);
  assert.equal(await page.evaluate(() => location.hash), '#/reviews/999');
  await page.click('[data-review-missing] a');
  await page.waitForFunction(() => location.hash === '#/reviews');
  await page.waitForSelector('[data-review-missing]', { state: 'detached' });
  await page.evaluate(() => (location.hash = '#/insights/999'));
  await page.waitForSelector('#view h2:has-text("#999")');
  assert.equal(await page.locator('.toast-item').count(), 0);
});

for (const viewport of [
  { width: 1280, height: 800 },
  { width: 390, height: 844 },
  { width: 320, height: 700 },
])
  test(`the list of keyboard shortcuts opens at its title, its key names whole (${viewport.width} px)`, async (t) => {
    const { page } = await open(t, 'warnings', { viewport, lang: 'de', url: null });
    await page.keyboard.press('?');
    const list = page.locator('dialog.dialog[open]');
    await list.waitFor();
    assert.equal(await page.evaluate(() => document.activeElement.textContent), 'Tastenkürzel');
    const [scrolled, long] = await list.evaluate((d) => {
      const all = [d, ...d.querySelectorAll('*')];
      return [
        all.some((e) => e.scrollTop > 0),
        all.some((e) => e.scrollHeight > e.clientHeight + 40 && /auto|scroll/.test(getComputedStyle(e).overflowY)),
      ];
    });
    assert.deepEqual([scrolled, long], [false, true]);
    assert.ok(await list.evaluate((d) => d.scrollWidth <= d.clientWidth), 'it scrolls sideways');
    const [wide, room] = await list.locator('.shortcut-list').evaluate((el) => [el.scrollWidth, el.clientWidth]);
    assert.ok(wide <= room, `the lists take ${wide} px of ${room}`);
    // Each "Strg Y" on one line.
    const lines = await list.evaluate((d) => {
      const out = [];
      const walk = document.createTreeWalker(d, NodeFilter.SHOW_TEXT);
      while (walk.nextNode())
        for (const m of walk.currentNode.data.matchAll(/(?:Strg|⌘)\s\S/g)) {
          const r = document.createRange();
          r.setStart(walk.currentNode, m.index);
          r.setEnd(walk.currentNode, m.index + m[0].length);
          out.push(new Set([...r.getClientRects()].map((b) => Math.round(b.top))).size);
        }
      return out;
    });
    assert.ok(lines.length > 1 && lines.every((n) => n === 1), String(lines));
  });

test('a chart drawn again narrower stays within its frame, also with less motion (#653)', async (t) => {
  const { page } = await open(t, 'physics', { url: null, viewport: { width: 1280, height: 900 } });
  await page.waitForSelector('#run-chart svg.chart');
  // Every frame from the window's change until a few after the chart is drawn again (120 at most): how
  // far a line leaves it, and whether it was drawn again.
  await page.evaluate(() => {
    const svg = document.querySelector('#run-chart svg.chart');
    const was = svg.viewBox.baseVal.width;
    window.past = new Promise((done) => {
      let left = 5;
      let frames = 0;
      let most = -Infinity;
      const look = () => {
        const edge = svg.getBoundingClientRect().right;
        if (svg.viewBox.baseVal.width !== was) left--;
        for (const p of svg.querySelectorAll('path')) most = Math.max(most, p.getBoundingClientRect().right - edge);
        if (left && ++frames < 120) requestAnimationFrame(look);
        else done({ most, again: !left });
      };
      look();
    });
  });
  await page.setViewportSize({ width: 725, height: 900 });
  const { most, again } = await page.evaluate(() => window.past);
  assert.ok(again, 'the chart was not drawn again');
  assert.ok(most < 1, `a line runs ${most} px past its chart`);
});

// On a window between a phone and a wide screen, in German: what runs past its card, and charts drawn
// smaller than their size.
const past = (page) =>
  page.evaluate(() => {
    const out = [];
    for (const card of document.querySelectorAll('#view :is(.card, .place-card)')) {
      const edge = card.getBoundingClientRect().right;
      for (const el of card.querySelectorAll('*'))
        if (!el.closest('svg') && el.checkVisibility() && el.getBoundingClientRect().right > edge)
          out.push((el.innerText || el.tagName).trim());
    }
    for (const c of document.querySelectorAll('#view svg.chart'))
      if (c.getBoundingClientRect().width < c.viewBox.baseVal.width - 1) out.push(`chart ${c.viewBox.baseVal.width}`);
    return out;
  });

for (const hash of ['design', 'physics', 'quality'])
  test(`${hash}: cards side by side only where each has room for its chart and buttons (#653)`, async (t) => {
    for (const width of [822, 960, 1100]) {
      const { page } = await open(t, hash, { url: null, lang: 'de', viewport: { width, height: 900 } });
      await page.waitForSelector('#view svg.chart');
      assert.deepEqual(await past(page), [], `${width} px`);
      await page.context().close();
    }
  });

test('Plant: a long state takes a second line within its machine’s tile (#653)', async (t) => {
  for (const width of [822, 1100]) {
    const { page } = await open(t, 'plant/line-2', { url: null, lang: 'de', viewport: { width, height: 900 } });
    await page.waitForSelector('.place-card .badge');
    assert.deepEqual(await past(page), [], `${width} px`);
    await page.context().close();
  }
});

test('a machine’s way to its past jobs stands beside Refresh and gives its head no more height (#654)', async (t) => {
  // The sample's DC-03, and a machine with a longer name on a site.
  const places = [
    ['plant/dc-03', { url: null }, [320, 390, 640, 1024, 1280]],
    ['plant/cell-dc01', {}, [320, 390, 1024, 1280, 1366]],
  ];
  const cases = places.flatMap(([hash, at, widths]) =>
    ['en', 'de'].flatMap((lang) => widths.map((width) => ({ hash, at, lang, width }))),
  );
  for (const { hash, at, lang, width } of cases) {
    const { page } = await open(t, hash, { ...at, lang, viewport: { width, height: 900 } });
    await page.waitForSelector('.page-head a.btn');
    const [link, refresh, wide, tall, without] = await page.evaluate(() => {
      const head = document.querySelector('.page-head');
      const link = head.querySelector('a.btn');
      const boxes = [link, head.querySelector('[data-plant-refresh]')].map((b) => b.getBoundingClientRect().toJSON());
      const wide = document.documentElement.scrollWidth;
      const tall = head.offsetHeight;
      link.remove();
      return [...boxes, wide, tall, head.offsetHeight];
    });
    const where = `${hash}, ${lang}, ${width} px`;
    assert.equal(link.top, refresh.top, where);
    const search = await page.locator('.page-head .plant-search').boundingBox();
    assert.ok(search.y < refresh.bottom && search.y + search.height > refresh.top, `the search’s row: ${where}`);
    assert.ok(link.left >= refresh.right && link.right <= width, where);
    assert.equal(wide, width, where);
    assert.equal(tall, without, where); // or what is under it would move once the place is known
    await page.context().close();
  }
});

test('Maintenance history: its buttons stay within the filters in German, at any width (#653)', async (t) => {
  const { page } = await open(t, 'maintenance', { lang: 'de', viewport: { width: 1280, height: 900 } });
  await page.waitForSelector('#maintenance-filters');
  for (let width = 320; width <= 1920; width += 80) {
    await page.setViewportSize({ width, height: 900 });
    const over = await page.evaluate(() => {
      const row = document.querySelector('#maintenance-filters > .row');
      const edge = row.getBoundingClientRect().right;
      return Math.max(...[...row.children].map((b) => b.getBoundingClientRect().right - edge));
    });
    assert.ok(over < 1, `${Math.round(over)} px out at ${width} px`);
  }
});

test('the Correlation finder’s plot keeps its signs, intervals and words on a narrow card (#653)', async (t) => {
  const own = createFakeApi({ roles: { 'demo@example.com': 'admin' } });
  t.after(() => own.close());
  const url = await own.listen();
  await seedRecords(url, seedPlant(own));
  for (const width of [320, 822, 960]) {
    const { page } = await open(t, `correlate?dataset=${own.datasets[0].id}`, {
      url,
      lang: 'de',
      viewport: { width, height: 900 },
    });
    await page.click('#correlate-form [type=submit]');
    await page.waitForSelector('svg.forest');
    const plot = await page.locator('svg.forest').evaluate((svg) => {
      const box = svg.getBoundingClientRect();
      const zero = svg.querySelector('line.grid').x1.baseVal.value;
      const texts = [...svg.querySelectorAll('text')].map((x) => [x.textContent, x.getBoundingClientRect()]);
      return {
        wrong: [...svg.querySelectorAll('circle.ci')].filter((c) => {
          const d = c.querySelector('title').textContent.match(/d = ([−+]?)/)[1];
          return d && (d === '−') !== c.cx.baseVal.value < zero;
        }).length,
        longest: Math.max(...[...svg.querySelectorAll('line.ci')].map((l) => l.x2.baseVal.value - l.x1.baseVal.value)),
        out: texts.filter(([, b]) => b.left < box.left - 1 || b.right > box.right + 1).map(([x]) => x),
        met: texts.flatMap(([x, a], i) =>
          texts
            .slice(i + 1)
            .filter(([, b]) => a.left < b.right && b.left < a.right && a.top + 2 < b.bottom && b.top + 2 < a.bottom)
            .map(([y]) => `${x} | ${y}`),
        ),
      };
    });
    assert.ok(plot.longest > 30, `${width} px: the longest interval is ${plot.longest} px`);
    assert.deepEqual({ ...plot, longest: 0 }, { wrong: 0, longest: 0, out: [], met: [] }, `${width} px`);
  }
});

test('the first click on the shot chart picks that shot, wherever it falls (#653)', async (t) => {
  for (const width of [800, 1280]) {
    const { page } = await open(t, 'physics', { url: null, viewport: { width, height: 900 } });
    const chart = page.locator('#run-chart svg.chart');
    await chart.scrollIntoViewIfNeeded();
    const before = await page.inputValue('#shot');
    const box = await chart.boundingBox();
    // As a person does: the pointer comes to a place, and presses there, on the line that shows it.
    await page.mouse.move(box.x + box.width * 0.6, box.y + box.height / 2, { steps: 4 });
    await chart.locator('.crosshair line').waitFor({ state: 'attached' });
    const x = await chart.locator('.crosshair line').evaluate((l) => l.getBoundingClientRect().left);
    await page.mouse.move(x, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.up();
    await page.waitForFunction((was) => document.querySelector('#shot').value !== was, before, { timeout: 5000 });
  }
});

test('charts keep their size when a small change of the window, or the narrow menu, changes their place (#653)', async (t) => {
  const { page } = await open(t, 'physics', { url: null, viewport: { width: 1280, height: 900 } });
  const fits = () =>
    page.waitForFunction(
      () =>
        [...document.querySelectorAll('#view [data-fit]')].every((box) => {
          const svg = box.querySelector('svg.chart');
          return Math.abs(svg.getBoundingClientRect().width - svg.viewBox.baseVal.width) < 1.5;
        }),
      null,
      { timeout: 5000 },
    );
  const pressures = () => page.locator('[data-fit="pressures"] svg').evaluate((c) => c.viewBox.baseVal.width);
  // Once the page has its new width, and the time a change takes to settle (200 ms) is over.
  const room = () => page.locator('main').evaluate((m) => m.clientWidth);
  const before = await room();
  await page.click('[data-nav-rail]');
  await page.waitForFunction(
    (was) => {
      const now = document.querySelector('main').clientWidth;
      const still = now > was && now === window.lastRoom;
      window.lastRoom = now;
      return still;
    },
    before,
    { polling: 100 },
  );
  await page.waitForTimeout(400);
  await fits();
  // In steps too small to draw the page again, across the width where two charts no longer stand side by side.
  let widest = 0;
  let narrowest = Infinity;
  for (let width = 700; width >= 580; width -= 30) {
    await page.setViewportSize({ width, height: 900 });
    await page.waitForTimeout(400); // once the change has settled (200 ms)
    await fits();
    widest = Math.max(widest, await pressures());
    narrowest = Math.min(narrowest, await pressures());
  }
  assert.ok(widest > narrowest * 1.5, `from ${narrowest} to ${widest}: the columns changed`);
});

// Assigned to someone with a long name, and some resolved: every column holds something.
async function longWarnings(t) {
  const own = createFakeApi({ roles: { 'demo@example.com': 'admin' }, timezone: 'Europe/Berlin' });
  const url = await own.listen();
  t.after(() => own.close());
  const { warningIds } = seedPlant(own, { detectors: 6, events: 12 });
  const act = (id, action, more) =>
    fetch(`${url}/sites/${SITE}/warnings/${id}/${action}`, {
      method: 'POST',
      headers: AS,
      body: JSON.stringify({ note: '', ...more }),
    });
  const done = await act(warningIds[1], 'resolve', { outcome: 'true_alarm' });
  assert.ok(done.ok, await done.text());
  return { url, open: warningIds[0] };
}

// How far (0 to 255) the pixel that differs most is in one picture from the other.
const furthest = (page, ...pictures) =>
  page.evaluate(
    async (all) => {
      const [a, b] = await Promise.all(
        all.map(async (src) => {
          const img = new Image();
          img.src = `data:image/png;base64,${src}`;
          await img.decode();
          const canvas = new OffscreenCanvas(img.width, img.height).getContext('2d');
          canvas.drawImage(img, 0, 0);
          return canvas.getImageData(0, 0, img.width, img.height).data;
        }),
      );
      return a.reduce((most, v, i) => Math.max(most, Math.abs(v - b[i])), 0);
    },
    pictures.map((p) => p.toString('base64')),
  );

test('Warnings: every column is within the list from 1280 px, beside an open warning too; below, a shadow says there is more until the end (#653)', async (t) => {
  const { url, open: id } = await longWarnings(t);
  let scrolled = 0;
  for (const lang of ['de', 'en'])
    for (const width of [960, 1100, 1280, 1366, 1440])
      for (const hash of ['warnings?show=all', `warnings?show=all&warning=${id}`]) {
        const { page } = await open(t, hash, { url, lang, viewport: { width, height: 800 } });
        await page.waitForSelector(hash.includes('&') ? '[data-warning].sel' : '[data-warning]');
        const frame = page.locator('.table-frame:has([data-warning])');
        const out = () => frame.evaluate((f) => f.scrollWidth - f.clientWidth);
        const what = `${hash.includes('&') ? 'beside' : 'alone'}, ${lang}, ${width} px`;
        if (hash.includes('&') || width >= 1280) assert.equal(await out(), 0, `${what}: columns out of sight`);
        else if (await out()) {
          // Narrow enough, they don't all fit. What the shadow changes: how it looks with its own background and without.
          const shadow = async () => {
            const { x, y, width: w, height } = await frame.boundingBox();
            const clip = { x: x + w - 12, y: y + 60, width: 10, height: Math.min(height, 800 - y) - 70 };
            const shown = await page.screenshot({ clip });
            await frame.evaluate((f) => (f.style.background = 'none'));
            const plain = await page.screenshot({ clip });
            await frame.evaluate((f) => (f.style.background = ''));
            return furthest(page, shown, plain);
          };
          await frame.scrollIntoViewIfNeeded();
          await page.evaluate(() => scrollTo(0, document.querySelector('.table-frame').offsetTop - 100));
          scrolled++;
          assert.ok((await shadow()) >= 15, `${what}: nothing says there is more`);
          await frame.evaluate((f) => (f.scrollLeft = f.scrollWidth));
          assert.ok((await shadow()) < 5, `${what}: a shadow where there is no more`);
        }
        await page.context().close();
      }
  assert.ok(scrolled > 0, 'no list was too narrow: the shadow was never looked at');
});

test('Warnings: a tag breaks after a dot, a dash or an underscore, a date stays on one line; any word beside a record (#653)', async (t) => {
  const { url, open: id } = await longWarnings(t);
  // The lines an element's words take, in order.
  const lines = (el) => {
    const found = [];
    const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    for (let node = walk.nextNode(); node; node = walk.nextNode())
      for (let i = 0; i < node.length; i++) {
        const range = document.createRange();
        range.setStart(node, i);
        range.setEnd(node, i + 1);
        const { bottom } = range.getBoundingClientRect();
        if (found.at(-1)?.bottom !== bottom) found.push({ bottom, text: '' });
        found.at(-1).text += node.data[i];
      }
    return found.map((l) => l.text);
  };
  for (const width of [700, 960, 1100, 1279, 1280, 1366]) {
    const { page } = await open(t, 'warnings?show=all', { url, lang: 'de', viewport: { width, height: 800 } });
    await page.waitForSelector('[data-warning]');
    const tags = [];
    for (const el of await page.locator('[data-warning] .mono').all()) tags.push(await el.evaluate(lines));
    assert.ok(
      tags.some((l) => l.slice(0, -1).some((line) => /[._]$/.test(line))),
      `no tag breaks at a dot or an underscore at ${width} px`,
    );
    for (const tag of tags) {
      for (const line of tag.slice(0, -1)) assert.match(line, /[-._]$/, `${tag.join(' | ')} at ${width} px`);
      assert.ok(tag.at(-1).length > 1, `${tag.join(' | ')} at ${width} px`);
    }
    const dates = [];
    for (const el of await page.locator('[data-warning] td', { hasText: /20\d\d, \d\d:/ }).all())
      dates.push(await el.evaluate(lines));
    assert.ok(dates.length > 0);
    for (const date of dates) assert.equal(date.length, 1, `${date.join(' | ')} at ${width} px`);
    await page.context().close();
  }
  const { page } = await open(t, `warnings?warning=${id}`, { url, viewport: { width: 960, height: 800 } });
  await page.waitForSelector('[data-warning].sel');
  const over = await page.locator('.table-frame').evaluate((f) => {
    f.querySelector('[data-warning] .small.soft').textContent = 'Druckgießmaschinenbedienungsanleitungsverzeichnis';
    return f.scrollWidth - f.clientWidth;
  });
  assert.equal(over, 0);
});

test('on a phone a batch table that couldn’t be read says so, below the list (#653)', async (t) => {
  const own = createFakeApi({ roles: { 'demo@example.com': 'engineer' } });
  const url = await own.listen();
  t.after(() => own.close());
  seedPlant(own, { detectors: 1, events: 1 });
  const id = '00000000-0000-4000-8000-00000000d653';
  own.failNext('GET', /\/datasets\/[^/]+$/, 500, 'It broke');
  const { page } = await open(t, `correlate?dataset=${id}`, { url, viewport: { width: 390, height: 844 } });
  await page.locator('[data-dataset-retry]').waitFor(); // in sight, not only there
  const [list, error] = await page.locator('.split > .card').all();
  assert.ok((await error.boundingBox()).y > (await list.boundingBox()).y);
});

test('on a phone a linked batch table is shown when the list above it is refused, and after Try again (#653)', async (t) => {
  const own = createFakeApi({ roles: { 'demo@example.com': 'engineer' } });
  const url = await own.listen();
  t.after(() => own.close());
  const [id] = batchTables(own, 1);
  own.failNext('GET', /\/datasets$/, 500, 'It broke');
  const { page } = await open(t, `correlate?dataset=${id}`, { url, viewport: { width: 390, height: 844 } });
  await page.waitForSelector('[data-dataset-list] .empty-state, [data-dataset-list] [role=alert]');
  await page.waitForSelector('[data-analysis]'); // in sight
  await page.click('[data-dataset-list] button');
  await page.waitForSelector(`[data-dataset="${id}"].sel`);
  await page.waitForSelector('[data-analysis]');
});

// `n` batch tables on the site; their ids.
function batchTables(own, n) {
  const columns = [
    { name: 'speed', kind: 'number' },
    { name: 'ng', kind: 'bool' },
  ];
  const rows = Array.from({ length: 20 }, (_, i) => ({ speed: i, ng: i % 5 === 0 }));
  for (let i = 0; i < n; i++)
    own.datasets.push({
      id: `00000000-0000-4000-8000-0000000065${10 + i}`,
      name: `Batches ${10 + i}`,
      description: '',
      columns,
      rows,
      created_by: 'maria',
      created_at: new Date().toISOString(),
    });
  return own.datasets.map((d) => d.id);
}

test('the correlation finder keeps the reader’s place while its list is read again, after an upload or a deletion (#653)', async (t) => {
  // Where the page is, and how far up it went since `watch`.
  const watch = (page) =>
    page.evaluate(() => {
      window.top = window.least = scrollY;
      const each = () => {
        window.least = Math.min(window.least, scrollY);
        requestAnimationFrame(each);
      };
      each();
      return scrollY;
    });
  const least = (page) => page.evaluate(() => window.least);
  const settled = async (page) => {
    for (let was = null, now = await page.evaluate(() => scrollY); was !== now;) {
      await page.waitForTimeout(300);
      [was, now] = [now, await page.evaluate(() => scrollY)];
    }
  };
  for (const width of [390, 768, 1280])
    for (const late of [0, 1500])
      for (const linked of [true, false]) {
        const what = `${width} px, the list ${late ? 'late' : 'at once'}, ${linked ? 'a' : 'no'} table open`;
        const own = createFakeApi({ roles: { 'demo@example.com': 'engineer' } });
        const url = await own.listen();
        t.after(() => own.close());
        const ids = batchTables(own, 24);
        const { page } = await open(t, `correlate${linked ? `?dataset=${ids[0]}` : ''}`, {
          url,
          viewport: { width, height: 700 },
        });
        await page.waitForSelector(`[data-dataset="${ids.at(-1)}"]`);
        if (linked) await page.waitForSelector('[data-analysis]');
        // An upload: the form stays, or goes up as the new table under it comes into view; beside the
        // list, the page goes to the table.
        const csv = `speed,ng\n${Array.from({ length: 20 }, (_, i) => `${i},${i % 5 === 0}`).join('\n')}`;
        await page.setInputFiles('#dataset-form [name=file]', {
          name: 'new.csv',
          mimeType: 'text/csv',
          buffer: Buffer.from(csv),
        });
        await page.waitForSelector('[data-chosen-file]');
        const send = page.locator('#dataset-form button[type=submit]');
        await send.evaluate((b) => b.scrollIntoView({ block: 'center' }));
        const from = await watch(page);
        assert.ok(from > 500, what);
        if (late) own.slowNext('GET', /\/datasets$/, late);
        await send.click();
        await page.waitForSelector('[data-analysis] h2:text-is("new")');
        await page.waitForSelector('[data-dataset].sel:has-text("new")');
        await settled(page);
        // The line with the chosen file goes from the form: no further up than that.
        if (width < 960)
          assert.ok((await least(page)) >= from - 60, `${what}: from ${from} up to ${await least(page)}`);
        const box = await page.locator('[data-analysis]').boundingBox();
        // Its name and first fields, at least, between the top bar and the window's end.
        assert.ok(box.y > 52 && box.y + 150 < 700, `${what}: the new table is at ${box.y}`);
        if (width > 959) {
          await page.context().close();
          continue;
        }

        // Its deletion, undone and then sent: the list stays where it is.
        for (const undo of [true, false]) {
          await page.locator('[data-delete-dataset]').click();
          await page.waitForSelector('[data-analysis]', { state: 'detached' });
          const after = await watch(page);
          assert.ok(after > 500, `${what}: deleted, at ${after}`);
          if (undo) await page.click('.toast-item:has-text("new") button:text-is("Undo")');
          else {
            if (late) own.slowNext('GET', /\/datasets$/, late);
            const read = page.waitForResponse((r) => r.request().method() === 'GET' && /\/datasets$/.test(r.url()));
            await page.click(
              '.toast-item:has-text("deleted") [data-toast-close], .toast-item:has-text("deleted") .toast-close',
            );
            await read;
          }
          if (undo) await page.waitForSelector('[data-analysis]');
          await settled(page);
          assert.equal(await page.locator('[data-dataset]:has-text("new")').count(), undo ? 1 : 0, what);
          assert.ok(
            (await least(page)) >= after - 1,
            `${what}: ${undo ? 'undone' : 'sent'}, ${after} up to ${await least(page)}`,
          );
        }
        await page.context().close();
      }
});

test('the correlation finder’s list: a table deleted stays away, a refused upload keeps the list and says so at the form (#653)', async (t) => {
  const own = createFakeApi({ roles: { 'demo@example.com': 'engineer' } });
  const url = await own.listen();
  t.after(() => own.close());
  const ids = batchTables(own, 24);
  const { page } = await open(t, `correlate?dataset=${ids[1]}`, { url, viewport: { width: 390, height: 700 } });
  await page.waitForSelector('[data-analysis]');
  await page.waitForSelector(`[data-dataset="${ids[1]}"]`);
  // The fewest and the most rows drawn from here on, and whether `id`'s was among them.
  const watch = (id) =>
    page.evaluate((id) => {
      const list = () => document.querySelectorAll('[data-dataset]');
      const seen = (window.seen = { least: list().length, most: list().length, back: false });
      window.watching?.disconnect();
      window.watching = new MutationObserver(() => {
        seen.least = Math.min(seen.least, list().length);
        seen.most = Math.max(seen.most, list().length);
        seen.back ||= [...list()].some((el) => el.dataset.dataset === id);
      });
      window.watching.observe(document.querySelector('#view'), { childList: true, subtree: true, attributes: true });
    }, id);

  // Deleted and sent, the list read again slowly, and the page drawn meanwhile.
  await page.click('[data-delete-dataset]');
  await page.waitForSelector(`[data-dataset="${ids[1]}"]`, { state: 'detached' });
  await watch(ids[1]);
  const read = own.holdNext('GET', /\/datasets$/);
  await page.click('.toast-item:has-text("deleted") .toast-close');
  await read.arrived;
  await page.click(`[data-dataset="${ids[2]}"]`);
  await page.waitForSelector('[data-analysis] h2:text-is("Batches 12")');
  assert.deepEqual(await page.evaluate(() => window.seen), { least: 23, most: 23, back: false });
  read.release();

  // An upload refused for its name, the list read again slowly.
  await page.setInputFiles('#dataset-form [name=file]', {
    name: 'new.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from('speed,ng\n1,true\n2,false'),
  });
  await page.fill('#dataset-form [name=name]', 'Batches 15');
  await watch('');
  const again = own.holdNext('GET', /\/datasets$/);
  const focused = () => page.evaluate(() => document.activeElement.className);
  await page.click('#dataset-form button[type=submit]');
  await again.arrived;
  await page.waitForSelector('#dataset-form [name=name][aria-invalid=true]');
  assert.equal(await focused(), 'error-summary');
  again.release();
  await page.waitForTimeout(300); // drawn again with the answer
  assert.deepEqual(await page.evaluate(() => window.seen), { least: 23, most: 23, back: false });
  assert.equal(await focused(), 'error-summary');
  // Its link leads to the name.
  await page.keyboard.press('Tab');
  await page.keyboard.press('Enter');
  assert.equal(await page.evaluate(() => document.activeElement.name), 'name');
});

test('on a phone a long name takes at most three lines of the top bar, within it; the page has it whole (#653)', async (t) => {
  const own = createFakeApi({ roles: { 'demo@example.com': 'admin' } });
  const url = await own.listen();
  t.after(() => own.close());
  const id = seedPlant(own, { detectors: 4, events: 8 }).warningIds[0];
  const machine = 'Cold-chamber die-casting machine DC-07 with its furnace, spray robot and trimming press';
  own.commitAs(
    'maria',
    [{ kind: 'addNode', node: { id: 'dc7', type: 'Machine', label: machine, props: {} } }],
    'Add DC-07',
  );
  for (const width of [320, 390])
    for (const [hash, name, heading, inBar] of [
      [`warnings?warning=${id}`, 'Cold-chamber die-casting machine DC-01', '.split-record', 'Warnings'],
      ['plant/dc7', machine, '#view h1', 'Plant'], // its heading has the name (#687)
    ]) {
      const { page } = await open(t, hash, { url, viewport: { width, height: 800 } });
      await page.waitForSelector(`#crumbs b:has-text("${inBar ?? name}")`);
      await page.waitForSelector(`${heading}:has-text("${name}")`);
      const onPage = await page.locator(heading).evaluate((el) => {
        const { width, height } = el.getBoundingClientRect();
        const cut = getComputedStyle(el).clipPath !== 'none' || el.scrollWidth > el.clientWidth;
        return { text: el.innerText, seen: !cut && width > 50 && height > 15 }; // clipped words are text too
      });
      assert.ok(onPage.seen && onPage.text.includes(name), `${name} isn’t whole on its page at ${width} px`);
      const { lines, above, below } = await page.locator('#crumbs b').evaluate((b) => {
        const words = document.createRange();
        words.selectNodeContents(b);
        const tops = [...new Set([...words.getClientRects()].map((r) => Math.round(r.top)))];
        const frame = b.getBoundingClientRect();
        const bar = document.querySelector('.topbar').getBoundingClientRect();
        const item = b.parentElement.getBoundingClientRect();
        return {
          lines: tops.filter((y) => y < frame.bottom - 2).length,
          above: item.top - bar.top,
          below: bar.bottom - item.bottom,
        };
      });
      assert.ok(lines <= 3, `${name}: ${lines} lines at ${width} px`);
      assert.ok(above >= 4 && below >= 4, `${above} px above, ${below} px below at ${width} px`);
      await page.context().close();
    }
});

test('an event’s kind is a German word on Warning performance and Signals; the CSV keeps the code (#653)', async (t) => {
  const { page } = await open(t, 'performance', { lang: 'de' });
  const events = page.locator('.card:has(> h2:text-is("Ereignisse"))');
  await events.waitFor();
  const kinds = await events.locator('tbody tr td:nth-child(3)').allInnerTexts();
  assert.deepEqual([...new Set(kinds)].sort(), ['Ausschuss', 'Stillstand']);
  const own = createFakeApi({ roles: { 'demo@example.com': 'admin' } });
  const url = await own.listen();
  t.after(() => own.close());
  own.addSignals([
    { tag: 'mes.dc1.downtime', event_kind: 'downtime', asset: 'DC-01' },
    { tag: 'mes.dc1.quality', event_kind: 'other' },
    { tag: 'mes.dc1.scrap', event_kind: 'scrap' },
  ]);
  const signals = (await open(t, 'signals', { url, lang: 'de' })).page;
  await signals.waitForSelector('[data-event-badge]');
  assert.deepEqual(await signals.locator('[data-event-badge]').allInnerTexts(), [
    'Stillstandsereignisse · DC-01',
    'andere Ereignisse',
    'Ausschussereignisse',
  ]);
  const [file] = await Promise.all([
    signals.waitForEvent('download'),
    signals.click('button:has-text("CSV exportieren")'),
  ]);
  const csv = await readFile(await file.path(), 'utf8');
  assert.match(csv, /^mes\.dc1\.downtime,downtime,DC-01,/m);
});

test('on a phone no letter of a name in the top bar is cut, nor a piece of a further line shown (#653)', async (t) => {
  // Words of its own in the page's own top bar: umlauts in the first line, tails in the last; the last too long.
  const names = [
    'Ägypten jßg',
    'Übung jpyßg',
    'dc01-charge.sag',
    'Änderungsprüfungen',
    'Druckguss Halle 2 Zelle Übergabe',
    'Hydraulikstation der Übergabe Öl Ost',
    'ÄÜÖ'.repeat(30),
  ];
  for (const width of [320, 390])
    for (const deviceScaleFactor of [1, 2, 3]) {
      const { page } = await open(t, 'signals', { viewport: { width, height: 700 }, deviceScaleFactor });
      await page.waitForSelector('#view h1');
      await page.addStyleTag({ content: '* { transition: none !important; animation: none !important; }' });
      const item = page.locator('#crumbs li:last-child');
      const b = item.locator('b');
      const style = (css) => b.evaluate((el, [k, v]) => (el.style[k] = v), css);
      for (const font of ['Inter', 'DejaVu Sans'])
        for (const name of names) {
          await b.evaluate((el, text) => (el.textContent = text), name);
          await b.evaluate((el, family) => (el.style.cssText = `font-family: "${family}"`), font);
          const what = `${name.slice(0, 20)} at ${width} px, ${deviceScaleFactor}×, in ${font}`;
          const shown = await item.screenshot();
          // Too long: nothing in the last pixel, where the next line's dots would be. Else: whole.
          const many = await b.evaluate((el) => {
            const words = document.createRange();
            words.selectNodeContents(el);
            return new Set([...words.getClientRects()].map((r) => Math.round(r.top))).size > 2;
          });
          await style(many ? ['clipPath', 'inset(0 0 1px 0)'] : ['overflow', 'visible']);
          const off = await furthest(page, shown, await item.screenshot());
          assert.ok(off < 40, `${what}: ${off}`);
        }
      await page.context().close();
    }
});

test('the Copilot’s question box stands at the foot of the screen, with and without a conversation (#687)', async (t) => {
  for (const size of [{ width: 1280, height: 800 }, { width: 768, height: 1024 }, PHONE.viewport]) {
    const { page } = await open(t, 'chat', { url: null, viewport: size });
    await page.waitForSelector('#composer');
    await settled(page);
    const foot = () =>
      page.evaluate(() => {
        const under = innerHeight - document.querySelector('#composer').getBoundingClientRect().bottom;
        return { under, more: document.documentElement.scrollHeight - innerHeight };
      });
    const check = async (when) => {
      const { under, more } = await foot();
      assert.ok(under >= 8 && under <= 24, `${size.width}, ${when}: ${under} px under the box`);
      assert.ok(more <= 0, `${size.width}, ${when}: the page scrolls by ${more} px`);
    };
    await check('no question yet');
    for (const n of [1, 2, 3]) {
      await page.locator('[data-q]').first().click();
      await page.waitForFunction((n) => document.querySelectorAll('.msg.bot').length === n, n);
    }
    await check('three answers');

    // A tall note above, the API out of reach: whole, its button not under the questions.
    const { page: down } = await open(t, 'chat', { url: 'http://127.0.0.1:9', viewport: size });
    await down.waitForSelector('.chat-note [data-reconnect]');
    const { inner, chat, box, end } = await down.evaluate(() => {
      const note = document.querySelector('.chat-note');
      return {
        inner: note.lastElementChild.getBoundingClientRect().bottom,
        chat: document.querySelector('.chat').getBoundingClientRect().top,
        box: document.querySelector('#composer').getBoundingClientRect().bottom + scrollY,
        end: document.documentElement.scrollHeight,
      };
    });
    assert.ok(inner <= chat + 1, `${size.width}: the note ends at ${inner}, the questions start at ${chat}`);
    assert.ok(end - box >= 8, `${size.width}: ${end - box} px under the box`);
  }
});

test('on a short screen the Copilot’s head and notice keep their room, whatever the notice, after a question too (#687)', async (t) => {
  const locked = createFakeApi({ oidc: true, requireSignIn: true });
  const lockedUrl = await locked.listen();
  t.after(() => locked.close());
  for (const [what, url] of [
    ['not set up', api],
    ['signed out', lockedUrl],
    ['out of reach', 'http://127.0.0.1:9'],
  ])
    for (const viewport of [
      { width: 390, height: 600 },
      { width: 844, height: 390 },
    ]) {
      const { page } = await open(t, 'chat', { url, viewport });
      await page.waitForSelector('.chat-note > *');
      await settled(page);
      const inOrder = async (when) => {
        const over = await page.evaluate(() => {
          const parts = ['.page-head', '.chat-note', '.chat'].map((s) => document.querySelector(s));
          const at = parts.map((el) => el.getBoundingClientRect());
          return [
            ...parts.slice(0, 2).filter((el) => el.scrollHeight > el.clientHeight + 1),
            ...parts.slice(0, 2).filter((el, i) => at[i].bottom > at[i + 1].top + 0.5),
          ].map((el) => el.className);
        });
        assert.deepEqual(over, [], `${what}, ${viewport.width} × ${viewport.height}, ${when}`);
      };
      await inOrder('opened');
      const ask = page.locator('[data-q]').first();
      if (await ask.count()) {
        await ask.click();
        await page.waitForSelector('.msg.bot');
        await settled(page);
        await inOrder('a question asked');
      }
      await page.context().close();
    }
});

test('the whole menu fits a laptop’s screen; with a server’s pages too, Settings and Help stay in sight (#687)', async (t) => {
  for (const lang of ['en', 'de'])
    for (const [url, height] of [
      [null, 720],
      [null, 800],
      [api, 720],
      [api, 800],
    ]) {
      const { page } = await open(t, 'signals', { url, lang, viewport: { width: 1280, height } });
      await page.waitForSelector('#nav a[href="#/help"]');
      await settled(page);
      const at = `${lang}, ${url ? 'with' : 'without'} a server, ${height} px high`;
      const menu = page.locator('#sidebar');
      if (!url) assert.equal(await menu.evaluate((m) => m.scrollHeight <= m.clientHeight), true, at);
      for (const scrolled of [0, 1000]) {
        await menu.evaluate((m, y) => (m.scrollTop = y), scrolled);
        const user = await box(page, '#user');
        for (const id of ['settings', 'help']) {
          const link = page.locator(`#nav .apart a[href="#/${id}"]`);
          const { top, bottom, height: tall } = await box(page, `#nav .apart a[href="#/${id}"]`);
          assert.ok(top > 0 && bottom <= user.top && tall >= 24, `${id}: ${at}`);
          await link.click({ trial: true }); // nothing over it
        }
      }
      // A page's link reached by Tab isn't behind them.
      await menu.evaluate((m) => (m.scrollTop = 0));
      const last = page.locator('#nav .nav-section:not(.apart) a.nav-link:visible').last();
      await last.focus();
      assert.ok((await last.boundingBox()).y < (await box(page, '#nav .apart')).top - 20, `the last page: ${at}`);
      await page.context().close();
    }
});

test('the menu opens at the page shown, clear of its foot; folded or scrolled since, it stays (#687)', async (t) => {
  for (const url of [null, api])
    for (const id of ['documents', 'import', 'home']) {
      const { page } = await open(t, id, { url, viewport: { width: 1280, height: 620 } });
      await page.waitForSelector('#nav [aria-current="page"]');
      await settled(page);
      const row = await box(page, '#nav [aria-current="page"]');
      const foot = await box(page, '#nav .apart');
      assert.ok(row.top >= 0 && row.bottom <= foot.top - 11, `${id}, ${url ? 'with' : 'without'} a server`);
      // A count that comes late makes its row no taller, which would push the one shown under the foot.
      const tall = await page
        .locator('#nav .nav-section:not(.apart) .nav-link')
        .evaluateAll((all) => [...new Set(all.map((a) => a.offsetHeight).filter(Boolean))]); // not the folded ones
      assert.equal(tall.length, 1, `rows of ${tall.join(' and ')} px`);
      // Drawn again on the same page, the menu is left where it was put.
      await page.locator('#sidebar').evaluate((m) => (m.scrollTop = 7));
      await page.evaluate(() => document.dispatchEvent(new Event('tiles:views')));
      await settled(page);
      assert.equal(await page.locator('#sidebar').evaluate((m) => m.scrollTop), 7, id);
      await page.context().close();
    }
});

test('the menu scrolled for a page low in it goes back up for one higher up, on a phone too (#687)', async (t) => {
  for (const url of [null, api])
    for (const [width, height] of [
      [1280, 600],
      [1280, 720],
      [390, 664],
    ]) {
      const { page } = await open(t, 'documents', { url, viewport: { width, height } });
      for (const id of ['documents', 'home', 'apps', 'chat', 'documents', 'plant', 'documents', 'shopfloor']) {
        const at = `${id} at ${width}x${height}, ${url ? 'with' : 'without'} a server`;
        await page.evaluate((to) => (location.hash = `#/${to}`), id);
        await page.waitForSelector(`#nav [data-key="nav-menu-${id}"] [aria-current="page"]`, { state: 'attached' });
        await settled(page);
        if (width < 821) await page.click('#menu');
        await settled(page);
        const row = await box(page, '#nav .nav-section:not(.apart) [aria-current="page"]');
        const foot = await box(page, '#nav .apart');
        assert.ok(row.top >= 0 && row.bottom <= foot.top - 11, `${at}: ${row.top} to ${row.bottom}, foot ${foot.top}`);
        if (width < 821) await page.keyboard.press('Escape');
      }
      await page.context().close();
    }
});

test('each opening of the menu over the page shows the page’s own row, whole, as it takes the focus (#687)', async (t) => {
  for (const url of [null, api])
    for (const [width, height] of [
      [390, 700],
      [390, 500],
      [844, 390], // a phone on its side: the whole menu beside the page
      [820, 390], // the widest where it opens over the page
      [820, 620],
    ])
      for (const id of ['home', 'plant', 'documents', 'settings', 'help']) {
        const { page } = await open(t, id, { url, viewport: { width, height }, reducedMotion: 'no-preference' });
        await page.waitForSelector(`#nav [data-key="nav-menu-${id}"] [aria-current="page"]`, { state: 'attached' });
        await settled(page);
        const phone = await page.locator('#menu').isVisible();
        const inSight = async (when) => {
          const seen = await page.evaluate(() => {
            const row = document.querySelector('#nav [aria-current="page"]');
            const foot = document.querySelector('#nav .apart');
            const [at, apart] = [row.getBoundingClientRect(), foot.getBoundingClientRect()];
            const user = document.querySelector('#user').getBoundingClientRect().top;
            const stuck = !foot.contains(row) && getComputedStyle(foot).position === 'sticky';
            return {
              row: [at.top, at.bottom, stuck ? apart.top : user],
              focused: row === document.activeElement,
              scrolled: document.querySelector('#sidebar').scrollTop,
              inFoot: foot.contains(row) && getComputedStyle(foot).position === 'sticky',
            };
          });
          const [top, bottom, line] = seen.row;
          const at = `${id} at ${width}x${height}, ${url ? 'with' : 'without'} a server, ${when}`;
          // Its focus ring too.
          assert.ok(top >= 0 && bottom <= line - 3, `${at}: ${top} to ${bottom}, the foot at ${line}`);
          if (phone) assert.equal(seen.focused, true, at);
          return seen;
        };
        if (!phone) await inSight('as the page opens');
        else
          for (const left of [null, 0, 9999]) {
            if (left !== null) await page.locator('#sidebar').evaluate((m, to) => (m.scrollTop = to), left);
            await page.keyboard.press('Escape');
            // In the click itself, before a frame is drawn: it slides in as it stays.
            await page.evaluate(() => document.querySelector('#menu').click());
            const first = await inSight(`opened, left at ${left}`);
            // A row of the foot that stays is in sight as it is: the rest isn't scrolled for it.
            if (first.inFoot && !left)
              assert.equal(first.scrolled, 0, `${id} at ${width}x${height}, left at ${left}: scrolled for nothing`);
            await settled(page);
            const later = await inSight('a moment later');
            assert.equal(later.scrolled, first.scrolled, `${id}: nothing moves as it slides in`);
          }
        await page.context().close();
      }
});

test('the theme switch in a phone’s menu is as tall as its words need, however low the window (#687)', async (t) => {
  const heights = [];
  for (const height of [1200, 700, 500, 320]) {
    const { page } = await open(t, 'help', { url: null, viewport: { width: 390, height } });
    await page.click('#menu');
    heights.push((await page.locator('.nav-theme').boundingBox()).height);
  }
  assert.ok(heights[0] >= 30, String(heights)); // the words and the room around them
  assert.deepEqual(heights, Array(4).fill(heights[0]));
});

// On its own, as the app draws both at once: the top bar's name can stay as the page's heading changes.
test('whether the page shows its name is asked again once its heading is another (#687)', async (t) => {
  const source = stripTypeScriptTypes(readFileSync(new URL('../js/lib/crumbs.ts', import.meta.url), 'utf8'));
  const page = await browser.newPage();
  t.after(() => page.close());
  await page.setContent(
    '<nav id="crumbs"><ol><li><a href="#/">Home</a></li><li><b>Plant</b></li></ol></nav><main id="view"><div class="page-head"><h1></h1></div></main>',
  );
  await page.addScriptTag({
    content: `${source.replace(/^import .*$/gm, '').replace(/^export /gm, '')}\nwindow.nameInBar = nameInBar;`,
  });
  const shown = (heading) =>
    page.evaluate((heading) => {
      document.querySelector('h1').textContent = heading;
      window.nameInBar();
      return document.body.classList.contains('name-on-page');
    }, heading);
  assert.deepEqual([await shown('Plant'), await shown('Press 7'), await shown('Plant')], [false, true, false]);
});

test('the whole map in sight, nothing lies over its nodes; zoomed in, the minimap shows where (#687)', async (t) => {
  for (const width of [1280, 820]) {
    const { page } = await open(t, 'ontology', { viewport: { width, height: 800 } });
    await page.waitForSelector('[data-canvas] [data-node]');
    await settled(page);
    const mini = page.locator('[data-minimap]');
    assert.equal(await mini.isVisible(), false, `${width} px`);
    await page.click('[data-zoom="in"]');
    await mini.waitFor();
    await page.click('[data-zoom="fit"]');
    await mini.waitFor({ state: 'hidden' });
    await page.context().close();
  }
});

test('on a phone a place’s name is there once: the page’s heading, whole, under the bar’s “Plant” (#687)', async (t) => {
  const own = createFakeApi();
  t.after(() => own.close());
  const long = 'Cold-chamber die-casting machine DC-07 with its furnace, spray robot and press';
  own.commitAs(
    'maria',
    [
      { kind: 'addNode', node: { id: 'hall', type: 'Line', label: 'Hall 2', props: {} } },
      { kind: 'addNode', node: { id: 'inside', type: 'Machine', label: long, props: {} } },
      { kind: 'addEdge', edge: { from: 'hall', to: 'inside', rel: 'contains' } },
      { kind: 'addNode', node: { id: 'loose', type: 'Machine', label: 'DC-09', props: {} } },
    ],
    'A line and two machines',
  );
  const url = await own.listen();
  for (const [lang, bar] of [
    ['en', 'Plant'],
    ['de', 'Werk'],
  ])
    for (const width of [390, 320])
      for (const [id, name, back] of [
        ['inside', long, '#/plant/hall'],
        ['loose', 'DC-09', '#/plant'],
      ]) {
        const { page } = await open(t, `plant/${id}`, { url, lang, viewport: { width, height: 800 } });
        await page.waitForSelector(`#view h1:text-is("${name}")`);
        await settled(page);
        const at = `${id}, ${width} px, ${lang}`;
        assert.equal((await page.locator('.topbar').innerText()).includes(name), false, at);
        assert.equal(await page.locator('#crumbs b').innerText(), bar, at);
        assert.equal(await page.locator('#crumbs a:visible').getAttribute('href'), back, at);
        const heading = page.locator('#view h1');
        assert.ok(
          await heading.evaluate((h) => h.offsetWidth > 50 && h.scrollWidth <= h.clientWidth && h.offsetHeight > 20),
          at,
        );
        // No hole above it, nor under a short one.
        const { top, bottom } = await box(page, '#view h1');
        assert.ok(top - (await box(page, '.topbar')).bottom < 20, at);
        assert.ok((await box(page, '#view .head-kind')).top - bottom < 12, at);
        assert.equal(await page.title(), `${name} · ${bar} · Tiles`);
        // Turned to a wide window, the bar has the trail and the name again.
        if (id === 'loose' && width === 390) {
          await page.setViewportSize({ width: 1280, height: 800 });
          await page.waitForFunction(() => !document.body.classList.contains('name-on-page'));
          assert.equal(await page.locator('#crumbs b').innerText(), name);
        }
        await page.context().close();
      }
});

test('on a phone the arrow back leads from any machine to Home, no address twice (#687)', async (t) => {
  const plant = async (...ops) => {
    const own = createFakeApi();
    t.after(() => own.close());
    own.commitAs('maria', ops, 'A plant');
    return own.listen();
  };
  const node = (id, type) => ({ kind: 'addNode', node: { id, type, label: `The ${id}`, props: {} } });
  const holds = (from, to) => ({ kind: 'addEdge', edge: { id: `${from}-${to}`, from, to, rel: 'contains' } });
  // Plant opens on the site, which has the enterprise above it.
  const site = await plant(
    node('firm', 'Enterprise'),
    node('site', 'Site'),
    node('line', 'Line'),
    node('press', 'Machine'),
    node('spare', 'Machine'),
    holds('firm', 'site'),
    holds('site', 'line'),
    holds('line', 'press'),
  );
  // It opens on a line with nothing above, or on no place at all.
  const line = await plant(node('line', 'Line'), node('press', 'Machine'), holds('line', 'press'));
  const two = await plant(node('line', 'Line'), node('hall', 'Line'), node('press', 'Machine'), holds('line', 'press'));
  for (const [url, hash, steps] of [
    [null, 'plant/dc-03', 6],
    [null, 'plant/cp-02', 3],
    [null, 'ontology', 3],
    [site, 'plant/press', 4],
    [site, 'plant/spare', 3],
    [line, 'plant/press', 2],
    [two, 'plant/press', 2],
  ]) {
    const { page } = await open(t, hash, { url, viewport: { width: 390, height: 800 } });
    if (hash === 'ontology') {
      // This browser's own plant, once something in it is changed: from a machine deep in it.
      await page.fill('#node-form [name=label]', 'Press P-77');
      await page.selectOption('#node-form [name=type]', 'Machine');
      await page.click('#node-form button[type=submit]');
      await page.waitForSelector('#commit-form');
      await page.evaluate(() => (location.hash = '#/plant/m-dc02?plant=own'));
    }
    await page.waitForSelector('#view .page-head:not(.coming) .plant-search');
    const been = [];
    for (let at = ''; at !== '#/' && been.length < 12;) {
      const arrow = page.locator('#crumbs li:nth-last-child(2) a');
      at = await arrow.getAttribute('href');
      assert.ok(!been.includes(at), `${hash}: round again at ${[...been, at].join(' ')}`);
      been.push(at);
      await arrow.click();
      await page.waitForFunction((to) => location.hash === to, at);
      await settled(page);
    }
    assert.equal(been.at(-1), '#/', hash);
    assert.ok(been.length >= steps, `${hash}: ${been.join(' ')}`);
    await page.context().close();
  }
});

test('what the line under the top bar opens stands right under it, before the buttons, as it is read (#687)', async (t) => {
  for (const hash of ['home', 'plant/dc-03'])
    for (const lang of ['en', 'de'])
      for (const width of [320, 390, 641, 768, 900, 1024, 1280]) {
        const { page } = await open(t, hash, { url: null, lang, viewport: { width, height: 800 } });
        await page.waitForSelector('.head-note');
        await settled(page);
        for (const [press, words] of [
          ['.head-about', '.head-lead'],
          ['.head-more', '.head-text'],
        ]) {
          if (!(await page.locator(press).count())) continue;
          const at = `${hash}, ${width} px, ${lang}: ${words}`;
          const buttons = await box(page, '.head-actions');
          await page.click(`${press} > summary`);
          const [line, opened, after] = [
            await box(page, '.head-note > a'),
            await box(page, words),
            await box(page, '.head-actions'),
          ];
          assert.ok(
            opened.top >= line.bottom - 1 && opened.top - line.bottom < 16,
            `${at} ${opened.top - line.bottom} px`,
          );
          // The buttons stay where they are beside the line, or come after the words.
          assert.ok(after.top === buttons.top || after.top >= opened.bottom, at);
          assert.ok(after.top >= opened.bottom || after.left >= opened.right, `${at} lie over each other`);
          await page.click(`${press} > summary`);
        }
        await page.context().close();
      }
});

test('the words of the line under the top bar stand on one baseline (#687)', async (t) => {
  for (const hash of ['warnings', 'home', 'plant/dc-03'])
    for (const lang of ['en', 'de'])
      for (const [width, sharp] of [
        [1280, 1],
        [1280, 2], // a sharp screen's letters are measured by halves of a pixel
        [1024, 1],
        [390, 2],
        [320, 2],
      ]) {
        const { page } = await open(t, hash, {
          url: null,
          lang,
          viewport: { width, height: 800 },
          deviceScaleFactor: sharp,
        });
        await page.waitForSelector('.head-note');
        await settled(page);
        const lines = await page.evaluate(() => {
          const head = document.querySelector('.page-head');
          const words = document.createTreeWalker(head, NodeFilter.SHOW_TEXT);
          const at = [];
          while (words.nextNode()) {
            const el = words.currentNode.parentElement;
            const text = document.createRange();
            text.selectNodeContents(words.currentNode);
            const { width } = text.getBoundingClientRect();
            if (!width || el.closest('h1, .head-lead, .head-text, .head-actions')) continue;
            at.push([words.currentNode.data.trim(), text]);
          }
          // An empty box in a line of text stands on its baseline.
          for (const item of at) {
            const foot = document.createElement('i');
            foot.style.display = 'inline-block';
            const line = document.createElement('span');
            item[1].surroundContents(line);
            line.append(foot);
            item[1] = foot.getBoundingClientRect().bottom;
          }
          return at;
        });
        assert.ok(lines.length >= 3, `${hash}: ${lines.length} words`);
        // Words 20 px lower are in a row of their own.
        for (const [word, y] of lines)
          for (const [other, z] of lines)
            assert.ok(
              Math.abs(y - z) < 0.5 || Math.abs(y - z) > 20,
              `${hash}, ${width} px at ${sharp}x, ${lang}: ${word} ${y}, ${other} ${z}`,
            );
        await page.context().close();
      }
});

test('letters enlarged past the top bar: a page’s name is whole on the page, never cut in two (#687)', async (t) => {
  for (const [hash, url, width, px] of [
    ['quality', null, 390, 32],
    ['maintenance', null, 390, 32],
    ['plant/cell-dc01', api, 390, 32],
    ['quality', null, 390, 26],
    ['plant/cell-dc01', api, 900, 40],
  ]) {
    const { page } = await open(t, hash, {
      url,
      viewport: { width, height: 800 },
      bypassCSP: true,
      init: `addEventListener('DOMContentLoaded', () => {
        const css = document.createElement('style');
        css.textContent = '#crumbs li > b, #crumbs li > b.small { font-size: ${px}px }'; // as a least size in Settings
        document.head.append(css);
      })`,
    });
    await page.waitForSelector('#crumbs b');
    if (url) await page.waitForSelector('#view h1:has-text("Cold-chamber")', { state: 'attached' });
    await settled(page);
    const at = `${hash} at ${width} px, letters of ${px} px`;
    const { bar, name, head } = await page.evaluate(() => {
      const rect = (s) => document.querySelector(s).getBoundingClientRect().toJSON();
      return { bar: rect('.topbar'), name: rect('#crumbs b'), head: rect('#view h1') };
    });
    assert.ok(name.top >= bar.top && name.bottom <= bar.bottom, `${at}: cut by the bar`);
    assert.ok(head.height > 15 && head.width > 50, `${at}: not on the page`);
  }
});

test('a name longer than the one before is measured as it comes, in the same page (#687)', async (t) => {
  const own = createFakeApi();
  t.after(() => own.close());
  const long = 'Cold-chamber die-casting machine DC-07 with its furnace, spray robot, trimming press and conveyor';
  own.commitAs(
    'maria',
    [
      { kind: 'addNode', node: { id: 'short', type: 'Machine', label: 'DC-09', props: {} } },
      { kind: 'addNode', node: { id: 'long', type: 'Machine', label: long, props: {} } },
    ],
    'Two machines',
  );
  const { page } = await open(t, 'plant/short', { url: await own.listen(), viewport: { width: 830, height: 800 } });
  const onPage = () => page.locator('#view h1').evaluate((h) => h.getBoundingClientRect().height > 15);
  for (const [id, name, shown] of [
    ['short', 'DC-09', false],
    ['long', long, true],
    ['short', 'DC-09', false],
  ]) {
    await page.evaluate((id) => (location.hash = `#/plant/${id}`), id);
    await page.waitForSelector(`#crumbs b:text-is("${name}")`);
    await settled(page);
    assert.equal(await onPage(), shown, name);
  }
});

test('who is signed in stays at the menu’s foot, as far from its edge as from the line above (#687)', async (t) => {
  for (const height of [900, 800, 640]) {
    const { page } = await open(t, 'preferences', { url: null, viewport: { width: 1280, height } });
    await page.waitForSelector('#user .avatar');
    await settled(page);
    const { above, below } = await page.evaluate(() => {
      const box = document.querySelector('#user').getBoundingClientRect();
      const words = document.createRange();
      words.selectNodeContents(document.querySelector('#user'));
      const { top, bottom } = words.getBoundingClientRect();
      return { above: top - box.top, below: innerHeight - bottom };
    });
    assert.ok(Math.abs(above - below) <= 2, `${height} px high: ${above} px above, ${below} px below`);
    // A page's link isn't left behind it when the keyboard reaches it.
    const last = page.locator('#nav a').last();
    await page.locator('#nav a').first().focus();
    await last.focus();
    const [link, user] = [await last.boundingBox(), await page.locator('#user').boundingBox()];
    assert.ok(link.y + link.height <= user.y, `${height} px high: the last page's link is behind it`);
  }
});

test('what a page is stands as quiet as its neighbours, and Your preferences has one line above its cards (#687)', async (t) => {
  const { page } = await open(t, 'plant', { lang: 'de' });
  await page.waitForSelector('.head-kind');
  const [kind, head] = await page.evaluate(() =>
    ['.head-kind', '.page-head'].map((s) => {
      const { color, fontWeight } = getComputedStyle(document.querySelector(s));
      return { color, fontWeight };
    }),
  );
  assert.deepEqual(kind, head);
  for (const viewport of [{ width: 1280, height: 800 }, PHONE.viewport]) {
    const { page: prefs } = await open(t, 'preferences', { url: null, viewport });
    await prefs.waitForSelector('[data-kept]');
    const [about, kept] = [
      await prefs.locator('.head-about').boundingBox(),
      await prefs.locator('[data-kept]').boundingBox(),
    ];
    assert.ok(Math.abs(about.y + about.height / 2 - kept.y - kept.height / 2) <= 3, `${viewport.width}: two lines`);
  }
});

test('what “About this page” opens stands under the line, which stays as it was (#687)', async (t) => {
  for (const width of [1280, 1920, 390]) {
    // On a phone the buttons are on a line of their own, under what is opened (the test before this one).
    const buttons = width > 640 ? ', .head-actions' : '';
    for (const [hash, url] of [
      ['', null],
      ['ontology', null],
      ['glossary', null],
      ['quality', null],
      ['maintenance', null],
      ['', api],
    ]) {
      const { page } = await open(t, hash, { url, viewport: { width, height: 900 } });
      await page.waitForSelector('.head-about');
      await settled(page);
      const line = () =>
        page.evaluate(
          (buttons) =>
            [...document.querySelectorAll(`.head-about > summary, .head-more > summary, .head-note > a${buttons}`)].map(
              (el) => Math.round(el.getBoundingClientRect().top),
            ),
          buttons,
        );
      const before = await line();
      await page.click('.head-about > summary');
      const at = `${hash || 'home'}${url ? ' with the API' : ''} at ${width} px`;
      assert.deepEqual(await line(), before, at);
      const [lead, left, foot] = await page.evaluate((buttons) => {
        const lead = document.querySelector('.head-lead').getBoundingClientRect();
        const shown = document.querySelectorAll(`.head-about > summary, .head-note > a${buttons}`);
        return [
          { left: lead.left, top: lead.top },
          document.querySelector('.page-head').getBoundingClientRect().left,
          Math.max(...[...shown].map((el) => el.getBoundingClientRect().bottom)),
        ];
      }, buttons);
      assert.ok(
        Math.abs(lead.left - left) < 1 && lead.top >= foot - 1,
        `${at}: ${JSON.stringify({ lead, left, foot })}`,
      );
      await page.context().close();
    }
  }
});

test('on a phone the line starts where its page does and stays there as its words open, clear of them (#687)', async (t) => {
  const pages = readdirSync(new URL('../js/views/', import.meta.url))
    .filter((f) => /export default/.test(readFileSync(new URL(`../js/views/${f}`, import.meta.url), 'utf8')))
    .map((f) => f.replace('.ts', ''));
  assert.ok(pages.length > 20, pages.join());
  const wrong = [];
  for (const url of [null, api])
    for (const hash of pages) {
      const { page } = await open(t, hash, { url, viewport: { width: 390, height: 800 } });
      await page.waitForSelector('#view h1');
      await settled(page);
      const line = page.locator('.page-head:has(> h1) .head-about > summary');
      if (await line.count()) {
        const top = async () => Math.round((await line.boundingBox()).y);
        const before = await top();
        await line.click();
        const at = `${hash}${url ? ' with the API' : ''}`;
        if ((await top()) !== before) wrong.push(`${at}: ${before} to ${await top()}`);
        const {
          first,
          page: edge,
          room,
        } = await page.evaluate(() => {
          const head = document.querySelector('.page-head:has(> h1)');
          const first = head.querySelector('.head-kind') ?? head.querySelector('.head-about');
          let next = head.nextElementSibling;
          while (next && !next.offsetHeight) next = next.nextElementSibling;
          // The line's last row: a wide font puts the way to one's own site on a second.
          const line = Math.max(
            ...[...head.querySelectorAll('summary, .head-note > a')].map((el) => el.getBoundingClientRect().bottom),
          );
          const words = document.createRange();
          words.selectNodeContents(head.querySelector('.head-lead'));
          return {
            first: first.getBoundingClientRect().left,
            page: next.getBoundingClientRect().left,
            room: words.getBoundingClientRect().top - line,
          };
        });
        if (Math.abs(first - edge) >= 1) wrong.push(`${at}: the line at ${first}, what is under it at ${edge}`);
        if (room < 6 || room > 10) wrong.push(`${at}: ${room} px between the line and its words`);
      }
      await page.context().close();
    }
  assert.deepEqual(wrong, []);
});

test('every page starts at one height under the top bar, with a button or without (#687)', async (t) => {
  for (const url of [null, api]) {
    const tops = {};
    for (const hash of [
      '',
      'chat',
      'plant',
      'ontology',
      'quality',
      'physics',
      'signals',
      'correlate',
      'insights',
      'help',
    ]) {
      const { page } = await open(t, hash, { url, viewport: { width: 1280, height: 800 } });
      await page.waitForSelector('.page-head');
      await settled(page);
      tops[hash || 'home'] = await page.evaluate(() => {
        let next = document.querySelector('.page-head').nextElementSibling;
        while (next && !next.offsetHeight) next = next.nextElementSibling;
        return Math.round(next.getBoundingClientRect().top);
      });
      await page.context().close();
    }
    assert.equal(new Set(Object.values(tops)).size, 1, JSON.stringify(tops));
  }
});

test('a head’s buttons stand at the right beside its line, and at the left in a row of their own (#687)', async (t) => {
  for (const [width, beside] of [
    [1024, false],
    [1440, true],
  ]) {
    const { page } = await open(t, '', { url: null, lang: 'de', viewport: { width, height: 800 } });
    await page.waitForSelector('.head-actions');
    await settled(page);
    const [head, about, acts] = [
      await box(page, '.page-head'),
      await box(page, '.head-about'),
      await box(page, '.head-actions'),
    ];
    assert.equal(acts.top < about.bottom, beside, `${width} px`);
    assert.ok(Math.abs(beside ? acts.right - head.right : acts.left - head.left) < 1, `${width} px`);
  }
});

test('Process & quality keeps the variable and the split chosen across a reload (#687)', async (t) => {
  const { page } = await open(t, 'quality', { url: null });
  await page.waitForSelector('#variable');
  const [first, other] = await page
    .locator('#variable')
    .evaluate((s) => [s.value, s.options[s.options.length - 1].value]);
  assert.notEqual(first, other);
  await page.selectOption('#variable', other);
  await page.click('[data-split="0"]');
  await page.reload();
  await page.waitForSelector('#variable');
  assert.equal(await page.inputValue('#variable'), other);
  assert.equal(await page.locator('[data-split="0"].active').count(), 1);
});

// A machine five places down, their names long enough to fold the trail.
async function deepPlant(t) {
  const own = createFakeApi({ roles: { 'demo@example.com': 'admin' } });
  t.after(() => own.close());
  const places = [
    ['enterprise', 'Enterprise', 'Aldermoor Castings'],
    ['site', 'Site', 'Kesselbach'],
    ['hall', 'Workcenter', 'Die casting, hall 3'],
    ['line', 'Line', 'HPDC line'],
    ['machine', 'Machine', 'Cold-chamber machine DC-01'],
  ];
  own.commitAs(
    'maria',
    [
      ...places.map(([id, type, label]) => ({ kind: 'addNode', node: { id, type, label, props: {} } })),
      ...places.slice(1).map(([to], i) => ({
        kind: 'addEdge',
        edge: { id: `e${i}`, from: places[i][0], rel: 'contains', to },
      })),
    ],
    'The plant',
  );
  return { url: await own.listen() };
}

test('the list of places a trail leaves out stays open, and keeps the focus, while the page is drawn again (#687)', async (t) => {
  const { url } = await deepPlant(t);
  const { page } = await open(t, 'plant/machine', { url, viewport: { width: 900, height: 800 } });
  await page.waitForSelector('#crumbs b:has-text("Cold-chamber")');
  await page.click('.crumb-more button');
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  const held = () =>
    page.evaluate(() => ({
      open: document.querySelectorAll('#crumb-list:popover-open').length,
      focus: document.activeElement.textContent,
    }));
  const was = await held();
  assert.deepEqual(was, { open: 1, focus: 'Kesselbach' });
  // Read again (Refresh, by script: a click elsewhere closes the list).
  await page.evaluate(() => document.querySelector('[data-plant-refresh]').click());
  await settled(page);
  assert.deepEqual(await held(), was, 'after Refresh');
  // Folded anew for another width.
  await page.setViewportSize({ width: 940, height: 800 });
  await settled(page);
  assert.deepEqual(await held(), was, 'after a resize');
  await page.keyboard.press('Escape');
  assert.equal((await held()).open, 0);
});

test('the places above give way before the page’s name gets smaller, and it is large again with the room (#687)', async (t) => {
  const { url } = await deepPlant(t);
  const { page } = await open(t, 'plant/machine', { url, viewport: { width: 1920, height: 800 } });
  const errors = [];
  await page.exposeFunction('sayError', (m) => errors.push(m));
  await page.evaluate(() => addEventListener('error', (e) => window.sayError(e.message)));
  await page.waitForSelector('#crumbs b:has-text("Cold-chamber")');
  const size = () => page.locator('#crumbs b').evaluate((b) => parseFloat(getComputedStyle(b).fontSize));
  const least = () => size().then((px) => assert.ok(px >= 15, `${px} px`));
  await settled(page);
  const large = await size();
  let smaller = 0;
  for (const width of [1500, 1280, 1100, 1000, 900, 860, 830, 700, 660]) {
    await page.setViewportSize({ width, height: 800 });
    await settled(page);
    const places = await page.locator('#crumbs > ol > li').count();
    await least();
    if ((await size()) < large) {
      smaller += 1;
      assert.ok(places <= 4, `${width} px: smaller beside ${places - 1} places`);
    }
  }
  for (const width of [320, 1920]) {
    await page.setViewportSize({ width, height: 800 });
    await settled(page);
    await least();
    if (width === 320) smaller += (await size()) < large ? 1 : 0;
  }
  assert.ok(smaller > 0, 'never smaller: this tries nothing');
  assert.equal(await size(), large, 'small still, with room');
  assert.deepEqual(errors, []); // "ResizeObserver loop completed…": measuring it changed what is observed
});

test('the Ontology’s map is as tall as its drawing at the page’s width, within the window (#687)', async (t) => {
  for (const viewport of [
    { width: 1920, height: 1000 },
    { width: 1280, height: 800 },
    PHONE.viewport,
    { width: 1280, height: 360 },
  ]) {
    const { page } = await open(t, 'ontology', { url: null, viewport });
    await page.waitForSelector('[data-canvas]');
    await settled(page);
    const { tall, want } = await page.evaluate(() => {
      const wrap = document.querySelector('.canvas-wrap');
      const [, , w, h] = wrap.querySelector('[data-minimap]').getAttribute('viewBox').split(' ').map(Number);
      const most = innerHeight * 0.75;
      return { tall: wrap.offsetHeight, want: Math.min(most, Math.max(280, h * Math.min(1.5, wrap.offsetWidth / w))) };
    });
    assert.ok(Math.abs(tall - want) <= 1.5, `${viewport.width} × ${viewport.height}: ${tall} px, not ${want}`);
  }
});

test('on a phone a warning’s signal is whole on a machine’s page, under its badge where it has no room beside it (#687)', async (t) => {
  const { page } = await open(t, 'plant/cell-dc01', { lang: 'de', ...PHONE });
  await page.waitForSelector('.plant-warning b');
  const broken = await page.locator('.plant-warning b').evaluateAll((all) =>
    all
      .filter((b) => {
        const text = document.createRange();
        text.selectNodeContents(b);
        const lines = new Set([...text.getClientRects()].map((r) => Math.round(r.top))).size;
        b.style.whiteSpace = 'nowrap';
        const fits = b.scrollWidth <= b.parentElement.clientWidth;
        b.style.whiteSpace = '';
        return lines > 1 && fits;
      })
      .map((b) => b.textContent),
  );
  assert.deepEqual(broken, []);
});
