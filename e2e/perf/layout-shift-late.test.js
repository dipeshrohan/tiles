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
  `a filter bar shifts at most ${MAX_CLS} on a German phone as its count and saved views arrive (#647)`,
  { timeout: 5 * 60_000 },
  async (t) => {
    const over = [];
    // With no saved view, and with one of each page as it opens: its name, shorter, takes
    // "Gespeicherte Ansichten"'s place.
    const none = await site(t, 'engineer');
    const matching = await site(
      t,
      'engineer',
      ['warnings', 'signals', 'documents'].map((page) => ({ page, name: 'Linie 2' })),
    );
    await Promise.all(
      [
        { width: 320, height: 640 },
        { width: 360, height: 740 },
        { width: 390, height: 844 },
      ].flatMap((size) =>
        Object.entries({ none, matching }).map(async ([views, url]) => {
          for (const route of ['warnings', 'signals', 'documents']) {
            const context = await browser.newContext({ viewport: size, bypassCSP: true, locale: 'de-DE' });
            // The first visit to Signals has no list's length to go by (#618), but shifts no more.
            for (const visit of [1, 2]) {
              const found = await shiftOnLoad(url, route, size, { context });
              if (found.cls > MAX_CLS)
                over.push(said(`${route}, ${views} views, visit ${visit}, at ${size.width}×${size.height}`, found));
            }
            await context.close();
          }
        }),
      ),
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
