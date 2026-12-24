// Display faults of #653: the record lists' room, what a phone cuts off, words that stay in another
// language. Each is tried with a plant's data on the page. Run with `npm run test:e2e`.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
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
  for (const word of ['Trefferquote', 'Präzision', 'Vorwarnzeit', 'Detektor', 'Persistenz', 'Residuum'])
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

const SITE = '11111111-1111-1111-1111-111111111111';
const AS = { 'x-tiles-user': 'demo@example.com', 'content-type': 'application/json' };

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
  await seed(url);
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
    for (const message of ['The first', 'The second']) {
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
          return b.top >= f.top && b.bottom <= f.bottom + 1 && b.top < innerHeight && b.bottom > 0;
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

test('the Ontology’s picked nodes and Plant’s places are kept apart from their types', async (t) => {
  const { page } = await open(t, 'ontology', { url: null, viewport: { width: 1440, height: 900 } });
  await page.waitForSelector('[data-canvas] [data-node]');
  await page.locator('[data-canvas] [data-node]').nth(0).click();
  await page
    .locator('[data-canvas] [data-node]')
    .nth(1)
    .click({ modifiers: ['Shift'] });
  await page.waitForSelector('.pick-list li >> nth=1');
  // What follows a name starts with the separator.
  const apart = async (p, sel) => {
    const after = await p.locator(`${sel} > a + span`).evaluateAll((els) => els.map((e) => e.innerText.trim()));
    assert.ok(after.length, sel);
    for (const text of after) assert.match(text, /^· [A-Z]\w+/, sel);
  };
  await apart(page, '.pick-list li[data-key^="pick-"]');
  const plant = (await open(t, 'plant', { url: null })).page;
  await plant.waitForSelector('#view input[type=search]');
  await plant.fill('#view input[type=search]', 'DC-0');
  await plant.waitForSelector('#view li:has(> a[data-place])');
  await apart(plant, '#view li:has(> a[data-place])');
  // A place among what a machine feeds, is fed by or is made of.
  const own = createFakeApi();
  const url = await own.listen();
  t.after(() => own.close());
  seedPlant(own, { detectors: 1, events: 1 });
  const add = (id, label) => ({ kind: 'addNode', node: { id, type: 'Machine', label, props: {} } });
  own.commitAs(
    'maria@example.com',
    [
      add('m-saw', 'Trim saw'),
      add('m-oven', 'Ageing oven'),
      { kind: 'addEdge', edge: { id: 'saw-oven', from: 'm-saw', rel: 'feeds', to: 'm-oven' } },
    ],
    'The saw feeds the oven',
  );
  const machine = (await open(t, 'plant/m-oven', { url })).page;
  await machine.waitForSelector('#view li > a[href$="m-saw"]');
  await apart(machine, '#view li:has(> a:not([data-place]))');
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
        const { names, over } = await svg.evaluate((el) => {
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
        });
        assert.deepEqual(names.sort(), lang === 'de' ? ['Basislinie', 'Schwellenwert'] : ['baseline', 'threshold']);
        assert.deepEqual(over, [], media);
      }
    });
