// Layout shift on load (U2.04) when what arrives isn't what was hoped for, or comes late: a report that
// fails (#645), the filter bar's count and saved views on a German phone, and a menu that fills late
// (#647). Every page of a full site is in layout-shift-1.test.js and the ones after it. Run with
// `npm run test:perf`.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createFakeApi } from '../fake-api.js';
import { seed } from './pages.js';
import { browser, httpBase, MAX_CLS, ROLES, SIZES, shiftOnLoad, startBrowser, stopBrowser } from './shift.js';

before(startBrowser);
after(stopBrowser);

const said = (where, { cls, shifts }) =>
  `${where}: ${cls.toFixed(3)} (${shifts.map((s) => s.moved.join(', ')).join('; ')})`;

// What a screen reader is told an element is called, as the browser works it out.
async function accessibleName(page, locator) {
  const cdp = await page.context().newCDPSession(page);
  await locator.evaluate((el) => (window.named = el));
  const { result } = await cdp.send('Runtime.evaluate', { expression: 'window.named' });
  const { nodes } = await cdp.send('Accessibility.getPartialAXTree', {
    objectId: result.objectId,
    fetchRelatives: false,
  });
  await cdp.detach();
  return nodes[0].name?.value ?? '';
}

async function site(t, role, views = []) {
  const fake = createFakeApi({ roles: { 'demo@example.com': role } });
  const url = await fake.listen();
  t.after(() => fake.close());
  seed(fake);
  views.forEach((v, i) =>
    fake.savedViews.push({
      id: `view-${i}`,
      owner: 'demo@example.com',
      query: {},
      table: null,
      shared: false,
      updated_at: new Date().toISOString(),
      ...v,
    }),
  );
  return url;
}

test(
  `The correlation finder opened at a batch table by its link shifts at most ${MAX_CLS} (#653)`,
  { timeout: 5 * 60_000 },
  async (t) => {
    const fake = createFakeApi({ roles: { 'demo@example.com': 'engineer' } });
    const url = await fake.listen();
    t.after(() => fake.close());
    seed(fake);
    const [first] = fake.datasets;
    for (let i = 2; i < 12; i++)
      fake.datasets.push({ ...first, id: `${first.id.slice(0, -2)}${10 + i}`, name: `${first.name} ${i}` });
    const over = [];
    const list = /\/datasets$/;
    const table = /\/datasets\/[^/]+$/;
    // The list and the table in either order, and each refused, first and last.
    for (const [what, options] of Object.entries({
      'both at once': {},
      'the list last': { later: [[list, 1200]] },
      'the table last': { later: [[table, 1200]] },
      'the list refused last': { fail: list, later: [[list, 1200]] },
      'the list refused first': { fail: list, later: [[table, 1200]] },
      'the table refused first': { fail: table, later: [[list, 1200]] },
      'the table refused last': { fail: table, later: [[table, 1200]] },
    }))
      for (const size of SIZES) {
        const found = await shiftOnLoad(url, `correlate?dataset=${first.id}`, size, options);
        if (found.cls > MAX_CLS) over.push(said(`${what}, ${size.width}×${size.height}`, found));
      }
    assert.deepEqual(over, []);
  },
);

test(
  `Warning performance shifts at most ${MAX_CLS} when its report fails to load (#645)`,
  { timeout: 5 * 60_000 },
  async (t) => {
    const over = [];
    await Promise.all(
      ROLES.map(async (role) => {
        const url = await site(t, role);
        // The report alone, and with the planned stops asked with it (two toasts).
        for (const fail of [/\/performance$/, /\/(performance|planned-stops)$/])
          for (const size of SIZES) {
            const found = await shiftOnLoad(url, 'performance', size, { fail });
            if (found.cls > MAX_CLS) over.push(said(`${fail} as ${role} at ${size.width}×${size.height}`, found));
          }
      }),
    );
    assert.deepEqual(over.sort(), []);
  },
);

test(
  `a filter bar shifts at most ${MAX_CLS} on a phone or tablet as its count and saved views arrive (#647)`,
  { timeout: 5 * 60_000 },
  async (t) => {
    const over = [];
    // With no saved view, and with one of each page as it opens, whose name takes "Saved views"'s
    // place on the button: shorter, and as long as a name may be.
    const long = 'Offene Warnungen der Linie 2, Nachtschicht, noch niemandem zugewiesen, Werk Süd';
    const sites = [];
    const names = {}; // by their length
    for (const name of ['', 'Linie 2', long]) {
      names[name.length] = name;
      const pages = name ? ['warnings', 'signals', 'documents'] : [];
      sites.push([
        name.length,
        await site(
          t,
          'engineer',
          pages.map((page) => ({ page, name })),
        ),
      ]);
    }
    const sizes = [
      { width: 320, height: 640 },
      { width: 360, height: 740 },
      { width: 390, height: 844 },
      { width: 768, height: 1024 },
    ];
    const jobs = ['de-DE', 'en-GB'].flatMap((locale) =>
      sizes.flatMap((size) =>
        sites.map(([length, url]) => async () => {
          const context = await browser.newContext({ viewport: size, bypassCSP: true, locale });
          for (const route of ['warnings', 'signals', 'documents']) {
            const where = `${route}, ${locale}, a name of ${length} letters, at ${size.width}×${size.height}`;
            // The first visit to Signals has no list's length to go by (#618), but shifts no more.
            for (const visit of [1, 2]) {
              const found = await shiftOnLoad(url, route, size, { context });
              if (found.cls > MAX_CLS) over.push(said(`${where}, visit ${visit}`, found));
            }
            const page = await context.newPage();
            await page.goto(`${httpBase}?api=${encodeURIComponent(url)}#/${route}`);
            await page.waitForFunction(
              (n) => !n || document.querySelector('.views-menu > summary')?.innerText.trim().length === n,
              length,
            );
            const wide = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
            if (wide > 0) over.push(`${where}: ${wide}px too wide`);
            // Cut or not, the button is named whole, and says so when pointed at.
            const summary = page.locator('.views-menu > summary');
            const name = await accessibleName(page, summary);
            const whole = names[length] || (locale === 'de-DE' ? 'Gespeicherte Ansichten' : 'Saved views');
            if (name !== whole) over.push(`${where}: a screen reader says "${name}"`);
            const tip = (await summary.getAttribute('data-tooltip')) ?? '';
            // On Warnings the button is an icon at these widths, so it always says what it is (#687).
            if (tip !== (names[length] || (route === 'warnings' ? whole : '')))
              over.push(`${where}: the tooltip says "${tip}"`);
            // Its list opens under the button, which closes it again.
            await page.click('.views-menu > summary');
            const [button, list] = await Promise.all(
              ['.views-menu > summary', '.views-panel'].map((sel) => page.locator(sel).boundingBox()),
            );
            if (list.y < button.y + button.height) over.push(`${where}: the list covers its button`);
            if (list.x < 0) over.push(`${where}: the list starts at ${list.x}px`);
            await page.close();
          }
          await context.close();
        }),
      ),
    );
    await Promise.all(
      Array.from({ length: 8 }, async () => {
        for (let job = jobs.shift(); job; job = jobs.shift()) await job();
      }),
    );
    assert.deepEqual(over.sort(), []);
  },
);

// A link's language on a browser in another, visit after visit: it was sent to the account, or put
// back to the account's as that arrived, on every other one.
test(
  `Signals shifts at most ${MAX_CLS} on a phone at an address with ?lang=de, on every visit (#647)`,
  { timeout: 5 * 60_000 },
  async (t) => {
    const over = [];
    const url = await site(t, 'engineer');
    const size = { width: 320, height: 640 };
    await Promise.all(
      ['signals', 'help'].map(async (route) => {
        const context = await browser.newContext({ viewport: size, bypassCSP: true, locale: 'en-GB' });
        for (const visit of [1, 2, 3, 4]) {
          const found = await shiftOnLoad(url, route, size, { context, lang: 'de' });
          if (found.cls > MAX_CLS) over.push(said(`${route}, visit ${visit}`, found));
        }
        await context.close();
      }),
    );
    assert.deepEqual(over.sort(), []);
  },
);

// The menu remembers how many saved views it listed: on a later visit the pages under them stay where
// they are as the person's pins, recent pages and saved views arrive, and the counts beside them.
test(
  `the menu shifts at most ${MAX_CLS} as it fills late, on a later visit (#647)`,
  { timeout: 5 * 60_000 },
  async (t) => {
    const over = [];
    const names = ['Line 2', 'Not acknowledged', 'Unlinked tags', 'Hot dies', 'Mine', 'Night', 'Imports', 'Bad data'];
    const url = await site(
      t,
      'engineer',
      names.map((name) => ({ page: 'signals', name })),
    );
    const wide = SIZES.filter((s) => s.width > 820); // narrower, the menu is off the screen
    await Promise.all(
      ['en-GB', 'de-DE'].map(async (locale) => {
        for (const size of wide) {
          const context = await browser.newContext({ viewport: size, bypassCSP: true, locale });
          const page = await context.newPage();
          await page.goto(`${httpBase}?api=${encodeURIComponent(url)}#/help`);
          await page.waitForSelector('#nav-list-views [data-nav-view]');
          for (const id of ['plant', 'warnings', 'explorer']) await page.click(`[data-nav-pin=${id}]`, { force: true });
          for (const id of ['quality', 'physics', 'signals', 'preferences']) {
            await page.evaluate((to) => (location.hash = `#/${to}`), id);
            await page.waitForSelector(`#nav [aria-current=page][href="#/${id}"]`);
          }
          await page.close();
          for (const route of ['help', 'documents']) {
            const found = await shiftOnLoad(url, route, size, { context });
            if (found.cls > MAX_CLS) over.push(said(`${route} in ${locale} at ${size.width}×${size.height}`, found));
          }
          await context.close();
        }
      }),
    );
    assert.deepEqual(over.sort(), []);
  },
);

// The map's height was set a frame after the page appeared: what is under it jumped by up to 200 px (#687).
test(`the Ontology come to from another page shifts at most ${MAX_CLS}, with the API and without`, async (t) => {
  const { url } = await site(t, 'engineer');
  const over = [];
  for (const api of [url, ''])
    for (const size of [
      { width: 1280, height: 800 },
      { width: 900, height: 1000 },
      { width: 390, height: 844 },
    ]) {
      const measured = await shiftOnLoad(api, 'ontology', size, { from: 'signals' });
      if (measured.cls > MAX_CLS) over.push(said(`${api ? 'API' : 'local'}, ${size.width} px`, measured));
    }
  assert.deepEqual(over, []);
});
