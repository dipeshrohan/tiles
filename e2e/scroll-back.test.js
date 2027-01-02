// Where the page and its lists are scrolled to after Back, Forward and a reload (U3.05, #626), also
// when what they list arrives late. Run with `npm run test:e2e`.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { createTilesServer } from '../server.js';
import { createFakeApi } from './fake-api.js';
import { seedLongLists } from './long-lists-seed.js';
import { quiet, track } from './quiet.js';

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

async function openPage(options = {}) {
  const page = track(await browser.newPage({ reducedMotion: 'reduce', ...options }));
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  return { page, errors };
}

// A restore over: the page left as it is, and the browser's scroll anchoring on again (U3.05: the
// restore marks <html data-restoring> while it runs, at most 3 s).
async function restoreEnded(page) {
  try {
    await page.waitForFunction(() => !document.documentElement.hasAttribute('data-restoring'), null, {
      timeout: 4000,
    });
  } catch (e) {
    throw new Error('the restore never ended: <html> still has data-restoring', { cause: e });
  }
}

// Waits until the page and its lists stop moving (a wheel's scroll is smooth: it goes on a while).
async function scrollSettled(page) {
  await page.waitForFunction(
    () => {
      const now = JSON.stringify([scrollY, ...[...document.querySelectorAll('.table-frame')].map((f) => f.scrollTop)]);
      const same = window.lastScrollSeen === now;
      window.lastScrollSeen = now;
      return same;
    },
    null,
    { polling: 250 },
  );
}

// The audit of 2026-12 (docs/audits/ticked-check-2026-12/4.md): a list that scrolls in its own frame
// (Signals' 300 rows) was back at the top after Back, its rows drawn again from the API.
for (const size of [
  { name: 'desktop', viewport: { width: 1280, height: 800 } },
  { name: 'phone', viewport: { width: 390, height: 844 } },
])
  test(`back and forward put a list's own scroll back, its rows arriving late (U3.05, ${size.name})`, async (t) => {
    const fake = createFakeApi();
    const apiUrl = await fake.listen();
    t.after(() => fake.close());
    fake.addSignals(
      Array.from({ length: 300 }, (_, i) => ({ tag: `press${String(i).padStart(3, '0')}.temp`, unit: 'bar' })),
    );
    const { page, errors } = await openPage({ viewport: size.viewport });
    t.after(() => page.close());
    await page.goto(`${httpBase}?api=${encodeURIComponent(apiUrl)}#/signals`);
    const frame = page.locator('[data-table="signals"] .table-frame');
    await frame.locator('tbody tr[data-row]').first().waitFor();
    const top = () => frame.evaluate((f) => f.scrollTop);
    // Scrolled by the wheel over the list, as a person does (the page itself may scroll a little too).
    await frame.hover();
    for (let i = 0; i < 12 && (await top()) < 1200; i++) await page.mouse.wheel(0, 300);
    await page.waitForFunction(() => document.querySelector('[data-table="signals"] .table-frame').scrollTop >= 1200);
    await scrollSettled(page);
    const was = await top();
    const pageWas = await page.evaluate(() => scrollY);
    // Left by a link, then Back: the rows come from the API again, late.
    await page.evaluate(() => (location.hash = '#/documents'));
    await page.waitForSelector('#view h1:has-text("Documents")');
    fake.slowNext('GET', /\/signals$/, 800);
    await page.goBack();
    await frame.locator('tbody tr[data-row]').first().waitFor();
    try {
      await page.waitForFunction(
        (y) => Math.abs(document.querySelector('[data-table="signals"] .table-frame').scrollTop - y) < 2,
        was,
        { timeout: 5000 },
      );
    } catch (e) {
      throw new Error(`back put the list at ${await top()}, not ${was}`, { cause: e });
    }
    assert.ok(Math.abs((await page.evaluate(() => scrollY)) - pageWas) < 2, 'the page where it was too');
    await restoreEnded(page);
    // The rows in view are drawn (virtual rows follow the frame put back), not the first ones.
    assert.notEqual(
      await frame.locator('tbody tr[data-row] code').first().innerText(),
      'press000.temp',
      'the rows drawn are those scrolled to',
    );
    // Forward and Back again: the same. A new visit by a link starts at the top.
    await page.goForward();
    await page.waitForSelector('#view h1:has-text("Documents")');
    await page.goBack();
    await page.waitForFunction(
      (y) => Math.abs(document.querySelector('[data-table="signals"] .table-frame')?.scrollTop - y) < 2,
      was,
      { timeout: 5000 },
    );
    await page.evaluate(() => (location.hash = '#/documents'));
    await page.waitForSelector('#view h1:has-text("Documents")');
    await page.evaluate(() => (location.hash = '#/signals'));
    await frame.locator('tbody tr[data-row]').first().waitFor();
    await page.waitForTimeout(300);
    assert.equal(await top(), 0, 'a new visit starts at the top');
    await restoreEnded(page);
    assert.deepEqual(errors, []);
  });

for (const size of [
  { name: 'desktop', viewport: { width: 1280, height: 600 } },
  { name: 'phone', viewport: { width: 390, height: 844 } },
])
  test(`back puts every long list where it was, in its frame or the page, its rows arriving late (U3.05, ${size.name})`, async (t) => {
    const fake = createFakeApi();
    const apiUrl = await fake.listen();
    t.after(() => fake.close());
    const ids = await seedLongLists(fake, apiUrl);
    const pages = [
      { id: 'warnings', rows: '[data-warning-list] [data-warning]', list: /\/warnings$/ },
      { id: 'reviews', rows: '[data-review-list] [data-review]', list: /\/reviews$/ },
      { id: 'insights', rows: '[data-insight-list] [data-insight]', list: /\/insights$/ },
      { id: 'documents', rows: '[data-doc-list] [data-doc]', list: /\/documents$/ },
      { id: 'work-orders', rows: '[data-work-order-act]', list: /\/work-orders$/ },
      { id: `explorer?signals=${ids.join(',')}`, rows: '[data-series-note]', list: /\/series$/, many: 4 },
    ];
    const { page, errors } = await openPage({ viewport: size.viewport });
    t.after(() => page.close());
    const home = `${httpBase}?api=${encodeURIComponent(apiUrl)}`;
    // Where the page and its list (if it scrolls in a frame) are scrolled to.
    const place = () =>
      page.evaluate(() => ({
        y: Math.round(scrollY),
        frame: document.querySelector('#view .table-frame')?.scrollTop ?? 0,
      }));
    for (const p of pages) {
      await page.goto(`${home}#/${p.id}`);
      await page.locator(p.rows).first().waitFor();
      // The list's own frame when it scrolls, else the page: scrolled by the wheel, as a person does.
      const framed = await page.evaluate(() => {
        const f = document.querySelector('#view .table-frame');
        return !!f && f.scrollHeight > f.clientHeight + 200;
      });
      if (framed) await page.locator('#view .table-frame').first().hover();
      else await page.mouse.move(size.viewport.width / 2, size.viewport.height / 2);
      for (let i = 0; i < 10; i++) await page.mouse.wheel(0, 200);
      await scrollSettled(page);
      const was = await place();
      assert.ok(framed ? was.frame > 300 : was.y > 300, `${p.id}: scrolled (${JSON.stringify(was)})`);
      await page.evaluate(() => (location.hash = '#/settings'));
      await page.waitForSelector('#view h1:has-text("Settings")');
      // Its list late (every plot's readings, on the explorer).
      for (let i = 0; i < (p.many ?? 1); i++) fake.slowNext('GET', p.list, 600);
      await page.goBack();
      await page.locator(p.rows).first().waitFor();
      try {
        await page.waitForFunction(
          (w) => {
            const frame = document.querySelector('#view .table-frame')?.scrollTop ?? 0;
            return Math.abs(scrollY - w.y) < 3 && Math.abs(frame - w.frame) < 3;
          },
          was,
          { timeout: 5000 },
        );
      } catch (e) {
        throw new Error(`${p.id}: back put it at ${JSON.stringify(await place())}, not ${JSON.stringify(was)}`, {
          cause: e,
        });
      }
      // And it stays there once everything has arrived and settled (charts drawn, skeletons gone: the
      // browser's scroll anchoring may move the page as what is above changes height).
      await quiet(page);
      await page.waitForTimeout(1500);
      await scrollSettled(page);
      const now = await place();
      assert.ok(
        Math.abs(now.y - was.y) < 3 && Math.abs(now.frame - was.frame) < 3,
        `${p.id}: moved after being put back, to ${JSON.stringify(now)}, not ${JSON.stringify(was)}`,
      );
      await restoreEnded(page);
    }
    assert.deepEqual(errors, []);
  });

// QA's planted bugs (PR #591): the person's own scroll must win over a restore still waiting, and a
// reload in between must keep the lists' places (kept in the tab's session storage as it is left).
for (const how of ['wheel', 'PageDown'])
  test(`a scroll of one's own while Back waits for the list wins over putting it back (U3.05, ${how})`, async (t) => {
    const fake = createFakeApi();
    const apiUrl = await fake.listen();
    t.after(() => fake.close());
    const now = Date.now();
    const at = (m) => new Date(now - m * 60_000).toISOString();
    for (let i = 0; i < 60; i++)
      fake.raiseWarning(`line${i}.friction`, [], { started_at: at(600 + i), last_at: at(590 + i), peak: 2600 });
    const { page, errors } = await openPage({ viewport: { width: 1280, height: 600 } });
    t.after(() => page.close());
    await page.goto(`${httpBase}?api=${encodeURIComponent(apiUrl)}#/warnings`);
    const rows = page.locator('[data-warning-list] [data-warning]');
    await rows.first().waitFor();
    const frame = page.locator('#view .table-frame');
    await frame.hover();
    for (let i = 0; i < 10; i++) await page.mouse.wheel(0, 200);
    await scrollSettled(page);
    const was = await frame.evaluate((f) => f.scrollTop);
    assert.ok(was > 1000, `scrolled (${was})`);
    await page.evaluate(() => (location.hash = '#/settings'));
    await page.waitForSelector('#view h1:has-text("Settings")');
    const held = fake.holdNext('GET', /\/warnings$/);
    await page.goBack();
    await held.arrived;
    // While the list is on its way and its place is still to be put back, the person scrolls.
    await page.waitForSelector('html[data-restoring]', { state: 'attached' });
    assert.equal(await rows.count(), 0);
    if (how === 'wheel') {
      await page.mouse.move(640, 300);
      await page.mouse.wheel(0, 120);
    } else await page.keyboard.press('PageDown');
    await page.waitForTimeout(100); // the input reaches the page before the list does
    held.release();
    await rows.first().waitFor();
    await quiet(page);
    await page.waitForTimeout(1000);
    const top = await frame.evaluate((f) => f.scrollTop);
    assert.ok(top < was - 500, `the list was put back to ${top} after the person scrolled (saved ${was})`);
    await restoreEnded(page);
    assert.deepEqual(errors, []);
  });

test("a reload on the page left keeps the list's place for Back (U3.05)", async (t) => {
  const fake = createFakeApi();
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  fake.addSignals(
    Array.from({ length: 300 }, (_, i) => ({ tag: `press${String(i).padStart(3, '0')}.temp`, unit: 'bar' })),
  );
  const { page, errors } = await openPage({ viewport: { width: 1280, height: 800 } });
  t.after(() => page.close());
  await page.goto(`${httpBase}?api=${encodeURIComponent(apiUrl)}#/signals`);
  const frame = page.locator('[data-table="signals"] .table-frame');
  await frame.locator('tbody tr[data-row]').first().waitFor();
  await frame.hover();
  for (let i = 0; i < 10; i++) await page.mouse.wheel(0, 300);
  await scrollSettled(page);
  const was = await frame.evaluate((f) => f.scrollTop);
  assert.ok(was > 1000, `scrolled (${was})`);
  await page.evaluate(() => (location.hash = '#/documents'));
  await page.waitForSelector('#view h1:has-text("Documents")');
  await page.reload();
  await page.waitForSelector('#view h1:has-text("Documents")');
  await page.goBack();
  await frame.locator('tbody tr[data-row]').first().waitFor();
  try {
    await page.waitForFunction(
      (y) => Math.abs(document.querySelector('[data-table="signals"] .table-frame').scrollTop - y) < 2,
      was,
      { timeout: 5000 },
    );
  } catch (e) {
    throw new Error(`back after a reload put the list at ${await frame.evaluate((f) => f.scrollTop)}, not ${was}`, {
      cause: e,
    });
  }
  await restoreEnded(page);
  assert.deepEqual(errors, []);
});

// QA's plant (PR #591): the restore gives up after 3 s; a list arriving later is left at its top.
test('back gives up putting a list back after 3 seconds (U3.05)', async (t) => {
  const fake = createFakeApi();
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  const now = Date.now();
  const at = (m) => new Date(now - m * 60_000).toISOString();
  for (let i = 0; i < 60; i++)
    fake.raiseWarning(`line${i}.friction`, [], { started_at: at(600 + i), last_at: at(590 + i), peak: 2600 });
  const { page, errors } = await openPage({ viewport: { width: 1280, height: 600 } });
  t.after(() => page.close());
  await page.goto(`${httpBase}?api=${encodeURIComponent(apiUrl)}#/warnings`);
  const rows = page.locator('[data-warning-list] [data-warning]');
  await rows.first().waitFor();
  const frame = page.locator('#view .table-frame');
  await frame.hover();
  for (let i = 0; i < 10; i++) await page.mouse.wheel(0, 200);
  await scrollSettled(page);
  const was = await frame.evaluate((f) => f.scrollTop);
  assert.ok(was > 1000, `scrolled (${was})`);
  await page.evaluate(() => (location.hash = '#/settings'));
  await page.waitForSelector('#view h1:has-text("Settings")');
  const held = fake.holdNext('GET', /\/warnings$/);
  const back = Date.now();
  await page.goBack();
  await held.arrived;
  await page.waitForSelector('html[data-restoring]', { state: 'attached' });
  // Given up by about 3 s, the list still on its way.
  try {
    await page.waitForFunction(() => !document.documentElement.hasAttribute('data-restoring'), null, {
      timeout: Math.max(1, 3400 - (Date.now() - back)),
    });
  } catch (e) {
    throw new Error(`still putting the list back ${Date.now() - back} ms after Back`, { cause: e });
  }
  assert.equal(await rows.count(), 0);
  // The rows at about 4 s: drawn at the top, and left there.
  await page.waitForTimeout(Math.max(0, 4000 - (Date.now() - back)));
  held.release();
  await rows.first().waitFor();
  await quiet(page);
  await page.waitForTimeout(1000);
  const top = await frame.evaluate((f) => f.scrollTop);
  assert.ok(top < 50, `the list was put back to ${top} after the restore gave up (saved ${was})`);
  assert.deepEqual(errors, []);
});

// #626: only Back and Forward put the scroll back; a reload started every page at the top.
const isAt = (page, y, what) =>
  page
    .waitForFunction((v) => Math.abs(scrollY - v) < 3, y, { timeout: 5000 })
    .catch(async (cause) => {
      throw new Error(`${what}: at ${await page.evaluate(() => scrollY)}, not ${y}`, { cause });
    });

test('a reload keeps the scroll, on pages drawn at once and those with a file of their own (#626)', async (t) => {
  const { page, errors } = await openPage({ viewport: { width: 1000, height: 400 } });
  t.after(() => page.close());
  for (const [route, ready] of [
    ['settings', '#about'],
    ['styleguide', '#sg-sec-motion'],
    ['help/warnings', '.help-article h2'],
    ['glossary/median', '#term-median'], // scrolled away from the term its address names
  ]) {
    await page.goto('about:blank');
    await page.goto(`${httpBase}#/${route}`);
    await page.waitForSelector(ready);
    await page.waitForTimeout(200); // the term scrolled to
    await page.evaluate(() => scrollTo(0, 420));
    await isAt(page, 420, route);
    // Twice: the place put back is the one kept for the next reload.
    for (const time of ['first', 'second']) {
      await page.waitForTimeout(100);
      await page.reload();
      await page.waitForSelector(ready);
      await isAt(page, 420, `${route}, ${time} reload`);
      await restoreEnded(page);
      await isAt(page, 420, `${route}, ${time} reload, settled`);
    }
  }
  assert.deepEqual(errors, []);
});

test('a reload keeps the scroll of pages that load their data, and of their lists, from a slow API too (#626)', async (t) => {
  const fake = createFakeApi();
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  const ids = await seedLongLists(fake, apiUrl);
  const { page, errors } = await openPage({ viewport: { width: 1280, height: 600 } });
  t.after(() => page.close());
  const place = () =>
    page.evaluate(() => [Math.round(scrollY), document.querySelector('#view .table-frame')?.scrollTop ?? 0]);
  for (const p of [
    // The site itself after longer than a restore lasts (3 s): counted from when the site is there.
    { id: 'warnings', rows: '[data-warning-list] [data-warning]', slow: [/\/sites$/, 3500], framed: true },
    { id: 'work-orders', rows: '[data-work-order-act]', slow: [/\/work-orders$/, 600] },
    { id: `explorer?signals=${ids.join(',')}`, rows: '[data-series-note]', slow: [/\/series$/, 600] },
  ]) {
    await page.goto('about:blank');
    await page.goto(`${httpBase}?api=${encodeURIComponent(apiUrl)}#/${p.id}`);
    await page.locator(p.rows).first().waitFor();
    await quiet(page);
    if (p.framed) await page.locator('#view .table-frame').first().hover();
    else await page.mouse.move(640, 300);
    for (let i = 0; i < 5; i++) await page.mouse.wheel(0, 200);
    await scrollSettled(page);
    const was = await place();
    assert.ok(was[p.framed ? 1 : 0] > 300, `${p.id}: scrolled (${was})`);
    fake.slowNext('GET', ...p.slow);
    await page.reload();
    await page.locator(p.rows).first().waitFor();
    await quiet(page);
    await restoreEnded(page);
    const now = await place();
    assert.ok(
      now.every((v, i) => Math.abs(v - was[i]) < 3),
      `${p.id}: a reload put it at ${now}, not ${was}`,
    );
  }
  assert.deepEqual(errors, []);
});

test("a scroll of one's own while a reload waits for the site wins over putting it back (#626)", async (t) => {
  const fake = createFakeApi();
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  await seedLongLists(fake, apiUrl);
  const { page, errors } = await openPage({ viewport: { width: 1280, height: 600 } });
  t.after(() => page.close());
  await page.goto(`${httpBase}?api=${encodeURIComponent(apiUrl)}#/work-orders`);
  const rows = page.locator('[data-work-order-act]');
  await rows.first().waitFor();
  await page.evaluate(() => scrollTo(0, 1500));
  await isAt(page, 1500, 'work orders');
  await page.waitForTimeout(100);
  const held = fake.holdNext('GET', /\/sites$/);
  await page.reload();
  await held.arrived;
  await page.waitForSelector('html[data-restoring]', { state: 'attached' });
  await page.mouse.move(640, 300);
  await page.mouse.wheel(0, 50);
  await page.waitForSelector('html:not([data-restoring])', { state: 'attached' });
  held.release();
  await rows.first().waitFor();
  await quiet(page);
  await page.waitForTimeout(500);
  assert.ok((await page.evaluate(() => scrollY)) < 1000, 'put back after the person scrolled');
  assert.deepEqual(errors, []);
});

test('a link to a section opened anew goes to it, a new visit starts at the top, and so does the start page (#626)', async (t) => {
  const { page, errors } = await openPage({ viewport: { width: 1000, height: 400 } });
  t.after(() => page.close());
  // The same tab, scrolled elsewhere on that very address before.
  for (const [route, target] of [
    ['help/roles', '#help-roles'],
    ['glossary/median', '#term-median'],
  ]) {
    for (const visit of ['first', 'second']) {
      await page.goto('about:blank');
      await page.goto(`${httpBase}#/${route}`);
      await page.waitForFunction((id) => document.activeElement?.matches(id), target);
      await page.waitForFunction((id) => {
        const { top } = document.querySelector(id).getBoundingClientRect();
        return scrollY > 0 && top >= 0 && top < 150; // under the top bar
      }, target);
      await page.waitForTimeout(700); // and stays there
      const top = await page.evaluate((id) => document.querySelector(id).getBoundingClientRect().top, target);
      assert.ok(top >= 0 && top < 150, `${route}, ${visit} visit: its section is at ${top}`);
      await page.evaluate(() => scrollTo(0, 30));
      await page.waitForTimeout(100);
    }
  }
  for (const visit of ['first', 'second']) {
    await page.goto('about:blank');
    await page.goto(`${httpBase}#/settings`);
    await page.waitForSelector('#about');
    await page.waitForTimeout(300);
    assert.equal(await page.evaluate(() => scrollY), 0, `${visit} visit`);
    await page.evaluate(() => scrollTo(0, 300));
    await page.waitForTimeout(100);
  }
  // Home scrolled, then loaded again: the start page opens in its place, at the top.
  await page.goto(`${httpBase}#/preferences`);
  await page.selectOption('[name=start]', 'physics');
  await page.click('#nav a[href="#/"]');
  await page.waitForFunction(() => location.hash === '#/');
  await page.waitForTimeout(200);
  await page.evaluate(() => scrollTo(0, 200));
  await isAt(page, 200, 'home');
  await page.waitForTimeout(100);
  await page.reload();
  await page.waitForFunction(() => location.hash === '#/physics');
  await page.waitForSelector('#view h1:has-text("Factory physics")');
  await page.waitForTimeout(700);
  assert.equal(await page.evaluate(() => scrollY), 0, 'the start page');
  assert.equal(await page.locator('html[data-restoring]').count(), 0);
  assert.deepEqual(errors, []);
});
