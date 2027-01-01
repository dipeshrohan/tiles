// Browser smoke tests: every page renders, in light, dark and phone layouts,
// over http and file://, with no console errors and no horizontal scroll.
// Run with `npm run test:e2e` (needs a Playwright Chromium install).

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createServer } from 'node:http';
import { chromium } from 'playwright';
import { createTilesServer } from '../server.js';
import { createFakeApi } from './fake-api.js';
import { quiet, track } from './quiet.js';
import { seedJobs } from './maintenance-seed.js';
import { holdAnswer, inTime, settled } from './held.js';
import { largePlantOps } from '../test/fixtures/large-plant.js';
import { generateCutterBatches } from '../js/lib/data.ts';

const PAGES = [
  '',
  'chat',
  'shopfloor',
  'plant',
  'ontology',
  'reviews',
  'warnings',
  'performance',
  'quality',
  'physics',
  'design',
  'signals',
  'explorer',
  'correlate',
  'insights',
  'import',
  'onboarding',
  'settings',
  'preferences',
  'help',
  'help/warnings',
  'glossary',
];
const VARIANTS = [
  { name: 'light desktop', colorScheme: 'light', viewport: { width: 1360, height: 900 } },
  { name: 'dark desktop', colorScheme: 'dark', viewport: { width: 1360, height: 900 } },
  { name: 'phone', colorScheme: 'light', viewport: { width: 390, height: 844 } },
];

let browser;
let server;
let httpBase;
const fileBase = new URL('../index.html', import.meta.url).href;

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

// Presses Undo on the toast that says `text` (U2.03).
async function undoToast(page, text) {
  await page.click(`.toast-item:not([data-state=closed]):has-text("${text}") [data-toast-action]`);
}

// Waits for something the fake API sees.
async function waitFor(check, ms = 5000) {
  const until = Date.now() + ms;
  while (!check()) {
    if (Date.now() > until) throw new Error('Timed out waiting');
    await new Promise((r) => setTimeout(r, 50));
  }
}

// Confirms the dialog a click opened (js/lib/overlay.ts), typing `typed` first when it asks for it.
async function confirmIn(page, typed) {
  const dialog = page.locator('dialog.dialog[open]');
  await dialog.waitFor();
  if (typed) await dialog.locator('input[name=typed]').fill(typed);
  await dialog.locator('[data-confirm]').click();
  await page.waitForSelector('dialog.dialog', { state: 'detached' });
}

// Pages open asking for less motion, so a page changes in the same task as its URL (no view
// transition, U3.02) and a test can act on it at once; the transition test asks for motion.
async function openPage(options = {}) {
  const page = track(await browser.newPage({ reducedMotion: 'reduce', ...options }));
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  return { page, errors };
}

for (const variant of VARIANTS) {
  test(`every page renders (${variant.name})`, async () => {
    const { page, errors } = await openPage({ colorScheme: variant.colorScheme, viewport: variant.viewport });
    for (const route of PAGES) {
      await page.goto(`${httpBase}#/${route}`);
      await page.waitForSelector('#view:not(:has([data-page-loading])) > *');
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      assert.ok(overflow <= 0, `#/${route} scrolls sideways by ${overflow}px`);
    }
    assert.deepEqual(errors, []);
    await page.close();
  });
}

test('works when index.html is opened from disk', async () => {
  const { page, errors } = await openPage();
  for (const route of PAGES) {
    await page.goto(`${fileBase}#/${route}`);
    await page.waitForSelector('#view:not(:has([data-page-loading])) > *');
  }
  assert.deepEqual(errors, []);
  assert.ok(fileURLToPath(fileBase).endsWith('index.html'));
  await page.close();
});

test('German: chosen with ?lang= or in your preferences, kept, from disk too; numbers and the page’s own words follow (U6.03)', async () => {
  const { page, errors } = await openPage();
  const language = '#preferences select[name=language]';
  await page.goto(`${httpBase}?lang=de#/preferences`);
  await page.waitForSelector(language);
  assert.equal(await page.getAttribute('html', 'lang'), 'de');
  assert.equal(await page.locator('#view h1').innerText(), 'Ihre Einstellungen');
  assert.equal((await page.locator('.skip-link').innerText()).trim(), 'Zum Inhalt springen');
  // Kept: the next visit, without ?lang=, is German too; English chosen in your preferences at once.
  await page.goto(`${httpBase}#/preferences`);
  await page.waitForSelector(language);
  assert.equal(await page.locator('#view h1').innerText(), 'Ihre Einstellungen');
  assert.equal(await page.inputValue(language), 'de');
  await page.selectOption(language, 'en');
  await page.waitForFunction(() => document.querySelector('#view h1')?.textContent === 'Your preferences');
  assert.equal(await page.getAttribute('html', 'lang'), 'en');
  assert.equal((await page.locator('.skip-link').innerText()).trim(), 'Skip to content');
  await page.reload();
  await page.waitForSelector(language);
  assert.equal(await page.locator('#view h1').innerText(), 'Your preferences');
  // From disk: the German catalogue is a script beside the bundle.
  await page.goto(`${fileBase}?lang=de#/preferences`);
  await page.waitForFunction(() => document.querySelector('#view h1')?.textContent === 'Ihre Einstellungen');
  assert.deepEqual(errors, []);
  await page.close();
});

// The languages the page was said to be in, in order, since it began to load.
const watchLanguages = (page) =>
  page.addInitScript(() => {
    window.languagesShown = [];
    new MutationObserver(() => {
      const now = document.documentElement?.lang;
      if (now && now !== window.languagesShown.at(-1)) window.languagesShown.push(now);
    }).observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ['lang'] });
  });

// The page opened once the account's preferences are read and could have been put into effect.
async function visitWithAccount(page, url) {
  await page.goto('about:blank');
  const read = page.waitForResponse((r) => r.request().method() === 'GET' && r.url().endsWith('/me/preferences'));
  await page.goto(url);
  await (await read).finished();
  await page.waitForSelector('#preferences');
  await page.waitForTimeout(500); // longer than a change waits to be sent
}

for (const account of ['auto', 'en'])
  test(`?lang=de: every visit is German and the account keeps its language ("${account}"), until one is chosen on the page (#647)`, async (t) => {
    const fake = createFakeApi();
    const apiUrl = await fake.listen();
    t.after(() => fake.close());
    fake.userPreferences.set('demo@example.com', {
      preferences: { theme: 'light', language: account },
      updated_at: new Date().toISOString(),
    });
    const context = await browser.newContext({ locale: 'en-GB' });
    t.after(() => context.close());
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
    const sent = [];
    page.on('request', (r) => {
      if (r.method() === 'PUT' && r.url().endsWith('/me/preferences')) sent.push(r.postDataJSON());
    });
    await watchLanguages(page);
    const plain = `${httpBase}?api=${encodeURIComponent(apiUrl)}`;
    const title = () => page.locator('#view h1').innerText();
    const kept = () => fake.userPreferences.get('demo@example.com')?.preferences;
    for (const visit of [1, 2, 3, 4]) {
      await visitWithAccount(page, `${plain}&lang=de#/preferences`);
      assert.equal(await title(), 'Ihre Einstellungen', `visit ${visit}`);
      assert.equal(await page.inputValue('#preferences [name=language]'), 'de');
      const shown = await page.evaluate(() => window.languagesShown);
      assert.equal(shown.indexOf('en', shown.indexOf('de')), -1, `visit ${visit} changed language: ${shown}`);
      if (visit !== 3) continue;
      // Another preference changed on such a visit: the account's language goes with it.
      await page.selectOption('#preferences [name=theme]', 'dark');
      await waitFor(() => sent.length === 1, 10_000);
      assert.equal(sent[0].theme, 'dark');
      assert.equal(sent[0].language, account);
      assert.equal(await title(), 'Ihre Einstellungen');
    }
    assert.equal(sent.length, 1);
    // Without it, the account's own (the browser's, English, for "auto").
    await visitWithAccount(page, `${plain}#/preferences`);
    assert.equal(await title(), 'Your preferences');
    assert.equal(await page.inputValue('#preferences [name=language]'), account);
    assert.deepEqual(await page.evaluate(() => window.languagesShown), ['en']);
    // Chosen on the page, though it is the account's already: at once, and out of the address.
    await visitWithAccount(page, `${plain}&lang=de#/preferences`);
    await page.evaluate(() => (location.hash = '#/quality'));
    await page.waitForSelector('#nav [aria-current=page][href="#/quality"]');
    await page.evaluate(() => (location.hash = '#/preferences'));
    await page.waitForSelector('#preferences');
    await page.selectOption('#preferences [name=language]', account);
    await page.waitForFunction(() => document.querySelector('#view h1')?.textContent === 'Your preferences');
    await waitFor(() => sent.length === 2, 10_000);
    assert.equal(sent[1].language, account);
    const asks = () => page.evaluate(() => new URLSearchParams(location.search).get('lang'));
    assert.equal(await asks(), null);
    assert.equal(await page.evaluate(() => new URLSearchParams(location.search).get('api')), apiUrl);
    await page.goBack();
    await page.waitForSelector('#nav [aria-current=page][href="#/quality"]');
    assert.equal(await asks(), null); // nor in the visit's earlier entries
    await page.goForward();
    await page.waitForSelector('#preferences');
    await page.reload();
    await page.waitForSelector('#preferences');
    assert.equal(await title(), 'Your preferences');
    // The link's own language, already in the list: kept in one step.
    await page.goto('about:blank');
    assert.equal(await page.goto(`${plain}#/preferences`).then(() => page.locator('[data-link-language]').count()), 0);
    await visitWithAccount(page, `${plain}&lang=de#/preferences`);
    assert.match(await page.locator('[data-link-language]').innerText(), /Der geöffnete Link hat die Sprache gewählt/);
    await page.click('[data-keep-language]');
    await waitFor(() => kept()?.language === 'de', 10_000);
    assert.equal(await asks(), null);
    assert.equal(await page.locator('[data-link-language]').count(), 0);
    assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('name')), 'language');
    await visitWithAccount(page, `${plain}#/preferences`);
    assert.equal(await title(), 'Ihre Einstellungen');
    await page.selectOption('#preferences [name=language]', account);
    await waitFor(() => kept()?.language === account, 10_000);
    // Another than the account's: kept with it.
    await visitWithAccount(page, `${plain}&lang=en#/preferences`);
    await page.selectOption('#preferences [name=language]', 'de');
    await page.waitForFunction(() => document.querySelector('#view h1')?.textContent === 'Ihre Einstellungen');
    await waitFor(() => kept()?.language === 'de', 10_000);
    assert.equal(await asks(), null);
    await visitWithAccount(page, `${plain}#/preferences`);
    assert.equal(await title(), 'Ihre Einstellungen');
    assert.deepEqual(errors, []);
  });

test('?lang= stays through signing in and out, and the pseudo-locale for its visit, whatever the account has (#647)', async (t) => {
  const fake = createFakeApi({ oidc: true, requireSignIn: true });
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  const context = await browser.newContext({ locale: 'en-GB' });
  t.after(() => context.close());
  const page = await context.newPage();
  await watchLanguages(page);
  const plain = `${httpBase}?api=${encodeURIComponent(apiUrl)}`;
  await page.goto(`${plain}&lang=de#/settings`);
  for (const [click, then] of [
    ['[data-sign-in]', '[data-sign-out]'],
    ['[data-sign-out]', '[data-sign-in]'],
    ['[data-sign-in]', '[data-sign-out]'],
  ]) {
    await page.waitForSelector(`#account ${click}`);
    await page.click(`#account ${click}`);
    await page.waitForSelector(`#account ${then}`);
    await page.waitForTimeout(500);
    assert.equal(await page.locator('#view h1').innerText(), 'Einstellungen');
    const shown = await page.evaluate(() => window.languagesShown);
    assert.equal(shown.indexOf('en', shown.indexOf('de')), -1, `after ${click}: ${shown}`);
    assert.equal(await page.evaluate(() => new URLSearchParams(location.search).get('lang')), 'de');
  }
  assert.equal([...fake.userPreferences.values()][0]?.preferences.language, 'auto'); // the browser's went there
  // Given up on the provider's page, it isn't a later visit's in that tab.
  await page.click('#account [data-sign-out]');
  await page.waitForSelector('#account [data-sign-in]');
  await page.route(/\/idp\/auth\?/, (r) => r.fulfill({ contentType: 'text/html', body: 'Sign in' }));
  await page.click('#account [data-sign-in]');
  await page.waitForURL(/\/idp\/auth/);
  await page.unroute(/\/idp\/auth\?/);
  await page.goto(`${plain}#/settings`);
  await page.waitForSelector('#account [data-sign-in]');
  assert.equal(await page.locator('#view h1').innerText(), 'Settings');
  await page.click('#account [data-sign-in]');
  await page.waitForSelector('#account [data-sign-out]');
  // The pseudo-locale, on an account with a language of its own.
  for (const kept of fake.userPreferences.values()) kept.preferences.language = 'en';
  await visitWithAccount(page, `${plain}&lang=en-XA#/preferences`);
  assert.match(await page.locator('#view h1').innerText(), /^\[Ýöûŕ/);
  assert.equal(await page.locator('[data-link-language]').count(), 1);
  assert.equal(await page.locator('[data-keep-language]').count(), 0); // not a language to keep
  await visitWithAccount(page, `${plain}#/preferences`);
  assert.equal(await page.locator('#view h1').innerText(), 'Your preferences');
});

test("the menu's rows on their way keep their places, naming nothing, and none is left over (#647)", async (t) => {
  const fake = createFakeApi();
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  for (const name of ['Line 2', 'Unlinked tags'])
    fake.savedViews.push({
      id: `view-${name}`,
      owner: 'demo@example.com',
      page: 'signals',
      name,
      query: {},
      table: null,
      shared: false,
      updated_at: new Date().toISOString(),
    });
  const { page } = await openPage();
  t.after(() => page.close());
  const url = `${httpBase}?api=${encodeURIComponent(apiUrl)}#/help`;
  const places = (id) => page.locator(`[data-key=nav-section-${id}] .loading-shapes`).count();
  await page.goto(url);
  await page.waitForSelector('#nav-list-views [data-nav-view]');
  assert.equal(await page.locator('#nav .loading-shapes').count(), 0);
  await page.click('[data-nav-pin=warnings]', { force: true });
  await page.waitForSelector('#nav-list-pinned [href="#/warnings"]');
  // The next visit, the person not known yet: as many rows as there were, and no page or view named.
  fake.slowNext('GET', /^\/sites$/, 1500);
  await page.reload();
  await page.waitForSelector('[data-key=nav-section-views] .loading-shapes');
  assert.equal(await places('views'), 2);
  assert.equal(await places('pinned'), 1);
  assert.equal(await page.locator('#nav-list-views a, #nav-list-pinned a').count(), 0);
  await page.waitForSelector('#nav-list-views [data-nav-view]');
  assert.equal(await page.locator('#nav .loading-shapes').count(), 0);
  // A sixth page opened: it takes the oldest's place, so as many places as the rows that come.
  for (const id of ['plant', 'quality', 'physics', 'signals', 'preferences']) {
    await page.evaluate((to) => (location.hash = `#/${to}`), id);
    await page.waitForSelector(`#nav [aria-current=page][href="#/${id}"]`);
  }
  await page.goto('about:blank');
  fake.slowNext('GET', /^\/sites$/, 1500);
  await page.goto(url.replace('#/help', '#/documents'));
  await page.waitForSelector('[data-key=nav-section-recent] .loading-shapes');
  const kept = await places('recent');
  await page.waitForSelector('#nav-list-views [data-nav-view]');
  assert.equal(await page.locator('#nav-list-recent .nav-row').count(), kept);
  assert.equal(kept, 4);
  // After a reset of this browser's workspace too, the views' places are kept for the next load.
  await page.evaluate(() => (location.hash = '#/settings'));
  await page.click('[data-reset]');
  await confirmIn(page, 'reset');
  await page.waitForSelector('#toast:has-text("Demo data reset")');
  await page.waitForSelector('#nav-list-views [data-nav-view]');
  await page.waitForTimeout(300);
  fake.slowNext('GET', /^\/sites$/, 1500);
  await page.reload();
  await page.waitForSelector('[data-key=nav-section-views] .loading-shapes');
  assert.equal(await places('views'), 2);
  await page.waitForSelector('#nav-list-views [data-nav-view]');
  await page.click('[data-nav-pin=warnings]', { force: true });
  // The views can't be read: their places go too.
  fake.failNext('GET', /\/views$/, 500);
  await page.reload();
  await page.waitForSelector('#nav-list-pinned [href="#/warnings"]');
  await page.waitForFunction(() => !document.querySelector('#nav .loading-shapes'));
  assert.equal(await page.locator('[data-key=nav-section-views]').count(), 0);
  // Nor when the API can't be reached at all.
  await page.route(`${apiUrl}/**`, (r) => r.abort());
  await page.reload();
  await page.waitForFunction(() => document.querySelector('#nav a') && !document.querySelector('#nav .loading-shapes'));
});

test('the places of saved views are counted per site and per person (#647)', async (t) => {
  const fake = createFakeApi();
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  const [site] = await (await fetch(`${apiUrl}/sites`)).json();
  const other = { ...site, id: '99999999-9999-4999-8999-999999999999', slug: 'other', name: 'Other' };
  const { page } = await openPage();
  t.after(() => page.close());
  const json = (r, body) => r.fulfill({ headers: { 'access-control-allow-origin': '*' }, json: body });
  let who = 'ana@example.com';
  const names = { 'ana@example.com': { [site.id]: 3, [other.id]: 1 }, 'ben@example.com': { [site.id]: 1 } };
  // The other site is the same one, but for its saved views; those come late.
  await page.route(`${apiUrl}/**`, async (r) => {
    if (r.request().method() !== 'GET') return r.continue();
    const { pathname } = new URL(r.request().url());
    const [, , id, what, more] = pathname.split('/');
    if (pathname === '/sites') return json(r, [site, other]);
    if (what === 'me' && !more) return json(r, { ...(await (await r.fetch()).json()), user_id: who });
    if (what !== 'views') return r.continue({ url: r.request().url().replace(other.id, site.id) });
    await new Promise((resolve) => setTimeout(resolve, 1000));
    return json(
      r,
      Array.from({ length: names[who][id] }, (_, n) => ({
        id: `view-${n}`,
        name: `View ${n}`,
        page: 'signals',
        query: {},
        table: null,
        shared: false,
        mine: true,
        owner: who,
        updated_at: new Date().toISOString(),
      })),
    );
  });
  // A visit to a site: its places once the person is known, then its views.
  const visit = async (id, places) => {
    await page.goto(httpBase);
    await page.evaluate((d) => localStorage.setItem('tiles:datasource', JSON.stringify(d)), {
      mode: 'api',
      apiUrl,
      siteId: id,
    });
    await page.goto('about:blank');
    const known = page.waitForResponse((r) => new URL(r.url()).pathname.endsWith(`${id}/me`));
    await page.goto(`${httpBase}#/help`);
    await known;
    await page.waitForFunction((w) => localStorage.getItem(`tiles:nav:last:${w.api}`)?.includes(w.who), {
      api: apiUrl,
      who,
    });
    assert.equal(await page.locator('[data-key=nav-section-views] .loading-shapes').count(), places);
    await page.waitForSelector('#nav-list-views [data-nav-view]');
    assert.equal(await page.locator('#nav-list-views [data-nav-view]').count(), names[who][id]);
  };
  await visit(site.id, 0);
  await visit(other.id, 0); // nothing known of this site yet
  await visit(site.id, 3);
  await visit(other.id, 1);
  await visit(site.id, 3);
  who = 'ben@example.com';
  await visit(site.id, 0); // nor of this person here
  who = 'ana@example.com';
  await visit(site.id, 3);
});

test('your preferences in this browser: each applies at once and stays; the theme button keeps its choice there (U6.06)', async () => {
  const context = await browser.newContext({ reducedMotion: 'reduce' });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  await page.goto(`${httpBase}#/preferences`);
  await page.waitForSelector('#preferences');
  assert.equal(await page.locator('[data-kept]').innerText(), 'Kept in this browser.');
  const html = (name) => page.getAttribute('html', name);
  await page.selectOption('[name=theme]', 'dark');
  assert.equal(await html('data-theme'), 'dark');
  await page.selectOption('[name=motion]', 'reduce');
  assert.equal(await html('data-motion'), 'reduce');
  await page.selectOption('[name=numbers]', 'de-DE');
  await page.selectOption('[name=density]', 'compact');
  await page.uncheck('[name=shortcuts]');
  assert.doesNotMatch(await page.getAttribute('#palette-open', 'aria-keyshortcuts'), /\//);
  await page.selectOption('[name=start]', 'signals');
  // The theme button at the top changes the same preference; another tab follows.
  const tab = await context.newPage();
  await tab.goto(`${httpBase}#/plant`);
  await tab.waitForSelector('#view h1');
  assert.equal(await tab.getAttribute('html', 'data-theme'), 'dark');
  await page.click('#theme');
  assert.equal(await html('data-theme'), 'light');
  assert.equal(await page.inputValue('[name=theme]'), 'light');
  await tab.waitForFunction(() => document.documentElement.dataset.theme === 'light');
  await tab.close();
  // A new visit opens at the start page, as chosen.
  await page.goto('about:blank');
  await page.goto(`${httpBase}#/`);
  await page.waitForURL(/#\/signals$/);
  assert.equal(await html('data-theme'), 'light');
  assert.equal(await html('data-motion'), 'reduce');
  await page.goto(`${httpBase}#/preferences`);
  await page.waitForSelector('#preferences');
  assert.deepEqual(
    await page.evaluate(() =>
      Object.fromEntries(
        [...document.querySelectorAll('#preferences [name]')].map((el) => [
          el.name,
          el.type === 'checkbox' ? el.checked : el.value,
        ]),
      ),
    ),
    {
      theme: 'light',
      density: 'compact',
      motion: 'reduce',
      language: 'auto',
      numbers: 'de-DE',
      timeZone: 'site',
      start: 'signals',
      shortcuts: false,
    },
  );
  assert.equal(await page.locator('#view h1').innerText(), 'Your preferences');
  assert.deepEqual(errors, []);
  await context.close();
});

test('your preferences with the Tiles API: kept with you, back after signing out and in, in another browser too (U6.06)', async (t) => {
  const fake = createFakeApi({ oidc: true, requireSignIn: true });
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  const at = new Date(Date.now() - 60_000).toISOString();
  fake.raiseWarning('dc1.friction', [{ at, value: 1900 }], {
    started_at: at,
    last_at: at,
    peak: 1900,
    baseline: 1800,
    threshold: 1850,
    readings: 1,
  });
  const home = `${httpBase}?api=${encodeURIComponent(apiUrl)}`;
  const signIn = async (page) => {
    await page.goto(`${home}#/settings`);
    await page.waitForSelector('#account [data-sign-in]');
    await page.click('#account [data-sign-in]');
    await page.waitForSelector('#account [data-sign-out]');
  };
  const { page, errors } = await openPage();
  t.after(() => page.close());
  await signIn(page);
  await page.evaluate(() => (location.hash = '#/preferences'));
  await page.waitForSelector('[data-kept]:has-text("Kept with your account")');
  // The site's clock is offered by its name.
  assert.match(await page.locator('[name=timeZone] option[value=site]').innerText(), /In the site's clock \(.+\)/);
  await page.selectOption('[name=theme]', 'dark');
  await page.selectOption('[name=motion]', 'reduce');
  await page.selectOption('[name=numbers]', 'en-US');
  await page.selectOption('[name=timeZone]', 'device');
  await page.selectOption('[name=density]', 'compact');
  await page.uncheck('[name=shortcuts]');
  await page.selectOption('[name=start]', 'warnings');
  await page.selectOption('[name=language]', 'de');
  await page.waitForFunction(() => document.documentElement.lang === 'de');
  const wanted = {
    theme: 'dark',
    density: 'compact',
    language: 'de',
    numbers: 'en-US',
    time_zone: 'device',
    motion: 'reduce',
    shortcuts: false,
    start: 'warnings',
  };
  const kept = () => [...fake.userPreferences.values()][0]?.preferences ?? null;
  for (let i = 0; i < 50 && JSON.stringify(kept()) !== JSON.stringify(wanted); i++) await page.waitForTimeout(100);
  assert.deepEqual(kept(), wanted);
  assert.equal(fake.userPreferences.size, 1);
  // Signed out, and in again from another browser (nothing kept in it): all of them come back.
  await page.evaluate(() => (location.hash = '#/settings'));
  await page.waitForSelector('#account [data-sign-out]');
  await page.click('#account [data-sign-out]');
  await page.waitForSelector('#account [data-sign-in]');
  const other = await openPage();
  t.after(() => other.page.close());
  await signIn(other.page);
  const html = (name) => other.page.getAttribute('html', name);
  await other.page.waitForFunction(() => document.documentElement.dataset.theme === 'dark');
  assert.equal(await html('data-motion'), 'reduce');
  await other.page.waitForFunction(() => document.documentElement.lang === 'de');
  await other.page.goto('about:blank');
  await other.page.goto(`${home}#/`);
  await other.page.waitForURL(/#\/warnings$/);
  await other.page.waitForSelector('.data-table.density-compact');
  await other.page.evaluate(() => (location.hash = '#/preferences'));
  await other.page.waitForSelector('#preferences');
  await other.page.waitForFunction(() => document.querySelector('[name=numbers]')?.value === 'en-US');
  assert.equal(await other.page.inputValue('[name=timeZone]'), 'device');
  assert.equal(await other.page.inputValue('[name=density]'), 'compact');
  assert.equal(await other.page.isChecked('[name=shortcuts]'), false);
  assert.equal(await other.page.inputValue('[name=start]'), 'warnings');
  for (const e of [errors, other.errors])
    assert.deepEqual(
      e.filter((x) => !/Failed to load resource: the server responded with a status of 401/.test(x)),
      [],
    );
});

test('pages change with a view transition: a new page cross-fades, a record grows from its row (U3.02)', async () => {
  const { page, errors } = await openPage({ reducedMotion: 'no-preference' });
  // Each transition started, with what was named "record" as it started (the row it grows from).
  await page.addInitScript(() => {
    window.transitions = [];
    const start = document.startViewTransition.bind(document);
    document.startViewTransition = (update) => {
      const record = [...document.querySelectorAll('#view *')].find(
        (el) => getComputedStyle(el).viewTransitionName === 'record',
      );
      window.transitions.push(record ? record.textContent.trim() : '');
      return start(update);
    };
  });
  const transitions = () => page.evaluate(() => window.transitions);
  const focused = () => page.evaluate(() => `${document.activeElement.tagName}:${document.activeElement.textContent}`);
  await page.goto(`${httpBase}#/plant`);
  await page.waitForSelector('#view h1');
  assert.deepEqual(await transitions(), []); // the first page is drawn, not changed to
  await page.evaluate(() => (location.hash = '#/warnings'));
  await page.waitForSelector('#view h1:has-text("Warnings")');
  assert.deepEqual(await transitions(), ['']); // another page: a cross-fade
  assert.equal(await focused(), 'H1:Warnings'); // its heading has the focus: a screen reader reads it
  await rerender(page);
  assert.equal((await transitions()).length, 1); // a refresh of the same page doesn't move
  // A machine opened from its card grows from the card into its page.
  await page.evaluate(() => (location.hash = '#/plant/die-casting'));
  await page.waitForSelector('.place-card:has-text("Die-casting line 1")');
  await page.click('.place-card:has-text("Die-casting line 1")');
  await page.waitForSelector('#view h1:has-text("Die-casting line 1")');
  assert.match((await transitions()).at(-1), /Die-casting line 1/);
  assert.match(await focused(), /^H1:Die-casting line 1/);
  // Back to another place without a click (the browser's Back): no transition, the heading still focused.
  const count = (await transitions()).length;
  await page.goBack();
  await page.waitForSelector('#view h1:text-is("Die casting")');
  assert.equal((await transitions()).length, count);
  assert.match(await focused(), /^H1:Die casting/);
  // Less motion asked for: nothing moves, the focus still goes to the heading.
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.evaluate(() => (location.hash = '#/signals'));
  await page.waitForSelector('#view h1:has-text("Signals")');
  assert.equal((await transitions()).length, count);
  assert.equal(await focused(), 'H1:Signals');
  // Home's heading, drawn without pageHead, takes the focus too.
  await page.evaluate(() => (location.hash = '#/'));
  await page.waitForSelector('#view h1:has-text("Physics and plant data")');
  assert.match(await focused(), /^H1:Physics and plant data/);
  assert.deepEqual(errors, []);
  await page.close();
});

test('dialogs keep focus, cancel with Escape and give focus back; toasts can be dismissed', async () => {
  const { page, errors } = await openPage();
  await page.goto(`${httpBase}#/settings`);
  await page.waitForSelector('#view h1');
  await page.focus('[data-reset]');
  await page.keyboard.press('Enter');
  const dialog = page.locator('dialog.dialog[open]');
  await dialog.waitFor();
  assert.equal(await dialog.getAttribute('role'), 'alertdialog');
  assert.match(await dialog.innerText(), /Reset this browser’s workspace\?/);
  // What can't be undone waits for its name.
  assert.equal(await dialog.locator('[data-confirm]').isDisabled(), true);
  assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('name')), 'typed');
  await dialog.locator('input[name=typed]').fill('rese');
  assert.equal(await dialog.locator('[data-confirm]').isDisabled(), true);
  await page.keyboard.press('Escape');
  await page.waitForSelector('dialog.dialog', { state: 'detached' });
  assert.equal(await page.evaluate(() => document.activeElement?.hasAttribute('data-reset')), true);
  assert.equal(await page.locator('#toast:has-text("Demo data reset")').count(), 0); // nothing reset
  // A click on the backdrop cancels too.
  await page.click('[data-reset]');
  await dialog.waitFor();
  await page.mouse.click(5, 5);
  await page.waitForSelector('dialog.dialog', { state: 'detached' });
  // A drag that starts in the field and ends outside the panel keeps it open.
  await page.click('[data-reset]');
  await dialog.waitFor();
  const field = await dialog.locator('input[name=typed]').boundingBox();
  await page.mouse.move(field.x + 10, field.y + 10);
  await page.mouse.down();
  await page.mouse.move(5, 5);
  await page.mouse.up();
  await page.waitForTimeout(300);
  assert.equal(await dialog.count(), 1);
  // Enter in the typed name confirms, once it matches.
  await dialog.locator('input[name=typed]').fill('reset');
  await dialog.locator('input[name=typed]').press('Enter');
  await page.waitForSelector('#toast:has-text("Demo data reset")');
  await page.waitForSelector('dialog.dialog', { state: 'detached' });
  // Toasts: shown in the stack, dismissed with their button; the others still go on their own.
  await page.click('#profile button[type=submit]');
  const item = page.locator('.toast-item:has-text("Profile saved")');
  await item.waitFor();
  await item.locator('.toast-close').click();
  await item.waitFor({ state: 'detached' });
  await page.mouse.move(5, 5); // off the stack: a toast's button under the pointer holds it
  await page.locator('.toast-item:has-text("Demo data reset")').waitFor({ state: 'detached', timeout: 8000 });
  // A tooltip names an icon button on keyboard focus.
  await page.focus('#theme');
  await page.keyboard.press('Shift+Tab');
  await page.keyboard.press('Tab'); // focused from the keyboard: :focus-visible
  await page.waitForSelector('#tooltip:not([hidden])');
  assert.equal(await page.locator('#tooltip').innerText(), 'Light or dark theme');
  assert.equal(await page.getAttribute('#theme', 'aria-describedby'), 'tooltip');
  await page.keyboard.press('Escape');
  await page.waitForSelector('#tooltip', { state: 'hidden' });
  // One that only repeats the button's name shows, but isn't read again as its description.
  await page.evaluate(() =>
    document
      .querySelector('#theme')
      ?.insertAdjacentHTML('afterend', '<button id="same" aria-label="Close" data-tooltip="Close">x</button>'),
  );
  await page.focus('#theme');
  await page.keyboard.press('Tab');
  await page.waitForSelector('#tooltip:not([hidden]):has-text("Close")');
  assert.equal(await page.getAttribute('#same', 'aria-describedby'), null);
  assert.deepEqual(errors, []);
  await page.close();
});

test('pages that load from the API hold still as they fill: layout shift under 0.05', async (t) => {
  const fake = createFakeApi();
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  fake.addSignal('press1.temperature', { unit: '°C' });
  fake.addSignal('dc1.pressure', { unit: 'bar' });
  raiseFrictionWarnings(fake);
  const shifts = {};
  for (const route of [
    'signals',
    'warnings',
    'documents',
    'insights',
    'apps',
    'reviews',
    'correlate',
    'plant',
    'onboarding',
  ]) {
    const { page, errors } = await openPage({ viewport: { width: 1280, height: 800 } });
    // Every layout shift not caused by input, added up (Cumulative Layout Shift, as browsers report it).
    await page.addInitScript(() => {
      window.__cls = 0;
      new PerformanceObserver((list) => {
        for (const e of list.getEntries()) if (!e.hadRecentInput) window.__cls += e.value;
      }).observe({ type: 'layout-shift', buffered: true });
    });
    await page.goto(`${httpBase}?api=${encodeURIComponent(apiUrl)}#/${route}`);
    await page.waitForSelector('#view h1');
    // Settled: nothing busy, and no request in flight (a phase that loads later shifts it too).
    await page.waitForFunction(() => !document.querySelector('#view [aria-busy=true]'), null, { timeout: 10000 });
    await quiet(page);
    await page.waitForTimeout(500);
    shifts[route] = await page.evaluate(() => window.__cls);
    assert.deepEqual(errors, [], route);
    await page.close();
  }
  t.diagnostic(`layout shift ${JSON.stringify(shifts)}`);
  const over = Object.entries(shifts).filter(([, v]) => v >= 0.05);
  assert.deepEqual(over, [], JSON.stringify(shifts));
});

test('micro-interactions: rows fade in and out, a number ticks, a highlight moves; still with less motion (U3.04)', async () => {
  const { page, errors } = await openPage({ reducedMotion: 'no-preference' });
  await page.goto(`${httpBase}#/styleguide`);
  await page.waitForSelector('#sg-sec-motion');
  // What is animating, by what it animates: a row by its key, a highlight by its ::before.
  const moving = () =>
    page.evaluate(() =>
      document
        .getAnimations()
        .filter((a) => !a.effect?.target?.closest?.('.loading-shapes')) // a skeleton's wait isn't motion
        .filter((a) => Number(a.effect?.getComputedTiming().duration) > 1) // 0.01 ms with less motion: instant
        .map((a) => {
          const t = a.effect?.target;
          const pseudo = a.effect?.pseudoElement ?? '';
          return `${t?.dataset?.key ?? t?.dataset?.sgMotionTab ?? t?.className}${pseudo}`;
        }),
    );
  await page.click('[data-sg-add]');
  assert.ok((await moving()).includes('sg-row-DC-04'), 'the new row fades in');
  await page.click('[data-sg-remove]');
  assert.ok((await moving()).includes('sg-row-DC-04'), 'the removed row fades out');
  assert.equal(await page.locator('[data-key="sg-row-DC-04"]').getAttribute('inert'), '');
  await page.waitForSelector('[data-key="sg-row-DC-04"]', { state: 'detached' });
  await page.click('[data-sg-motion-tab="taken"]');
  assert.ok((await moving()).includes('taken::before'), 'the highlight moves to the tab chosen');
  // The number counts up to its new value: on the way it reads something between.
  const value = page.locator('#sg-sec-motion ~ .card .kpi .value');
  await page.click('[data-sg-count]');
  const seen = new Set();
  for (let i = 0; i < 20 && (await value.textContent()) !== '1,454'; i++) seen.add(await value.textContent());
  await page.waitForFunction(() => document.querySelector('.sg-motion .kpi .value')?.textContent === '1,454');
  assert.ok(
    [...seen].some((t) => t !== '1,204' && t !== '1,454'),
    `counted through ${[...seen]}`,
  );

  // Less motion: the same changes, at once.
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.click('[data-sg-add]');
  await page.click('[data-sg-motion-tab="resolved"]');
  await page.click('[data-sg-count]');
  assert.deepEqual(await moving(), []);
  assert.equal(await value.textContent(), '1,704');
  await page.click('[data-sg-remove]');
  assert.equal(await page.locator('[data-key="sg-row-DC-05"]').count(), 0); // gone at once
  assert.deepEqual(errors, []);
  await page.close();
});

test('the style guide: from Settings, not in the menu, every section shown', async () => {
  const { page, errors } = await openPage();
  await page.goto(`${httpBase}#/settings`);
  await page.click('#about a:has-text("Style guide")');
  await page.waitForSelector('#view h1:has-text("Style guide")');
  assert.equal(await page.locator('#nav a[href="#/styleguide"]').count(), 0);
  // It sits under Settings: marked in the menu, and before it in the breadcrumbs.
  assert.equal(await page.locator('#nav a.active').getAttribute('href'), '#/settings');
  assert.deepEqual(await page.$$eval('#crumbs li', (lis) => lis.map((li) => li.textContent?.trim())), [
    'Home',
    'Settings',
    'Style guide',
  ]);
  // Its examples are examples: one page title, nothing read out as an alert.
  assert.equal(await page.locator('#view h1').count(), 1);
  assert.equal(await page.locator('#view [role=alert]').count(), 0);
  const chip = page.locator('.sg-pair .chip').first();
  const pressed = await chip.getAttribute('aria-pressed');
  await chip.click();
  assert.notEqual(await chip.getAttribute('aria-pressed'), pressed);
  // Tokens with their values, and each example in both themes.
  assert.ok((await page.locator('[data-sg-value]').count()) >= 80); // every token in :root (test/styleguide.test.js)
  assert.notEqual(await page.locator('[data-sg-value="--accent"]').innerText(), '');
  assert.equal(await page.locator('.sg-pair').count(), await page.locator('.sg-pair .sg-scheme.dark').count());
  // The dark sample is dark whatever the page's theme.
  const bg = (sel) =>
    page
      .locator(sel)
      .first()
      .evaluate((el) => getComputedStyle(el).backgroundColor);
  assert.notEqual(await bg('.sg-pair .sg-scheme.light'), await bg('.sg-pair .sg-scheme.dark'));
  await page.click('[data-jump="icons"]');
  assert.equal(await page.evaluate(() => document.activeElement?.id), 'sg-sec-icons');
  await page.click('[data-sg-toast="error"]');
  await page.waitForSelector('.toast-item[data-type=error]:has-text("req-000042")');
  await page.click('[data-sg-dialog]');
  await page.locator('dialog.dialog [value=cancel]').click();
  await page.waitForSelector('#toast:has-text("You cancelled")');
  assert.deepEqual(errors, []);
  await page.close();
});

// The style guide's content is in a file of its own (js/lib/pages.ts), loaded as it is opened.
const PAGE_FILE = '**/js/page-styleguide.js*';

test('the style guide: a loading state while its file loads, then the page; asked for once, the head and focus kept', async () => {
  const { page, errors } = await openPage();
  const asked = [];
  let release;
  const held = new Promise((done) => (release = done));
  await page.route(PAGE_FILE, async (r) => {
    asked.push(new URL(r.request().url()).search);
    await held;
    await r.continue();
  });
  await page.goto(`${httpBase}#/settings`);
  await page.click('#about a:has-text("Style guide")');
  await page.waitForSelector('[data-page-loading] .loading-table [aria-busy=true]', { state: 'attached' });
  assert.equal(await page.title(), 'Style guide · Tiles');
  assert.equal(await page.evaluate(() => document.activeElement?.tagName), 'H1');
  await page.click('#theme'); // drawn again meanwhile: not asked for again
  await page.focus('#view h1');
  await page.evaluate(() => (document.querySelector('#view h1').kept = true));
  // Left before it is here: the page then shown isn't drawn again or changed.
  await page.evaluate(() => (location.hash = '#/glossary'));
  await page.waitForSelector('#view h1:has-text("Glossary")');
  await page.goBack();
  await page.waitForSelector('[data-page-loading]');
  await page.focus('#view h1');
  await page.evaluate(() => (document.querySelector('#view h1').kept = true));
  release();
  await page.waitForSelector('#sg-sec-illustrations');
  assert.ok(await page.evaluate(() => document.activeElement?.tagName === 'H1' && document.activeElement.kept));
  // Here from now on: opened again, it is drawn at once.
  await page.evaluate(() => (location.hash = '#/settings'));
  await page.waitForSelector('#view h1:has-text("Settings")');
  await page.goBack();
  await page.waitForSelector('#sg-sec-tokens');
  // The browser makes one request of two for the same file, so the scripts are counted too.
  assert.equal(await page.locator('script[src*="page-styleguide"]').count(), 1);
  assert.equal(asked.length, 1);
  assert.match(asked[0], /^\?v=[0-9a-f]{12}$/);
  assert.deepEqual(errors, []);
  await page.close();
});

test('the style guide: its file missing says so, and Try again or the network back asks again', async (t) => {
  const fake = createFakeApi();
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  const { page } = await openPage();
  let asked = 0;
  let missing = true;
  await page.route(PAGE_FILE, (r) => (asked++, missing ? r.abort() : r.continue()));
  await page.goto(`${httpBase}?api=${encodeURIComponent(apiUrl)}#/settings`);
  await quiet(page); // connecting asks again too
  await page.evaluate(() => (location.hash = '#/styleguide'));
  const said = page.locator('#view [role=alert]:has-text("This page couldn’t be loaded")');
  await said.waitFor();
  await page.click('#theme'); // drawn again: not asked for again
  await page.waitForTimeout(200);
  assert.equal(asked, 1);
  await page.click('[data-page-retry]');
  await waitFor(() => asked === 2);
  await said.waitFor();
  missing = false;
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await page.waitForSelector('#sg-sec-tokens');
  assert.equal(asked, 3);
  await page.close();
});

test('the style guide: its file broken on the way says it couldn’t be loaded, not that Tiles was updated', async () => {
  const { page } = await openPage(); // the browser reports the broken script itself, as it should
  const whole = readFileSync(new URL('../js/page-styleguide.js', import.meta.url), 'utf8');
  const cut = { body: whole.slice(0, whole.length / 2), contentType: 'text/javascript' };
  const signIn = { body: '<!doctype html><title>Sign in</title><form></form>', contentType: 'text/html' };
  let answer = cut;
  const asked = [];
  await page.route(PAGE_FILE, (r) => {
    asked.push(r.request().url());
    return answer ? r.fulfill(answer) : r.continue();
  });
  await page.goto(`${httpBase}#/styleguide`);
  const said = page.locator('#view [role=alert]:has-text("This page couldn’t be loaded")');
  await said.waitFor();
  answer = signIn;
  await page.click('[data-page-retry]');
  await waitFor(() => asked.length === 2);
  await said.waitFor();
  assert.equal(await page.locator('[data-page-reload]').count(), 0);
  answer = null;
  await page.click('[data-page-retry]');
  await page.waitForSelector('#sg-sec-tokens');
  // Each at an address of its own, or a browser that kept the broken file would give it again.
  assert.equal(new Set(asked).size, 3);
  await page.close();
});

test('the style guide: a file of another build is not run; the page asks for a reload', async () => {
  // Either way round: an old bundle beside a new file, or a new bundle beside an old one.
  const { page, errors } = await openPage();
  let old = true;
  await page.route(PAGE_FILE, async (r) => {
    if (!old) return r.continue();
    const body = await (await r.fetch()).text();
    const other = body.replace(/build: '\w+', make\(kit\) \{/, "build: '000000000000', make(kit) { window.ran = true;");
    assert.notEqual(other, body);
    return r.fulfill({ body: other, contentType: 'text/javascript' });
  });
  await page.goto(`${httpBase}#/styleguide`);
  await page.waitForSelector('#view [role=alert]:has-text("Tiles has been updated")');
  assert.equal(await page.evaluate(() => window.ran), undefined);
  // The rest of the app goes on.
  await page.evaluate(() => (location.hash = '#/settings'));
  await page.waitForSelector('#view h1:has-text("Settings")');
  await page.goBack();
  old = false;
  await page.click('[data-page-reload]');
  await page.waitForSelector('#sg-sec-tokens');
  assert.deepEqual(errors, []);
  await page.close();
});

// Tiles behind a cache that has the browser keep the page's file for an hour (#630), each file asked for
// answered by `answer(whole)`. A server of its own: Playwright turns the browser's cache off for a page
// whose requests it intercepts.
async function cachedTiles(t, answer) {
  const whole = readFileSync(new URL('../js/page-styleguide.js', import.meta.url), 'utf8');
  const tiles = createTilesServer();
  const asked = []; // what reached this server: an address the browser kept isn't asked for again
  const cache = createServer((req, res) => {
    if (!req.url.startsWith('/js/page-styleguide.js')) return tiles.emit('request', req, res);
    asked.push(req.url);
    res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'max-age=3600' });
    return res.end(answer(whole));
  });
  await new Promise((done) => cache.listen(0, '127.0.0.1', done));
  t.after(() => (cache.closeAllConnections(), cache.close()));
  return { base: `http://127.0.0.1:${cache.address().port}/`, asked };
}
const ofAnotherBuild = (whole) => whole.replace(/build: '\w+'/, "build: '000000000000'");

test('the style guide: an old file kept by the browser is asked for once more by itself, then one Reload is enough (#630)', async (t) => {
  let old = 1;
  const { base, asked } = await cachedTiles(t, (whole) => (old-- > 0 ? ofAnotherBuild(whole) : whole));
  const { page, errors } = await openPage();
  await page.goto(`${base}#/styleguide`);
  await page.waitForSelector('#sg-sec-tokens');
  assert.equal(asked.length, 2);
  // Opened anew: the old file comes from the browser's cache, and the page still opens by itself.
  await page.reload();
  await page.waitForSelector('#sg-sec-tokens');
  assert.equal(asked.length, 3);
  assert.equal(asked.filter((url) => !url.includes('&')).length, 1);
  await page.close();
  // Both answers from before the update: Tiles says so, and once the server has the new file, so has Reload.
  const later = await openPage();
  old = 2;
  await later.page.goto(`${base}#/styleguide`);
  await later.page.waitForSelector('#view [role=alert]:has-text("Tiles has been updated")');
  await later.page.click('[data-page-reload]');
  await later.page.waitForSelector('#sg-sec-tokens');
  assert.deepEqual([...errors, ...later.errors], []);
  await later.page.close();
});

test('the style guide: a server that really has another build is asked twice, not over and over (#630)', async (t) => {
  const { base, asked } = await cachedTiles(t, ofAnotherBuild);
  const { page, errors } = await openPage();
  await page.goto(`${base}#/styleguide`);
  const said = page.locator('#view [role=alert]:has-text("Tiles has been updated")');
  await said.waitFor();
  await page.click('#theme'); // drawn again: not asked for again
  await page.waitForTimeout(500);
  assert.equal(asked.length, 2);
  await page.click('[data-page-reload]');
  await waitFor(() => asked.length === 3); // the first comes from the browser's cache
  await said.waitFor();
  await page.waitForTimeout(500);
  assert.equal(asked.length, 3);
  assert.deepEqual(errors, []);
  await page.close();
});

test('the style guide: broken files kept by the browser take one Try again after a reload (#630)', async (t) => {
  let broken = true;
  const { base, asked } = await cachedTiles(t, (whole) => (broken ? whole.slice(0, whole.length / 2) : whole));
  const { page } = await openPage(); // the browser reports the broken script itself, as it should
  await page.goto(`${base}#/styleguide`);
  const said = page.locator('#view [role=alert]:has-text("This page couldn’t be loaded")');
  await said.waitFor();
  for (const n of [2, 3]) {
    await page.click('[data-page-retry]');
    await waitFor(() => asked.length === n);
    await said.waitFor();
  }
  broken = false;
  await page.reload();
  await said.waitFor();
  assert.equal(asked.length, 3); // the first broken one, from the browser's cache
  await page.click('[data-page-retry]');
  await page.waitForSelector('#sg-sec-tokens');
  await page.close();
});

test('the style guide: an old file, then a broken one or a sign-in page: it couldn’t be loaded, not updated (#630)', async (t) => {
  const cut = (whole) => whole.slice(0, whole.length / 2);
  const signIn = () => '<!doctype html><title>Sign in</title><form></form>';
  for (const broken of [cut, signIn]) {
    const answers = [ofAnotherBuild, broken];
    const { base, asked } = await cachedTiles(t, (whole) => answers.shift()?.(whole) ?? whole);
    const { page } = await openPage(); // the browser reports the broken script itself, as it should
    await page.goto(`${base}#/styleguide`);
    await page.waitForSelector('#view [role=alert]:has-text("This page couldn’t be loaded")');
    assert.equal(asked.length, 2);
    await page.click('[data-page-retry]');
    await page.waitForSelector('#sg-sec-tokens');
    await page.close();
  }
});

test('the style guide: Try again after a failure asks once, also when another build answers (#630)', async (t) => {
  let broken = true;
  const { base, asked } = await cachedTiles(t, (whole) => (broken ? whole.slice(0, 200) : ofAnotherBuild(whole)));
  const { page } = await openPage(); // the browser reports the broken script itself, as it should
  await page.goto(`${base}#/styleguide`);
  await page.waitForSelector('[data-page-retry]');
  broken = false;
  await page.click('[data-page-retry]'); // already at an address never used before
  await page.waitForSelector('#view [role=alert]:has-text("Tiles has been updated")');
  assert.equal(asked.length, 2);
  await page.close();
});

test('the style guide: from disk, in German, and Back to where it was scrolled with its file to load again', async () => {
  const { page, errors } = await openPage();
  await page.goto(`${fileBase}?lang=de#/styleguide`);
  const heading = page.locator('#sg-sec-components');
  await heading.waitFor();
  assert.equal(await heading.innerText(), 'Komponenten');
  await page.goto(`${httpBase}?lang=en#/styleguide`);
  await heading.waitFor();
  assert.equal(await heading.innerText(), 'Components');
  await page.evaluate(() => scrollTo(0, 1500));
  await page.waitForTimeout(300);
  await page.evaluate(() => (location.hash = '#/settings'));
  await page.waitForSelector('#view h1:has-text("Settings")');
  await page.reload();
  await page.waitForSelector('#view h1:has-text("Settings")');
  await page.goBack();
  await heading.waitFor();
  await page.waitForFunction(() => Math.abs(scrollY - 1500) < 2);
  assert.deepEqual(errors, []);
  await page.close();
});

test('keyboard shortcuts: g goes to a page, / searches it, ? lists them, and they turn off (U4.03)', async () => {
  const { page, errors } = await openPage();
  await page.goto(`${httpBase}#/`);
  await page.waitForSelector('#view h1');
  const hash = () => page.evaluate(() => location.hash);
  await page.keyboard.press('g');
  await page.keyboard.press('o');
  await page.waitForSelector('[data-onto-search]');
  // / searches a page that has its own search, rather than opening the palette.
  assert.equal(await page.getAttribute('[data-onto-search]', 'aria-keyshortcuts'), '/');
  await page.keyboard.press('/');
  assert.ok(await page.evaluate(() => document.activeElement?.matches('[data-onto-search]')));
  assert.equal(await page.locator('dialog.palette').count(), 0);
  // Typed into a field, g and a letter are words.
  await page.keyboard.type('gw');
  assert.equal(await page.inputValue('[data-onto-search]'), 'gw');
  assert.match(await hash(), /ontology/);
  await page.locator('[data-onto-search]').fill('');
  await page.focus('#view h1');
  await page.keyboard.press('g');
  await page.keyboard.press('w');
  await page.waitForFunction(() => location.hash === '#/warnings');
  // ? lists every shortcut, even just after a g.
  await page.keyboard.press('g');
  await page.keyboard.press('?');
  const list = page.locator('dialog.dialog:not(.palette)[open]');
  await list.waitFor();
  assert.equal(await list.locator('h2').innerText(), 'Keyboard shortcuts');
  assert.match(await list.innerText(), /g\s+o\s+Ontology builder/);
  assert.match(await list.innerText(), /j\s+Open the next/);
  // Turned off, no single key does anything, and nothing names one.
  await list.locator('[data-single-keys]').uncheck();
  await page.keyboard.press('Escape');
  await page.waitForSelector('dialog.dialog:not(.palette)', { state: 'detached' });
  await page.keyboard.press('g');
  await page.keyboard.press('o');
  await page.waitForTimeout(100);
  assert.equal(await hash(), '#/warnings');
  await page.goto(`${httpBase}#/ontology`);
  await page.waitForSelector('[data-onto-search]');
  // Single keys only: Ctrl Z (undo on the Ontology page) and the like stay, as WCAG 2.1.4 allows.
  const single = () =>
    page.$$eval(
      '#view [aria-keyshortcuts]',
      (els) =>
        els.filter((el) =>
          el
            .getAttribute('aria-keyshortcuts')
            .split(' ')
            .some((k) => !k.includes('+')),
        ).length,
    );
  assert.equal(await single(), 0, 'off after a reload too');
  assert.equal(await page.getAttribute('[data-undo]', 'aria-keyshortcuts'), 'Control+Z Meta+Z');
  assert.equal(await page.getAttribute('#palette-open', 'aria-keyshortcuts'), 'Control+K Meta+K');
  await page.focus('#view h1');
  for (const key of ['?', '/', 'g', 'h']) await page.keyboard.press(key);
  assert.equal(await page.locator('dialog').count(), 0);
  assert.match(await hash(), /ontology/);
  // The command palette still opens, and finds the list to turn them back on.
  await page.keyboard.press('Control+k');
  await page.locator('dialog.palette input').fill('keyboard');
  await page.locator('dialog.palette [role=option]:has-text("Keyboard shortcuts")').click();
  await list.waitFor();
  await list.locator('[data-single-keys]').check();
  await list.locator('button:text-is("Close")').click();
  await page.waitForSelector('dialog.dialog:not(.palette)', { state: 'detached' });
  assert.equal(await page.getAttribute('[data-onto-search]', 'aria-keyshortcuts'), '/');
  await page.focus('#view h1');
  // A key held down acts once: g held, then o, is one g and its letter.
  await page.keyboard.down('g');
  await page.keyboard.down('g');
  await page.keyboard.up('g');
  await page.keyboard.press('h');
  await page.waitForFunction(() => location.hash === '' || location.hash === '#/');
  assert.deepEqual(errors, []);
  await page.close();
});

test("each page's help: a side sheet from the top bar, the whole guide on the Help page, found in the palette (U4.04)", async () => {
  const { page, errors } = await openPage();
  await page.goto(`${httpBase}#/warnings`);
  await page.waitForSelector('#view h1');
  // The page's part of the user guide, in a sheet: its section and the subsections under it.
  await page.click('#help-open');
  const sheet = page.locator('dialog.sheet[open]');
  await sheet.waitFor();
  assert.equal(await sheet.locator('.sheet-head h2').innerText(), 'Warnings');
  assert.match(await sheet.innerText(), /What it's for: the inbox of warnings/);
  assert.ok(await sheet.locator('h2:text-is("Filtering"), h3:text-is("Filtering")').count());
  assert.equal(await sheet.locator('[id^="help-"]').count(), 0, 'no ids that the Help page has too');
  await page.keyboard.press('Escape');
  await page.waitForSelector('dialog.sheet', { state: 'detached' });
  // Another page, its own help; the full guide opens at its section.
  await page.goto(`${httpBase}#/explorer`);
  await page.waitForSelector('#view h1');
  await page.click('#help-open');
  await sheet.waitFor();
  assert.equal(await sheet.locator('.sheet-head h2').innerText(), 'Data explorer');
  await sheet.locator('a:text-is("Open the full guide")').click();
  await page.waitForSelector('dialog.sheet', { state: 'detached' });
  await page.waitForFunction(() => location.hash === '#/help/data-explorer');
  await page.waitForFunction(() => document.activeElement?.id === 'help-data-explorer');
  assert.deepEqual(await page.$$eval('#crumbs li', (lis) => lis.map((li) => li.textContent?.trim())), [
    'Home',
    'Help',
    'Data explorer',
  ]);
  assert.equal(await page.locator('.help-toc [aria-current]').innerText(), 'Data explorer');
  // A link in the guide goes to the section it names, on the same page.
  await page.locator('.help-toc a:text-is("Roles")').click();
  await page.waitForFunction(() => document.activeElement?.id === 'help-roles');
  assert.ok(await page.locator('#help-roles').isVisible());
  // One section at a time (Getting started, which Roles is in), and the next one after it.
  assert.equal(await page.locator('.help-article h2').first().innerText(), 'Getting started');
  assert.equal(await page.locator('#help-data-explorer').count(), 0);
  await page.locator('.help-step.next').click();
  await page.waitForFunction(() => location.hash === '#/help/home');
  // The palette finds the guide's headings.
  await page.keyboard.press('Control+k');
  await page.locator('dialog.palette input').fill('notifications');
  const found = page
    .locator('dialog.palette [role=option]', { hasText: 'Notifications' })
    .filter({ hasText: 'Warnings' });
  await found.first().waitFor();
  await found.first().click();
  await page.waitForFunction(() => location.hash === '#/help/notifications');
  assert.deepEqual(errors, []);
  await page.close();
});

test('glossary terms explain themselves where they appear; the Glossary page lists and finds them (U4.05)', async () => {
  const { page, errors } = await openPage({ hasTouch: true });
  await page.goto(`${httpBase}#/physics`);
  await page.waitForSelector('#view h1');
  const robust = page.locator('.term[data-term="robust-σ"]').first();
  const tip = page.locator('#tooltip');
  // Pointed at: the definition after a moment (scrolled to first: a scroll hides a tooltip).
  await robust.scrollIntoViewIfNeeded();
  await page.waitForTimeout(200);
  await robust.hover();
  await tip.waitFor({ state: 'visible' });
  assert.match(await tip.innerText(), /^The spread of the readings worked out from the MAD/);
  // Tabbed to: at once, and it describes the term for screen readers; Escape hides it.
  await page.mouse.move(0, 0);
  await page.waitForSelector('#tooltip', { state: 'hidden' });
  await robust.focus();
  await page.keyboard.press('Shift+Tab');
  await page.keyboard.press('Tab');
  await tip.waitFor({ state: 'visible' });
  assert.equal(await robust.getAttribute('aria-describedby'), 'tooltip');
  await page.keyboard.press('Escape');
  await page.waitForSelector('#tooltip', { state: 'hidden' });
  // Tapped: shown; tapped again: hidden.
  const baseline = page.locator('.term[data-term="baseline"]').first();
  await baseline.tap();
  await tip.waitFor({ state: 'visible' });
  assert.match(await tip.innerText(), /^The usual level of a signal/);
  await baseline.tap();
  await page.waitForSelector('#tooltip', { state: 'hidden' });
  // The Glossary page, opened at a term; a search narrows it.
  await page.goto(`${httpBase}#/glossary/cohens-d`);
  await page.waitForFunction(() => document.activeElement?.id === 'term-cohens-d');
  assert.equal(await page.locator('#crumbs li:last-child').innerText(), "Cohen's d");
  assert.ok((await page.locator('.glossary dt').count()) >= 60);
  await page.fill('input[name=q]', 'theil');
  await page.waitForFunction(() => document.querySelectorAll('.glossary dt').length === 1);
  assert.equal(await page.locator('.glossary dt').innerText(), 'Theil–Sen slope');
  await page.fill('input[name=q]', 'zzqx');
  await page.waitForSelector('#view :text("No term matches")');
  // A link to another term shows it, whatever was searched for.
  await page.evaluate(() => (location.hash = '#/glossary/baseline'));
  await page.waitForFunction(() => document.activeElement?.id === 'term-baseline');
  assert.equal(await page.inputValue('input[name=q]'), '');
  // Clicked with a mouse, a term's definition stays shown.
  await page.goto(`${httpBase}#/physics`);
  const median = page.locator('.term[data-term="median"]').first();
  await median.scrollIntoViewIfNeeded();
  await page.waitForTimeout(200);
  await median.click();
  await tip.waitFor({ state: 'visible' });
  await page.waitForTimeout(500);
  assert.ok(await tip.isVisible(), 'still shown after the hover timer');
  assert.deepEqual(errors, []);
  await page.close();
});

// Holds js/glossary-data.js until released: the page is drawn before the definitions are here.
async function holdGlossary(page) {
  let release;
  const held = new Promise((done) => (release = done));
  await page.route('**/js/glossary-data.js*', async (r) => {
    await held;
    await r.continue();
  });
  return () => release();
}

test("the glossary's definitions load when wanted: kept from a term moved away from, said to one Tabbed to (U4.05)", async () => {
  const { page, errors } = await openPage();
  const release = await holdGlossary(page);
  await page.goto(`${httpBase}#/physics`);
  const median = page.locator('.term[data-term="median"]').first();
  await median.scrollIntoViewIfNeeded();
  assert.equal(await median.getAttribute('data-tooltip'), null);
  // Pointed at, then left before they arrive: no tooltip comes later.
  await median.hover();
  await page.waitForTimeout(500);
  await page.mouse.move(0, 0);
  release();
  await page.waitForFunction(() => 'tilesGlossary' in window);
  await page.waitForTimeout(200);
  assert.ok(await page.locator('#tooltip').isHidden(), 'a tooltip for a term no longer pointed at');
  assert.deepEqual(errors, []);
  await page.close();
  // Another browser (nothing cached), Tabbed to a term before they arrive: once here, the words are
  // said (a description added after the focus isn't read out), and describe it.
  const fresh = await openPage();
  const go = await holdGlossary(fresh.page);
  await fresh.page.goto(`${httpBase}#/physics`);
  const robust = fresh.page.locator('.term[data-term="robust-σ"]').first();
  await robust.scrollIntoViewIfNeeded();
  await robust.focus();
  await fresh.page.keyboard.press('Shift+Tab');
  await fresh.page.keyboard.press('Tab');
  assert.equal(await robust.getAttribute('data-tooltip'), null);
  go();
  await fresh.page.waitForFunction(() =>
    document.querySelector('#announcer')?.textContent?.startsWith('The spread of the readings'),
  );
  assert.equal(await robust.getAttribute('aria-describedby'), 'tooltip');
  assert.match(await fresh.page.locator('#tooltip').innerText(), /^The spread of the readings/);
  assert.deepEqual(fresh.errors, []);
  await fresh.page.close();
});

test("the glossary's definitions already here: a term Tabbed to is described once, not also announced (U4.05)", async () => {
  const { page, errors } = await openPage();
  await page.goto(`${httpBase}#/physics`);
  // Loaded by the idle preload; the page isn't drawn again, so its terms have no tooltip yet.
  await page.waitForFunction(() => 'tilesGlossary' in window);
  const robust = page.locator('.term[data-term="robust-σ"]').first();
  assert.equal(await robust.getAttribute('data-tooltip'), null);
  await robust.scrollIntoViewIfNeeded();
  await robust.focus();
  await page.keyboard.press('Shift+Tab');
  await page.keyboard.press('Tab');
  await page.waitForSelector('#tooltip:not([hidden]):has-text("The spread of the readings")');
  assert.equal(await robust.getAttribute('aria-describedby'), 'tooltip');
  await page.waitForTimeout(200);
  assert.equal(await page.locator('#announcer').textContent(), '', 'said twice: described and announced');
  assert.deepEqual(errors, []);
  await page.close();
});

test("the glossary's definitions after a failure: the page drawn again doesn't ask again (U4.05)", async () => {
  const { page } = await openPage();
  let asked = 0;
  await page.route('**/js/glossary-data.js*', (r) => {
    asked++;
    return r.abort();
  });
  await page.goto(`${httpBase}#/physics`);
  await page.waitForSelector('.term');
  await waitFor(() => asked === 1);
  // Drawn again five times (the theme switched): no more requests.
  for (let i = 0; i < 5; i++) await page.click('#theme');
  await page.waitForTimeout(2500);
  assert.equal(asked, 1);
  // A new page asks again.
  await page.evaluate(() => (location.hash = '#/quality'));
  await page.waitForSelector('#view h1');
  await waitFor(() => asked === 2);
  await page.close();
});

test("the glossary's definitions after a failure: back online, the page drawn again asks again (U4.05)", async () => {
  const { page } = await openPage();
  let asked = 0;
  await page.route('**/js/glossary-data.js*', (r) => {
    asked++;
    return r.abort();
  });
  await page.goto(`${httpBase}#/physics`);
  await page.waitForSelector('.term');
  await waitFor(() => asked === 1);
  // Within the wait after a failure a redraw doesn't ask; back online, the next one does.
  await page.click('#theme');
  await page.waitForTimeout(500);
  assert.equal(asked, 1);
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await page.click('#theme');
  await waitFor(() => asked === 2);
  await page.close();
});

test("the glossary's definitions: a failure says so; a new visit and Try again ask again; file:// works (U4.05)", async () => {
  const { page, errors } = await openPage();
  // The file missing: a term focused says so, aloud too, and the Glossary page says so.
  await page.route('**/js/glossary-data.js*', (r) => r.abort());
  await page.goto(`${httpBase}#/physics`);
  const median = page.locator('.term[data-term="median"]').first();
  await median.scrollIntoViewIfNeeded();
  await median.focus();
  await page.keyboard.press('Shift+Tab');
  await page.keyboard.press('Tab');
  await page.waitForSelector('#tooltip:not([hidden]):has-text("The glossary couldn’t be loaded")');
  assert.match(await page.locator('#announcer').innerText(), /The glossary couldn’t be loaded/);
  await page.evaluate(() => (location.hash = '#/glossary'));
  await page.waitForSelector('#view :text("The glossary couldn’t be loaded")');
  // Back: a new visit asks again.
  await page.unroute('**/js/glossary-data.js*');
  await page.evaluate(() => (location.hash = '#/help'));
  await page.waitForSelector('#view h1');
  await page.evaluate(() => (location.hash = '#/glossary'));
  await page.waitForSelector('.glossary dt');
  assert.ok((await page.locator('.glossary dt').count()) >= 60);
  assert.ok((await page.locator('.glossary dd').first().innerText()).length > 10);
  // In another browser, Try again asks again.
  const other = await openPage();
  await other.page.route('**/js/glossary-data.js*', (r) => r.abort());
  await other.page.goto(`${httpBase}#/glossary`);
  await other.page.waitForSelector('#view :text("The glossary couldn’t be loaded")');
  await other.page.unroute('**/js/glossary-data.js*');
  await other.page.click('[data-glossary-retry]');
  await other.page.waitForSelector('.glossary dt');
  await other.page.close();
  // From disk too, with the palette's terms grouped once loaded.
  await page.goto(`${fileBase}#/glossary/baseline`);
  await page.waitForFunction(() => document.activeElement?.id === 'term-baseline');
  assert.match(await page.locator('#term-baseline + dd').innerText(), /^The usual level of a signal/);
  await page.keyboard.press('Control+k');
  await page.locator('dialog.palette input').fill('cohen');
  await page.locator('dialog.palette [role=option]:has-text("Cohen\'s d"):has-text("Analysis")').first().waitFor();
  const unexpected = (list) => list.filter((e) => !/glossary-data\.js|ERR_FAILED/.test(e));
  assert.deepEqual(unexpected(errors), []);
  assert.deepEqual(unexpected(other.errors), []);
  await page.close();
});

test('first run: a welcome asks what you do, sets your start page and menu, and comes back from Help (U4.06)', async () => {
  // A person's browser (not an automated one) is greeted on the first visit only.
  const { page, errors } = await openPage({ viewport: { width: 1280, height: 800 } });
  await page.addInitScript(() => Object.defineProperty(navigator, 'webdriver', { get: () => false }));
  await page.goto(`${httpBase}#/`);
  const welcome = page.locator('dialog[open]:has([data-welcome])');
  await welcome.waitFor();
  assert.equal(await welcome.locator('h2').innerText(), 'Welcome to Tiles');
  assert.match(await welcome.innerText(), /demo plant/);
  assert.equal(await welcome.locator('[data-role]').count(), 4);
  // A shift lead: the Shopfloor first, pinned with Warnings and Plant; Data and Design folded.
  await welcome.locator('[data-role="shift-lead"]').click();
  await welcome.locator('a:has-text("Go to Shopfloor")').waitFor();
  assert.match(await welcome.innerText(), /Tiles will open at Shopfloor, with Shopfloor, Warnings and Plant pinned/);
  await welcome.locator('a:has-text("Go to Shopfloor")').click();
  await page.waitForFunction(() => location.hash === '#/shopfloor');
  assert.equal(await page.locator('dialog[open]').count(), 0);
  assert.deepEqual(await page.locator('#nav [data-key^="nav-pinned-"] .nav-label').allInnerTexts(), [
    'Shopfloor',
    'Warnings',
    'Plant',
  ]);
  // Opened again without a page in its address: the start page, and no second welcome.
  await page.goto('about:blank');
  await page.goto(`${httpBase}#/`);
  await page.waitForFunction(() => location.hash === '#/shopfloor');
  await page.waitForTimeout(300);
  assert.equal(await page.locator('dialog[open]').count(), 0);
  // The Home link still goes home.
  await page.click('#nav a[href="#/"]');
  await page.waitForFunction(() => location.hash === '#/');
  await page.waitForTimeout(200);
  assert.equal(await page.evaluate(() => location.hash), '#/');
  // Help shows it again; Just look around closes it.
  await page.goto(`${httpBase}#/help`);
  await page.click('[data-show-welcome]');
  await welcome.waitFor();
  await welcome.locator('[data-welcome-skip]').click();
  await page.waitForSelector('dialog[open]', { state: 'detached' });
  assert.deepEqual(errors, []);
  await page.close();
});

test('automated browsers are not greeted; the palette shows the welcome', async () => {
  const { page, errors } = await openPage();
  await page.goto(`${httpBase}#/`);
  await page.waitForSelector('#view h1');
  await page.waitForTimeout(300);
  assert.equal(await page.locator('dialog[open]').count(), 0);
  await page.keyboard.press('Control+k');
  await page.locator('dialog.palette input').fill('welcome');
  await page.locator('dialog.palette [role=option]:has-text("Show the welcome")').click();
  await page.locator('dialog[open] [data-welcome]').waitFor();
  await page.keyboard.press('Escape');
  await page.waitForSelector('dialog[open]', { state: 'detached' });
  assert.deepEqual(errors, []);
  await page.close();
});

// Walks a guided tour (U4.07) from Help: each step's part of the page is found and lit, its popover
// has the focus and counts the steps; `before[i]` runs on step i before Next. Done ends it.
async function walkTour(page, id, steps, before = {}) {
  await page.goto(page.url().replace(/#.*$/, '#/help'));
  await page.click(`[data-start-tour="${id}"]`);
  const pop = page.locator(`.tour-pop[data-tour="${id}"]`);
  for (let i = 0; i < steps; i++) {
    await pop.locator('#tour-count', { hasText: `step ${i + 1} of ${steps}` }).waitFor();
    assert.equal(
      await pop.locator('[data-tour-missing]').count(),
      0,
      `${id} step ${i + 1}: its part of the page is there`,
    );
    await page.locator('.tour-spot').waitFor({ state: 'visible' }); // lit (on the next frame)
    assert.equal(await page.evaluate(() => document.activeElement?.id), 'tour-title');
    if (before[i]) await before[i]();
    await pop.locator('[data-tour-next]').click();
  }
  await page.waitForSelector('.tour-pop', { state: 'detached' });
  assert.equal(await page.locator('.tour-spot').count(), 0);
}

test('guided tours: change the plant model and ask the copilot, end to end (U4.07)', async () => {
  const { page, errors } = await openPage({ viewport: { width: 1280, height: 800 } });
  await page.goto(`${httpBase}#/help`);
  // On the guide's first page, every tour; those of the API's data say they need it.
  assert.equal(await page.locator('.tour-list [data-start-tour]').count(), 4);
  assert.ok(await page.locator('[data-start-tour="triage"]').isDisabled());
  await walkTour(page, 'ontology', 4, {
    // Staging a node is what the next step, Commit, is about.
    1: async () => {
      await page.fill('#node-form [name=label]', 'Tour alarm stream');
      await page.click('#node-form button[type=submit]');
      await page.waitForSelector('#commit-form');
    },
  });
  await walkTour(page, 'copilot', 2);
  // Back goes to the step before; Escape leaves the tour at any step.
  await page.goto(`${httpBase}#/help`);
  await page.click('[data-start-tour="copilot"]');
  await page.locator('.tour-pop [data-tour-next]').click();
  await page.locator('.tour-pop #tour-count:has-text("step 2 of 2")').waitFor();
  await page.locator('.tour-pop [data-tour-back]').click();
  await page.locator('.tour-pop #tour-count:has-text("step 1 of 2")').waitFor();
  await page.keyboard.press('Escape');
  await page.waitForSelector('.tour-pop', { state: 'detached' });
  // Started from the command palette, the tour keeps the focus once the palette has gone.
  await page.keyboard.press('Control+k');
  await page.locator('dialog.palette input').fill('tour copilot');
  await page.locator('dialog.palette [role=option]:has-text("Take the tour: Ask the copilot")').click();
  await page.waitForSelector('dialog.palette', { state: 'detached' });
  await page.waitForFunction(() => document.activeElement?.id === 'tour-title');
  await page.waitForTimeout(500);
  assert.equal(await page.evaluate(() => document.activeElement?.id), 'tour-title');
  await page.keyboard.press('Escape');
  await page.waitForSelector('.tour-pop', { state: 'detached' });
  assert.deepEqual(errors, []);
  await page.close();
});

test('a tooltip shown by the focus stays while the page scrolls; one shown by pointing goes', async () => {
  const { page, errors } = await openPage({ viewport: { width: 1280, height: 600 } });
  await page.goto(`${httpBase}#/help`);
  await page.waitForSelector('.help-article');
  // Tabbed to, the top bar's help button shows its tooltip; scrolling the page keeps it.
  await page.focus('#theme');
  await page.keyboard.press('Shift+Tab');
  await page.waitForSelector('#tooltip:not([hidden])');
  await page.evaluate(() => window.scrollBy(0, 400));
  await page.waitForTimeout(200);
  assert.ok(await page.locator('#tooltip').isVisible(), 'still shown after a scroll');
  // Pointed at, a tooltip goes with a scroll.
  await page.keyboard.press('Escape');
  await page.locator('#theme').hover();
  await page.waitForSelector('#tooltip:not([hidden])');
  await page.locator('#view').focus();
  await page.evaluate(() => window.scrollBy(0, -200));
  await page.waitForSelector('#tooltip', { state: 'hidden' });
  assert.deepEqual(errors, []);
  await page.close();
});

test('guided tours: triage a warning and plot a signal, end to end with the API (U4.07)', async (t) => {
  const fake = createFakeApi();
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  raiseFrictionWarnings(fake);
  fake.addSignal('oven.temp', { source: 'import:oven.csv', unit: '°C' });
  fake.samples.set('oven.temp|2026-09-05T05:00:00.000000Z', 180);
  const { page, errors } = await openAs(t, apiUrl, null, 'warnings');
  await page.waitForSelector('[data-warning-list] [data-warning]');
  // The third step opens the first warning to show its chart.
  await walkTour(page, 'triage', 4);
  // With nothing plotted, the steps about a plot say so.
  await page.goto(`${httpBase}?api=${encodeURIComponent(apiUrl)}#/help`);
  await page.click('[data-start-tour="plot"]');
  await page.locator('.tour-pop #tour-count:has-text("step 1 of 3")').waitFor();
  await page.locator('.tour-pop [data-tour-next]').click();
  await page.locator('.tour-pop [data-tour-missing]:has-text("Plot a signal first")').waitFor();
  await page.keyboard.press('Escape');
  await page.waitForSelector('.tour-pop', { state: 'detached' });
  await walkTour(page, 'plot', 3, {
    0: async () => {
      await page.fill('#explorer-search [name=q]', 'oven');
      await page.click('[data-explorer-found] [data-add]');
      await page.waitForSelector('[data-charts] svg');
    },
  });
  assert.deepEqual(errors, []);
});

test("what's new: a dot on the help button after an update, the changelog's top section in a sheet (U4.08)", async () => {
  const { page, errors } = await openPage({ viewport: { width: 1280, height: 800 } });
  await page.goto(`${httpBase}#/`);
  await page.waitForSelector('#view h1');
  // A first visit only notes the version: no dot.
  assert.equal(await page.locator('#help-open.has-news').count(), 0);
  // Someone who last saw an older version gets the dot, named for screen readers.
  await page.evaluate(() => localStorage.setItem('tiles:whats-new-seen', JSON.stringify('0.0.1')));
  await page.reload();
  await page.waitForSelector('#help-open.has-news');
  assert.match(await page.getAttribute('#help-open', 'aria-label'), /what’s new in \d+\.\d+\.\d+/);
  // From the page's help: What's new, its version and entries that open their pages.
  await page.click('#help-open');
  const help = page.locator('dialog.sheet[open]');
  await help.locator('[data-whats-new]').click();
  const news = page.locator('dialog.sheet[open]:has(.whats-new)');
  await news.waitFor();
  assert.match(await news.locator('.sheet-head h2').innerText(), /^Version \d+\.\d+\.\d+/);
  assert.ok((await news.locator('.whats-new li').count()) >= 1);
  // Read: the dot goes, and stays gone.
  assert.equal(await page.locator('#help-open.has-news').count(), 0);
  // An entry whose task is a page opens it (1.0.0's do; a new version's may not name one yet).
  const link = news.locator('.whats-new-link').first();
  if (await link.count()) {
    const href = await link.getAttribute('href');
    await link.click();
    await page.waitForFunction((h) => location.hash === h, href);
  } else await page.keyboard.press('Escape');
  await page.waitForSelector('dialog[open]', { state: 'detached' });
  await page.reload();
  await page.waitForSelector('#view h1');
  assert.equal(await page.locator('#help-open.has-news').count(), 0);
  // The palette opens it too.
  await page.keyboard.press('Control+k');
  await page.locator('dialog.palette input').fill('what');
  await page.locator('dialog.palette [role=option]:has-text("What’s new")').click();
  await news.waitFor();
  await page.keyboard.press('Escape');
  await page.waitForSelector('dialog[open]', { state: 'detached' });
  assert.deepEqual(errors, []);
  await page.close();
});

test('the command palette shows the guide and the glossary as they arrive, when typed before them', async () => {
  const { page, errors } = await openPage();
  // Both files are held until let go: typing comes first, as for someone quick.
  const release = {};
  for (const file of ['help-data.js', 'glossary-data.js']) {
    const held = new Promise((r) => (release[file] = r));
    await page.route(`**/js/${file}*`, async (route) => {
      await held;
      await route.continue();
    });
  }
  await page.goto(`${httpBase}#/`);
  await page.waitForSelector('#view h1');
  await page.keyboard.press('Control+k');
  const palette = page.locator('dialog.palette[open]');
  await palette.waitFor();
  await palette.locator('input[role=combobox]').fill('warn');
  const options = palette.locator('[role=option]');
  const before = await options.allInnerTexts();
  assert.ok(!before.some((o) => o.startsWith('Two separate states')), 'the guide is not there yet');
  assert.ok(before.includes('Warning'), 'a term, without its group yet');
  await page.keyboard.press('End'); // the last option, which more options above will move down
  assert.equal(await palette.locator('[aria-selected=true]').innerText(), 'Ask the copilot “warn”');
  // The guide arrives, then the glossary: the list shows them without another key pressed.
  release['help-data.js']();
  await palette.locator('[role=option]:has-text("Two separate states")').waitFor();
  release['glossary-data.js']();
  await palette.locator('.palette-hint:text-is("Warnings and detectors")').first().waitFor();
  assert.deepEqual(await options.allInnerTexts(), [
    'Warnings\nOperations',
    'Warning performance\nOperations',
    'Triage open warnings',
    'Warnings',
    'Warning performance',
    'Two separate states\nWarnings',
    'Warning\nWarnings and detectors',
    'Warning time\nWarnings and detectors',
    'Ask the copilot “warn”',
  ]);
  // The option chosen stays chosen.
  assert.equal(await palette.locator('[aria-selected=true]').innerText(), 'Ask the copilot “warn”');
  assert.deepEqual(errors, []);
  await page.close();
});

test('a closed command palette stops listening for new items (#452)', async () => {
  const { page, errors } = await openPage();
  await page.goto(`${httpBase}#/`);
  await page.waitForSelector('#view h1');
  // Opened and closed three times; each closed palette's list is kept to see whether it is drawn again.
  for (let i = 0; i < 3; i++) {
    await page.keyboard.press('Control+k');
    await page.locator('dialog.palette[open] [role=option]').first().waitFor();
    await page.evaluate(() => (window.closedLists ??= []).push(document.querySelector('dialog.palette #palette-list')));
    await page.keyboard.press('Escape');
    await page.waitForSelector('dialog.palette', { state: 'detached' });
  }
  // One left open: told of new items, it draws its list again (so the event does reach a listener).
  await page.keyboard.press('Control+k');
  await page.locator('dialog.palette[open] [role=option]').first().waitFor();
  const drawn = await page.evaluate(() => {
    const open = document.querySelector('dialog.palette[open] #palette-list');
    for (const list of [...window.closedLists, open]) list.innerHTML = '';
    window.dispatchEvent(new Event('tiles:palette-items'));
    return { open: open.childElementCount > 0, closed: window.closedLists.map((l) => l.childElementCount) };
  });
  assert.deepEqual(drawn, { open: true, closed: [0, 0, 0] });
  assert.deepEqual(errors, []);
  await page.close();
});

test('the command palette: Ctrl K or / opens it, typing ranks, arrows move, Enter goes', async () => {
  const { page, errors } = await openPage();
  await page.goto(`${httpBase}#/`);
  await page.waitForSelector('#view h1');
  await page.keyboard.press('Control+k');
  const palette = page.locator('dialog.palette[open]');
  await palette.waitFor();
  const input = palette.locator('input[role=combobox]');
  assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('role')), 'combobox');
  await page.waitForFunction(() => window.tilesHelp); // the guide's headings: asked for as it opens
  await page.waitForFunction(() => window.tilesGlossary); // the terms' groups: asked for when idle
  await input.fill('warn');
  const options = palette.locator('[role=option]');
  // Both start with it: the menu's order holds; then the action with a word starting with it; the
  // best five of the guide's headings (U4.04) and the glossary's terms (U4.05); and asking the copilot what was typed (U4.02).
  assert.deepEqual(await options.allInnerTexts(), [
    'Warnings\nOperations',
    'Warning performance\nOperations',
    'Triage open warnings',
    'Warnings',
    'Warning performance',
    'Two separate states\nWarnings',
    'Warning\nWarnings and detectors',
    'Warning time\nWarnings and detectors',
    'Ask the copilot “warn”',
  ]);
  assert.equal(await input.getAttribute('aria-activedescendant'), 'palette-0');
  await page.keyboard.press('ArrowDown');
  assert.equal(await palette.locator('[aria-selected=true]').innerText(), 'Warning performance\nOperations');
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('Enter');
  await page.waitForSelector('dialog.palette', { state: 'detached' });
  await page.waitForSelector('#view h1:text-is("Warnings")');
  // "/" opens it too (not while typing in a field); the last pick comes first; Escape closes.
  await page.keyboard.press('/');
  await palette.waitFor();
  assert.match(await palette.locator('.palette-group').first().innerText(), /Recent/);
  assert.match(await options.first().innerText(), /^Warnings/);
  await input.fill('zzqx');
  await palette.locator('.palette-status:has-text("Nothing matches")').waitFor();
  // Only the copilot can be asked about it.
  assert.deepEqual(await options.allInnerTexts(), ['Ask the copilot “zzqx”']);
  assert.equal(await input.getAttribute('aria-activedescendant'), 'palette-0');
  await page.keyboard.press('Escape');
  await page.waitForSelector('dialog.palette', { state: 'detached' });
  // The top bar's button opens it, and actions run from it.
  await page.click('#palette-open');
  await palette.waitFor();
  await input.fill('dark theme');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => document.documentElement.dataset.theme === 'dark');
  assert.deepEqual(errors, []);
  await page.close();
});

test('the palette finds the site’s signals through the API', async (t) => {
  const fake = createFakeApi();
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  fake.addSignal('press1.temperature', { unit: '°C' });
  const a = await openAs(t, apiUrl, null, '');
  await a.page.keyboard.press('Control+k');
  const palette = a.page.locator('dialog.palette[open]');
  await palette.locator('input').fill('press');
  await palette.locator('.palette-group:has-text("Signals")').waitFor();
  await palette.locator('.palette-item:has-text("press1.temperature")').click();
  // The Explorer opens with it (and tidies the link to #/explorer).
  await a.page.waitForSelector('#view h1:has-text("Data explorer")');
  await a.page.waitForSelector('#view :text("press1.temperature")');
  assert.deepEqual(a.errors, []);
});

test('the palette searches the whole site, keeps the records picked, and starts each key task (U4.02)', async (t) => {
  const fake = createFakeApi();
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  raiseFrictionWarnings(fake); // dc1.friction, dc2.friction and their warnings
  fake.commitAs(
    'maria',
    [{ kind: 'addNode', node: { id: 'plc-friction', type: 'PLC', label: 'Friction PLC', props: {} } }],
    'add the friction PLC',
  );
  const site = '11111111-1111-1111-1111-111111111111';
  await fetch(`${apiUrl}/sites/${site}/documents?title=Friction%20SOP&filename=sop.txt`, {
    method: 'POST',
    headers: { 'content-type': 'text/plain', 'x-tiles-user': 'demo@example.com' },
    body: 'Start-up\fKeep plunger friction low.',
  });
  const a = await openAs(t, apiUrl, null, '');
  const page = a.page;
  await page.waitForSelector('#view h1');
  const palette = page.locator('dialog.palette[open]');
  const input = palette.locator('input[role=combobox]');
  const open = async (q) => {
    await page.waitForSelector('dialog.palette', { state: 'detached' }); // the last one has closed
    await page.keyboard.press('Control+k');
    await palette.waitFor();
    await input.fill(q);
  };

  // One query finds every kind of record, grouped, each with what to know of it.
  await open('friction');
  for (const group of ['Signals', 'Warnings', 'Ontology', 'Documents'])
    await palette.locator(`.palette-group:text-is("${group}")`).waitFor();
  assert.match(await palette.locator('.palette-item:has-text("Friction SOP")').innerText(), /page 2/);
  // A warning opens on the Warnings page, named in the address.
  await palette.locator('[role=group]:has(.palette-group:text-is("Warnings")) .palette-item').first().click();
  await page.waitForSelector('[data-warning-detail]');
  assert.match(await page.evaluate(() => location.hash), /^#\/warnings\?warning=/);
  // The record picked comes back first, among the recent picks.
  await page.waitForSelector('dialog.palette', { state: 'detached' });
  await page.keyboard.press('Control+k');
  await palette.waitFor();
  assert.equal(await palette.locator('.palette-group').first().innerText(), 'Recent');
  assert.match(await palette.locator('[role=option]').first().innerText(), /dc[12]\.friction/);
  await page.keyboard.press('Escape');
  await page.waitForSelector('dialog.palette', { state: 'detached' });

  // An ontology node opens selected on the canvas.
  await open('friction plc');
  await palette
    .locator('[role=group]:has(.palette-group:text-is("Ontology")) .palette-item:has-text("Friction PLC")')
    .click();
  await page.waitForSelector('#inspector h2:text-is("Friction PLC")');
  assert.match(await page.evaluate(() => location.hash), /^#\/ontology\?node=/); // it stays there (U1.06)

  // What is typed can be asked of the copilot: it waits in the box, Enter sends it.
  await open('why is DC-02 running hot');
  await palette.locator('.palette-item:has-text("Ask the copilot “why is DC-02 running hot”")').click();
  await page.waitForFunction(() => document.title.startsWith('Copilot'));
  assert.equal(await page.inputValue('#view [name=q]'), 'why is DC-02 running hot');

  // Each of the six key tasks starts from the palette (U1.01).
  for (const [action, title] of [
    ['Triage open warnings', 'Warnings'],
    ['Plot a signal', 'Data explorer'],
    ['Change the ontology', 'Ontology builder'],
    ['Run a correlation on a batch table', 'Correlation finder'],
    ['Ask the copilot', 'Copilot'],
    ['Set up a new site', 'Set up a site'],
  ]) {
    await open(action);
    await palette.locator(`.palette-item:has-text("${action}")`).first().click();
    await page.waitForFunction((t) => document.title.startsWith(t), title);
  }
  assert.deepEqual(a.errors, []);
});

test('the palette asks for signals typed before the site has loaded', async (t) => {
  // The sign-in settings answer late, so the site loads after the query is typed.
  const fake = createFakeApi({ slowAuthConfigMs: 1500 });
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  fake.addSignal('press1.temperature', { unit: '°C' });
  const a = await openAs(t, apiUrl, null, '');
  await a.page.keyboard.press('Control+k');
  const palette = a.page.locator('dialog.palette[open]');
  await palette.locator('input').fill('press');
  await palette.locator('.palette-item:has-text("press1.temperature")').waitFor();
  assert.deepEqual(a.errors, []);
});

test('an API error stays with its request ID until dismissed, and is read out once', async (t) => {
  const fake = createFakeApi();
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  fake.addSignal('press1.temperature');
  fake.failSearch('broken');
  const a = await openAs(t, apiUrl, null, 'signals');
  await a.page.waitForSelector('#signal-search');
  await a.page.clock.install(); // time is moved on below, rather than waited out
  await a.page.fill('#signal-search [name=q]', 'broken');
  await a.page.press('#signal-search [name=q]', 'Enter');
  const item = a.page.locator('.toast-item[data-type=error]:not([data-state=closed])');
  await item.waitFor();
  await a.page.clock.runFor(500);
  // What happened (the API had a problem), why (its words) and what to do, with the request ID.
  assert.match(
    await item.innerText(),
    /The Tiles API had a problem[\s\S]*The catalogue is busy\. Try again[\s\S]*Request ID\s+req-\d{6}/,
  );
  // Read once, as an alert; the visible stack isn't a live region too.
  assert.match(
    await a.page.locator('[data-toast-announce=alert]').innerText(),
    /had a problem.*catalogue is busy.*req-\d{6}/,
  );
  assert.equal(await a.page.locator('#toast').getAttribute('aria-live'), null);
  // The same failure again refreshes the toast without reading it out again.
  await a.page.evaluate(() => (document.querySelector('[data-toast-announce=alert]').textContent = ''));
  await a.page.press('#signal-search [name=q]', 'Enter');
  await a.page.clock.runFor(500);
  await item.waitFor();
  assert.equal(await a.page.locator('[data-toast-announce=alert]').textContent(), '');
  // It doesn't go on its own.
  await a.page.mouse.move(5, 5);
  await a.page.clock.runFor(60_000);
  assert.equal(await item.count(), 1);
  await item.locator('.toast-close').click();
  await item.waitFor({ state: 'detached' });
  assert.deepEqual(
    a.errors.filter((e) => !/503/.test(e)),
    [],
  );
});

test('copilot answers a suggested question with its steps', async () => {
  const { page, errors } = await openPage();
  await page.goto(`${httpBase}#/chat`);
  await page.click('text=Is the DC-02 plunger at risk of seizing?');
  await page.waitForSelector('.msg.bot .trace');
  assert.match(await page.locator('.msg.bot').last().innerText(), /friction warning/);
  assert.deepEqual(errors, []);
  await page.close();
});

test('ontology change can be staged, committed and reverted', async () => {
  const { page, errors } = await openPage();
  await page.goto(`${httpBase}#/ontology`);
  await page.fill('#node-form [name=label]', 'Alarm stream DC-02');
  await page.selectOption('#node-form [name=type]', 'Signal');
  await page.click('#node-form button');
  await page.fill('#commit-form [name=message]', 'add alarms node');
  await page.click('#commit-form button[type=submit]');
  await page.click('[data-tab=history]');
  const before = await page.locator('.commit').count();
  assert.match(await page.locator('.commit').first().innerText(), /add alarms node/);
  await page.locator('[data-revert]').first().click();
  assert.equal(await page.locator('.commit').count(), before + 1);
  assert.match(await page.locator('.commit').first().innerText(), /Revert "add alarms node"/);
  assert.deepEqual(errors, []);
  await page.close();
});

test('ontology nodes are as wide as their column’s longest name; a longer one ends in an ellipsis (H-14)', async () => {
  const { page, errors } = await openPage({ viewport: { width: 1440, height: 900 } });
  await page.goto(`${httpBase}#/ontology`);
  await page.waitForSelector('[data-canvas] [data-node]');
  // The demo's longest name is shown whole, its box wider than a column's narrowest.
  const node = page.locator('[data-canvas] [data-node]', { hasText: 'Plunger friction virtual sensor' });
  assert.equal(await node.locator('text:not(.fold)').textContent(), 'Plunger friction virtual sensor');
  assert.ok(Number(await node.locator('rect').first().getAttribute('width')) > 134);
  assert.equal(await node.locator('.more').count(), 0);
  const fits = await node.evaluate((g) => {
    const text = g.querySelector('text').getBBox();
    return text.x + text.width <= Number(g.querySelector('rect').getAttribute('width')) - 6;
  });
  assert.equal(fits, true);
  // A name too long for any column: its first words, then an ellipsis; the name read out is whole.
  const long = 'Hydraulic accumulator nitrogen pre-charge pressure on the operator side';
  await page.fill('#node-form [name=label]', long);
  await page.selectOption('#node-form [name=type]', 'Signal');
  await page.click('#node-form button');
  const added = page.locator('[data-canvas] [data-node]', { hasText: 'Hydraulic accumulator' });
  await added.waitFor();
  const shown = await added.locator('text:not(.fold)').textContent();
  assert.ok(long.startsWith(`${shown} `), shown); // whole words
  assert.equal(await added.locator('.more').count(), 1);
  assert.equal(await added.getAttribute('aria-label'), `Signal ${long}`);
  // Its whole name and type show on hover, and on focus from the keyboard, without being read twice.
  await added.hover();
  await page.waitForSelector(`#tooltip:not([hidden]):has-text("Signal: ${long}")`);
  assert.equal(await added.getAttribute('aria-describedby'), null);
  await page.mouse.move(0, 0);
  await page.waitForSelector('#tooltip', { state: 'hidden' });
  await page.keyboard.press('Shift');
  await added.focus();
  await page.waitForSelector(`#tooltip:not([hidden]):has-text("Signal: ${long}")`);
  assert.equal(await added.getAttribute('aria-describedby'), null);
  assert.deepEqual(errors, []);
  await page.close();
});

test('pages are headed by their names, and the Design studio writes units as the guide does (review H-16, H-17)', async (t) => {
  const { page, errors } = await openPage();
  t.after(() => page.close());
  for (const [route, name] of [
    ['ontology', 'Ontology builder'],
    ['chat', 'Copilot'],
    ['physics', 'Factory physics'],
    ['quality', 'Process & quality'],
  ]) {
    await page.goto(`${httpBase}#/${route}`);
    assert.equal(await page.locator('#view h1').innerText(), name);
  }
  await page.goto(`${httpBase}#/design`);
  await page.waitForSelector('#view h1');
  const text = await page.locator('#view').innerText();
  assert.match(text, /\b\d+\.\d%/); // a percentage, without a space before %
  assert.doesNotMatch(text, /\d %/);
  assert.match(text, /\d\.\d\d–\d+\.\d\d kN/); // the sweep's range: an en dash, no spaces
  assert.doesNotMatch(text, /\d – \d/);
  assert.deepEqual(errors, []);
});

test('the ontology builder: a type confirmed by keyboard stays; a drag the data model has no relationship for asks (#432)', async (t) => {
  const { page, errors } = await openPage({ viewport: { width: 1600, height: 1000 } });
  t.after(() => page.close());
  await page.goto(`${httpBase}#/ontology`);
  const type = page.locator('#node-form [name=type]');
  // The type picker opened with the pointer and closed again: chosen as it stands, so a node
  // linked from a machine stays a Machine.
  assert.equal(await type.inputValue(), 'Machine');
  await type.click();
  await page.keyboard.press('Escape');
  await page.focus('#node-form [name=from]'); // its options come as it is first used (U3.07)
  await page.selectOption('#node-form [name=from]', 'm-cut01');
  assert.equal(await type.inputValue(), 'Machine');
  await page.reload();
  // The type picker opened and the selected Machine confirmed: no input or change event comes,
  // and still a node linked from a machine stays a Machine (selectOption can't test this).
  assert.equal(await type.inputValue(), 'Machine');
  await type.focus();
  await page.keyboard.press('Alt+ArrowDown');
  await page.keyboard.press('Enter');
  await page.focus('#node-form [name=from]'); // its options come as it is first used (U3.07)
  await page.selectOption('#node-form [name=from]', 'm-cut01');
  assert.equal(await type.inputValue(), 'Machine');
  assert.equal(await page.inputValue('#node-form [name=rel]'), 'feeds'); // the relationship still follows
  // Tabbing through the relationship doesn't choose it: it follows the next node linked from.
  await page.focus('#node-form [name=from]');
  await page.keyboard.press('Tab');
  assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('name')), 'rel');
  await page.keyboard.press('Tab');
  await page.selectOption('#node-form [name=from]', 'ln-cut1');
  assert.equal(await page.inputValue('#node-form [name=rel]'), 'contains');
  // A type the data model has no relationship for under the line (a PLC): the relationship is
  // left to choose, and the node isn't staged until it is. Linked first, then the type changed:
  const rel = () => page.inputValue('#node-form [name=rel]');
  await page.selectOption('#node-form [name=type]', 'PLC');
  assert.equal(await rel(), '');
  await page.selectOption('#node-form [name=type]', 'Machine');
  assert.equal(await rel(), 'contains');
  // The type first, then linked: from a machine its PLC, from the line nothing.
  await page.selectOption('#node-form [name=type]', 'PLC');
  await page.selectOption('#node-form [name=from]', 'm-cut01');
  assert.equal(await rel(), 'controlledBy');
  await page.selectOption('#node-form [name=from]', 'ln-cut1');
  assert.equal(await rel(), '');
  await page.fill('#node-form [name=label]', 'PLC Line 1');
  const asked =
    '#node-form .error-summary:has-text("Choose a relationship: the data model has none for these two types.")';
  const invalid = () => page.getAttribute('#node-form [name=rel]', 'aria-invalid');
  await page.click('#node-form button[type=submit]');
  await page.waitForSelector(asked);
  assert.equal(await invalid(), 'true');
  assert.equal(await page.locator('.staged-bar').count(), 0, 'nothing staged without a relationship');
  // Answered by a type the data model relates to the line: the relationship fills in and the error
  // goes with it (#461). Then back to a PLC and asked again.
  await page.selectOption('#node-form [name=type]', 'Machine');
  assert.equal(await rel(), 'contains');
  assert.equal(await page.locator(asked).count(), 0);
  assert.equal(await page.locator('#node-form .error-summary').count(), 0);
  assert.notEqual(await invalid(), 'true');
  await page.selectOption('#node-form [name=type]', 'PLC');
  assert.equal(await rel(), '');
  await page.click('#node-form button[type=submit]');
  await page.waitForSelector(asked);
  assert.equal(await invalid(), 'true');
  // Answered by choosing one, or by linking from nothing: the error goes at once.
  await page.selectOption('#node-form [name=rel]', 'contains');
  assert.equal(await page.locator(asked).count(), 0);
  assert.notEqual(await invalid(), 'true');
  await page.selectOption('#node-form [name=rel]', '');
  await page.click('#node-form button[type=submit]');
  await page.waitForSelector(asked);
  await page.selectOption('#node-form [name=from]', '');
  assert.equal(await page.locator(asked).count(), 0);
  assert.notEqual(await invalid(), 'true');
  // A relationship chosen stays when the type changes.
  await page.selectOption('#node-form [name=rel]', 'feeds');
  await page.selectOption('#node-form [name=from]', 'ln-cut1');
  await page.selectOption('#node-form [name=type]', 'Machine');
  assert.equal(await rel(), 'feeds');
  await page.selectOption('#node-form [name=from]', '');

  // A drag from a line onto a PLC: the data model gives controlledBy to machines only, so nothing
  // is suggested and a relationship must be chosen.
  await page.click('[data-node="ln-cut1"]');
  await page.waitForSelector('#inspector h2:has-text("Cutting Line 1")');
  const handle = await page.locator('[data-node="ln-cut1"] [data-handle]').boundingBox();
  const target = await page.locator('[data-node="plc-cut"]').boundingBox();
  await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
  await page.mouse.down();
  await page.mouse.move(target.x + target.width / 2, target.y + target.height / 2, { steps: 8 });
  await page.mouse.up();
  await page.waitForSelector('#drag-link-form');
  assert.equal(await page.inputValue('#drag-link-form [name=rel]'), '');
  assert.equal(await page.getAttribute('#drag-link-form [name=rel]', 'aria-describedby'), 'drag-link-none');
  assert.equal(await page.getAttribute('#drag-link-form [name=rel]', 'required'), '');
  assert.match(
    await page.locator('#drag-link-none').innerText(),
    /^The data model has no relationship from Line to PLC\. Choose one, or swap the direction\.$/,
  );
  await page.click('#drag-link-form button[type=submit]');
  assert.equal(await page.locator('.staged-bar').count(), 0, 'nothing staged without a relationship');
  // Swapped, a PLC to a line has none either; a machine to its PLC has one.
  await page.click('[data-link-swap]');
  await page.waitForSelector('#inspector p:has-text("Cutting Line 1 Line")');
  assert.equal(await page.inputValue('#drag-link-form [name=rel]'), '');
  await page.click('[data-link-cancel]');
  assert.deepEqual(errors, []);
});

test('the ontology builder: relate by dragging, several at once, keys, minimap, undo and redo (U5.05)', async (t) => {
  const { page, errors } = await openPage({ viewport: { width: 1600, height: 1000 } });
  t.after(() => page.close());
  await page.goto(`${httpBase}#/ontology`);
  const uncommitted = (n) => page.waitForSelector(`.staged-bar .badge:has-text("${n} uncommitted")`);
  const viewBox = async () => (await page.getAttribute('svg[data-canvas]', 'viewBox')).split(' ').map(Number);

  // A new node starts as a Machine; linked from a machine, it becomes its PLC, and a type chosen
  // stays chosen (review H-22).
  const typeNow = () => page.inputValue('#node-form [name=type]');
  assert.equal(await typeNow(), 'Machine');
  await page.focus('#node-form [name=from]'); // its options come as it is first used (U3.07)
  await page.selectOption('#node-form [name=from]', 'm-cut01');
  assert.equal(await typeNow(), 'PLC');
  assert.equal(await page.inputValue('#node-form [name=rel]'), 'controlledBy');
  await page.selectOption('#node-form [name=type]', 'Process');
  await page.selectOption('#node-form [name=from]', 'ln-cut1');
  assert.equal(await typeNow(), 'Process');
  await page.selectOption('#node-form [name=from]', '');

  // A new machine, then a drag from its line's handle onto it: the relationship its types suggest.
  await page.selectOption('#node-form [name=type]', 'Machine');
  await page.fill('#node-form [name=label]', 'Laser cutter C-02');
  await page.click('#node-form button[type=submit]');
  await uncommitted(1);
  await page.click('[data-node="ln-cut1"]');
  await page.waitForSelector('#inspector h2:has-text("Cutting Line 1")');
  const handle = await page.locator('[data-node="ln-cut1"] [data-handle]').boundingBox();
  const target = await page.locator('[data-node="machine-laser-cutter-c-02"]').boundingBox();
  await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
  await page.mouse.down();
  await page.mouse.move(target.x + target.width / 2, target.y + target.height / 2, { steps: 8 });
  await page.mouse.up();
  await page.waitForSelector('#drag-link-form');
  assert.equal(await page.inputValue('#drag-link-form [name=rel]'), 'contains');
  assert.match(await page.locator('#inspector').innerText(), /Cutting Line 1 Line → Laser cutter C-02 Machine/);
  await page.click('#drag-link-form button[type=submit]');
  await uncommitted(2);
  assert.ok(await page.locator('path.edge.hl').count(), 'the new relationship is drawn');

  // Ctrl Z takes back the relationship, Ctrl Shift Z puts it back; the buttons do the same.
  await page.focus('[data-node="ln-cut1"]');
  await page.keyboard.press('Control+z');
  await uncommitted(1);
  await page.keyboard.press('Control+Shift+z');
  await uncommitted(2);
  await page.click('[data-undo]');
  await uncommitted(1);
  assert.match(await page.locator('[data-undo-note]').textContent(), /Undid 1 change/);
  await page.click('[data-redo]');
  await uncommitted(2);

  // Shift-click selects several; a property set on all of them is one step to undo.
  await page.locator('[data-node="m-cut01"]').click({ modifiers: ['Shift'] });
  await page.locator('[data-node="m-weld03"]').click({ modifiers: ['Shift'] });
  await page.waitForSelector('#inspector h2:has-text("3 nodes selected")'); // with the line selected before
  await page.locator('[data-node="ln-cut1"]').click({ modifiers: ['Shift'] }); // and out again
  await page.waitForSelector('#inspector h2:has-text("2 nodes selected")');
  await page.fill('#many-prop-form [name=key]', 'area');
  await page.fill('#many-prop-form [name=value]', 'Hall 2');
  await page.click('#many-prop-form button[type=submit]');
  await uncommitted(4);
  await page.click('[data-undo]');
  await uncommitted(2);
  await page.click('[data-redo]');
  await uncommitted(4);

  // Focus selection zooms to them; Fit to screen shows everything again.
  const all = await viewBox();
  await page.click('[data-zoom="focus"]');
  const focused = await viewBox();
  assert.ok(focused[2] < all[2], `focused: ${all} → ${focused}`);
  await page.click('[data-zoom="fit"]');
  assert.ok((await viewBox())[2] >= all[2] - 1);

  // A box dragged with Shift selects what it touches.
  await page.click('#inspector [data-deselect]');
  const a = await page.locator('[data-node="p-notch"]').boundingBox();
  const b = await page.locator('[data-node="p-shot"]').boundingBox();
  await page.keyboard.down('Shift');
  await page.mouse.move(a.x - 6, a.y - 6);
  await page.mouse.down();
  await page.mouse.move(b.x + b.width + 6, b.y + b.height + 6, { steps: 6 });
  await page.mouse.up();
  await page.keyboard.up('Shift');
  const picked = await page.locator('#inspector h2').textContent();
  assert.match(picked, /^\d+ nodes selected$/);
  for (const id of ['p-notch', 'p-shot'])
    assert.ok(await page.locator(`[data-node="${id}"].sel`).count(), `${id} selected`);

  // The arrow keys move between nodes; Escape clears the selection.
  await page.focus('[data-node="ln-cut1"]');
  await page.keyboard.press('Enter');
  await page.waitForSelector('#inspector h2:has-text("Cutting Line 1")');
  await page.keyboard.press('ArrowRight');
  const moved = await page.evaluate(() => document.activeElement?.getAttribute('data-node'));
  assert.ok(moved && moved !== 'ln-cut1', `moved to ${moved}`);
  assert.equal(await page.locator(`[data-node="${moved}"].sel`).count(), 1);
  await page.keyboard.press('Escape');
  await page.waitForSelector('#node-form');

  // The minimap moves the view: zoomed in, a press on its far corner goes there.
  for (let i = 0; i < 3; i++) await page.click('[data-zoom="in"]');
  const zoomed = await viewBox();
  const mini = await page.locator('svg[data-minimap]').boundingBox();
  await page.mouse.click(mini.x + mini.width - 4, mini.y + mini.height - 4);
  const there = await viewBox();
  assert.ok(there[0] > zoomed[0], `moved right: ${zoomed} → ${there}`);
  const frame = await page.locator('[data-mini-view]').evaluate((r) => Number(r.getAttribute('x')));
  assert.ok(Math.abs(frame - there[0]) < 1, 'the minimap frame follows the view');

  // Delete removes a node with its relationships as one step; undo brings both back.
  await page.click('[data-zoom="fit"]');
  await page.focus('[data-node="machine-laser-cutter-c-02"]');
  await page.keyboard.press('Delete');
  await uncommitted(6); // and its relationship: two more ops
  assert.equal(await page.locator('[data-node="machine-laser-cutter-c-02"]').count(), 0);
  await page.keyboard.press('Control+z');
  await uncommitted(4);
  assert.equal(await page.locator('[data-node="machine-laser-cutter-c-02"]').count(), 1);

  // Committed, there is nothing left to undo.
  await page.fill('#commit-form [name=message]', 'add laser cutter C-02');
  await page.click('#commit-form button[type=submit]');
  await page.waitForSelector('.staged-bar', { state: 'detached' });
  assert.ok(await page.locator('[data-undo]').isDisabled());
  assert.deepEqual(errors, []);
});

// Where the page says it is: its address and its breadcrumbs (U1.06).
const place = (page) =>
  page.evaluate(() => ({
    hash: location.hash,
    crumbs: [...document.querySelectorAll('#crumbs li:not(.crumb-more)')]
      .map((li) => li.textContent.trim())
      .join(' › '),
  }));
async function placed(page, hash, crumbs) {
  await page
    .waitForFunction(
      ([h, c]) =>
        location.hash === h &&
        [...document.querySelectorAll('#crumbs li:not(.crumb-more)')].map((li) => li.textContent.trim()).join(' › ') ===
          c,
      [hash, crumbs],
      { timeout: 5000 },
    )
    .catch(() => undefined);
  assert.deepEqual(await place(page), { hash, crumbs });
}

test('the ontology builder: the node selected is in the address and the breadcrumb; Back and Forward step through (U1.06)', async (t) => {
  const { page, errors } = await openPage({ viewport: { width: 1600, height: 1000 } });
  t.after(() => page.close());
  const HOME = 'Home › Ontology builder';
  const LINE = `${HOME} › Demo Cell Plant › Electrode › Cutting Line 1`;
  const CUTTER = `${LINE} › Notching Cutter C-01`;
  const inspected = (label) => page.waitForSelector(`#inspector h2:text-is("${label}")`);
  await page.goto(`${httpBase}#/ontology`);
  await page.waitForSelector('#node-form');
  await placed(page, '#/ontology', HOME);

  // Each node clicked is a step of its own.
  await page.click('[data-node="ln-cut1"]');
  await placed(page, '#/ontology?node=ln-cut1', LINE);
  await page.click('[data-node="m-cut01"]');
  await placed(page, '#/ontology?node=m-cut01', CUTTER);

  // A walk with the arrow keys is one step, however many nodes it passes; the focus stays on the node.
  const walked = [];
  for (const key of ['ArrowRight', 'ArrowDown', 'ArrowDown']) {
    await page.keyboard.press(key);
    const id = await page.evaluate(() => document.activeElement?.getAttribute('data-node'));
    assert.equal((await place(page)).hash, `#/ontology?node=${id}`);
    walked.push(id);
  }
  assert.equal(new Set(walked).size, 3, `walked ${walked}`);
  await page.goBack();
  await inspected('Notching Cutter C-01');
  await placed(page, '#/ontology?node=m-cut01', CUTTER);
  // Another walk from here is another step.
  await page.focus('[data-node="m-cut01"]');
  await page.keyboard.press('ArrowRight');
  assert.notEqual((await place(page)).hash, '#/ontology?node=m-cut01');
  await page.goBack();
  await placed(page, '#/ontology?node=m-cut01', CUTTER);
  await page.goForward();
  const end = await place(page);
  await page.goBack();
  await placed(page, '#/ontology?node=m-cut01', CUTTER);
  await page.goBack();
  await placed(page, '#/ontology?node=ln-cut1', LINE);
  await page.goBack();
  await page.waitForSelector('#node-form'); // before any was selected
  await placed(page, '#/ontology', HOME);
  for (let i = 0; i < 3; i++) await page.goForward();
  await placed(page, end.hash, end.crumbs);

  // So are a search's matches, one after another.
  await page.fill('[data-onto-search]', 'line');
  await page.press('[data-onto-search]', 'Enter');
  const first = await place(page);
  await page.press('[data-onto-search]', 'Enter');
  const second = await place(page);
  assert.notEqual(second.hash, first.hash);
  assert.match(second.hash, /^#\/ontology\?node=/);
  await page.goBack();
  await placed(page, end.hash, end.crumbs);

  // Closed, Back opens it again.
  await page.click('[data-node="m-cut01"]');
  await page.click('#inspector [data-deselect]');
  await placed(page, '#/ontology', HOME);
  await page.goBack();
  await inspected('Notching Cutter C-01');

  // Several nodes are no one place: neither names one; Back is the one before.
  await page.locator('[data-node="ln-cut1"]').click({ modifiers: ['Shift'] });
  await page.waitForSelector('#inspector h2:has-text("2 nodes selected")');
  await placed(page, '#/ontology', HOME);
  await page.goBack();
  await inspected('Notching Cutter C-01');

  // The places above are links; the page's own shows it with none selected.
  await page.click('#crumbs a:text-is("Cutting Line 1")');
  await inspected('Cutting Line 1');
  await placed(page, '#/ontology?node=ln-cut1', LINE);
  await page.click('#crumbs a:text-is("Ontology builder")');
  await page.waitForSelector('#node-form');
  await placed(page, '#/ontology', HOME);

  // Another tab of the page is in the address instead, and a reload stays on it.
  await page.click('[data-node="m-cut01"]');
  await page.click('[data-tab=history]');
  await placed(page, '#/ontology?tab=history', HOME);
  await page.reload();
  await page.waitForSelector('.commit');
  await placed(page, '#/ontology?tab=history', HOME);
  await page.click('[data-tab=canvas]');
  await placed(page, '#/ontology?node=m-cut01', CUTTER);

  // Scrolled down, a selection leaves the page where it is, and so does Back to it.
  await page.setViewportSize({ width: 1600, height: 500 });
  await page.evaluate(() => scrollTo(0, 150));
  await page.waitForFunction(() => scrollY === 150);
  await page.locator('[data-node="ln-cut1"]').dispatchEvent('click', { detail: 1 });
  await placed(page, '#/ontology?node=ln-cut1', LINE);
  await page.evaluate(() => (location.hash = '#/settings'));
  await page.waitForSelector('#datasource');
  await page.goBack();
  await page.waitForFunction(() => scrollY === 150);
  await page.goBack();
  await placed(page, '#/ontology?node=m-cut01', CUTTER);
  await page.setViewportSize({ width: 1600, height: 1000 });

  // Come back from another page, it is still open; a node the ontology hasn't is let go.
  await page.evaluate(() => (location.hash = '#/settings'));
  await page.waitForSelector('#datasource');
  await page.evaluate(() => (location.hash = '#/ontology'));
  await placed(page, '#/ontology?node=m-cut01', CUTTER);
  await page.evaluate(() => (location.hash = '#/ontology?node=gone'));
  await page.waitForSelector('#toast:has-text("That node isn’t in this ontology")');
  await page.waitForSelector('#node-form');
  await placed(page, '#/ontology', HOME);
  assert.deepEqual(errors, []);
});

test('a node of a large ontology by its link: open, centred and with the same breadcrumb, reloaded too (U1.06)', async (t) => {
  const fake = createFakeApi();
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  fake.commitAs('maria', largePlantOps(), 'import the big plant');
  const a = await openAs(t, apiUrl, null, 'ontology');
  await a.page.waitForSelector('.statusbar:has-text("Nodes: 2069 (277 shown)")');
  await a.page.fill('[data-onto-search]', 'signal 2.3.4.5'); // folded into its PLC
  await a.page.press('[data-onto-search]', 'Enter');
  await a.page.waitForSelector('#inspector h2:has-text("Signal 2.3.4.5")');
  const here = await place(a.page);
  const id = 'wc2-line3-m4-plc-s5';
  assert.deepEqual(here, {
    hash: `#/ontology?node=${id}`,
    crumbs: 'Home › Ontology builder › Big plant › Hall 2 › Hall 2 line 3 › Press 2.3.4 › PLC 2.3.4 › Signal 2.3.4.5',
  });
  // In the middle of the canvas, within its box.
  const centred = async (page) => {
    await page.waitForFunction((n) => {
      const node = document.querySelector(`[data-node="${n}"].sel`)?.querySelector('rect')?.getBoundingClientRect();
      const area = document.querySelector('svg[data-canvas]')?.getBoundingClientRect();
      if (!node || !area) return false;
      const off = (p, w, q, z) => Math.abs(p + w / 2 - (q + z / 2));
      return off(node.x, node.width, area.x, area.width) < 5 && off(node.y, node.height, area.y, area.height) < 5;
    }, id);
  };
  await centred(a.page);
  await a.page.reload();
  await centred(a.page);
  await placed(a.page, here.hash, here.crumbs);
  const b = await openAs(t, apiUrl, null, here.hash.slice(2)); // the link, in a new tab
  await centred(b.page);
  await placed(b.page, here.hash, here.crumbs);
  assert.deepEqual([...a.errors, ...b.errors], []);
});

test('each page with a record says which in its breadcrumb, after a reload and by its link too; the place above closes it (U1.06)', async (t) => {
  const fake = createFakeApi({ copilot: true });
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  await seedLongLists(fake, apiUrl);
  const headers = { 'x-tiles-user': 'demo@example.com', 'content-type': 'application/json' };
  const site = `${apiUrl}/sites/11111111-1111-1111-1111-111111111111`;
  const sent = (path, body) => fetch(`${site}${path}`, { method: 'POST', headers, body: JSON.stringify(body) });
  assert.ok((await sent('/copilot/conversations', {})).ok);
  assert.ok((await sent('/datasets', { name: 'Cutter', columns: [{ name: 'ng', kind: 'bool' }] })).ok);
  for (const [route, row, title] of [
    ['warnings', '[data-warning-list] [data-warning] .row-open', 'Warnings'],
    ['reviews', '[data-review-list] [data-review] .row-open', 'Change reviews'],
    ['insights', '[data-insight-list] [data-insight] .row-open', 'Insights'],
    ['documents', '[data-doc-list] [data-doc] .row-open', 'Documents'],
    ['correlate', '[data-dataset]', 'Correlation finder'],
    ['chat', '[data-conversation]', 'Copilot'],
  ]) {
    const a = await openAs(t, apiUrl, null, route);
    await a.page.locator(row).first().click();
    await a.page.waitForSelector('#crumbs li:nth-child(3)');
    const here = await place(a.page);
    assert.ok(here.hash.startsWith(`#/${route}`) && here.hash !== `#/${route}`, `${route}: ${here.hash}`);
    assert.match(here.crumbs, new RegExp(`^Home › ${title} › .+`));
    await a.page.reload();
    await placed(a.page, here.hash, here.crumbs);
    const b = await openAs(t, apiUrl, null, here.hash.slice(2));
    await placed(b.page, here.hash, here.crumbs);
    await b.page.click(`#crumbs a:text-is("${title}")`);
    await placed(b.page, `#/${route}`, `Home › ${title}`);
    assert.deepEqual([...a.errors, ...b.errors], [], route);
    await Promise.all([a.page.close(), b.page.close()]);
  }
});

test('the design studio says which shared project is shown, in its breadcrumb and address; one that is gone is said plainly (U1.06)', async (t) => {
  const fake = createFakeApi();
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  const headers = { 'x-tiles-user': 'demo@example.com', 'content-type': 'application/json' };
  const made = async (name) =>
    (
      await fetch(`${apiUrl}/sites/11111111-1111-1111-1111-111111111111/design-projects`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ name }),
      })
    ).json();
  const packA = await made('Pack A');
  const packB = await made('Pack B'); // the latest: shown when none is chosen
  const at = (p) => [`#/design?project=${p.id}`, `Home › Design studio › ${p.name}`];
  const a = await openAs(t, apiUrl, null, 'design');
  await placed(a.page, ...at(packB));
  await a.page.selectOption('#project', packA.id);
  await placed(a.page, ...at(packA));
  await a.page.reload();
  await a.page.waitForSelector('#run-form button:has-text("Save run to Pack A")');
  await placed(a.page, ...at(packA));
  const b = await openAs(t, apiUrl, null, at(packA)[0].slice(2)); // the link, in a new tab
  await b.page.waitForSelector('#run-form button:has-text("Save run to Pack A")');
  await placed(b.page, ...at(packA));
  // Come back from another page, it is still the one shown.
  await b.page.evaluate(() => (location.hash = '#/settings'));
  await b.page.waitForSelector('#datasource');
  await b.page.evaluate(() => (location.hash = '#/design'));
  await placed(b.page, ...at(packA));
  // A project that is gone, or another site's: the page opens on the latest and says so, both by a
  // link opened afresh and by one followed on the page.
  const said = '#toast:has-text("That project isn’t on this site")';
  const gone = '#/design?project=22222222-2222-2222-2222-222222222222';
  await b.page.evaluate((h) => (location.hash = h), gone);
  await b.page.waitForSelector(said);
  await placed(b.page, ...at(packB));
  const c = await openAs(t, apiUrl, null, gone.slice(2));
  await c.page.waitForSelector(said);
  await placed(c.page, ...at(packB));
  assert.equal(await c.page.locator('.toast-item').count(), 1);
  // The list couldn't be read: nothing is said to be gone, and the address keeps the project.
  fake.failNext('GET', /\/design-projects$/, 503, 'Busy');
  const d = await openAs(t, apiUrl, null, at(packA)[0].slice(2));
  await d.page.waitForSelector('[data-projects]:has-text("The projects could not be loaded") [data-reconnect]');
  assert.equal(await d.page.locator('[data-projects]:has-text("No projects yet")').count(), 0);
  assert.equal((await place(d.page)).hash, at(packA)[0]);
  assert.equal(await d.page.locator(said).count(), 0);
  assert.deepEqual([...a.errors, ...b.errors, ...c.errors], []);
});

test('a link that names a node, or a tab, of the ontology opens it there; one to what is gone says so (U1.06)', async (t) => {
  const fake = createFakeApi();
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  fake.commitAs(
    'maria',
    [
      { kind: 'addNode', node: { id: 'line-1', type: 'Line', label: 'Line 1', props: {} } },
      {
        kind: 'addNode',
        node: { id: 'sig-1', type: 'Signal', label: 'Weld power', props: { tag: 'w01.power', unit: 'W' } },
      },
    ],
    'import',
  );
  fake.addSignal('w01.power', { node_id: 'sig-1' });
  const a = await openAs(t, apiUrl, null, 'signals');
  await a.page.click('#view a:text-is("Weld power")');
  await a.page.waitForSelector('#inspector h2:text-is("Weld power")');
  await placed(a.page, '#/ontology?node=sig-1', 'Home › Ontology builder › Weld power');
  // A place with nothing in it.
  await a.page.evaluate(() => (location.hash = '#/plant/line-1'));
  await a.page.click('#view a:has-text("Open the Ontology")');
  await placed(a.page, '#/ontology?node=line-1', 'Home › Ontology builder › Line 1');
  // A node of another site, by a link opened afresh.
  const b = await openAs(t, apiUrl, null, 'ontology?node=elsewhere');
  await b.page.waitForSelector('#toast:has-text("That node isn’t in this ontology")');
  await placed(b.page, '#/ontology', 'Home › Ontology builder');
  assert.deepEqual([...a.errors, ...b.errors], []);
  // A conversation deleted, or someone else's: a new one, and why.
  const other = createFakeApi({ copilot: true });
  t.after(() => other.close());
  const c = await openAs(t, await other.listen(), null, 'chat?conversation=elsewhere');
  await c.page.waitForSelector('#toast:has-text("That conversation isn’t among yours")');
  await placed(c.page, '#/chat', 'Home › Copilot');
  assert.deepEqual(c.errors, []);
  // The demo's Home: the health score opens Health, a commit opens History.
  const { page, errors } = await openPage();
  t.after(() => page.close());
  for (const [link, tab] of [
    ['a.kpi:has-text("Ontology health")', 'health'],
    ['a.feed-item[href^="#/ontology"]', 'history'],
  ]) {
    await page.goto(`${httpBase}#/`);
    await page.locator(link).first().click();
    await placed(page, `#/ontology?tab=${tab}`, 'Home › Ontology builder');
    await page.waitForSelector(`[data-tab=${tab}].active`);
  }
  assert.deepEqual(errors, []);
});

test('a conversation or batch table followed by its link on the page: gone, made since, or not read (U1.06)', async (t) => {
  const fake = createFakeApi({ copilot: true });
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  const headers = { 'x-tiles-user': 'demo@example.com', 'content-type': 'application/json' };
  const made = async (path, body = {}) =>
    (
      await fetch(`${apiUrl}/sites/11111111-1111-1111-1111-111111111111${path}`, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
      })
    ).json();
  const first = await made('/copilot/conversations');
  const { page, errors } = await openAs(t, apiUrl, null, `chat?conversation=${first.id}`);
  const go = (hash) => page.evaluate((h) => (location.hash = h), hash);
  const CHAT = 'Home › Copilot › New conversation';
  await placed(page, `#/chat?conversation=${first.id}`, CHAT);
  await page.waitForSelector('#chat-log:not(:has(.loading))');

  // Gone: said once, a new conversation shown, and it is never asked for.
  const gone = '22222222-2222-2222-2222-222222222222';
  await go(`#/chat?conversation=${gone}`);
  await page.waitForSelector('#toast:has-text("That conversation isn’t among yours")');
  await placed(page, '#/chat', 'Home › Copilot');
  await page.waitForSelector('#chat-log:has-text("Ask about your plant")');
  assert.equal(await page.locator('.toast-item').count(), 1);
  assert.equal(fake.requests.filter((r) => r.includes(gone)).length, 0);
  assert.deepEqual(errors, []);
  await page.locator('.toast-close').first().click();
  await page.waitForSelector('.toast-item', { state: 'detached' });

  // Made in another tab after this page read its list: opened, not called gone.
  const since = await made('/copilot/conversations');
  await go(`#/chat?conversation=${since.id}`);
  await placed(page, `#/chat?conversation=${since.id}`, CHAT);
  await page.waitForSelector('#chat-log:not(:has(.loading))');
  assert.equal(await page.locator('.toast-item').count(), 0);
  assert.deepEqual(errors, []);

  // The API fails to read one: the address keeps it, and Try again (or a reload) opens it.
  const table = await made('/datasets', { name: 'Cutter', columns: [{ name: 'ng', kind: 'bool' }] });
  for (const [hash, path, retry, shown, crumbs] of [
    [
      `#/chat?conversation=${first.id}`,
      /\/conversations\/[^/]+$/,
      '[data-thread-retry]',
      '#chat-log:has-text("Ask about your plant")',
      CHAT,
    ],
    [
      `#/correlate?dataset=${table.id}`,
      /\/datasets\/[^/]+$/,
      '[data-dataset-retry]',
      '[data-analysis]',
      'Home › Correlation finder › Cutter',
    ],
  ]) {
    fake.failNext('GET', path, 500, 'It broke');
    await go(hash);
    await page.waitForSelector(retry);
    await placed(page, hash, crumbs);
    const asked = fake.requests.length;
    await page.waitForTimeout(300);
    assert.ok(fake.requests.length - asked < 3, 'it is not asked for again and again');
    // Drawn again, the button there keeps the focus.
    await page.focus(retry);
    const focused = (sel) => page.evaluate((q) => document.activeElement?.matches(q), sel);
    await page.evaluate(() => document.querySelector('#theme').click()); // without moving the focus
    await settled(page);
    assert.equal(await focused(retry), true, `the focus left ${retry} when the page was drawn again`);
    // It goes once pressed: the focus goes to the page's heading, and stays there as the record comes.
    await page.keyboard.press('Enter');
    await page.waitForSelector(retry, { state: 'detached' });
    await page.waitForSelector(shown);
    await placed(page, hash, crumbs);
    await settled(page);
    assert.equal(await focused('#view h1'), true, `focus after ${retry}`);
    // Moved elsewhere before the answer comes, it stays there.
    await go('#/signals');
    await placed(page, '#/signals', 'Home › Signals');
    fake.failNext('GET', path, 500, 'It broke');
    await go(hash);
    await page.waitForSelector(retry);
    const answer = await holdAnswer(t, page, hash.split('=')[1]);
    await page.focus(retry);
    await page.keyboard.press('Enter');
    await answer.taken();
    await page.focus('#palette-open');
    answer.deliver();
    await page.waitForSelector(shown);
    await settled(page);
    assert.equal(await focused('#palette-open'), true, `the focus was taken back after ${retry}`);
  }
  assert.deepEqual(
    errors.filter((e) => !/500/.test(e)),
    [],
  );
});

test('the copilot and the correlation finder read a linked record once, and look up each link afresh (U1.06)', async (t) => {
  const fake = createFakeApi({ copilot: true });
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  const made = async (path, body = {}) =>
    (
      await fetch(`${apiUrl}/sites/11111111-1111-1111-1111-111111111111${path}`, {
        method: 'POST',
        headers: { 'x-tiles-user': 'demo@example.com', 'content-type': 'application/json' },
        body: JSON.stringify(body),
      })
    ).json();
  const CHAT = 'Home › Copilot › New conversation';
  const first = await made('/copilot/conversations');
  const second = await made('/copilot/conversations');
  const { page, errors } = await openAs(t, apiUrl, null, `chat?conversation=${first.id}`);
  const go = (hash) => page.evaluate((h) => (location.hash = h), hash);
  const redraw = () => page.click('#theme');
  const opened = async (id) => {
    await placed(page, `#/chat?conversation=${id}`, CHAT);
    await page.waitForSelector('#chat-log:has-text("Ask about your plant")');
    assert.equal(await page.locator('.toast-item').count(), 0);
  };
  await opened(first.id);

  // The page drawn again while a conversation is read: it is asked for once.
  const reads = () => fake.requests.filter((r) => r.startsWith('GET ') && r.endsWith(second.id)).length;
  const slow = fake.holdNext('GET', new RegExp(`${second.id}$`));
  await go(`#/chat?conversation=${second.id}`);
  await inTime(slow.arrived, 'the conversation was not asked for');
  await redraw();
  await redraw();
  await page.waitForTimeout(300);
  assert.equal(reads(), 1);
  slow.release();
  await opened(second.id);
  await page.waitForTimeout(300);
  assert.equal(reads(), 1);

  // A question answered while the conversation, as it was before, is still on its way: read again, so
  // the answer shows, and stays when the older one arrives.
  const LIST = '/copilot/conversations';
  const before = await holdAnswer(t, page, first.id);
  await go(`#/chat?conversation=${first.id}`);
  await before.taken();
  const afterAnswer = await holdAnswer(t, page, LIST);
  await page.fill('#composer [name=q]', 'How hot is it?');
  await page.press('#composer [name=q]', 'Enter');
  const answer = '#chat-log:has-text("Which press do you mean?") [data-rate]';
  await page.waitForSelector(answer, { timeout: 5000 });
  before.deliver();
  await settled(page);
  assert.ok(await page.locator(answer).count(), 'the older reading replaced the answer');

  // A link is judged only by a list asked for after it was followed. Here the list read after the
  // answer, from before the conversation was made, arrives while the link's own is on its way, and
  // the page is drawn meanwhile.
  await afterAnswer.taken();
  const waiting = async (id) => {
    await settled(page);
    assert.equal(await page.locator('.toast-item').count(), 0);
    assert.equal((await place(page)).hash, `#/chat?conversation=${id}`);
  };
  const third = await made(LIST);
  const thirds = await holdAnswer(t, page, LIST);
  await go(`#/chat?conversation=${third.id}`);
  await thirds.taken();
  const lists = () => fake.requests.filter((q) => q.startsWith('GET ') && q.endsWith(LIST)).length;
  const asked = lists();
  afterAnswer.deliver();
  await waiting(third.id);
  await redraw();
  await waiting(third.id);
  assert.equal(lists(), asked); // its own is on its way: not asked for at each draw
  // A second link followed meanwhile is looked up itself; the first one's list, late, changes nothing.
  const fourth = await made(LIST);
  await go(`#/chat?conversation=${fourth.id}`);
  await opened(fourth.id);
  thirds.deliver();
  await settled(page);
  await opened(fourth.id);
  // Two links again, the first one's list first: it lacks the second, which isn't gone for that.
  const fifth = await made(LIST);
  const fifths = await holdAnswer(t, page, LIST);
  await go(`#/chat?conversation=${fifth.id}`);
  await fifths.taken();
  const sixth = await made(LIST);
  const sixths = await holdAnswer(t, page, LIST);
  await go(`#/chat?conversation=${sixth.id}`);
  await sixths.taken();
  fifths.deliver();
  await waiting(sixth.id);
  sixths.deliver();
  await opened(sixth.id);

  // A record not found by a reading from before its link was followed again: that one doesn't count.
  const table = await made('/datasets', { name: 'Cutter', columns: [{ name: 'ng', kind: 'bool' }] });
  for (const [route, param, id, shown] of [
    ['chat', 'conversation', second.id, '#chat-log:has-text("Ask about your plant")'],
    ['correlate', 'dataset', table.id, '[data-analysis]'],
  ]) {
    await go(`#/${route}`);
    await placed(page, `#/${route}`, route === 'chat' ? 'Home › Copilot' : 'Home › Correlation finder');
    fake.failNext('GET', new RegExp(`${id}$`), 404, 'Not found');
    const old = await holdAnswer(t, page, id);
    await go(`#/${route}?${param}=${id}`);
    await old.taken();
    await go(`#/${route}`);
    await page.waitForFunction((h) => location.hash === h, `#/${route}`);
    await go(`#/${route}?${param}=${id}`);
    await page.waitForSelector(shown);
    old.deliver();
    await settled(page);
    assert.equal((await place(page)).hash, `#/${route}?${param}=${id}`);
    assert.ok(await page.locator(shown).count());
  }
  assert.deepEqual(
    errors.filter((e) => !/404/.test(e)),
    [],
  );

  // A table made since the list was read: named by its own record.
  const newer = await made('/datasets', { name: 'Welder', columns: [{ name: 'ng', kind: 'bool' }] });
  await go(`#/correlate?dataset=${newer.id}`);
  await placed(page, `#/correlate?dataset=${newer.id}`, 'Home › Correlation finder › Welder');

  // Tables that aren't there (404), one of them followed twice, and an address that is no id (422):
  // each is asked for, and let go.
  const gone = (n) => `${n}`.repeat(8) + '-2222-2222-2222-222222222222';
  for (const id of [gone(3), gone(4), gone(4), 'nonsense']) {
    if (id === 'nonsense') fake.failNext('GET', /\/datasets\/nonsense$/, 422, 'Not an id');
    const asked = fake.requests.length;
    await go(`#/correlate?dataset=${id}`);
    await placed(page, '#/correlate', 'Home › Correlation finder');
    assert.equal(fake.requests.slice(asked).filter((r) => r.endsWith(`/datasets/${id}`)).length, 1);
    assert.equal(await page.locator('[data-dataset-retry]').count(), 0);
  }
  // And a conversation deleted since the list was read, followed twice; and one that is no id.
  await go(`#/chat?conversation=${first.id}`);
  await page.waitForSelector('#chat-log [data-rate]');
  for (const status of [404, 404, 422]) {
    fake.failNext('GET', new RegExp(`${second.id}$`), status, 'No such conversation');
    await go(`#/chat?conversation=${second.id}`);
    await placed(page, '#/chat', 'Home › Copilot');
    await page.waitForSelector('#chat-log:has-text("Ask about your plant")');
    assert.equal(await page.locator('[data-thread-retry]').count(), 0);
  }
  assert.deepEqual(
    errors.filter((e) => !/404|422/.test(e)),
    [],
  );
});

test('a link followed in the design studio is judged only by projects read after it: made since, gone, or not read (U1.06)', async (t) => {
  const fake = createFakeApi();
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  const PROJECTS = '/design-projects';
  const made = async (name) =>
    (
      await fetch(`${apiUrl}/sites/11111111-1111-1111-1111-111111111111${PROJECTS}`, {
        method: 'POST',
        headers: { 'x-tiles-user': 'demo@example.com', 'content-type': 'application/json' },
        body: JSON.stringify({ name }),
      })
    ).json();
  const packA = await made('Pack A');
  const { page, errors } = await openAs(t, apiUrl, null, 'design');
  const go = (id) => page.evaluate((h) => (location.hash = h), `#/design?project=${id}`);
  const shown = async (p) => {
    await placed(page, `#/design?project=${p.id}`, `Home › Design studio › ${p.name}`);
    assert.equal(await page.locator('.toast-item').count(), 0);
  };
  await shown(packA);
  const packB = await made('Pack B');
  await go(packB.id);
  await shown(packB);

  // Two links, the second to one made after the first's projects were read: those arrive first.
  const packC = await made('Pack C');
  const first = await holdAnswer(t, page, PROJECTS);
  await go(packC.id);
  await first.taken();
  const packD = await made('Pack D');
  const second = await holdAnswer(t, page, PROJECTS);
  await go(packD.id);
  await second.taken();
  first.deliver();
  await settled(page);
  await page.click('#theme'); // drawn meanwhile
  await settled(page);
  assert.equal(await page.locator('.toast-item').count(), 0);
  assert.equal((await place(page)).hash, `#/design?project=${packD.id}`);
  second.deliver();
  await shown(packD);
  assert.deepEqual(errors, []);

  // Not read: not called gone, and the address keeps it.
  const packE = await made('Pack E');
  fake.failNext('GET', /\/design-projects$/, 500, 'It broke');
  await go(packE.id);
  await page.waitForSelector('.toast-item:has-text("It broke")');
  await settled(page);
  assert.equal((await place(page)).hash, `#/design?project=${packE.id}`);
  const said = page.locator('.toast-item:has-text("That project isn’t on this site")');
  assert.equal(await said.count(), 0);
  // What was shown stays to choose from, none shown as the link's, and Try again looks again.
  const names = async () => (await page.locator('#project option').allTextContents()).map((o) => o.split(' (')[0]);
  assert.deepEqual(await names(), ['Choose a project', 'Pack D', 'Pack C', 'Pack B', 'Pack A']);
  assert.equal(await page.locator('[data-projects]:has-text("No projects yet")').count(), 0);
  assert.equal((await place(page)).crumbs, 'Home › Design studio');
  // Failing once more, they still do, with the form to create one.
  fake.failNext('GET', /\/design-projects$/, 500, 'Still broken');
  await page.click('[data-projects] [data-reconnect]');
  await page.waitForSelector('.toast-item:has-text("Still broken")');
  await page.waitForSelector('[data-projects] [data-reconnect]');
  await settled(page);
  assert.deepEqual(await names(), ['Choose a project', 'Pack D', 'Pack C', 'Pack B', 'Pack A']);
  assert.equal(await page.locator('[data-projects]:has-text("The projects couldn’t be read")').count(), 1);
  assert.equal(await page.locator('#new-project').count(), 1);
  assert.equal((await place(page)).hash, `#/design?project=${packE.id}`);
  await page.click('[data-projects] [data-reconnect]');
  await placed(page, `#/design?project=${packE.id}`, 'Home › Design studio › Pack E');
  assert.deepEqual(await names(), ['Pack E', 'Pack D', 'Pack C', 'Pack B', 'Pack A']);
  assert.equal(await page.locator('[data-projects] [data-reconnect]').count(), 0);
  // Gone: said, with the latest shown.
  await go('22222222-2222-2222-2222-222222222222');
  await said.waitFor();
  await placed(page, `#/design?project=${packE.id}`, 'Home › Design studio › Pack E');
});

test('the design studio and the correlation finder: an older list never replaces a newer one, nor what was made here (U1.06)', async (t) => {
  const fake = createFakeApi();
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  const PROJECTS = '/design-projects';
  const post = async (name, path = PROJECTS, more = {}) =>
    (
      await fetch(`${apiUrl}/sites/11111111-1111-1111-1111-111111111111${path}`, {
        method: 'POST',
        headers: { 'x-tiles-user': 'demo@example.com', 'content-type': 'application/json' },
        body: JSON.stringify({ name, ...more }),
      })
    ).json();
  await post('Pack A');
  const { page, errors } = await openAs(t, apiUrl, null, 'signals');
  const go = (hash) => page.evaluate((h) => (location.hash = h), hash);
  const said = page.locator('.toast-item:has-text("isn’t on this site")');
  const names = async () => (await page.locator('#project option').allTextContents()).map((o) => o.split(' (')[0]);
  const create = async (name) => {
    await page.fill('#new-project [name=name]', name);
    await page.click('#new-project button');
    await page.waitForSelector(`.toast-item:has-text("Project “${name}” created")`);
  };
  // It is shown, with the others, before and after the older list arrives.
  const kept = async (name, all, old) => {
    const crumbs = `Home › Design studio › ${name}`;
    await page.waitForFunction((n) => document.querySelectorAll('#project option').length === n, all.length);
    for (const late of [false, true]) {
      if (late) old.deliver();
      await settled(page);
      assert.equal((await place(page)).crumbs, crumbs);
      assert.deepEqual(await names(), all);
      assert.equal(await said.count(), 0);
    }
  };
  // Created while the page's first list is on its way.
  const first = await holdAnswer(t, page, PROJECTS);
  await go('#/design');
  await first.taken();
  await create('Mine');
  await kept('Mine', ['Mine', 'Pack A'], first);
  // And while the list is read again for a link.
  const packB = await post('Pack B');
  const again = await holdAnswer(t, page, PROJECTS);
  await go(`#/design?project=${packB.id}`);
  await again.taken();
  await create('Mine too');
  await kept('Mine too', ['Mine too', 'Pack B', 'Mine', 'Pack A'], again);
  // A run saved is counted once, also when a list read before its answer has it.
  const option = (text) => page.waitForSelector(`#project option:has-text("${text}")`, { state: 'attached' });
  const save = () => page.click('#run-form button[type=submit]:not([disabled])');
  await save();
  await option('Mine too (1 run)');
  const run = await holdAnswer(t, page, '/runs', 'POST');
  await save();
  await run.taken();
  const packC = await post('Pack C');
  await go(`#/design?project=${packC.id}`);
  await option('Mine too (2 runs)');
  run.deliver();
  await page.waitForSelector('.toast-item:has-text("Run saved") >> nth=0');
  await settled(page);
  await option('Mine too (2 runs)');
  // So is a project created.
  const creating = await holdAnswer(t, page, PROJECTS, 'POST');
  await page.fill('#new-project [name=name]', 'Once');
  await page.click('#new-project button');
  await creating.taken();
  const packD = await post('Pack D');
  await go(`#/design?project=${packD.id}`);
  await option('Once');
  // The reading after it fails: it is still listed once, and the page says what it shows may be old.
  fake.failNext('GET', /\/design-projects$/, 500, 'It broke');
  creating.deliver();
  await page.waitForSelector('[data-projects]:has-text("The projects couldn’t be read") [data-reconnect]');
  const everyone = ['Once', 'Pack D', 'Pack C', 'Mine too', 'Pack B', 'Mine', 'Pack A'];
  assert.deepEqual(await names(), everyone);
  assert.equal((await place(page)).crumbs, 'Home › Design studio › Once');
  // Created while the first list is late, the reading after it failing: the same, and Try again reads them all.
  await go('#/signals');
  await placed(page, '#/signals', 'Home › Signals');
  const slow = await holdAnswer(t, page, PROJECTS);
  await go('#/design');
  await slow.taken();
  fake.failNext('GET', /\/design-projects$/, 500, 'It broke');
  await create('Late');
  await page.waitForSelector('[data-projects]:has-text("The projects couldn’t be read")');
  assert.deepEqual(await names(), ['Late']);
  await page.click('[data-projects] [data-reconnect]');
  await page.waitForSelector('[data-projects] [data-reconnect]', { state: 'detached' });
  await kept('Late', ['Late', 'Pack D', 'Once', 'Pack C', 'Mine too', 'Pack B', 'Mine', 'Pack A'], slow);

  // The Correlation finder left and come back to: the first visit's list, late, isn't shown for this one's.
  const tables = await holdAnswer(t, page, '/datasets');
  await go('#/correlate');
  await tables.taken();
  await go('#/signals');
  await placed(page, '#/signals', 'Home › Signals');
  await post('Cutter', '/datasets', { columns: [{ name: 'ng', kind: 'bool' }] });
  await go('#/correlate');
  const table = page.locator('[data-dataset]:has-text("Cutter")');
  await table.waitFor();
  tables.deliver();
  await settled(page);
  assert.equal(await table.count(), 1);
  // Nor is its failure: the tables read since stay.
  await go('#/signals');
  await placed(page, '#/signals', 'Home › Signals');
  fake.failNext('GET', /\/datasets$/, 500, 'It broke');
  const failing = await holdAnswer(t, page, '/datasets');
  await go('#/correlate');
  await failing.taken();
  await go('#/signals');
  await placed(page, '#/signals', 'Home › Signals');
  await go('#/correlate');
  await table.waitFor();
  failing.deliver();
  await page.waitForSelector('.toast-item:has-text("It broke")');
  await settled(page);
  assert.equal(await table.count(), 1);
  assert.equal(await page.locator('#view:has-text("could not be loaded")').count(), 0);
  // Only the three readings made to fail are in the console.
  assert.equal(errors.length, 3);
  assert.ok(errors.every((e) => e.includes('status of 500')));
});

test('a link followed in the ontology builder is judged only by a graph read after it: committed since, gone, or not read (U1.06)', async (t) => {
  const fake = createFakeApi();
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  const GRAPH = '/ontology/graph';
  const HOME = 'Home › Ontology builder';
  const commit = (n) =>
    fake.commitAs(
      'maria',
      [{ kind: 'addNode', node: { id: `line-${n}`, type: 'Line', label: `Line ${n}`, props: {} } }],
      `add line ${n}`,
    );
  commit(1);
  const { page, errors } = await openAs(t, apiUrl, null, 'ontology');
  await page.waitForSelector('[data-node="line-1"]');
  const go = (id) => page.evaluate((h) => (location.hash = h), `#/ontology?node=${id}`);
  const said = page.locator('.toast-item:has-text("That node isn’t in this ontology")');
  const uncommitted = '.staged-bar .badge:has-text("1 uncommitted")';
  // A change staged.
  await page.selectOption('#node-form [name=type]', 'Line');
  await page.fill('#node-form [name=label]', 'Line A');
  await page.click('#node-form button[type=submit]');
  await page.waitForSelector(uncommitted);

  // Committed since the graph was read: opened, with the staged change kept.
  commit(2);
  await go('line-2');
  await placed(page, '#/ontology?node=line-2', `${HOME} › Line 2`);
  assert.equal(await page.locator(uncommitted).count(), 1);

  // Two links, the second to one committed after the first's graph was read: that one arrives first.
  commit(3);
  const first = await holdAnswer(t, page, GRAPH);
  await go('line-3');
  await first.taken();
  commit(4);
  const second = await holdAnswer(t, page, GRAPH);
  await go('line-4');
  await second.taken();
  first.deliver();
  await settled(page);
  await page.click('#theme'); // drawn meanwhile
  await settled(page);
  assert.equal(await said.count(), 0);
  assert.equal((await place(page)).hash, '#/ontology?node=line-4');
  second.deliver();
  await placed(page, '#/ontology?node=line-4', `${HOME} › Line 4`);

  // The other way round: the older graph, late, doesn't take the node away.
  commit(5);
  const older = await holdAnswer(t, page, GRAPH);
  await go('line-5');
  await older.taken();
  commit(6);
  await go('line-6');
  await placed(page, '#/ontology?node=line-6', `${HOME} › Line 6`);
  older.deliver();
  await settled(page);
  await placed(page, '#/ontology?node=line-6', `${HOME} › Line 6`);

  // Gone on to another node meanwhile, with something typed and a change staged: all are kept, though
  // the graph that was on its way is from before the change.
  const slow = await holdAnswer(t, page, '/ontology/staged');
  await go('line-9');
  await slow.taken();
  await page.click('[data-node="line-1"]');
  await placed(page, '#/ontology?node=line-1', `${HOME} › Line 1`);
  await page.fill('#prop-form [name=key]', 'owner');
  await page.fill('#prop-form [name=value]', 'Maria');
  await page.click('#prop-form button');
  await page.waitForSelector('.staged-bar .badge:has-text("2 uncommitted")');
  await page.fill('#prop-form [name=value]', 'Half');
  slow.deliver();
  await settled(page);
  await placed(page, '#/ontology?node=line-1', `${HOME} › Line 1`);
  assert.equal(await page.locator('.staged-bar .badge:has-text("2 uncommitted")').count(), 1);
  assert.equal(await page.inputValue('#prop-form [name=value]'), 'Half');
  assert.equal(await said.count(), 0);
  assert.deepEqual(errors, []);

  // Read again while a change is being staged, and answered after it: the change stays.
  const staging = fake.holdNext('POST', /\/ontology\/staged(\/batch)?$/);
  await page.fill('#prop-form [name=key]', 'shift');
  await page.fill('#prop-form [name=value]', 'Early');
  await page.click('#prop-form button');
  await inTime(staging.arrived, 'nothing was staged');
  const during = await holdAnswer(t, page, '/ontology/staged');
  await page.click('[data-refresh]');
  await during.taken();
  staging.release();
  const three = '.staged-bar .badge:has-text("3 uncommitted")';
  await page.waitForSelector(three);
  during.deliver();
  await settled(page);
  assert.equal(await page.locator(three).count(), 1);
  assert.deepEqual(errors, []);

  // Not read: not called gone, and the address keeps it until it is (Refresh).
  commit(7);
  fake.failNext('GET', /\/ontology\/graph$/, 500, 'It broke');
  await go('line-7');
  await page.waitForSelector('.toast-item:has-text("It broke")');
  await settled(page);
  assert.equal(await said.count(), 0);
  await placed(page, '#/ontology?node=line-7', HOME);
  await page.click('[data-refresh]');
  await placed(page, '#/ontology?node=line-7', `${HOME} › Line 7`);
  // Gone: said once, by a graph that was read, with what was half typed kept.
  await page.click('#inspector [data-deselect]');
  await page.fill('#node-form [name=label]', 'Half ty');
  fake.failNext('GET', /\/ontology\/graph$/, 500, 'It broke');
  await go('line-9');
  await settled(page);
  assert.equal(await said.count(), 0);
  await page.click('[data-refresh]');
  await said.waitFor();
  await placed(page, '#/ontology', HOME);
  await settled(page);
  assert.equal(await said.count(), 1);
  assert.equal(await page.inputValue('#node-form [name=label]'), 'Half ty');
  assert.equal(await page.locator('.staged-bar .badge:has-text("3 uncommitted")').count(), 1);
});

test("a link's node stays in the address while the ontology loads, or fails to (U1.06)", async (t) => {
  const fake = createFakeApi();
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  fake.commitAs(
    'maria',
    [{ kind: 'addNode', node: { id: 'line-1', type: 'Line', label: 'Line 1', props: {} } }],
    'add line 1',
  );
  const at = '#/ontology?node=line-1';
  const graph = /\/ontology\/graph$/;
  const held = fake.holdNext('GET', graph);
  const { page } = await openAs(t, apiUrl, null, at.slice(2));
  await held.arrived;
  await page.waitForTimeout(400); // drawn, loading
  assert.equal((await place(page)).hash, at);
  held.release();
  await placed(page, at, 'Home › Ontology builder › Line 1');
  fake.failNext('GET', graph, 500, 'It broke');
  await page.reload();
  await page.locator('#view [data-reconnect]').waitFor();
  assert.equal((await place(page)).hash, at);
  await page.reload();
  await placed(page, at, 'Home › Ontology builder › Line 1');
});

test("the design studio: another site has its own projects, and a gone project's message comes once (U1.06)", async (t) => {
  const fake = createFakeApi({ roles: { 'demo@example.com': 'admin' } });
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  const headers = { 'x-tiles-user': 'demo@example.com', 'content-type': 'application/json' };
  const post = async (path, body) =>
    (await fetch(`${apiUrl}${path}`, { method: 'POST', headers, body: JSON.stringify(body) })).json();
  const one = '11111111-1111-1111-1111-111111111111';
  const packA = await post(`/sites/${one}/design-projects`, { name: 'Pack A' });
  const packB = await post(`/sites/${one}/design-projects`, { name: 'Pack B' });
  const two = await post('/sites', { name: 'Plant 2', slug: 'plant-2', timezone: 'Europe/Berlin' });
  const { page, errors } = await openAs(t, apiUrl, null, 'design?project=22222222-2222-2222-2222-222222222222');
  const said = page.locator('.toast-item:has-text("That project isn’t on this site")');
  await said.waitFor();
  await said.locator('.toast-close').click();
  await said.waitFor({ state: 'detached' });
  await page.locator('[data-model]').last().click(); // drawn again
  await page.locator('[data-model]').first().click();
  await page.waitForTimeout(300);
  assert.equal(await said.count(), 0);
  await placed(page, `#/design?project=${packB.id}`, 'Home › Design studio › Pack B');

  // The fake serves one site: the second is answered as the first, but for its own projects.
  const other = { ...packB, id: '44444444-4444-4444-4444-444444444444', name: 'Other plant' };
  await page.route(`${apiUrl}/sites/${two.id}/**`, (route) =>
    route.request().url().endsWith('/design-projects')
      ? route.fulfill({ json: [other], headers: { 'access-control-allow-origin': '*' } })
      : route.continue({ url: route.request().url().replace(two.id, one) }),
  );
  await page.selectOption('#project', packA.id);
  await placed(page, `#/design?project=${packA.id}`, 'Home › Design studio › Pack A');
  await page.keyboard.press('Control+k');
  await page.keyboard.type('Switch to Plant 2');
  await page.keyboard.press('Enter');
  await placed(page, `#/design?project=${other.id}`, 'Home › Design studio › Other plant');
  await page.waitForTimeout(300);
  assert.equal(await said.count(), 0);
  assert.deepEqual(errors, []);
});

test('undo in API mode drops the last staged change on the server', async (t) => {
  const fake = createFakeApi();
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  const { page, errors } = await openPage();
  t.after(() => page.close());
  await page.goto(`${httpBase}?api=${encodeURIComponent(apiUrl)}#/ontology`);
  await page.waitForSelector('.source-bar:has-text("Shared through the Tiles API")');
  for (const label of ['Line A', 'Line B']) {
    await page.selectOption('#node-form [name=type]', 'Line');
    await page.fill('#node-form [name=label]', label);
    await page.click('#node-form button[type=submit]');
    await page.waitForSelector(`[data-node="line-${label.toLowerCase().replace(' ', '-')}"]`);
    await page.click('#inspector [data-deselect]');
  }
  const undone = page.waitForRequest((r) => r.method() === 'POST' && r.url().endsWith('/ontology/staged/undo'));
  await page.click('[data-undo]');
  assert.deepEqual((await undone).postDataJSON(), { count: 1, of: 2 });
  await page.waitForSelector('.staged-bar .badge:has-text("1 uncommitted")');
  assert.equal(await page.locator('[data-node="line-line-b"]').count(), 0);
  await page.click('[data-redo]');
  await page.waitForSelector('[data-node="line-line-b"]');
  assert.deepEqual(errors, []);
});

test('on an ultrawide screen the page and its charts use the whole width', async (t) => {
  const { page, errors } = await openPage({ viewport: { width: 3440, height: 1300 } });
  t.after(() => page.close());
  await page.goto(`${httpBase}#/physics`);
  await page.waitForSelector('#run-chart svg');
  const sizes = () =>
    page.evaluate(() => ({
      main: document.querySelector('main').getBoundingClientRect().width,
      card: document.querySelector('#run-chart').getBoundingClientRect().width,
      chart: document.querySelector('#run-chart svg').getBoundingClientRect().width,
      drawn: document.querySelector('#run-chart svg').viewBox.baseVal.width,
    }));
  const wide = await sizes();
  assert.ok(wide.main > 3100, `main is ${wide.main}px wide`);
  assert.ok(wide.chart > wide.card - 2, 'the run chart fills its card');
  assert.ok(Math.abs(wide.drawn - wide.chart) < 60, 'drawn at its shown size, so its text is not enlarged');
  // A narrower window draws it again, narrower.
  await page.setViewportSize({ width: 1360, height: 900 });
  await page.waitForFunction(() => {
    const svg = document.querySelector('#run-chart svg');
    const drawn = svg.viewBox.baseVal.width;
    return drawn > 1000 && drawn < 1100 && Math.abs(drawn - svg.getBoundingClientRect().width) < 1;
  });
  assert.deepEqual(errors, []);
});

test('a deployment opens its API by default, and a reset keeps it a default', async (t) => {
  const fake = createFakeApi();
  const apiUrl = await fake.listen();
  const deployed = createTilesServer({ apiUrl });
  await new Promise((resolve) => deployed.listen(0, '127.0.0.1', resolve));
  const { page, errors } = await openPage();
  t.after(() => Promise.all([page.close(), fake.close(), new Promise((r) => deployed.close(r))]));
  await page.goto(`http://127.0.0.1:${deployed.address().port}/#/settings`);
  assert.equal(await page.locator('#datasource [name=mode][value=api]').isChecked(), true);
  assert.equal(await page.inputValue('#datasource [name=apiUrl]'), apiUrl);
  await page.waitForSelector('#notifications'); // the API's site has loaded
  await page.click('[data-reset]');
  await confirmIn(page, 'reset');
  await page.waitForSelector('#toast:has-text("Demo data reset")');
  // Nothing chosen in this browser, so nothing saved: a new address from the deployment still applies.
  assert.equal(await page.evaluate(() => localStorage.getItem('tiles:datasource')), null);
  assert.deepEqual(errors, []);
});

test("a page that can't reach the API says why and what to do, and tries again", async (t) => {
  const fake = createFakeApi();
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  fake.failSites(1);
  const { page, errors } = await openAs(t, apiUrl, null, 'warnings');
  // The API answered, with a reason: that is what the card says (not to check the address).
  const card = page.locator('#view [role=alert]:has-text("The site couldn\'t be loaded")');
  await card.waitFor();
  assert.match(await card.innerText(), /The API is starting\./);
  assert.doesNotMatch(await card.innerText(), /address/);
  assert.equal(await card.locator('a:has-text("Open Settings")').getAttribute('href'), '#/settings');
  // Copy details: what support needs to find it.
  assert.match(
    (await card.locator('[data-copy-details]').getAttribute('data-copy-details')) ?? '',
    /^What: The API is starting\nPage: #\/warnings\nTime: .+\nTiles: \d+\.\d+\.\d+$/,
  );
  // The API is up now: Try again connects, and the page fills.
  await card.locator('[data-reconnect]').click();
  await page.waitForSelector('[data-warning-list]');
  assert.deepEqual(
    errors.filter((e) => !/503/.test(e)),
    [],
  );
});

test('errors say what happened and the way out: no access, a conflict, not found, offline', async (t) => {
  const fake = createFakeApi();
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  const { out } = raiseFrictionWarnings(fake);
  const a = await openAs(t, apiUrl, null, 'warnings');
  await a.page.click(`[data-warning="${out}"]`);
  await a.page.waitForSelector('[data-act=acknowledge]');
  const toast = (text) => a.page.locator(`.toast-item:not([data-state=closed]):has-text("${text}")`);
  const ack = /\/warnings\/[^/]+\/acknowledge$/;

  // 403: what access is missing, and who gives it.
  fake.failNext('POST', ack, 403, 'Engineers and admins of the site act on warnings');
  await a.page.click('[data-act=acknowledge]');
  await toast("You don't have access to this").waitFor();
  assert.match(
    await toast("You don't have access to this").innerText(),
    /act on warnings\. A site admin can give you the role/,
  );
  // 409: what changed, and Refresh.
  fake.failNext('POST', ack, 409, 'The warning was resolved meanwhile');
  await a.page.click('[data-act=acknowledge]');
  await toast('This changed while you were working').waitFor();
  assert.equal(
    await toast('This changed while you were working').locator('[data-toast-action]').innerText(),
    'Refresh',
  );
  // 404: a way back.
  fake.failNext('GET', new RegExp(`/warnings/${out}$`), 404, 'No such warning');
  // The list, asked for with it, comes after that answer: drawn before it, the page would have read the
  // warning again.
  const list = fake.holdNext('GET', /\/warnings$/);
  await a.page.click('[data-refresh-warnings]');
  await toast('Not found').waitFor();
  assert.equal(await toast('Not found').locator('[data-toast-action]').innerText(), 'Go back');
  // Gone, so let go; it is there again when opened from the list.
  await a.page.waitForSelector('[data-act=acknowledge]', { state: 'detached' });
  list.release();
  await a.page.click(`[data-warning="${out}"]`);
  await a.page.waitForSelector('[data-act=acknowledge]');

  // Offline: a banner says so, and a change isn't sent but says why.
  await a.page.context().setOffline(true);
  await a.page.waitForSelector('#offline:not([hidden]):has-text("You\'re offline")');
  assert.match(await a.page.locator('#offline').innerText(), /changes can't be sent until the connection is back/);
  const sent = fake.requests.length;
  await a.page.click('[data-act=acknowledge]');
  await toast("You're offline: nothing was changed").waitFor();
  assert.equal(fake.requests.slice(sent).filter((r) => r.startsWith('POST')).length, 0);
  const before = fake.requests.length;
  await a.page.context().setOffline(false);
  await a.page.waitForSelector('#offline', { state: 'hidden' });
  // Back online, what was on screen stays: the page is drawn again, not the whole site loaded afresh.
  await a.page.waitForSelector('[data-refresh-warnings]');
  assert.equal(fake.requests.slice(before).filter((r) => /\/ontology(\?|$)/.test(r)).length, 0);
  assert.deepEqual(
    a.errors.filter((e) => !/40[349]|Failed to load resource|ERR_INTERNET_DISCONNECTED/.test(e)),
    [],
  );
});

test('with a slow API, buttons wait and nothing is sent twice; quick changes roll back (U2.08)', async (t) => {
  const fake = createFakeApi({ roles: { 'demo@example.com': 'admin' } });
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  const { out } = raiseFrictionWarnings(fake);
  const a = await openAs(t, apiUrl, null, 'settings');
  const count = (re) => fake.requests.filter((r) => re.test(r)).length;

  // A form sent twice while its request runs: one request, its button busy meanwhile.
  await a.page.fill('#agent-form [name=name]', 'press-shop-edge');
  fake.slowNext('POST', /\/agents$/, 1200);
  const register = a.page.locator('#agent-form button[type=submit]');
  await register.click();
  assert.equal(await register.getAttribute('aria-busy'), 'true');
  await a.page.locator('#agent-form').evaluate((f) => f.requestSubmit());
  await a.page.waitForSelector('[data-token]');
  assert.equal(count(/^POST .*\/agents$/), 1);

  // Acknowledging shows at once, before the API answers…
  await a.page.goto(`${httpBase}?api=${encodeURIComponent(apiUrl)}#/warnings`);
  await a.page.click(`[data-warning="${out}"]`);
  await a.page.waitForSelector('[data-act=acknowledge]');
  const ack = /\/warnings\/[^/]+\/acknowledge$/;
  const badge = a.page.locator('[data-warning-detail] .badge').first();
  fake.slowNext('POST', ack, 1500);
  fake.failNext('POST', ack, 503, 'The API is restarting');
  await a.page.click('[data-act=acknowledge]');
  await a.page.waitForSelector('[data-warning-detail] .badge:has-text("Acknowledged")', { timeout: 1000 });
  assert.equal(await a.page.locator('[data-act=acknowledge]').count(), 0);
  // …and is taken back when the API refuses it, with the reason.
  await a.page.waitForSelector('.toast-item:has-text("The Tiles API had a problem")');
  await a.page.waitForSelector('[data-warning-detail] [data-act=acknowledge]');
  assert.equal(await badge.innerText(), 'New');
  assert.equal(count(new RegExp(`^POST .*${ack.source.slice(2, -1)}`)), 1);
  // Accepted, it stays.
  await a.page.click('[data-act=acknowledge]');
  await a.page.waitForSelector('#toast:has-text("Acknowledged")');
  assert.equal(await a.page.locator('[data-warning-detail] .badge').first().innerText(), 'Acknowledged');
  assert.deepEqual(
    a.errors.filter((e) => !/503/.test(e)),
    [],
  );
});

test('settings can switch to the Tiles API and test the connection', async (t) => {
  const fake = createFakeApi();
  const apiUrl = await fake.listen();
  const { page, errors } = await openPage();
  t.after(() => Promise.all([page.close(), fake.close()]));
  await page.goto(`${httpBase}#/settings`);
  await page.fill('#datasource [name=apiUrl]', 'http://127.0.0.1:1');
  await page.click('[data-test-api]');
  await page.waitForSelector('[data-api-status]:has-text("Not reachable")');
  assert.match(await page.locator('#toast').innerText(), /Can't reach the Tiles API at http:\/\/127\.0\.0\.1:1/);

  await page.fill('#datasource [name=apiUrl]', apiUrl);
  await page.click('[data-test-api]');
  await page.waitForSelector('[data-api-status]:has-text("Connected: Tiles API fake (test)")');
  await page.check('#datasource [name=mode][value=api]');
  await page.click('#datasource button[type=submit]');
  await page.reload();
  assert.equal(await page.locator('#datasource [name=mode][value=api]').isChecked(), true);
  assert.equal(await page.inputValue('#datasource [name=apiUrl]'), apiUrl);

  // Resetting the workspace keeps the data source.
  await page.click('[data-reset]');
  await confirmIn(page, 'reset');
  await page.reload();
  assert.equal(await page.locator('#datasource [name=mode][value=api]').isChecked(), true);
  // Settled: loading the API's site re-renders the page, which would replace the field mid-fill.
  await page.waitForSelector('#notifications'); // drawn once the site has loaded

  // Something that isn't the Tiles API answering /health is not "Connected".
  const other = createServer((req, res) => {
    res.setHeader('access-control-allow-origin', '*');
    res.writeHead(200, { 'content-type': 'application/json' }).end('{"ok":true}');
  });
  await new Promise((resolve) => other.listen(0, '127.0.0.1', resolve));
  t.after(() => other.close());
  await page.fill('#datasource [name=apiUrl]', `http://127.0.0.1:${other.address().port}`);
  // A re-render (here as on navigating; the page's background loads re-render it the same way)
  // keeps the address being typed.
  await rerender(page);
  assert.equal(await page.inputValue('#datasource [name=apiUrl]'), `http://127.0.0.1:${other.address().port}`);
  await page.evaluate(() => (location.hash = '#/Settings')); // the same page, routes read in any case
  await page.waitForSelector('#datasource');
  assert.equal(await page.inputValue('#datasource [name=apiUrl]'), `http://127.0.0.1:${other.address().port}`);
  await page.click('[data-test-api]');
  await page.waitForSelector('[data-api-status]:has-text("not the Tiles API")');
  // A re-render (here, leaving and coming back) keeps the answer rather than wiping it.
  await page.evaluate(() => (location.hash = '#/'));
  await page.evaluate(() => (location.hash = '#/settings'));
  await page.waitForSelector('[data-api-status]:has-text("not the Tiles API")');

  // Local mode can be saved without an API address.
  await page.fill('#datasource [name=apiUrl]', '');
  await page.check('#datasource [name=mode][value=local]');
  await page.click('#datasource button[type=submit]');
  await page.waitForSelector('#toast:has-text("Using this browser only")');
  await page.reload();
  assert.equal(await page.locator('#datasource [name=mode][value=local]').isChecked(), true);
  assert.equal(await page.inputValue('#datasource [name=apiUrl]'), apiUrl);

  // The failed connection test logs a network error in the console; nothing else may.
  assert.deepEqual(
    errors.filter((e) => !/Failed to load resource|ERR_CONNECTION_REFUSED|ERR_UNSAFE_PORT/.test(e)),
    [],
  );
});

test('ontology page in API mode: import, commit, and see another user’s commits after refresh', async (t) => {
  const fake = createFakeApi();
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  const open = async (email) => {
    const { page, errors } = await openPage();
    t.after(() => page.close());
    if (email) {
      // Another engineer: staged changes are kept per user.
      await page.goto(`${httpBase}?api=${encodeURIComponent(apiUrl)}#/settings`);
      await page.waitForSelector('#account:has-text("development user")'); // settled: no re-render mid-typing
      await page.fill('#profile [name=email]', email);
      await page.click('#profile button[type=submit]');
      await page.waitForSelector('#toast:has-text("Profile saved")');
      assert.equal(await page.inputValue('#profile [name=email]'), email);
      await page.evaluate(() => (location.hash = '#/ontology'));
    } else await page.goto(`${httpBase}?api=${encodeURIComponent(apiUrl)}#/ontology`);
    await page.waitForSelector('.source-bar:has-text("Shared through the Tiles API")'); // loaded
    return { page, errors };
  };
  // Refresh, and wait until the page shows what the API answered: each answer's body has arrived
  // (a response event fires on its headers), then the page has rendered.
  const refresh = async (page) => {
    const answered = (path) =>
      page
        .waitForResponse((r) => r.request().method() === 'GET' && new URL(r.url()).pathname.endsWith(path))
        .then((r) => r.finished());
    await Promise.all([
      answered('/ontology/graph'),
      answered('/ontology/staged'),
      answered('/ontology/commits'),
      answered('/me'),
      page.click('[data-refresh]'),
    ]);
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  };

  const a = await open();
  await a.page.click('[data-import-demo]');
  await a.page.waitForSelector('#toast:has-text("Demo ontology imported")');
  assert.match(await a.page.locator('.source-bar').innerText(), /Shared through the Tiles API · Plant 1/);
  await a.page.click('[data-tab=history]');
  assert.match(await a.page.locator('.commit').first().innerText(), /Import demo ontology/);

  // A second browser sees the shared history straight away.
  const b = await open('eng2@example.com');
  await b.page.click('[data-tab=history]');
  assert.match(await b.page.locator('.commit').first().innerText(), /Import demo ontology/);

  // Browser A stages and commits; staged changes stay private until then.
  await a.page.click('[data-tab=canvas]');
  await a.page.fill('#node-form [name=label]', 'Alarm stream DC-02');
  await a.page.selectOption('#node-form [name=type]', 'Signal');
  await Promise.all([
    a.page.waitForResponse((r) => r.request().method() === 'POST' && /\/ontology\/staged/.test(r.url())),
    a.page.click('#node-form button'),
  ]);
  await a.page.waitForSelector('#commit-form');
  await refresh(b.page);
  assert.equal(await b.page.locator('#commit-form').count(), 0);
  await a.page.fill('#commit-form [name=message]', 'add alarms node');
  await a.page.click('#commit-form button[type=submit]');
  await a.page.waitForSelector('#toast:has-text("Committed")');

  // Someone else commits through the API too; B refreshes and sees both.
  fake.commitAs(
    'maria',
    [{ kind: 'addNode', node: { id: 'doc-x', type: 'Document', label: 'Shift notes', props: {} } }],
    'add shift notes',
  );
  await refresh(b.page);
  await b.page.click('[data-tab=history]');
  await b.page.waitForSelector('.commit b:has-text("add shift notes")');
  const messages = await b.page.locator('.commit b').allInnerTexts();
  assert.deepEqual(messages.slice(0, 3), ['add shift notes', 'add alarms node', 'Import demo ontology']);

  // Revert from B goes through the API and A sees it after a refresh.
  await b.page.locator('[data-revert]').first().click();
  await b.page.waitForSelector('#toast:has-text("Commit reverted")');
  await refresh(a.page);
  await a.page.click('[data-tab=history]');
  await a.page.waitForSelector('.commit:has-text(\'Revert "add shift notes"\')');
  assert.match(await a.page.locator('.commit').first().innerText(), /Revert "add shift notes"/);

  assert.deepEqual([...a.errors, ...b.errors], []);
});

test('the signals page says why it has no site, rather than asking to connect again', async (t) => {
  const { page, errors } = await openPage();
  t.after(() => page.close());
  await page.goto(`${httpBase}?api=http://127.0.0.1:1#/signals`);
  // What failed and what to do (check the API, try again), not "Connect to the Tiles API".
  await page.waitForSelector('#view [role=alert]:has-text("Can\'t reach the Tiles API")');
  assert.match(await page.locator('#view [role=alert]').innerText(), /Check that the API is running/);
  assert.equal(await page.locator('#view [data-reconnect]').count(), 1);
  assert.equal(await page.locator('#view:has-text("Connect to the Tiles API")').count(), 0);
  assert.deepEqual(
    errors.filter((e) => !/Failed to load resource|ERR_CONNECTION_REFUSED/.test(e)),
    [],
  );
});

test('ontology page explains when the API is unreachable, and local mode is untouched', async (t) => {
  const { page } = await openPage();
  t.after(() => page.close());
  await page.goto(`${httpBase}?api=http://127.0.0.1:1#/ontology`);
  await page.waitForSelector('#view [role=alert]:has-text("Can\'t reach the Tiles API") [data-reconnect]');
  await page.goto(`${httpBase}?api=local#/ontology`);
  await page.waitForSelector('#node-form');
  assert.equal(await page.locator('.source-bar').count(), 0);
});

test('switching back to local after a failed API connection restores this browser’s ontology', async (t) => {
  const { page, errors } = await openPage();
  t.after(() => page.close());
  await page.goto(`${httpBase}#/ontology`);
  await page.click('[data-tab=history]');
  const localCommits = await page.locator('.commit').count();
  assert.ok(localCommits > 0);

  // Point at an API that isn't there: the page shows the error state...
  await page.goto(`${httpBase}#/settings`);
  await page.fill('#datasource [name=apiUrl]', 'http://127.0.0.1:1');
  await page.check('#datasource [name=mode][value=api]');
  await page.click('#datasource button[type=submit]');
  await page.goto(`${httpBase}#/ontology`);
  await page.waitForSelector('#view [role=alert]:has-text("Can\'t reach the Tiles API")');

  // ...and going back to local shows the local history again, without a reload.
  await page.goto(`${httpBase}#/settings`);
  await page.check('#datasource [name=mode][value=local]');
  await page.click('#datasource button[type=submit]');
  await page.goto(`${httpBase}#/ontology`);
  await page.click('[data-tab=history]');
  assert.equal(await page.locator('.commit').count(), localCommits);
  assert.deepEqual(
    errors.filter((e) => !/Failed to load resource|ERR_CONNECTION_REFUSED|ERR_UNSAFE_PORT/.test(e)),
    [],
  );
});

test('signing in to the Tiles API (OIDC with PKCE), using it, and signing out', async (t) => {
  const fake = createFakeApi({ oidc: true, requireSignIn: true });
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  const { page, errors } = await openPage();
  t.after(() => page.close());

  // API mode only through ?api=, so the sign-in round trip must bring it back.
  const home = `${httpBase}?api=${encodeURIComponent(apiUrl)}`;
  await page.goto(`${home}#/ontology`);
  await page.waitForSelector('#view [role=alert] [data-app-sign-in]'); // the API refuses us until we sign in
  await page.goto(`${home}#/settings`);
  await page.waitForSelector('#account:has-text("Sign in to use this Tiles API")');
  await page.click('#account [data-sign-in]');

  // Off to the provider and back: signed in, on the same page, callback params gone.
  await page.waitForSelector('#account:has-text("Signed in as Ana Lopez")');
  const back = new URL(page.url());
  assert.equal(back.searchParams.get('api'), apiUrl);
  assert.equal(back.searchParams.get('code'), null);
  assert.equal(back.hash, '#/settings');
  assert.match(await page.locator('#user').innerText(), /Ana Lopez/);

  // Requests now carry the token, so the ontology works.
  await page.goto(`${home}#/ontology`);
  await page.click('[data-import-demo]');
  await page.waitForSelector('#toast:has-text("Demo ontology imported")');
  await page.click('[data-tab=history]');
  assert.match(await page.locator('.commit').first().innerText(), /ana/);
  assert.ok(fake.requests.includes('POST /idp/token'));

  // A link to another API must not receive our token.
  const other = createFakeApi();
  const otherUrl = await other.listen();
  t.after(() => other.close());
  await page.goto(`${httpBase}?api=${encodeURIComponent(otherUrl)}#/ontology`);
  await page.waitForSelector('.source-bar:has-text("Shared through")');
  assert.deepEqual(other.bearersSeen, []);
  assert.ok(fake.bearersSeen.length > 0);

  // Signing out ends the session (and visits the provider's logout).
  await page.goto(`${home}#/settings`);
  const logout = page.waitForRequest((r) => r.url().includes('/idp/logout'));
  await page.click('#account [data-sign-out]');
  await logout;
  await page.waitForURL((u) => !u.pathname.startsWith('/idp'));
  await page.waitForSelector('#account:has-text("Sign in to use this Tiles API")');
  assert.equal(await page.evaluate(() => sessionStorage.getItem('tiles:oidc-session')), null);
  // Back on the same page, still pointed at the same API.
  const after = new URL(page.url());
  assert.equal(after.searchParams.get('api'), apiUrl);
  assert.equal(after.hash, '#/settings');

  // Only the expected 401s from before signing in reach the console.
  assert.deepEqual(
    errors.filter((e) => !/Failed to load resource: the server responded with a status of 401/.test(e)),
    [],
  );
});

// A token refresh still under way when the person signs out (#444): its answer, landing after the
// session was ended, must not sign the tab in again, nor be sent to the API as them.
async function refreshDuringSignOut(t, endSession) {
  const fake = createFakeApi({ oidc: true, requireSignIn: true, endSession });
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  const { page } = await openPage();
  t.after(() => page.close());
  const home = `${httpBase}?api=${encodeURIComponent(apiUrl)}`;
  await page.goto(`${home}#/settings`);
  await page.click('#account [data-sign-in]');
  await page.waitForSelector('#account [data-sign-out]');

  // The access token is about to expire, so the next request refreshes it; the provider holds its answer.
  const refreshing = fake.holdNext('POST', /^\/idp\/token$/);
  await page.evaluate(() => {
    const s = JSON.parse(sessionStorage.getItem('tiles:oidc-session'));
    sessionStorage.setItem('tiles:oidc-session', JSON.stringify({ ...s, expiresAt: Date.now() }));
    location.hash = '#/signals';
  });
  await refreshing.arrived;
  await page.evaluate(() => (location.hash = '#/settings'));
  const leaving = endSession ? fake.holdNext('GET', /^\/idp\/logout$/) : null;
  // Clicked from the page: Playwright's click would wait for the held navigation to finish.
  await page.evaluate(() => document.querySelector('#account [data-sign-out]').click());
  // On the way to the provider's sign-out page this page still runs, but can't be asked anything.
  if (leaving) await leaving.arrived;
  else {
    await page.waitForSelector('#account:has-text("Sign in to use this Tiles API")');
    assert.equal(await page.evaluate(() => sessionStorage.getItem('tiles:oidc-session')), null);
  }

  // The refreshed token lands now, after the sign-out.
  const landed = page.waitForResponse((r) => r.url().endsWith('/idp/token'));
  refreshing.release();
  await landed;
  await page.waitForTimeout(500); // the page has read it
  const refreshed = fake.issuedTokens.at(-1);
  assert.equal(fake.issuedTokens.length, 2); // the sign-in's and the refresh's
  if (!leaving) assert.equal(await page.evaluate(() => sessionStorage.getItem('tiles:oidc-session')), null);
  if (leaving) {
    const back = page.waitForEvent('load'); // the provider sends the browser back to the app
    leaving.release();
    await back;
  } else await page.evaluate(() => (location.hash = '#/ontology'));
  await page.evaluate(() => (location.hash = '#/settings'));
  await page.waitForSelector('#account:has-text("Sign in to use this Tiles API")');
  assert.equal(await page.evaluate(() => sessionStorage.getItem('tiles:oidc-session')), null);
  assert.ok(!fake.bearersSeen.includes(refreshed), 'the refreshed token reached the API after sign-out');
}

test('a token refresh under way at sign-out does not sign the tab in again (#444)', (t) =>
  refreshDuringSignOut(t, false));

test("a token refresh under way at sign-out does not sign the tab in again, through the provider's sign-out page (#444)", (t) =>
  refreshDuringSignOut(t, true));

test('staged changes invalidated by someone else’s commit can be discarded', async (t) => {
  const fake = createFakeApi();
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  fake.commitAs(
    'maria',
    [{ kind: 'addNode', node: { id: 'm1', type: 'Machine', label: 'Press 1', props: {} } }],
    'add press',
  );
  const { page, errors } = await openPage();
  t.after(() => page.close());
  await page.goto(`${httpBase}?api=${encodeURIComponent(apiUrl)}#/ontology`);
  await page.click('[data-node="m1"]');
  await page.fill('#prop-form [name=key]', 'vendor');
  await page.fill('#prop-form [name=value]', 'Acme');
  await page.click('#prop-form button');
  await page.waitForSelector('#commit-form');

  // Maria deletes the machine; our staged setProp on it no longer applies.
  fake.commitAs('maria', [{ kind: 'removeNode', id: 'm1' }], 'remove press');
  await page.click('[data-refresh]');
  await page.waitForSelector('.staged-bar:has-text("no longer fit")');
  assert.match(await page.locator('.staged-bar').innerText(), /Node m1 not found/);
  await page.click('.staged-bar [data-discard]');
  await page.waitForSelector('#toast:has-text("Changes discarded")');
  assert.equal(await page.locator('.staged-bar').count(), 0);
  assert.deepEqual(errors, []);
});

test('API placeholders and late API answers never replace this browser’s ontology', async (t) => {
  const fake = createFakeApi({ slowWritesMs: 1500 });
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  const { page } = await openPage();
  t.after(() => page.close());
  await page.goto(`${httpBase}#/ontology`);
  await page.click('[data-tab=history]');
  const localCommits = await page.locator('.commit').count();

  // 1. Saving the profile while the API is unreachable keeps the local ontology.
  await page.goto(`${httpBase}?api=http://127.0.0.1:1#/settings`);
  await page.waitForSelector('#profile');
  await page.fill('#profile [name=name]', 'Renamed User');
  await page.click('#profile button[type=submit]');

  // 2. A slow API write that lands after switching back to local is ignored.
  await page.goto(`${httpBase}?api=${encodeURIComponent(apiUrl)}#/ontology`);
  await page.click('[data-import-demo]'); // answered after 1.5 s
  await page.evaluate(() => (location.hash = '#/settings'));
  await page.check('#datasource [name=mode][value=local]');
  await page.click('#datasource button[type=submit]');
  await page.waitForTimeout(2500);

  await page.goto(`${httpBase}?api=local#/ontology`);
  await page.click('[data-tab=history]');
  assert.equal(await page.locator('.commit').count(), localCommits);
  assert.equal(await page.locator('#commit-form').count(), 0); // nothing from the API was staged locally
});

test('viewers see the shared ontology read-only', async (t) => {
  const fake = createFakeApi({ roles: { 'demo@example.com': 'viewer' } });
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  fake.commitAs(
    'maria',
    [{ kind: 'addNode', node: { id: 'm1', type: 'Machine', label: 'Press 1', props: {} } }],
    'add press',
  );
  const { page, errors } = await openPage();
  t.after(() => page.close());
  await page.goto(`${httpBase}?api=${encodeURIComponent(apiUrl)}#/ontology`);
  await page.waitForSelector('.source-bar:has-text("View only")');
  assert.equal(await page.locator('#node-form').count(), 0);
  assert.match(await page.locator('#inspector').innerText(), /Your role on this site is viewer/);
  // Inspecting works; editing controls are gone.
  await page.click('[data-node="m1"]');
  await page.waitForSelector('#inspector:has-text("Press 1")');
  for (const sel of ['#prop-form', '#link-form', '[data-delete]', '[data-unset]']) {
    assert.equal(await page.locator(sel).count(), 0, sel);
  }
  await page.click('[data-tab=history]');
  assert.equal(await page.locator('.commit').count(), 1);
  assert.equal(await page.locator('[data-revert]').count(), 0);
  assert.deepEqual(errors, []);
});

test('a viewer can discard changes staged before their demotion', async (t) => {
  const fake = createFakeApi({ roles: { 'demo@example.com': 'viewer' } });
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  fake.stageAs('demo@example.com', [
    { kind: 'addNode', node: { id: 'old', type: 'Machine', label: 'Old press', props: {} } },
  ]);
  const { page, errors } = await openPage();
  t.after(() => page.close());
  await page.goto(`${httpBase}?api=${encodeURIComponent(apiUrl)}#/ontology`);
  await page.waitForSelector('#viewer-staged:has-text("1 uncommitted")');
  assert.equal(await page.locator('#commit-form').count(), 0);
  await page.click('#viewer-staged [data-discard]');
  await page.waitForSelector('#viewer-staged', { state: 'detached' });
  assert.equal(await page.locator('[data-node="old"]').count(), 0);
  assert.deepEqual(errors, []);
});

test('Refresh picks up a role change made by an admin', async (t) => {
  const fake = createFakeApi();
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  const { page, errors } = await openPage();
  t.after(() => page.close());
  await page.goto(`${httpBase}?api=${encodeURIComponent(apiUrl)}#/ontology`);
  await page.waitForSelector('#node-form');
  fake.setRole('demo@example.com', 'viewer');
  await page.click('[data-refresh]');
  await page.waitForSelector('.source-bar:has-text("View only")');
  assert.equal(await page.locator('#node-form').count(), 0);
  fake.setRole('demo@example.com', 'engineer');
  await page.click('[data-refresh]');
  await page.waitForSelector('#node-form');
  assert.deepEqual(errors, []);
});

test("home by role: the role's cards answer what needs you now; customised, kept with you by the API (U5.01)", async (t) => {
  const fake = createFakeApi();
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  const me = 'demo@example.com';
  // A machine with a signal still out, assigned to me; a stale signal; a review waiting for me.
  fake.commitAs(
    'maria',
    [
      { kind: 'addNode', node: { id: 'm-dc1', type: 'Machine', label: 'DC-01', props: {} } },
      { kind: 'addNode', node: { id: 'plc-dc1', type: 'PLC', label: 'PLC DC-01', props: {} } },
      { kind: 'addNode', node: { id: 'sig-dc1', type: 'Signal', label: 'Friction', props: {} } },
      { kind: 'addEdge', edge: { id: 'e1', from: 'm-dc1', rel: 'controlledBy', to: 'plc-dc1' } },
      { kind: 'addEdge', edge: { id: 'e2', from: 'plc-dc1', rel: 'emits', to: 'sig-dc1' } },
    ],
    'add DC-01',
  );
  const hour = 3_600_000;
  const at = (ms) => new Date(Date.now() - ms).toISOString();
  fake.raiseWarning('dc1.friction', [{ at: at(2 * hour), value: 9 }], {
    started_at: at(30 * 60_000),
    last_at: at(60_000),
    assignee_id: me,
    assignee: 'demo',
    status: 'acknowledged',
    peak: 9,
    baseline: 4,
    threshold: 7,
    readings: 12,
  });
  fake.addSignal('dc1.friction', { node_id: 'sig-dc1' });
  // Open and nobody has taken it (review H-03); its signal has no node, its detector's asset is DC-01.
  fake.raiseWarning('dc1.pressure', [], {
    detector_asset: 'DC-01',
    started_at: at(10 * 60_000),
    last_at: at(60_000),
    peak: 3,
    baseline: 1,
    threshold: 2,
    readings: 4,
  });
  fake.addCopilotProposal({ message: 'Add DC-02', ops: [], author: 'maria@example.com' });

  // An engineer by site role, with no role chosen: the engineers' cards.
  const { page, errors } = await openAs(t, apiUrl, null, '');
  await page.waitForSelector('#view h1:has-text("Home")');
  await page.waitForSelector('#view .page-head p.soft:has-text("Cards for engineers. Customise to change them.")');
  const ids = () => page.$$eval('#view [data-card]', (els) => els.map((e) => e.dataset.card));
  assert.deepEqual(await ids(), ['untaken', 'reviews', 'insights', 'freshness']);
  // The open warning nobody has taken comes first; the one assigned to me isn't in it.
  await page.waitForSelector('[data-card="untaken"] .home-figure:has-text("1 open warning nobody has taken")');
  assert.equal(await page.locator('[data-card="untaken"] a:has-text("dc1.pressure")').count(), 1);
  assert.equal(await page.locator('[data-card="untaken"] a:has-text("dc1.friction")').count(), 0);
  assert.equal(
    await page.locator('[data-card="untaken"] .card-head a').getAttribute('href'),
    '#/warnings?show=raised&who=none',
  );
  await page.waitForSelector('[data-card="reviews"] a:has-text("#1 Add DC-02")');
  await page.waitForSelector('[data-card="freshness"] .home-figure:has-text("stale")');
  assert.match(await page.locator('[data-card="freshness"]').innerText(), /dc1\.friction\s+Last reading 2 h ago/);
  // What stale means, and this signal's own limit (review H-13).
  assert.match(
    await page.locator('[data-card="freshness"] [data-fresh-rule]').innerText(),
    /stale after 15 min without a reading, or after 10 of its sample periods when that is longer/,
  );
  assert.match(
    await page.locator('[data-card="freshness"]').innerText(),
    /Last reading 2 h ago · stale after 15 min · no sample rate set/,
  );
  await page.waitForSelector('[data-card="insights"] :text("No insights yet")');

  // Customise: add one, move it up, remove one and undo; kept by the API.
  await page.click('[data-home-edit]');
  await page.selectOption('[data-card-add-form] select', 'my-warnings');
  await page.click('[data-card-add-form] button[type=submit]');
  await page.waitForSelector('[data-card="my-warnings"] a:has-text("dc1.friction")');
  await page.click('[data-card-up="my-warnings"]');
  await waitFor(() => fake.homeLayouts.get(me)?.cards.join() === 'untaken,reviews,insights,my-warnings,freshness');
  await page.click('[data-card-remove="insights"]');
  await page.waitForSelector('#toast:has-text("Recent insights removed")');
  await waitFor(() => fake.homeLayouts.get(me)?.cards.join() === 'untaken,reviews,my-warnings,freshness');
  await page.locator('#toast button:has-text("Undo")').click();
  await waitFor(() => fake.homeLayouts.get(me)?.cards.join() === 'untaken,reviews,insights,my-warnings,freshness');
  await page.click('[data-home-done]');
  await page.reload();
  await page.waitForSelector('#view .page-head p.soft:has-text("Your cards")');
  await page.waitForFunction(() => document.querySelectorAll('#view [data-card]').length === 5);
  assert.deepEqual(await ids(), ['untaken', 'reviews', 'insights', 'my-warnings', 'freshness']);
  // Coming back, a change made before the API's answer about your cards arrives stands.
  await page.evaluate(() => (location.hash = '#/signals'));
  await page.waitForSelector('#view h1:has-text("Signals")');
  fake.slowNext('GET', /\/me\/home$/, 1500);
  await page.evaluate(() => (location.hash = '#/'));
  await page.click('[data-home-edit]');
  await page.click('[data-card-remove="insights"]');
  await waitFor(() => fake.homeLayouts.get(me)?.cards.join() === 'untaken,reviews,my-warnings,freshness');
  await page.waitForTimeout(1800);
  assert.deepEqual(await ids(), ['untaken', 'reviews', 'my-warnings', 'freshness']);
  // Back to the role's.
  await page.click('[data-home-reset]');
  await waitFor(() => !fake.homeLayouts.has(me));
  await page.waitForSelector('#view .page-head p.soft:has-text("Cards for engineers. Customise to change them.")');
  // Someone who kept the engineers' cards from before keeps them: only the default changed.
  fake.homeLayouts.set(me, { cards: ['reviews', 'insights', 'freshness'], updated_at: new Date().toISOString() });
  await page.reload();
  await page.waitForSelector('#view .page-head p.soft:has-text("Your cards")');
  await page.waitForFunction(() => document.querySelectorAll('#view [data-card]').length === 3);
  assert.deepEqual(await ids(), ['reviews', 'insights', 'freshness']);
  fake.homeLayouts.delete(me);

  // Maintenance (the welcome's role): my warnings, and the machine that is out.
  await page.evaluate(
    (who) => localStorage.setItem(`tiles:welcome:nav:${who}`, JSON.stringify({ seen: true, role: 'maintenance' })),
    me,
  );
  await page.reload();
  await page.waitForSelector('#view .page-head p.soft:has-text("Cards for maintenance")');
  assert.deepEqual(await ids(), ['my-warnings', 'machines-out']);
  await page.waitForSelector('[data-card="my-warnings"] .home-figure:has-text("1 warning assigned to you")');
  await page.waitForSelector('[data-card="machines-out"] a[href="#/plant/m-dc1"]:has-text("DC-01")');
  await page.click('[data-card="machines-out"] a:has-text("DC-01")');
  await page.waitForSelector('#view h1:has-text("DC-01")');
  assert.deepEqual(errors, []);
});

test('in-app feedback: sent from the help panel or the palette, anonymous unless named, a screenshot when attached; admins read it (U4.09)', async (t) => {
  const fake = createFakeApi({ roles: { 'demo@example.com': 'viewer' } });
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  const { page, errors } = await openAs(t, apiUrl, null, 'warnings');
  await page.waitForSelector('[data-warning-list], #view .empty');
  // From the page's help (a viewer, too: it changes nothing on the site).
  await page.click('#help-open');
  await page.locator('dialog.sheet[open] [data-feedback-open]').click();
  const dialog = page.locator('dialog[open]:has([data-feedback-form])');
  await dialog.waitFor();
  assert.match(await dialog.locator('[data-feedback-sent-with]').innerText(), /the page \(Warnings\), version \d/);
  // Nothing chosen or said: what to do, and nothing sent.
  await dialog.locator('button[type=submit]').click();
  await dialog.locator('.error-summary:has-text("Choose how Tiles is working for you")').waitFor();
  assert.match(await dialog.locator('.error-summary').innerText(), /Say what you’d like to tell us/);
  await dialog.locator('label.mood:has-text("Not well")').click();
  await dialog.locator('textarea[name=text]').fill('The warning chart is hard to read on a tablet.');
  // The screenshot is made when ticked, shown, and can be taken off again.
  await dialog.locator('[data-feedback-shot]').check();
  const shot = dialog.locator('[data-feedback-preview] img');
  await shot.waitFor();
  assert.match(await shot.getAttribute('src'), /^data:image\/jpeg;base64,/);
  assert.ok(await shot.evaluate((img) => img.naturalWidth > 0));
  await dialog.locator('[data-feedback-unshot]').click();
  assert.equal(await dialog.locator('[data-feedback-preview]').isHidden(), true);
  assert.equal(await dialog.locator('[data-feedback-shot]').isChecked(), false);
  await dialog.locator('[data-feedback-shot]').check();
  await shot.waitFor();
  await dialog.locator('button[type=submit]').click();
  await page.waitForSelector('#toast:has-text("Feedback sent")');
  await page.waitForSelector('dialog[open]', { state: 'detached' });
  assert.equal(fake.appFeedback.length, 1);
  const [first] = fake.appFeedback;
  assert.deepEqual(
    { mood: first.mood, text: first.text, page: first.page, user: first.user },
    { mood: 'unhappy', text: 'The warning chart is hard to read on a tablet.', page: 'warnings', user: null },
  );
  assert.match(first.screenshot, /^data:image\/jpeg;base64,/);
  assert.match(first.version, /^\d+\.\d+\.\d+/);

  // From the palette, with a name.
  await page.keyboard.press('Control+k');
  await page.locator('dialog.palette input').fill('feedback');
  await page.locator('dialog.palette [role=option]:has-text("Send feedback")').click();
  await dialog.waitFor();
  await dialog.locator('label.mood:has-text("Well")').last().click();
  await dialog.locator('textarea[name=text]').fill('The tours helped.');
  await dialog.locator('input[name=named]').check();
  await dialog.locator('button[type=submit]').click();
  await page.waitForSelector('#toast:has-text("Feedback sent")');
  await waitFor(() => fake.appFeedback.length === 2);
  assert.equal(fake.appFeedback[1].user, 'demo@example.com');
  assert.equal(fake.appFeedback[1].screenshot, null);

  // Site admins read it in Settings: newest first, anonymous where no name was given.
  fake.setRole('demo@example.com', 'admin');
  await page.evaluate(() => (location.hash = '#/settings'));
  await page.reload();
  const card = page.locator('#feedback');
  await card.locator('[data-feedback]').nth(1).waitFor();
  assert.match(await card.locator('[data-feedback]').first().innerText(), /The tours helped/);
  assert.match(await card.locator('[data-feedback]').nth(1).innerText(), /Anonymous · warnings/);
  await card.locator('[data-feedback-view]').click();
  const viewer = page.locator('dialog[open]:has(.feedback-view)');
  await viewer.locator('img').waitFor();
  await page.waitForFunction(() => document.querySelector('.feedback-view img')?.naturalWidth > 0);
  await page.keyboard.press('Escape');
  await page.waitForSelector('dialog[open]', { state: 'detached' });
  // Deleted at once, with Undo.
  await card.locator('[data-feedback-delete]').first().click();
  await page.waitForSelector('#toast:has-text("Feedback deleted")');
  assert.equal(await card.locator('[data-feedback]').count(), 1);
  await page.locator('#toast button:has-text("Undo")').click();
  await card.locator('[data-feedback]').nth(1).waitFor();
  assert.equal(fake.appFeedback.length, 2);
  assert.deepEqual(errors, []);
});

test('UX analytics: off until an organisation admin turns it on; then counts, and nothing about who', async (t) => {
  const fake = createFakeApi({ roles: { 'demo@example.com': 'admin' } });
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  fake.addSignal('press1.temperature', { unit: '°C' });
  const { out } = raiseFrictionWarnings(fake);
  const sent = () => fake.requests.filter((r) => /^POST .*\/ux-events$/.test(r)).length;

  // Off: pages are used and nothing is sent.
  const a = await openAs(t, apiUrl, null, 'settings');
  await a.page.waitForSelector('#ux-analytics:has-text("Nothing recorded in the last 30 days")');
  assert.equal(await a.page.isChecked('[data-ux-enabled]'), false);
  await a.page.evaluate(() => (location.hash = '#/warnings'));
  await a.page.waitForSelector('[data-warning-list]');
  assert.equal(sent(), 0);

  // On (organisation admins), at once in this tab.
  await a.page.evaluate(() => (location.hash = '#/settings'));
  await a.page.check('[data-ux-enabled]');
  await a.page.waitForSelector('#toast:has-text("UX analytics on")');
  await a.page.evaluate(() => (location.hash = '#/warnings'));
  await a.page.click(`[data-warning="${out}"]`);
  await a.page.click('[data-act=acknowledge]');
  await a.page.waitForSelector('#toast:has-text("Acknowledged")');
  await a.page.keyboard.press('Control+k');
  const palette = a.page.locator('dialog.palette[open]');
  await palette.locator('input').fill('press');
  await palette.locator('.palette-item:has-text("press1.temperature")').click();
  await a.page.waitForSelector('#view h1:has-text("Data explorer")');
  // Left before its batch is sent (every 10 s), the next load sends it.
  assert.equal(fake.uxEvents.length, 0);
  await a.page.reload();
  await waitFor(() => fake.uxEvents.some((e) => e.kind === 'palette'));

  const kept = new Set(fake.uxEvents.map((e) => `${e.kind}:${e.name}`));
  for (const want of [
    'page:explorer',
    'page:warnings',
    'task:warning.acknowledge',
    'palette:open',
    'palette:chose.signal',
  ])
    assert.ok(kept.has(want), want);
  // Nothing about who, or which record: no e-mail, no warning or signal id, no tag.
  const all = JSON.stringify(fake.uxEvents);
  for (const secret of ['demo@example.com', out, 'press1.temperature']) assert.ok(!all.includes(secret), secret);
  assert.equal(new Set(fake.uxEvents.map((e) => e.session)).size, 1); // the first load's; the second's wait to be sent

  // Admins see the counts.
  await a.page.evaluate(() => (location.hash = '#/settings'));
  await a.page.waitForSelector('#ux-analytics [data-ux-sessions]');
  assert.match(await a.page.locator('#ux-analytics table').innerText(), /Task done\s+warning\.acknowledge\s+1\s+1/);
  assert.match(await a.page.locator('[data-ux-sessions]').innerText(), /^1 browser session in/);
  assert.deepEqual(a.errors, []);

  // Engineers don't see the card.
  const engineer = createFakeApi();
  const engineerUrl = await engineer.listen();
  t.after(() => engineer.close());
  await a.page.goto(`${httpBase}?api=${encodeURIComponent(engineerUrl)}#/settings`);
  await a.page.waitForSelector('#account');
  await a.page.waitForSelector('#ux-analytics', { state: 'detached' });
});

test('site admins see the audit log in settings; others do not', async (t) => {
  const fake = createFakeApi({ roles: { 'demo@example.com': 'admin' } });
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  const { page, errors } = await openPage();
  t.after(() => page.close());
  const home = `${httpBase}?api=${encodeURIComponent(apiUrl)}`;
  await page.goto(`${home}#/ontology`);
  await page.click('[data-import-demo]');
  await page.waitForSelector('#toast:has-text("Demo ontology imported")');
  await page.goto(`${home}#/settings`);
  await page.waitForSelector('#audit table');
  assert.match(await page.locator('#audit').innerText(), /Committed “Import demo ontology”\s+demo/);
  assert.deepEqual(errors, []);

  // When it fails: what and why, and Try again loads it.
  fake.failNext('GET', /\/audit$/, 500, 'Database unavailable');
  await page.reload();
  await page.waitForSelector('#audit [role=alert]:has-text("The audit log could not be loaded")');
  await page.click('#audit [data-reconnect]');
  await page.waitForSelector('#audit table');
  errors.length = 0; // the failed request, on purpose

  const engineer = createFakeApi();
  const engineerUrl = await engineer.listen();
  t.after(() => engineer.close());
  await page.goto(`${httpBase}?api=${encodeURIComponent(engineerUrl)}#/settings`);
  await page.waitForSelector('#account');
  assert.equal(await page.locator('#audit').count(), 0);
});

test('an audit entry opens to its values before and after, by keyboard, and stays open as the table is sorted (T1.18)', async (t) => {
  const fake = createFakeApi({ roles: { 'demo@example.com': 'admin' } });
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  const channel = { configured: true, host: 'acme.webhook.office.com', on_raised: true, problem: null };
  fake.auditAs('notification.teams', channel, { ...channel, webhook_replaced: true });
  const id = fake.auditAs(
    'signal.update',
    { tag: 'oven.temp', unit: '°C', range_max: null },
    { tag: 'oven.temp', unit: 'K', range_max: 480 },
  );
  const { page, errors } = await openPage();
  t.after(() => page.close());
  await page.goto(`${httpBase}?api=${encodeURIComponent(apiUrl)}#/settings`);
  const open = page.locator(`#audit [data-audit-entry="${id}"]`);
  const detail = page.locator(`#audit [data-key="changes-${id}"]`);
  await open.waitFor();
  assert.equal(await open.getAttribute('aria-expanded'), 'false');
  assert.equal(await detail.count(), 0);
  await open.focus();
  await page.keyboard.press('Enter');
  await detail.waitFor();
  assert.equal(await open.getAttribute('aria-expanded'), 'true');
  assert.equal(await open.evaluate((el) => el === document.activeElement), true);
  const text = (await detail.innerText()).replace(/\s+/g, ' ');
  assert.match(text, /unit Before °C After K expected maximum Before None After 480 Unchanged: tag: oven\.temp/);
  assert.match(text, /Action signal\.update, record x1 · Request ID 7d0c5a5e9b3f4c21a8e64f0b2d917c36/);

  // Sorted, it is still open under its row; a click anywhere in the row closes it.
  await page.click('#audit [data-sort="what"]');
  assert.equal(await detail.count(), 1);
  assert.equal(await open.evaluate((el) => el.closest('tr').nextElementSibling.dataset.key), `changes-${id}`);
  await page.click(`#audit [data-key="row-${id}"] td:first-child`);
  await detail.waitFor({ state: 'detached' });

  // The CSV has every entry's values, opened or not; the page's Columns doesn't offer them.
  const [csv] = await Promise.all([page.waitForEvent('download'), page.click('#audit [data-table-csv]')]);
  const rows = readFileSync(await csv.path(), 'utf8').split('\r\n');
  assert.equal(rows[0], 'When,What,Who,Before and after,Request ID');
  assert.ok(
    rows.some((r) => r.includes('unit: °C → K; expected maximum: None → 480')),
    rows.join('\n'),
  );
  assert.ok(rows.some((r) => r.includes('webhook address: Set, value not shown → Changed, value not shown')));
  assert.equal(await page.locator('#audit [data-table-col="changes"]').count(), 0);

  // On a phone the table and the changes fit the card.
  await page.setViewportSize({ width: 390, height: 844 });
  await open.click();
  await detail.waitFor();
  const fit = await page.evaluate((key) => {
    const frame = document.querySelector('#audit .table-frame');
    const box = document.querySelector(`#audit [data-key="${key}"] .audit-detail`).getBoundingClientRect();
    const { left, right } = frame.getBoundingClientRect();
    return { inside: box.left >= left && box.right <= right, wide: frame.scrollWidth > frame.clientWidth };
  }, `changes-${id}`);
  assert.deepEqual(fit, { inside: true, wide: false });
  assert.deepEqual(errors, []);
});

// Someone with preferences kept in their account sees Settings drawn twice as it loads, and both
// drawings can wait for slow answers: one listener all the same, or a click opens an entry and closes
// it again (QA of #600).
test("a click acts once when the audit log and the copilot's setting are answered late (T1.18)", async (t) => {
  const fake = createFakeApi({ roles: { 'demo@example.com': 'admin' } });
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  const id = fake.auditAs('signal.update', { tag: 'oven.temp', unit: '°C' }, { tag: 'oven.temp', unit: 'K' });
  fake.userPreferences.set('demo@example.com', {
    preferences: { theme: 'light', density: 'comfortable', time_zone: 'site', motion: 'system', start: null },
    updated_at: '2026-12-01T08:00:00Z',
  });
  for (const ms of [100, 300, 1000]) {
    const { page, errors } = await openPage();
    t.after(() => page.close());
    for (let i = 0; i < 2; i++) {
      fake.slowNext('GET', /\/audit$/, ms);
      fake.slowNext('GET', /\/copilot$/, ms);
    }
    const from = fake.requests.length;
    await page.goto(`${httpBase}?api=${encodeURIComponent(apiUrl)}#/settings`);
    const open = page.locator(`#audit [data-audit-entry="${id}"]`);
    const detail = page.locator(`#audit [data-key="changes-${id}"]`);
    await open.waitFor();
    await quiet(page);
    const loads = fake.requests.slice(from).filter((r) => r.endsWith('/audit')).length;
    assert.equal(loads, 2, `${ms} ms: drawn twice, or this tests nothing`);
    await open.click();
    assert.equal(await detail.count(), 1, `${ms} ms: opened by a click`);
    await open.press('Enter');
    assert.equal(await detail.count(), 0, `${ms} ms: closed by Enter`);
    await page.click(`#audit [data-key="row-${id}"] td:first-child`);
    assert.equal(await detail.count(), 1, `${ms} ms: opened by its row`);
    await open.press('Enter');

    const sent = () => fake.requests.filter((r) => /^(PUT|POST|PATCH) .*\/copilot/.test(r)).length;
    const before = sent();
    await page.click('[data-copilot-enabled]');
    await page.waitForSelector('[data-copilot-enabled]:not(:disabled)');
    await quiet(page);
    assert.equal(sent() - before, 1, `${ms} ms: the copilot's setting sent once`);
    assert.deepEqual(errors, []);
    await page.close();
  }
});

test('organisation admins set their own sign-in and SCIM tokens; people sign in through it', async (t) => {
  const admins = { 'demo@example.com': 'admin', 'ana@example.com': 'admin' };
  const fake = createFakeApi({ oidc: true, roles: admins });
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  const { page, errors } = await openPage();
  t.after(() => page.close());
  const home = `${httpBase}?api=${encodeURIComponent(apiUrl)}`;
  await page.goto(`${home}#/settings`);
  await page.waitForSelector('#org-sign-in:has-text("signs in through this deployment")');

  // The provider: the fake's own /idp stands in for an Entra ID tenant.
  const scope = 'openid profile email offline_access api://8a2b/access';
  const tenant = 'https://login.microsoftonline.com/6f1d0a59-0000-4000-8000-000000000001/v2.0';
  await page.fill('#org-provider-form [name=issuer]', 'http://idp.example.com');
  await page.fill('#org-provider-form [name=clientId]', 'spa-client');
  await page.fill('#org-provider-form [name=audience]', 'api-app');
  await page.fill('#org-provider-form [name=scope]', scope);
  await page.fill('#org-provider-form [name=groupRoles]', 'moulding-engineers = engineer');
  await page.click('#org-provider-form button[type=submit]');
  await page.waitForSelector('#toast:has-text("The issuer is an https address")'); // refused here
  await page.fill('#org-provider-form [name=issuer]', tenant);
  await page.click('#org-provider-form button[type=submit]');
  await page.waitForSelector('#toast:has-text("Organisation sign-in saved")');
  await page.waitForSelector('[data-org-provider-pending]'); // until an admin signs in through it
  assert.equal(await page.inputValue('#org-provider-form [name=groupRoles]'), 'moulding-engineers = engineer');

  // A SCIM token, shown once, with the tenant URL to give the provider.
  assert.match(await page.locator('#org-sign-in').innerText(), new RegExp(`${apiUrl}/scim/v2`));
  await page.fill('#scim-token-form [name=name]', 'Entra ID provisioning');
  await page.click('#scim-token-form button[type=submit]');
  await page.waitForSelector('[data-scim-token]');
  assert.match(await page.locator('[data-scim-token] pre').innerText(), /^tiles_scim_/);
  await page.click('[data-scim-token-done]');
  await page.waitForSelector('[data-scim-token]', { state: 'detached' });
  await page.click('[data-revoke-scim]');
  await confirmIn(page);
  await page.waitForSelector('#org-sign-in:has-text("No SCIM tokens yet")');

  // Signing in through the organisation's own provider asks for its scope.
  await page.fill('#org-sign-in-form [name=org]', 'Demo');
  await page.click('#org-sign-in-form button[type=submit]');
  await page.waitForSelector('#account:has-text("through demo\'s own sign-in")');
  assert.deepEqual(fake.scopesAsked, [scope]);
  await page.waitForSelector(`#org-sign-in:has-text("Signs in through ${tenant}")`); // confirmed
  // An organisation without one is told so.
  await page.click('#account [data-sign-out]');
  await page.waitForSelector('#account [data-sign-in]');
  assert.equal(await page.inputValue('#org-sign-in-form [name=org]'), 'demo'); // remembered
  await page.fill('#org-sign-in-form [name=org]', 'acme');
  await page.click('#org-sign-in-form button[type=submit]');
  await page.waitForSelector('#toast:has-text("acme has no sign-in of its own")');
  assert.deepEqual(
    errors.filter((e) => !/status of 404/.test(e)),
    [],
  );

  // Not an organisation admin: no card.
  const engineer = createFakeApi();
  const engineerUrl = await engineer.listen();
  t.after(() => engineer.close());
  await page.goto(`${httpBase}?api=${encodeURIComponent(engineerUrl)}#/settings`);
  await page.waitForSelector('#account');
  await page.waitForTimeout(200);
  assert.equal(await page.locator('#org-sign-in').isVisible(), false);
});

test('App Studio: an engineer makes an SPC app from its template, runs it, changes and archives it', async (t) => {
  const fake = createFakeApi();
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  fake.addSignal('oven.zone2_temp');
  const { page, errors } = await openPage();
  t.after(() => page.close());
  const home = `${httpBase}?api=${encodeURIComponent(apiUrl)}`;
  await page.goto(`${home}#/apps`);
  await page.waitForSelector('[data-app-list]:has-text("No apps yet")');
  await page.click('[data-new-app]');
  // The templates to start from, then the form made from the chosen one's settings.
  await page.click('[data-template="spc-limits"]');
  await page.waitForSelector('#app-form');
  // Sent without a signal, and limits out of range: each error under its field.
  await page.fill('#app-form [name=__name]', 'Oven zone 2');
  await page.fill('#app-form [name=sigmas]', '9');
  await page.click('#app-form button[type=submit]');
  await page.waitForSelector('#app-form .error-summary:has-text("Check these 2 fields")');
  assert.equal(await page.getAttribute('#app-form [name=signal]', 'aria-invalid'), 'true');
  // Named by its label alone, not the help beside it.
  assert.equal(await page.locator('#app-form .field-error').first().innerText(), 'Choose the signal');
  assert.match(await page.locator('#app-form .field-error').nth(1).innerText(), /^Enter 6 or less$/);
  await page.fill('#app-form [name=sigmas]', '3');
  await page.selectOption('#app-form [name=signal]', { label: 'oven.zone2_temp' });
  assert.equal(await page.inputValue('#app-form [name=sigmas]'), '3'); // the template's default
  await page.uncheck('#app-form [name=rules][value=trend_of_six]');
  await page.click('#app-form button[type=submit]');
  await page.waitForSelector('#toast:has-text("App #1 made")');
  await page.waitForSelector('[data-app-status]:has-text("Out of control")');
  assert.equal(new URL(page.url()).hash, '#/apps/1');
  assert.equal(await page.locator('#crumbs [aria-current=page]').innerText(), '#1');
  assert.equal(await page.getAttribute('#crumbs a:has-text("App Studio")', 'href'), '#/apps');
  assert.match(await page.locator('[data-app-text]').innerText(), /Out of control: 1 signal/);
  assert.equal(await page.locator('[data-app-detail] svg.chart .span').count(), 1);
  assert.deepEqual(fake.studioApps[0].config.rules, ['beyond_limits']);
  // Settings in words.
  await page.click('[data-app-detail] summary');
  assert.match(await page.locator('[data-app-settings]').innerText(), /Signal: oven.zone2_temp/);

  // Changing it: the form holds the template's limits, so the browser checks them before sending.
  await page.click('[data-edit-app]');
  await page.waitForSelector('#app-form:has-text("Change #1 Oven zone 2")');
  await page.fill('#app-form [name=sigmas]', '9');
  await page.click('#app-form button[type=submit]');
  assert.equal(await page.$eval('#app-form [name=sigmas]', (el) => el.validity.rangeOverflow), true);
  assert.equal(fake.studioApps[0].config.sigmas, 3); // not sent
  await page.fill('#app-form [name=sigmas]', '2.5');
  await page.click('#app-form button[type=submit]');
  await page.waitForSelector('#toast:has-text("App saved")');
  assert.equal(fake.studioApps[0].config.sigmas, 2.5);
  // Cancel drops what was typed: the next change starts from the saved settings.
  await page.click('[data-edit-app]');
  await page.fill('#app-form [name=sigmas]', '4');
  await page.click('#app-form a.btn:has-text("Cancel")');
  await page.waitForSelector('[data-app-detail]');
  await page.click('[data-edit-app]');
  assert.equal(await page.inputValue('#app-form [name=sigmas]'), '2.5');
  await page.click('#app-form a.btn:has-text("Cancel")');

  // Archived at once, with Undo (U2.03): Undo brings it back; left alone, it stays archived.
  await page.click('[data-archive-app]');
  await page.waitForSelector('[data-app-list]:has-text("No apps yet")');
  await undoToast(page, 'Archived #1');
  await page.waitForSelector('[data-app-list]:has-text("Oven zone 2")');
  await page.waitForSelector('#toast:has-text("Restored #1")');
  await page.click('[data-app="1"]');
  await page.click('[data-archive-app]');
  await page.waitForSelector('[data-app-list]:has-text("No apps yet")');
  assert.deepEqual(errors, []);

  // A list that fails to load says so, and loads again on request.
  fake.failApps(2);
  await page.reload();
  await page.waitForSelector('[data-app-list]:has-text("The apps could not be loaded")');
  await page.click('[data-retry-apps]');
  await page.waitForSelector('[data-app-list]:has-text("No apps yet")');

  // Viewers see the apps, but don't make them.
  const viewer = createFakeApi({ roles: { 'demo@example.com': 'viewer' } });
  const viewerUrl = await viewer.listen();
  t.after(() => viewer.close());
  await page.goto(`${httpBase}?api=${encodeURIComponent(viewerUrl)}#/apps`);
  await page.waitForSelector('[data-app-list]:has-text("Engineers make them")');
  assert.equal(await page.locator('[data-new-app]').count(), 0);
});

test('Documents: an engineer uploads an SOP, searches it, and opens the page a match is on', async (t) => {
  const fake = createFakeApi();
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  const { page, errors } = await openPage();
  t.after(() => page.close());
  const home = `${httpBase}?api=${encodeURIComponent(apiUrl)}`;
  await page.goto(`${home}#/documents`);
  await page.waitForSelector('[data-doc-list]:has-text("No documents yet")');
  const sop =
    'SOP 14: die-casting start-up\fCheck the hydraulic pressure: 140 to 160 bar.\fReplace the plunger tip after 20000 shots. Torque: 45 Nm.';
  await page.setInputFiles('#doc-upload [name=file]', {
    name: 'SOP_14 start-up.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from(sop),
  });
  await page.click('#doc-upload button[type=submit]');
  await page.waitForSelector('#toast:has-text("Uploaded SOP 14 start-up: 3 pages")');
  await page.waitForSelector('[data-doc-list]:has-text("SOP 14 start-up")');
  assert.equal(fake.siteDocuments[0].content.toString(), sop); // sent as it is

  // A search: each match with its page, the words marked.
  await page.fill('#doc-search [name=q]', 'plunger tips');
  await page.click('#doc-search button[type=submit]');
  await page.waitForSelector('[data-matches]');
  assert.match(await page.locator('[data-matches]').innerText(), /SOP 14 start-up[\s\S]*Open page 3/);
  assert.deepEqual(await page.locator('[data-matches] mark').allInnerTexts(), ['plunger', 'tip']);
  const popup = page.waitForEvent('popup');
  await page.click('[data-matches] [data-open]');
  await popup;
  assert.equal(await page.locator('[data-by-meaning]').count(), 0);
  // One found by its meaning says so, and marks nothing.
  await page.fill('#doc-search [name=q]', 'tighten');
  await page.click('#doc-search button[type=submit]');
  await page.waitForSelector('[data-matches] [data-by-meaning]:has-text("Similar in meaning")');
  assert.match(await page.locator('[data-matches]').innerText(), /Open page 3[\s\S]*Torque: 45 Nm/);
  assert.equal(await page.locator('[data-matches] mark').count(), 0);
  await page.fill('#doc-search [name=q]', 'spindle');
  await page.click('#doc-search button[type=submit]');
  await page.waitForSelector('[data-no-matches]');
  // A search that fails says so (not "nothing matches"), and runs again on request.
  fake.failDocumentSearch(1);
  await page.fill('#doc-search [name=q]', 'hydraulic');
  await page.click('#doc-search button[type=submit]');
  await page.click('[data-retry-search]');
  await page.waitForSelector('[data-matches]:has-text("Open page 2")');

  // Archived at once, with Undo (U2.03).
  await page.click('[data-archive-doc="1"]');
  await page.waitForSelector('[data-doc-list]:has-text("No documents yet")');
  await undoToast(page, 'Archived');
  await page.waitForSelector('[data-doc-list] [data-archive-doc="1"]');
  await page.click('[data-archive-doc="1"]');
  await page.waitForSelector('[data-doc-list]:has-text("No documents yet")');
  assert.deepEqual(
    errors.filter((e) => !/status of 503/.test(e)),
    [],
  );

  // Viewers search, but don't upload.
  const viewer = createFakeApi({ roles: { 'demo@example.com': 'viewer' } });
  const viewerUrl = await viewer.listen();
  t.after(() => viewer.close());
  await page.goto(`${httpBase}?api=${encodeURIComponent(viewerUrl)}#/documents`);
  await page.waitForSelector('[data-doc-list]:has-text("No documents yet")');
  assert.equal(await page.locator('#doc-upload').count(), 0);
});

test('site admins register edge agents and see them come online', async (t) => {
  const fake = createFakeApi({ roles: { 'demo@example.com': 'admin' } });
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  const { page, errors } = await openPage();
  t.after(() => page.close());
  const home = `${httpBase}?api=${encodeURIComponent(apiUrl)}`;
  await page.goto(`${home}#/settings`);
  await page.waitForSelector('#agents:has-text("No edge agents yet")');
  await page.fill('#agent-form [name=name]', 'press-shop-edge');
  await page.click('#agent-form button[type=submit]');
  // The token is shown once, with a config file to copy.
  const token = (await page.locator('[data-token]').innerText()).trim();
  assert.match(token, /^tla_/);
  assert.match(await page.locator('#agents').innerText(), new RegExp(`url = "${apiUrl}"`));
  assert.match(await page.locator('#agents tbody').innerText(), /press-shop-edge\s+never seen/);
  await page.click('[data-token-done]');
  assert.equal(await page.locator('[data-token]').count(), 0);

  fake.heartbeat(
    token,
    'edge-host-7',
    [{ name: 'press-line', kind: 'opcua', status: 'down', detail: 'the server certificate is not the pinned one' }],
    { queued: 1200, oldest_at: null, sent: 5, dropped: 0, rejected: 0, problem: "can't reach Tiles" },
  );
  await page.reload();
  await page.waitForSelector('#agents tbody:has-text("online")');
  assert.match(await page.locator('#agents tbody').innerText(), /edge-host-7/);
  const connector = page.locator('#agents .badge:has-text("press-line down")');
  assert.equal(await connector.getAttribute('title'), 'opcua: the server certificate is not the pinned one');
  const buffered = page.locator('#agents .badge:has-text("1,200 queued")');
  assert.match(await buffered.getAttribute('title'), /1200 waiting\. 5 sent.*can't reach Tiles$/);
  await page.click('[data-revoke-agent]');
  await confirmIn(page);
  await page.waitForSelector('#agents:has-text("No edge agents yet")');
  assert.deepEqual(errors, []);
});

test('forms show errors on their fields: missing, in the wrong form, and refused by the API (U2.07)', async (t) => {
  const fake = createFakeApi({ roles: { 'demo@example.com': 'admin' } });
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  const { page, errors } = await openPage();
  t.after(() => page.close());
  await page.goto(`${httpBase}?api=${encodeURIComponent(apiUrl)}#/settings`);
  await page.waitForSelector('#agents table, #agents .empty, #agents p');
  const name = page.locator('#agent-form [name=name]');
  const posts = () => fake.requests.filter((r) => /^POST .*\/agents$/.test(r)).length;

  // Sent empty: the error is under the field, and a summary at the top takes the focus. Nothing sent.
  await page.click('#agent-form button[type=submit]');
  await page.waitForSelector('#agent-form .error-summary:has-text("Check this field")');
  assert.equal(await name.getAttribute('aria-invalid'), 'true');
  const errorId = await name.getAttribute('aria-describedby');
  assert.match(await page.locator(`#${errorId}`).innerText(), /^Enter the new agent name$/);
  assert.equal(await page.evaluate(() => document.activeElement?.className), 'error-summary');
  assert.equal(posts(), 0);
  // Its link moves to the field, not to another page.
  await page.click('#agent-form .error-summary a');
  assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('name')), 'name');
  assert.match(page.url(), /#\/settings$/);

  // Checked again as it is left (not while typing): the format, then put right.
  await name.fill('bad name!');
  assert.match(await page.locator('#agent-form .field-error').innerText(), /^Enter the new agent name$/);
  await name.blur();
  await page.waitForSelector('#agent-form .field-error:has-text("Letters, digits, dot, dash or underscore")');
  await name.fill('press-shop-edge');
  await name.blur();
  await page.waitForSelector('#agent-form .field-error', { state: 'detached' });
  assert.equal(await name.getAttribute('aria-invalid'), null);
  assert.equal(await page.locator('#agent-form .error-summary').count(), 0);

  // The API refuses the name: its words, on the field (no toast).
  fake.failNext('POST', /\/agents$/, 422, [{ loc: ['body', 'name'], msg: 'An agent of that name exists' }]);
  await page.click('#agent-form button[type=submit]');
  await page.waitForSelector('#agent-form .field-error:has-text("An agent of that name exists")');
  assert.equal(await page.locator('.toast-item:has-text("accepted")').count(), 0);

  // The signal form: its own checks and the API's, under the field, also once it is drawn again.
  fake.addSignal('press1.temperature', { source: 'edge:press-shop-edge' });
  await page.goto(`${httpBase}?api=${encodeURIComponent(apiUrl)}#/signals`);
  await page.locator('tr', { hasText: 'press1.temperature' }).first().locator('[data-edit]').click();
  await page.fill('#signal-form [name=rate]', '0');
  await page.click('#signal-form button[type=submit]');
  await page.waitForSelector('#signal-form .field-error:has-text("readings per second, above 0")');
  assert.equal(await page.locator('#signal-form [name=rate]').getAttribute('aria-invalid'), 'true');
  // Leaving the field unchanged keeps the page's own error (the browser alone finds nothing wrong).
  await page.focus('#signal-form [name=rate]');
  await page.locator('#signal-form [name=rate]').blur();
  assert.equal(await page.locator('#signal-form [name=rate]').getAttribute('aria-invalid'), 'true');
  await page.fill('#signal-form [name=rate]', '10');
  fake.failNext('PATCH', /\/signals\/[^/]+$/, 422, [{ loc: ['body', 'sample_rate_hz'], msg: 'Must be at most 1000' }]);
  await page.click('#signal-form button[type=submit]');
  await page.waitForSelector('#signal-form .field-error:has-text("Must be at most 1000")');
  assert.equal(await page.locator('#signal-form [name=rate]').getAttribute('aria-invalid'), 'true');
  assert.deepEqual(
    errors.filter((e) => !/422/.test(e)),
    [],
  );
});

// The next `method` `path` is refused about one field, as the API's own checks refuse it (errors.py:
// a code, and the field by the API's name): said under the control named `name`, and in the summary,
// with no toast. The form, filled in already, is sent by its button, and keeps what was typed when the
// page is drawn again.
async function refusedOn(page, fake, form, method, path, field, name, status = 422) {
  const words = `Refused about ${field} (${status})`;
  const typed = () =>
    page.locator(form).evaluate((f) =>
      [...f.elements]
        // A file is kept by the page itself when it names the one chosen.
        .filter((el) => el.name && !(el.type === 'file' && f.querySelector('[data-chosen-file]')))
        .map((el) => [el.name, el.type, el.files?.length ?? (/checkbox|radio/.test(el.type) ? el.checked : el.value)]),
    );
  const before = await typed();
  fake.failNext(method, path, status, { detail: words, code: 'test.refused', params: {}, field });
  await page.locator(`${form} button[type=submit]`).last().click();
  const control = `${form} [name="${name}"][aria-invalid=true]`;
  await page.waitForSelector(control);
  for (const drawnAgain of [false, true]) {
    if (drawnAgain) await refresh(page);
    // Found and read in one go: the page drawn again makes the field and its error's id anew.
    const said = await page.waitForFunction((control) => {
      const el = document.querySelector(control);
      return el && { words: document.getElementById(el.getAttribute('aria-describedby').split(' ')[0])?.innerText };
    }, control);
    assert.equal((await said.jsonValue()).words, words);
    assert.equal(await page.locator(`${form} .error-summary a`).innerText(), words);
    assert.equal(await page.locator(`.toast-item:has-text("${words}")`).count(), 0);
    assert.deepEqual(await typed(), before, `${form} keeps what was typed${drawnAgain ? ', drawn again' : ''}`);
  }
}

// Every field the API's own checks can refuse, on the form that sends it: the list is held to the API's
// code by api/tests/test_errors.py, so a refusal added or renamed there needs its form here. Each form
// is opened and filled in by its entry, as the person who sends it.
const REFUSED_FIELDS = JSON.parse(
  readFileSync(new URL('../test/fixtures/refused-fields.json', import.meta.url), 'utf8'),
);
const cutterTable = async (page) => {
  const file = { name: 'cutter.csv', mimeType: 'text/csv', buffer: Buffer.from(cutterCsv()) };
  await page.setInputFiles('#dataset-form [name=file]', file);
  await page.waitForSelector('[data-chosen-file]:has-text("cutter.csv")');
};
const press = (fake) => fake.addSignal('press1.temperature', { source: 'edge:press-shop-edge' });
const cell = (fake) =>
  fake.commitAs(
    'maria',
    [
      ['line-a', 'Line', 'Line A'],
      ['dc1', 'Machine', 'Die-caster 1', { asset: 'DC-01' }],
      ['plc1', 'PLC', 'PLC DC-01'],
      ['sig1', 'Signal', 'Die temperature'],
    ]
      .map(([id, type, label, props = {}]) => ({ kind: 'addNode', node: { id, type, label, props } }))
      .concat(
        [
          ['e1', 'line-a', 'contains', 'dc1'],
          ['e2', 'dc1', 'controlledBy', 'plc1'],
          ['e3', 'plc1', 'emits', 'sig1'],
        ].map(([id, from, rel, to]) => ({ kind: 'addEdge', edge: { id, from, rel, to } })),
      ),
    'Line A',
  );
const FORMS = {
  '#agent-form': {
    route: 'settings',
    sends: ['POST', /\/agents$/],
    open: (page) => page.fill('#agent-form [name=name]', 'edge-01'),
  },
  '#teams-form': {
    route: 'settings',
    sends: ['PUT', /\/notifications\/teams$/],
    open: (page) => page.fill('#teams-form [name=url]', 'https://example.com/hook'),
  },
  '#org-provider-form': {
    route: 'settings',
    sends: ['PUT', /\/org\/identity-provider$/],
    async open(page) {
      await page.fill('#org-provider-form [name=issuer]', 'https://idp.example.com/v2.0');
      await page.fill('#org-provider-form [name=clientId]', 'spa-client');
      await page.fill('#org-provider-form [name=audience]', 'api-app');
    },
  },
  '#new-agent': {
    route: 'onboarding',
    sends: ['POST', /\/agents$/],
    async open(page) {
      await page.click('[data-step=agent]');
      await page.fill('#new-agent [name=name]', 'edge-01');
    },
  },
  '#new-site': {
    route: 'onboarding',
    sends: ['POST', /\/sites$/],
    async open(page) {
      await page.click('[data-step=site]');
      await page.fill('#new-site [name=name]', 'Plant 2');
    },
  },
  '#app-form': {
    route: 'apps',
    sends: ['POST', /\/apps$/],
    seed: press,
    async open(page) {
      await page.click('[data-new-app]');
      await page.click('[data-template="spc-limits"]');
      await page.fill('#app-form [name=__name]', 'Press 1');
      await page.selectOption('#app-form [name=signal]', { label: 'press1.temperature' });
    },
  },
  '#dataset-form': { route: 'correlate', sends: ['POST', /\/datasets$/], open: cutterTable },
  '#correlate-form': {
    route: 'correlate',
    sends: ['POST', /\/correlat[a-z]*$/],
    async open(page) {
      await cutterTable(page);
      await page.click('#dataset-form button[type=submit]');
      await page.waitForSelector('[data-analysis]:has-text("720 batches")');
      await page.selectOption('#correlate-form [name=split]', 'material');
      await page.uncheck('#correlate-form [name=variable][value=speed]');
    },
  },
  '#insight-review': {
    route: 'insights/1',
    sends: ['POST', /\/insights\/1\/review$/],
    as: 'eng2@example.com',
    async seed(fake, t, apiUrl) {
      const { page } = await openAs(t, apiUrl, null, 'correlate');
      await cutterTable(page);
      await page.click('#dataset-form button[type=submit]');
      await page.waitForSelector('[data-analysis]:has-text("720 batches")');
      await page.selectOption('#correlate-form [name=split]', 'material');
      await page.click('#correlate-form button[type=submit]');
      await page.waitForSelector('[data-explanations]');
      await page.click('[data-save-insight]');
      await page.click('#insight-save button[type=submit]');
      await page.waitForSelector('#toast:has-text("Insight #1 saved")');
    },
    open: (page) => page.fill('#insight-review [name=note]', 'Matches the October trial'),
  },
  '#new-project': {
    route: 'design',
    sends: ['POST', /\/design-projects$/],
    open: (page) => page.fill('#new-project [name=name]', 'Pack B'),
  },
  '#doc-upload': {
    route: 'documents',
    sends: ['POST', /\/documents$/],
    async open(page) {
      const file = { name: 'SOP.txt', mimeType: 'text/plain', buffer: Buffer.from('SOP 14') };
      await page.setInputFiles('#doc-upload [name=file]', file);
    },
  },
  '#planned-form': {
    route: 'performance',
    sends: ['POST', /\/planned-stops$/],
    seed: (fake) => fake.setPerformance(performanceReport()),
    async open(page) {
      await page.fill('#planned-form [name=from]', '2026-06-02T08:00');
      await page.fill('#planned-form [name=to]', '2026-06-02T10:00');
    },
  },
  '#roi-form': {
    route: 'performance',
    sends: ['POST', /\/roi$/],
    seed: (fake) => fake.setPerformance(performanceReport()),
    open: (page) => page.fill('#roi-form [name=hoursPerStop]', '3'),
  },
  '#signal-form': {
    route: 'signals',
    sends: ['PATCH', /\/signals\/[^/]+$/],
    seed: press,
    async open(page) {
      await page.locator('tr', { hasText: 'press1.temperature' }).first().locator('[data-edit]').click();
      await page.fill('#signal-form [name=unit]', '°C');
    },
  },
  '#rec-form': {
    route: 'plant/dc1',
    sends: ['POST', /\/recommendations$/],
    seed(fake) {
      cell(fake);
      fake.addSignal('dc01.die_temp', { node_id: 'sig1' });
    },
    async open(page) {
      await page.fill('#rec-limits [name="min:die_temp_set"]', '222');
      await page.fill('#rec-limits [name="max:die_temp_set"]', '242');
      await page.click('[data-limit-save="die_temp_set"]');
      await page.click('[data-rec-new] summary');
      await page.selectOption('#rec-form [name="signal:die_temp"]', { label: 'dc01.die_temp' });
      await page.selectOption('#rec-form [name=outcome_signal]', { label: 'dc01.die_temp' });
    },
  },
  '#template-form': {
    route: 'plant/line-a',
    sends: ['POST', /\/detector-templates$/],
    seed: cell,
    async open(page) {
      await page.click('[data-template-new] summary');
      await page.fill('#template-form [name=name]', 'dc-friction');
      await page.fill('#template-form [name=kind]', 'die-caster');
      await page.fill('#template-form [name=measure]', 'friction');
    },
  },
  '#commit-form': {
    route: 'ontology',
    sends: ['POST', /\/ontology\/reviews$/],
    async seed(fake, t, apiUrl) {
      cell(fake);
      const member = await openAs(t, apiUrl, 'eng2@example.com', 'reviews'); // so they can be asked
      await member.page.waitForSelector('[data-review-list]:has-text("Nothing waits for a review")');
      fake.requireReview();
    },
    async open(page) {
      await page.waitForSelector('.source-bar:has-text("Every change needs a review")');
      await page.fill('#node-form [name=label]', 'Die-caster 2');
      await page.selectOption('#node-form [name=type]', 'Machine');
      await page.focus('#node-form [name=from]');
      await page.selectOption('#node-form [name=from]', 'line-a');
      await page.click('#node-form button');
      await page.fill('#commit-form [name=message]', 'add die-caster 2');
      await page.selectOption('#commit-form [name=reviewer]', 'eng2@example.com');
    },
  },
  '[data-save-view]': {
    route: 'warnings',
    sends: ['POST', /\/views$/],
    async open(page) {
      await page.click('[data-views-menu] summary');
      await page.click('[data-view-save]');
      await page.fill('[data-save-view] [name=name]', 'Night shift');
      await page.check('[data-save-view] [name=shared]');
    },
  },
};
const refusals = Object.entries(REFUSED_FIELDS).flatMap(([code, fields]) => fields.map((f) => ({ code, ...f })));

test('every field the API can refuse has its form here, or says why not (U2.07)', () => {
  const listed = refusals.filter((r) => !r.why);
  assert.deepEqual([...new Set(listed.map((r) => r.form))].sort(), Object.keys(FORMS).sort());
  assert.deepEqual(
    listed.filter((r) => !r.control),
    [],
  );
});

for (const [form, { route, sends, as = null, seed, open }] of Object.entries(FORMS)) {
  test(`what the API refuses is said on its field: ${form} (U2.07)`, async (t) => {
    const fake = createFakeApi({ roles: { 'demo@example.com': 'admin' } });
    const apiUrl = await fake.listen();
    t.after(() => fake.close());
    await seed?.(fake, t, apiUrl);
    const { page, errors } = await openAs(t, apiUrl, as, route);
    await open(page);
    const fields = new Map(
      refusals.filter((r) => r.form === form).map((r) => [r.example ?? r.field, r.control]), // each once
    );
    for (const [field, control] of fields) await refusedOn(page, fake, form, ...sends, field, control);
    assert.deepEqual(
      errors.filter((e) => !/422/.test(e)),
      [],
    );
  });
}

test("the API's own refusals land on the field they name, on every page's form (U2.07)", async (t) => {
  const fake = createFakeApi({ roles: { 'demo@example.com': 'admin' } });
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  fake.addSignal('press1.temperature', { source: 'edge:press-shop-edge' });
  const { page, errors } = await openAs(t, apiUrl, null, 'settings');
  const go = (route) => page.evaluate((r) => (location.hash = `#/${r}`), route);

  // Settings: a name taken (409), the organisation's sign-in, a SCIM token.
  await page.fill('#agent-form [name=name]', 'edge-01');
  await refusedOn(page, fake, '#agent-form', 'POST', /\/agents$/, 'name', 'name', 409);
  await page.waitForSelector('#org-provider-form');
  await page.fill('#org-provider-form [name=issuer]', 'https://idp.example.com/v2.0');
  await page.fill('#org-provider-form [name=clientId]', 'spa-client');
  await page.fill('#org-provider-form [name=audience]', 'api-app');
  await page.fill('#org-provider-form [name=groupRoles]', 'g1 = engineer');
  for (const [field, name] of [
    ['issuer', 'issuer'],
    ['client_id', 'clientId'],
    ['jwks_url', 'jwksUrl'],
    ['group_roles.g1', 'groupRoles'],
    ['enforced', 'enforced'],
  ])
    await refusedOn(page, fake, '#org-provider-form', 'PUT', /\/org\/identity-provider$/, field, name);
  await page.fill('#scim-token-form [name=name]', 'Entra ID');
  await refusedOn(page, fake, '#scim-token-form', 'POST', /\/org\/scim-tokens$/, 'name', 'name');

  await page.fill('#teams-form [name=url]', 'https://example.com/hook');
  await refusedOn(page, fake, '#teams-form', 'PUT', /\/notifications\/teams$/, 'webhook_url', 'url');

  // The signal form, drawn again while it saves: by the API's names for its fields.
  await go('signals');
  await page.locator('tr', { hasText: 'press1.temperature' }).first().locator('[data-edit]').click();
  await page.fill('#signal-form [name=unit]', '°C');
  for (const [field, name] of [
    ['node_id', 'node'],
    ['range_max', 'max'],
    ['wear_limit', 'wearLimit'],
    ['wear_direction', 'wearDirection'],
  ])
    await refusedOn(page, fake, '#signal-form', 'PATCH', /\/signals\/[^/]+$/, field, name);

  // A work order, and how early Tiles drafts them.
  await go('work-orders');
  await page.waitForSelector('#auto-drafts');
  await page.fill('#auto-drafts [name=leadDays]', '7');
  await refusedOn(page, fake, '#auto-drafts', 'PUT', /\/work-orders\/policy$/, 'lead_days', 'leadDays');
  await page.click('[data-draft-manual]');
  await page.fill('#work-order-form [name=title]', 'Check the tip');
  await refusedOn(page, fake, '#work-order-form', 'POST', /\/work-orders$/, 'due_at', 'due');

  // A document's file and language.
  await go('documents');
  await page.setInputFiles('#doc-upload [name=file]', {
    name: 'SOP.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from('SOP 14'),
  });
  await refusedOn(page, fake, '#doc-upload', 'POST', /\/documents$/, 'file', 'file');
  await refusedOn(page, fake, '#doc-upload', 'POST', /\/documents$/, 'language', 'language');

  // Warning performance: planned stops and their codes, a detector's asset, the ROI report.
  fake.setPerformance(performanceReport());
  await go('performance');
  await page.waitForSelector('#planned-form');
  await page.fill('#planned-codes [name=codes]', 'PM');
  await refusedOn(page, fake, '#planned-codes', 'PUT', /\/planned-codes$/, 'codes.0', 'codes');
  await page.fill('#planned-form [name=from]', '2026-06-02T08:00');
  await page.fill('#planned-form [name=to]', '2026-06-02T10:00');
  await refusedOn(page, fake, '#planned-form', 'POST', /\/planned-stops$/, 'starts_at', 'from');
  await refusedOn(page, fake, '#planned-form', 'POST', /\/planned-stops$/, 'ends_at', 'to');
  await page.fill('[data-asset-form="d2"] [name=asset]', 'DC-02');
  await refusedOn(page, fake, '[data-asset-form="d2"]', 'PATCH', /\/detectors\/d2$/, 'asset', 'asset');
  for (const [field, name] of [
    ['baseline_start', 'baselineFrom'],
    ['baseline_end', 'baselineTo'],
    ['pilot_start', 'pilotFrom'],
    ['pilot_end', 'pilotTo'],
    ['hours_per_stop', 'hoursPerStop'],
    ['cost_per_scrap', 'costPerScrap'],
  ])
    await refusedOn(page, fake, '#roi-form', 'POST', /\/roi$/, field, name);

  // Feedback, sent from a dialog after another form: on its own field, not on that form's.
  await page.click('#help-open');
  await page.locator('dialog.sheet[open] [data-feedback-open]').click();
  await page.locator('dialog[open] label.mood').first().click();
  await page.fill('dialog[open] [data-feedback-form] textarea[name=text]', 'Hard to read.');
  await refusedOn(page, fake, '[data-feedback-form]', 'POST', /\/feedback$/, 'text', 'text');

  assert.deepEqual(
    errors.filter((e) => !/4(09|22)/.test(e)),
    [],
  );
});

test('a revealed agent token never follows you to another API', async (t) => {
  const first = createFakeApi({ roles: { 'demo@example.com': 'admin' } });
  const second = createFakeApi({ roles: { 'demo@example.com': 'admin' } });
  const [a, b] = [await first.listen(), await second.listen()];
  t.after(() => Promise.all([first.close(), second.close()]));
  const { page, errors } = await openPage();
  t.after(() => page.close());
  await page.goto(`${httpBase}?api=${encodeURIComponent(a)}#/settings`);
  await page.waitForSelector('#agents:has-text("No edge agents yet")');
  await page.fill('#agent-form [name=name]', 'edge-01');
  await page.click('#agent-form button[type=submit]');
  await page.waitForSelector('[data-token]');
  // Switch to another API in Settings, in the same page (no reload): the token stays behind.
  await page.fill('#datasource [name=apiUrl]', b);
  await page.click('#datasource button[type=submit]');
  await page.waitForSelector('#toast:has-text("Using the Tiles API")');
  await page.waitForSelector('#agents:has-text("No edge agents yet")');
  assert.equal(await page.locator('[data-token]').count(), 0);
  assert.deepEqual(errors, []);
});

test('non-admins see the edge agents but cannot register them', async (t) => {
  const fake = createFakeApi();
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  const { page, errors } = await openPage();
  t.after(() => page.close());
  await page.goto(`${httpBase}?api=${encodeURIComponent(apiUrl)}#/settings`);
  await page.waitForSelector('#agents:has-text("No edge agents yet")');
  assert.equal(await page.locator('#agent-form').count(), 0);
  assert.deepEqual(errors, []);
});

test('an engineer imports a CSV file, mapped to signals, and importing it again adds nothing', async (t) => {
  const fake = createFakeApi();
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  const { page, errors } = await openPage();
  t.after(() => page.close());
  await page.goto(`${httpBase}?api=${encodeURIComponent(apiUrl)}#/import`);
  await page.waitForSelector('[data-import-history]:has-text("No imports yet")');
  const csv =
    'Zeitstempel;Presse 1 Temperatur;Presse 1 Druck;Bemerkung\n01.10.2026 08:00;21,5;3,5;ok\n01.10.2026 08:01;22,0;;Bad\n';
  const file = { name: 'presse-1.csv', mimeType: 'text/csv', buffer: Buffer.from(csv) };
  await page.setInputFiles('[data-import-file]', file);
  await page.waitForSelector('#import-mapping');
  // Suggested: day-first times, decimal comma, the two numeric columns; the comment column left out.
  assert.equal(await page.inputValue('[name=timeFormat]'), 'dmy');
  assert.equal(await page.isChecked('[name=decimalComma]'), true);
  assert.equal(await page.inputValue('[name=tag-1]'), 'presse-1-temperatur');
  assert.equal(await page.isChecked('[name=use-3]'), false);
  // A time zone that isn't one is marked on its field (U2.07), and goes once put right.
  await page.fill('[name=timeZone]', 'Mars/Base');
  await page.locator('[name=timeZone]').dispatchEvent('change');
  await page.waitForSelector('#import-mapping .field-error:has-text("isn\'t a time zone")');
  assert.equal(await page.getAttribute('[name=timeZone]', 'aria-invalid'), 'true');
  await page.fill('[name=timeZone]', 'Europe/Berlin');
  await page.locator('[name=timeZone]').dispatchEvent('change');
  assert.equal(await page.locator('#import-mapping .field-error').count(), 0);
  await page.fill('[name=tag-2]', 'press1.pressure');
  await page.locator('[name=tag-2]').dispatchEvent('change');
  assert.match(
    await page.locator('[data-import-summary]').innerText(),
    /^3 readings for 2 signals in 2 rows from 2026-10-01 06:00:00 to 2026-10-01 06:01:00 UTC\.$/,
  );
  await page.click('[data-import-run]');
  await page.waitForSelector('[data-import-progress]:has-text("Done. 3 new readings stored")');
  assert.equal(await page.locator('[data-import-progress] a').count(), 0);
  assert.deepEqual([...fake.samples.entries()].sort(), [
    ['press1.pressure|2026-10-01T06:00:00.000000Z', 3.5],
    ['presse-1-temperatur|2026-10-01T06:00:00.000000Z', 21.5],
    ['presse-1-temperatur|2026-10-01T06:01:00.000000Z', 22],
  ]);
  await page.waitForSelector('[data-import-history] td:has-text("presse-1.csv")');
  assert.match(await page.locator('[data-import-history] tbody tr').first().innerText(), /finished/);

  await page.click('[data-import-run]'); // the same file again
  await page.waitForSelector('[data-import-progress]:has-text("Done. 0 new readings stored (3 sent")');
  assert.equal(fake.samples.size, 3);
  assert.deepEqual(errors, []);
});

test("an engineer imports a maintenance system's export, and a newer one changes what it says", async (t) => {
  const fake = createFakeApi();
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  const { page, errors } = await openPage();
  t.after(() => page.close());
  await page.goto(`${httpBase}?api=${encodeURIComponent(apiUrl)}#/import`);
  await page.waitForSelector('[data-import-file]:not([disabled])');
  const header = 'work_order,type,asset,component,code,reported,technician,labour_hours,parts_cost,episode\n';
  const one = 'WO-1,Corrective,DC-01,,DT-ELE,2026-03-01T08:00:00+01:00,A. Person,1.5,12,E-1\n';
  const two = 'WO-2,Preventive,OLD-9,Pump,PL-PM,2026-03-02T08:00:00+01:00,B. Person,2,0,\n';
  const file = (text) => ({ name: 'cmms.csv', mimeType: 'text/csv', buffer: Buffer.from(header + text) });
  await page.setInputFiles('[data-import-file]', file(one + two));
  await page.waitForSelector('#import-mapping');
  assert.equal(await page.isChecked('[name=kind][value=maintenance]'), true);
  // Neither the names nor the columns with them are on the page to choose or read.
  const card = await page.locator('#import-card').innerHTML();
  assert.doesNotMatch(card, /A\. Person|B\. Person|E-1/);
  assert.equal(await page.locator('#import-mapping option:text-matches("technician|episode")').count(), 0);
  // The file doesn't say which currency its costs are in: nothing goes until someone does.
  assert.equal(await page.isDisabled('[data-import-run]'), true);
  await page.waitForSelector('#import-mapping .field-error:has-text("three letters")');
  await page.fill('[name=currency]', 'sek');
  await page.locator('[name=currency]').dispatchEvent('change');
  assert.equal(await page.locator('#import-mapping .field-error').count(), 0);
  assert.match(await page.locator('[data-import-check]').innerText(), /2 jobs in 2 rows.*values replace it/s);
  await page.click('[data-import-run]');
  await page.waitForSelector('[data-import-progress]:has-text("Done. 2 new jobs, 0 changed, 0 unchanged.")');
  assert.equal(await page.locator('[data-import-progress] a[href="#/maintenance"]').count(), 1);
  assert.deepEqual(Object.fromEntries(fake.maintenance), {
    'WO-1': {
      work_order: 'WO-1',
      type: 'Corrective',
      asset: 'DC-01',
      reported_at: '2026-03-01T07:00:00.000000Z',
      component: null,
      code: 'DT-ELE',
      labour_hours: 1.5,
      parts_cost: 12,
      currency: 'SEK',
    },
    'WO-2': {
      work_order: 'WO-2',
      type: 'Preventive',
      asset: 'OLD-9',
      reported_at: '2026-03-02T07:00:00.000000Z',
      component: 'Pump',
      code: 'PL-PM',
      labour_hours: 2,
      parts_cost: 0,
      currency: 'SEK',
    },
  });
  await page.waitForSelector('[data-import-history] td:has-text("2 jobs")');
  // A newer export without the cost column: one changed, one the same, one new.
  const cut = (text) => text.replace(/,\d+,(E-1)?\n/, ',$1\n');
  const newer = {
    name: 'cmms-2.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from(
      header.replace(',parts_cost', '') + cut(one.replace('1.5', '3')) + cut(two) + cut(two.replace('WO-2', 'WO-3')),
    ),
  };
  await page.setInputFiles('[data-import-file]', newer);
  await page.waitForSelector('#import-card:has-text("cmms-2.csv")');
  assert.equal(await page.inputValue('[name=parts_cost]'), '');
  await page.click('[data-import-run]');
  await page.waitForSelector('[data-import-progress]:has-text("Done. 1 new job, 1 changed, 1 unchanged.")');
  assert.deepEqual(
    [...fake.maintenance.values()].map((j) => [j.work_order, j.labour_hours, j.parts_cost]),
    [
      ['WO-1', 3, 12],
      ['WO-2', 2, 0],
      ['WO-3', 2, undefined],
    ],
  );
  await page.waitForSelector('[data-import-history] td:has-text("1, 1 changed")');
  // The person can say it is readings after all, and back.
  await page.check('[name=kind][value=readings]');
  await page.waitForSelector('[name=shape]');
  await page.check('[name=kind][value=maintenance]');
  await page.waitForSelector('[name=work_order]');
  assert.deepEqual(errors, []);
});

test('a file in Windows-1252 keeps its letters and units, and the page says how it was read', async (t) => {
  const fake = createFakeApi();
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  const { page, errors } = await openPage();
  t.after(() => page.close());
  await page.goto(`${httpBase}?api=${encodeURIComponent(apiUrl)}#/import`);
  await page.waitForSelector('[data-import-file]:not([disabled])');
  const pick = (name, text, encoding) =>
    page.setInputFiles('[data-import-file]', { name, mimeType: 'text/csv', buffer: Buffer.from(text, encoding) });
  const said = page.locator('#import-card :text("read as Windows-1252")');
  const jobs = 'work_order;type;asset;reported;description\nWO-1;Störung;DC-01;2026-03-01 08:00;Düse geprüft\n';
  await pick('jobs.csv', jobs, 'latin1');
  await page.waitForSelector('#import-card:has-text("Störung")');
  assert.equal(await said.count(), 1);
  await page.click('[data-import-run]');
  await page.waitForSelector('[data-import-progress]:has-text("Done. 1 new job")');
  const job = fake.maintenance.get('WO-1');
  assert.deepEqual([job.type, job.description], ['Störung', 'Düse geprüft']);
  // Readings too; and a UTF-8 file is read as before, with nothing to say.
  for (const [encoding, times] of [
    ['latin1', 1],
    ['utf8', 0],
  ]) {
    await pick(`${encoding}.csv`, 'time,Temp [°C]\n2026-03-01T08:00:00Z,21\n', encoding);
    await page.waitForSelector(`#import-card:has-text("${encoding}.csv"):has-text("Temp [°C]")`);
    assert.equal(await said.count(), times, encoding);
  }
  assert.deepEqual(errors, []);
});

test('past jobs on their way say so, over the ones still shown', async (t) => {
  const fake = createFakeApi();
  seedJobs(fake);
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  const { page, errors } = await openPage();
  t.after(() => page.close());
  await page.goto(`${httpBase}?api=${encodeURIComponent(apiUrl)}#/maintenance`);
  const busy = page.locator('#view [aria-busy=true]:has([data-table=maintenance])');
  const paging = page.locator('#view .table-paging');
  const rows = page.locator('[data-table=maintenance] tbody tr');
  await page.waitForSelector('.table-paging:has-text("1–50 of")');
  assert.equal(await busy.count(), 0);
  const first = await rows.first().getAttribute('data-key');
  // Where the table and what is under it stand from its heading, which a new page scrolls to.
  const place = () =>
    page.evaluate(() => {
      const top = (sel) => document.querySelector(`#view ${sel}`).getBoundingClientRect().top;
      const from = top('[data-maintenance-list]');
      return ['.table-frame', '.table-paging'].map((sel) => Math.round(top(sel) - from));
    });
  const before = await place();
  const next = await holdAnswer(t, page, '/maintenance-jobs');
  await page.click('#view button:text-is("Next")');
  await next.taken();
  await page.waitForSelector('#view [role=status]:has-text("Loading")');
  assert.equal(await busy.count(), 1);
  assert.equal(await rows.first().getAttribute('data-key'), first);
  assert.match(await paging.innerText(), /1–50 of/); // the rows it is under
  assert.deepEqual(await place(), before);
  next.deliver();
  await page.waitForSelector('.table-paging:has-text("51–100 of")');
  assert.equal(await busy.count(), 0);
  assert.notEqual(await rows.first().getAttribute('data-key'), first);
  // Back before the next page is here: its rows don't take the place of the ones the address names.
  await page.goBack();
  await page.waitForSelector('.table-paging:has-text("1–50 of")');
  const late = await holdAnswer(t, page, '/maintenance-jobs');
  await page.click('#view button:text-is("Next")');
  await late.taken();
  await page.goBack();
  await page.waitForSelector('#view [role=status]:has-text("jobs"):not(:has-text("Loading"))');
  let asked = 0; // page 2's rows would be seen, then page 1 read again
  page.on('request', (r) => new URL(r.url()).pathname.endsWith('/maintenance-jobs') && asked++);
  late.deliver();
  await settled(page);
  assert.equal(asked, 0);
  assert.match(await paging.innerText(), /1–50 of/);
  assert.equal(await rows.first().getAttribute('data-key'), first);
  await page.click('#view button:text-is("Next")'); // and it can be asked for again
  await page.waitForSelector('.table-paging:has-text("51–100 of")');
  // "None" was the answer to other filters.
  await page.fill('[name=q]', 'nothing like this');
  await page.press('[name=q]', 'Enter');
  await page.waitForSelector('#view:has-text("No past jobs match")');
  const all = await holdAnswer(t, page, '/maintenance-jobs');
  await page.click('[data-maintenance-clear]');
  await all.taken();
  assert.equal(await page.locator('#view .empty').count(), 0);
  assert.equal(await busy.count(), 1);
  all.deliver();
  await page.waitForSelector('.table-paging:has-text("1–50 of")');
  assert.deepEqual(errors, []);
});

test('everyone reads the past jobs: found, narrowed, paged, by address and from a machine', async (t) => {
  const fake = createFakeApi({ roles: { 'demo@example.com': 'viewer' } });
  const machine = (id, asset) => ({
    kind: 'addNode',
    node: { id, type: 'Machine', label: `Die caster ${id}`, props: { asset } },
  });
  fake.commitAs('maria', [machine('m1', 'DC-01'), machine('m2', 'DC-02')], 'add the machines');
  seedJobs(fake);
  const all = [...fake.maintenance.values()];
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  const { page, errors } = await openPage();
  t.after(() => page.close());
  await page.goto(`${httpBase}?api=${encodeURIComponent(apiUrl)}#/plant/m1`);
  await page.click('.page-head a:text-is("Past jobs")');
  const count = (n) => page.waitForSelector(`#view [role=status]:text-is("${n.toLocaleString('en-GB')} jobs")`);
  const ofOne = all.filter((j) => j.asset === 'DC-01');
  await count(ofOne.length);
  assert.equal(await page.inputValue('[name=asset]'), 'DC-01');
  const rows = page.locator('[data-table=maintenance] tbody tr');
  assert.equal(await rows.count(), 50);
  // The latest reported first, with every field the file has.
  const latest = ofOne.sort((a, b) => (a.reported_at < b.reported_at ? 1 : -1))[0];
  const first = await rows.first().innerText();
  for (const has of [latest.work_order, latest.type, 'Die caster m1', 'DC-01', latest.code, latest.description])
    assert.ok(first.includes(has), `${has} in ${first}`);
  assert.match(first, /Started .*Finished .*EUR/s);
  assert.equal(await rows.first().locator('a').getAttribute('href'), '#/plant/m1');
  // The next page, and Back to the first.
  await page.click('#view button:text-is("Next")');
  await page.waitForSelector(`.table-paging:has-text("51–100 of ${ofOne.length.toLocaleString('en-GB')}")`);
  await page.waitForSelector(`[data-table=maintenance] tr[data-key="row-${ofOne[50].work_order}"]`);
  assert.equal(await page.evaluate(() => document.activeElement?.tagName), 'H2');
  assert.match(page.url(), /asset=DC-01&page=2$/);
  await page.goBack();
  await page.waitForSelector(`[data-table=maintenance] tr[data-key="row-${latest.work_order}"]`);
  // Another machine, one the plant model doesn't have, and a type.
  const press = all.find((j) => !['DC-01', 'DC-02'].includes(j.asset)).asset;
  await page.selectOption('[name=asset]', press);
  await count(all.filter((j) => j.asset === press).length);
  assert.match(await rows.first().innerText(), /Not in the plant model/);
  await page.selectOption('[name=type]', 'Preventive');
  await count(all.filter((j) => j.asset === press && j.type === 'Preventive').length);
  // The days count whole, on the site's clock (here UTC, the fake site's).
  await page.click('[data-maintenance-clear]');
  await count(all.length);
  await page.fill('[name=from]', '2026-03-02');
  await page.fill('[name=to]', '2026-03-03');
  await page.fill('[name=q]', 'reset');
  await page.click('#maintenance-filters button[type=submit]');
  const zone = await page.evaluate(() => Intl.DateTimeFormat().resolvedOptions().timeZone);
  assert.equal(zone, 'UTC');
  const text = (j) => `${j.work_order} ${j.description} ${j.parts}`.toLowerCase();
  const days = all.filter((j) => /^2026-03-0[23]/.test(j.reported_at) && text(j).includes('reset'));
  assert.ok(days.length > 1);
  await count(days.length);
  // The address is the list: a reload, and someone else's tab, show the same.
  await page.reload();
  await count(days.length);
  assert.equal(await page.inputValue('[name=q]'), 'reset');
  await page.fill('[name=q]', 'nothing like this');
  await page.press('[name=q]', 'Enter');
  await page.waitForSelector('#view:has-text("No past jobs match")');
  // A link past the end opens the last page.
  await page.goto(`${httpBase}?api=${encodeURIComponent(apiUrl)}#/maintenance?page=999`);
  await page.waitForSelector(`.table-paging:has-text("of ${all.length.toLocaleString('en-GB')}")`);
  await page.waitForFunction((n) => location.hash.endsWith(`page=${n}`), Math.ceil(all.length / 50));
  assert.equal(await rows.count(), all.length % 50 || 50);
  assert.deepEqual(errors, []);
});

test('past jobs none yet, or not loaded, say so, and Try again loads them', async (t) => {
  const fake = createFakeApi();
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  const { page } = await openPage();
  t.after(() => page.close());
  let down = true;
  await page.route('**/maintenance-jobs?**', (r) => (down ? r.fulfill({ status: 500, json: {} }) : r.continue()));
  await page.goto(`${httpBase}?api=${encodeURIComponent(apiUrl)}#/maintenance`);
  await page.waitForSelector('#view [role=alert]');
  assert.equal(await page.locator('#view:has-text("No past jobs yet")').count(), 0);
  down = false;
  await page.click('#view [role=alert] button:has-text("Try again")');
  await page.waitForSelector('#view:has-text("No past jobs yet")');
  assert.equal(await page.locator('#view a.btn[href="#/import"]').count(), 1);
});

// Import data as an engineer sees it, on a site in Berlin and a browser in Los Angeles.
async function jobsImport(t) {
  const fake = createFakeApi({ timezone: 'Europe/Berlin' });
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  const { page, errors } = await openPage({ timezoneId: 'America/Los_Angeles' });
  t.after(() => page.close());
  await page.goto(`${httpBase}?api=${encodeURIComponent(apiUrl)}#/import`);
  await page.waitForSelector('[data-import-file]:not([disabled])');
  const pick = (name, text) =>
    page.setInputFiles('[data-import-file]', { name, mimeType: 'text/csv', buffer: Buffer.from(text) });
  // Holds the form for past jobs back, once, until it is let go.
  const holdForm = async () => {
    let release;
    const held = new Promise((r) => (release = r));
    let asked;
    const wanted = new Promise((r) => (asked = r));
    await page.route('**/page-jobs.js*', async (r) => {
      asked();
      await held;
      await r.continue();
    });
    return { wanted, release };
  };
  return { fake, page, errors, pick, holdForm };
}
const JOBS = 'work_order,type,asset,reported,parts_cost\n';
const READINGS = 'time,oven.temp\n2026-03-01 08:00,21.5\n';

test("past jobs' times are on the site's clock, readings' on the browser's, and a cost is never guessed", async (t) => {
  const { fake, page, errors, pick } = await jobsImport(t);
  await pick(
    'cmms.csv',
    `${JOBS}WO-1,Corrective,DC-01,2026-03-01 08:00,"1,250"\nWO-2,Corrective,DC-01,2026-03-01 09:00,350\n`,
  );
  await page.waitForSelector('[name=work_order]');
  assert.equal(await page.inputValue('[name=timeZone]'), 'Europe/Berlin');
  await page.fill('[name=currency]', 'EUR');
  await page.locator('[name=currency]').dispatchEvent('change');
  // 1,250 is 1250 or 1.25, and 350 doesn't say: someone must.
  assert.equal(await page.isDisabled('[data-import-run]'), true);
  await page.waitForSelector('#import-mapping .field-error:has-text("could be 1250 or 1.25")');
  await page.selectOption('[name=decimal_parts_cost]', ',');
  await page.waitForSelector('#import-card td:text-is("1.25")');
  await page.selectOption('[name=decimal_parts_cost]', '.');
  await page.waitForSelector('#import-card td:text-is("1,250")');
  assert.equal(await page.inputValue('[name=currency]'), 'EUR'); // what was typed stays
  // Another column for the costs is read afresh; so is this one again.
  await page.selectOption('[name=parts_cost]', '');
  await page.waitForSelector('#import-mapping:not(:has(.field-error))');
  await page.selectOption('[name=parts_cost]', '0');
  await page.waitForFunction(() => document.querySelector('[name=decimal_parts_cost]')?.value === '.'); // no such number in it
  await page.selectOption('[name=parts_cost]', '4');
  await page.waitForSelector('#import-mapping .field-error:has-text("could be 1250 or 1.25")');
  assert.equal(await page.inputValue('[name=currency]'), '');
  await page.selectOption('[name=decimal_parts_cost]', '.');
  await page.fill('[name=currency]', 'EUR');
  await page.locator('[name=currency]').dispatchEvent('change');
  await page.click('[data-import-run]');
  await page.waitForSelector('[data-import-progress]:has-text("Done. 2 new jobs")');
  assert.deepEqual(
    [...fake.maintenance.values()].map((j) => [j.reported_at, j.parts_cost]),
    [
      ['2026-03-01T07:00:00.000000Z', 1250],
      ['2026-03-01T08:00:00.000000Z', 350],
    ],
  );
  await pick('oven.csv', READINGS);
  await page.waitForSelector('[name=shape]');
  assert.equal(await page.inputValue('[name=timeZone]'), 'America/Los_Angeles');
  assert.deepEqual(errors, []);
});

test('a file picked while an earlier one waits for its form is the one that stays', async (t) => {
  const { page, errors, pick, holdForm } = await jobsImport(t);
  const form = await holdForm();
  await pick('cmms.csv', `${JOBS}WO-1,Corrective,DC-01,2026-03-01 08:00,\n`);
  await form.wanted;
  await pick('oven.csv', READINGS);
  await page.waitForSelector('#import-card:has-text("oven.csv")');
  form.release();
  await page.waitForTimeout(400); // for the first to be read, and dropped
  assert.equal(await page.locator('#import-card:has-text("oven.csv")').count(), 1);
  assert.equal(await page.locator('#import-card:has-text("cmms.csv")').count(), 0);
  assert.equal(await page.locator('[name=shape]').count(), 2);
  assert.deepEqual(errors, []);
});

test('the kind chosen last is what the file is read as, whatever arrives after it', async (t) => {
  const { fake, page, errors, pick, holdForm } = await jobsImport(t);
  await pick('oven.csv', READINGS);
  await page.waitForSelector('[name=shape]');
  const form = await holdForm();
  await page.check('[name=kind][value=maintenance]');
  await form.wanted;
  // Not to be imported as readings meanwhile, whatever else is changed.
  assert.equal(await page.isDisabled('[data-import-run]'), true);
  await page.check('[name=keepText]');
  assert.equal(await page.isDisabled('[data-import-run]'), true);
  await page.locator('[name=timeColumn]').dispatchEvent('change'); // which draws the page again
  assert.equal(await page.isDisabled('[data-import-run]'), true);
  await page.evaluate(() => {
    const run = document.querySelector('[data-import-run]');
    run.disabled = false;
    run.click();
  });
  await page.waitForTimeout(100);
  assert.equal(fake.requests.filter((r) => r.startsWith('POST ') && r.includes('/imports')).length, 0);
  await page.check('[name=kind][value=readings]');
  assert.equal(await page.isDisabled('[data-import-run]'), false);
  form.release();
  await page.waitForTimeout(400);
  assert.equal(await page.isChecked('[name=kind][value=readings]'), true);
  assert.equal(await page.locator('[name=shape]').count(), 2);
  // And away and back again while nothing has to load.
  await page.check('[name=kind][value=maintenance]');
  await page.waitForSelector('[name=work_order]');
  await page.check('[name=kind][value=readings]');
  await page.waitForSelector('[name=shape]');
  assert.deepEqual(errors, []);
});

test('an import whose form for past jobs cannot be loaded says so, and can be tried again', async (t) => {
  const fake = createFakeApi();
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  const { page } = await openPage();
  t.after(() => page.close());
  let down = true;
  await page.route('**/page-jobs.js*', (r) => (down ? r.abort() : r.continue()));
  await page.goto(`${httpBase}?api=${encodeURIComponent(apiUrl)}#/import`);
  await page.waitForSelector('[data-import-file]:not([disabled])');
  const text = 'work_order,type,asset,reported\nWO-1,Corrective,DC-01,2026-03-01T08:00:00Z\n';
  await page.setInputFiles('[data-import-file]', {
    name: 'cmms.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from(text),
  });
  await page.waitForSelector('#toast :text("Past maintenance jobs couldn’t be read")');
  await page.waitForSelector('[name=kind][value=readings]:checked');
  await page.check('[name=kind][value=maintenance]').catch(() => undefined); // it goes back
  await page.waitForSelector('[name=kind][value=readings]:checked');
  assert.equal(await page.locator('[name=shape]').count(), 2);
  // Put back without being chosen: what was read as readings is as it was, and one try says it once.
  await page.waitForSelector('#toast :text("Past maintenance jobs couldn’t be read")', { state: 'detached' });
  await page.evaluate(() => {
    window.kinds = 0;
    document.addEventListener('change', (e) => e.target.name === 'kind' && window.kinds++, true);
  });
  await page.check('[name=kind][value=maintenance]').catch(() => undefined);
  await page.waitForSelector('#toast :text("Past maintenance jobs couldn’t be read")');
  await page.waitForSelector('[name=kind][value=readings]:checked');
  assert.equal(await page.evaluate(() => window.kinds), 1);
  down = false;
  await page.check('[name=kind][value=maintenance]');
  await page.waitForSelector('[name=work_order]');
  assert.equal(await page.isDisabled('[data-import-run]'), false);
});

test('a historian export with one row per reading maps each row by its tag', async (t) => {
  const fake = createFakeApi();
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  const { page, errors } = await openPage();
  t.after(() => page.close());
  await page.goto(`${httpBase}?api=${encodeURIComponent(apiUrl)}#/import`);
  const csv = 'TagName,TimeStamp,Value\nTT-101,2026-10-01T08:00:00Z,21.5\nPT-7,2026-10-01T08:00:00Z,3.5\n';
  await page.setInputFiles('[data-import-file]', {
    name: 'pi-export.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from(csv),
  });
  await page.waitForSelector('#import-mapping');
  assert.equal(await page.isChecked('[name=shape][value=long]'), true);
  assert.match(await page.locator('[data-import-summary]').innerText(), /^2 readings for 2 signals/);
  await page.click('[data-import-run]');
  await page.waitForSelector('[data-import-progress]:has-text("Done. 2 new readings stored")');
  assert.deepEqual([...fake.samples.keys()].sort(), [
    'pt-7|2026-10-01T08:00:00.000000Z',
    'tt-101|2026-10-01T08:00:00.000000Z',
  ]);
  assert.deepEqual(errors, []);
});

test("an import takes the file's units, and never changes one a person set", async (t) => {
  const fake = createFakeApi();
  fake.addSignal('press.speed', { unit: 'mm/s' });
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  const { page, errors } = await openPage();
  t.after(() => page.close());
  await page.goto(`${httpBase}?api=${encodeURIComponent(apiUrl)}#/import`);
  const upload = (name, csv) =>
    page.setInputFiles('[data-import-file]', { name, mimeType: 'text/csv', buffer: Buffer.from(csv) });
  await upload('units.csv', 'time,Temp [°C],press.speed (m/s),Load\n2026-10-01T08:00:00Z,21.5,3,40\n');
  await page.waitForSelector('#import-mapping');
  // The names stay as they were; the units are filled in, to correct or to add.
  assert.equal(await page.inputValue('[name=tag-1]'), 'temp-c');
  assert.equal(await page.inputValue('[name=unit-1]'), '°C');
  assert.equal(await page.inputValue('[name=unit-3]'), '');
  await page.fill('[name=tag-2]', 'press.speed');
  await page.locator('[name=tag-2]').dispatchEvent('change');
  await page.fill('[name=unit-3]', '%');
  await page.locator('[name=unit-3]').dispatchEvent('change');
  await page.waitForSelector('.badge:has-text("load · %")');
  await page.click('[data-import-run]');
  await page.waitForSelector('[data-import-progress]:has-text("Done. 3 new readings stored")');
  const units = () => Object.fromEntries(fake.signals.map((s) => [s.tag, [s.unit, s.source_unit]]));
  const taken = { load: ['%', '%'], 'press.speed': ['mm/s', 'm/s'], 'temp-c': ['°C', '°C'] };
  assert.deepEqual(units(), taken);

  // One row per reading: the unit column is found, can be turned off, and a tag with two units gets none.
  await upload(
    'long.csv',
    'tag,time,value,unit\nTT-1,2026-10-01T08:00:00Z,1,bar\nPT-1,2026-10-01T08:00:00Z,1,bar\nPT-1,2026-10-01T08:01:00Z,1,psi\n',
  );
  await page.waitForSelector('[name=unitColumn]');
  assert.equal(await page.inputValue('[name=unitColumn]'), '3');
  await page.waitForSelector('text=1 signal has more than one unit in the file, so no unit is taken: pt-1');
  await page.selectOption('[name=unitColumn]', '');
  await page.waitForSelector('text=1 signal has more than one unit', { state: 'detached' });
  await page.selectOption('[name=unitColumn]', '3');
  await page.click('[data-import-run]');
  await page.waitForSelector('[data-import-progress]:has-text("Done. 3 new readings stored")');
  assert.deepEqual(units(), { ...taken, 'pt-1': [null, null], 'tt-1': ['bar', 'bar'] });

  // The Signals page says where the two differ.
  await page.goto(`${httpBase}?api=${encodeURIComponent(apiUrl)}#/signals`);
  await page.locator('tr:has-text("press.speed") [data-edit]').first().click();
  await page.waitForSelector('#signal-form :text("Its source says m/s")');
  assert.deepEqual(errors, []);
});

test("on a phone the import mapping's signal names can be read and edited", async (t) => {
  const fake = createFakeApi();
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  const { page, errors } = await openPage();
  t.after(() => page.close());
  const csv = 'time,Presse 1 Temperatur [°C],Druck (bar)\n2026-10-01T08:00:00Z,21.5,3\n';
  for (const lang of ['en', 'de'])
    for (const width of [320, 360, 390]) {
      await page.setViewportSize({ width, height: 800 });
      await page.goto(`${httpBase}?api=${encodeURIComponent(apiUrl)}&lang=${lang}#/import`);
      await page.setInputFiles('[data-import-file]', {
        name: 'x.csv',
        mimeType: 'text/csv',
        buffer: Buffer.from(csv),
      });
      const where = `${lang}, ${width} px`;
      for (const [name, least] of [
        ['tag-1', 200],
        ['tag-2', 200],
        ['unit-1', 80],
      ]) {
        const field = page.locator(`[name=${name}]`);
        const box = await field.boundingBox();
        assert.ok(box.width >= least, `${name} is ${box.width} px wide (${where})`);
        // Typed in, the whole field is on the screen, not only as wide as asked.
        await field.focus();
        await field.scrollIntoViewIfNeeded();
        const at = await field.boundingBox();
        assert.ok(at.x >= 0 && at.x + at.width <= width, `${name} is cut off (${where})`);
      }
      const page_ = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
      assert.ok(page_ <= 0, `the page scrolls ${page_} px sideways (${where})`);
    }
  assert.deepEqual(errors, []);
});

test("an import whose units can't be stored keeps its readings and says so", async (t) => {
  const fake = createFakeApi({ failImportUnits: true });
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  const { page } = await openPage();
  t.after(() => page.close());
  await page.goto(`${httpBase}?api=${encodeURIComponent(apiUrl)}#/import`);
  const csv = 'time,temp [°C]\n2026-10-01T08:00:00Z,21.5\n';
  await page.setInputFiles('[data-import-file]', { name: 'x.csv', mimeType: 'text/csv', buffer: Buffer.from(csv) });
  await page.click('[data-import-run]');
  await page.waitForSelector('[data-import-progress]:has-text("Done. 1 new reading stored")');
  assert.match(
    await page.locator('[data-import-progress]').innerText(),
    /The file's units weren't stored: Tiles is busy/,
  );
});

test('an import whose later units fail says how many went, and why the rest did not', async (t) => {
  const fake = createFakeApi();
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  const { page, errors } = await openPage();
  t.after(() => page.close());
  await page.goto(`${httpBase}?api=${encodeURIComponent(apiUrl)}#/import`);
  // 1,001 units go in two batches; the second is refused.
  const rows = Array.from({ length: 1001 }, (_, i) => `d${i},2026-10-01T08:00:00Z,1,bar`);
  const csv = ['tag,time,value,unit', ...rows].join('\n');
  await page.setInputFiles('[data-import-file]', { name: 'x.csv', mimeType: 'text/csv', buffer: Buffer.from(csv) });
  let batch = 0;
  fake.failNext('POST', { test: (path) => path.endsWith('/units') && ++batch === 2 }, 503, 'Tiles is busy');
  await page.click('[data-import-run]');
  await page.waitForSelector('[data-import-progress]:has-text("Done. 1,001 new readings stored")');
  const said = await page.locator('[data-import-progress]').innerText();
  assert.match(
    said,
    /The file's units were sent for 1,000 of 1,001 signals\. The other units weren't stored: Tiles is busy\.$/,
  );
  assert.ok(!said.includes("The file's units weren't stored"), said);
  const unitOf = (tag) => fake.signals.find((s) => s.tag === tag)?.unit;
  assert.deepEqual([unitOf('d999'), unitOf('d1000')], ['bar', null]);
  assert.equal(errors.filter((e) => !/503/.test(e)).length, 0, errors.join());
});

test("Stop ends an import's units with its readings, and the page says what went", async (t) => {
  const fake = createFakeApi();
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  const { page, errors } = await openPage();
  t.after(() => page.close());
  await page.goto(`${httpBase}?api=${encodeURIComponent(apiUrl)}#/import`);
  // One row per reading, of `tags` in turn: 5,000 readings go in a batch, and 1,000 units.
  const at = (i) => new Date(Date.UTC(2026, 9, 1) + i * 1000).toISOString();
  const csv = (tags, unit) => ['tag,time,value,unit', ...tags.map((tag, i) => `${tag},${at(i)},1,${unit}`)].join('\n');
  // Imports `tags`, presses Stop while the `nth` request to `path` is on its way (`fail`: then refused), and gives
  // the result and what was sent, once the toast is shown.
  const stopAt = async (tags, path, { nth = 1, unit = 'bar', fail = false, toast = 'Import stopped' } = {}) => {
    await page.setInputFiles('[data-import-file]', {
      name: `${tags[0]}.csv`,
      mimeType: 'text/csv',
      buffer: Buffer.from(csv(tags, unit)),
    });
    await page.waitForSelector('[data-import-progress]:empty', { state: 'attached' });
    const from = fake.requests.length;
    let seen = 0;
    const request = fake.holdNext('POST', { test: (p) => p.endsWith(`/${path}`) && ++seen === nth });
    await page.click('[data-import-run]');
    await request.arrived;
    await page.click('[data-import-cancel]');
    if (fail) fake.failNext('POST', new RegExp(`/${path}$`), 503, 'Tiles is busy');
    request.release();
    await page.waitForSelector('[data-import-progress]:has-text("stored (")');
    await page.waitForSelector(`#toast:has-text("${toast}")`);
    const sent = fake.requests.slice(from).filter((r) => /^POST .*\/imports\/[^/]+\//.test(r));
    return {
      said: await page.locator('[data-import-progress]').innerText(),
      sent: sent.map((r) => r.split('/').at(-1)),
    };
  };
  const unitOf = (tag) => fake.signals.find((s) => s.tag === tag)?.unit;

  // Half-way through the readings: no unit goes, not even of a signal Tiles knew before.
  fake.addSignal('b1');
  const half = await stopAt([...Array(5000).fill('a1'), 'b1'], 'samples');
  assert.deepEqual(half.sent, ['samples', 'finish']);
  assert.match(half.said, /^Stopped\. 5,000 new readings stored \(5,000 sent.*None of the file's units were sent\.$/);
  assert.deepEqual([unitOf('a1'), unitOf('b1')], [null, null]);

  // During the last readings: they are all in, and the units still don't start.
  const last = await stopAt(['c1'], 'samples');
  assert.deepEqual(last.sent, ['samples', 'finish']);
  assert.match(last.said, /^Stopped\. 1 new reading stored .*None of the file's units were sent\.$/);
  assert.equal(unitOf('c1'), null);

  // Between two batches of units: the first stands, the second doesn't start.
  const many = Array.from({ length: 1001 }, (_, i) => `d${i}`);
  const units = await stopAt(many, 'units');
  assert.deepEqual(units.sent, ['samples', 'units', 'finish']);
  assert.match(units.said, /^Stopped\. 1,001 new .*The file's units were sent for 1,000 of 1,001 signals\.$/);
  assert.deepEqual([unitOf('d999'), unitOf('d1000')], ['bar', null]);

  // Pressed when nothing was left to send, it stopped nothing.
  const late = await stopAt(['e1'], 'finish', { toast: 'Imported e1.csv' });
  assert.deepEqual(late.sent, ['samples', 'units', 'finish']);
  assert.match(late.said, /^Done\. 1 new reading stored \(1 sent; [^.]*\)\.$/);
  assert.equal(unitOf('e1'), 'bar');

  // The units on their way are refused: Stop still held back the second batch...
  const refused = await stopAt([...many].reverse(), 'units', { fail: true });
  assert.deepEqual(refused.sent, ['samples', 'units', 'finish']);
  assert.match(refused.said, /^Stopped\. .*\)\. The file's units weren't stored: Tiles is busy\.$/);
  // ...but not when they were the last.
  const only = await stopAt(['f1'], 'units', { fail: true, toast: 'Imported f1.csv' });
  assert.match(only.said, /^Done\. .*\)\. The file's units weren't stored: Tiles is busy\.$/);
  // The same when they fill their batches exactly.
  const full = Array.from({ length: 2000 }, (_, i) => `h${i}`);
  const second = await stopAt(full, 'units', { nth: 2, fail: true, toast: 'Imported h0.csv' });
  assert.deepEqual(second.sent, ['samples', 'units', 'units', 'finish']);
  assert.match(
    second.said,
    /^Done\. .*The file's units were sent for 1,000 of 2,000 signals\. The other units weren't stored: Tiles is busy\.$/,
  );

  // A file without units: nothing is said of them.
  const none = await stopAt([...Array(5000).fill('g1'), 'g2'], 'samples', { unit: '' });
  assert.deepEqual(none.sent, ['samples', 'finish']);
  assert.match(none.said, /^Stopped\. 5,000 new readings stored \([^)]*\)\.$/);
  assert.equal(errors.filter((e) => !/503/.test(e)).length, 0, errors.join());
});

test('an import whose readings fail part-way sends none of its units', async (t) => {
  const fake = createFakeApi();
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  const { page } = await openPage();
  t.after(() => page.close());
  await page.goto(`${httpBase}?api=${encodeURIComponent(apiUrl)}#/import`);
  // 5,001 readings go in two batches; the second is refused.
  const at = (i) => new Date(Date.UTC(2026, 9, 1) + i * 1000).toISOString();
  const rows = Array.from({ length: 5001 }, (_, i) => `${i < 5000 ? 'a1' : 'b1'},${at(i)},1,bar`);
  const csv = ['tag,time,value,unit', ...rows].join('\n');
  fake.addSignal('b1'); // known, without a unit
  await page.setInputFiles('[data-import-file]', { name: 'x.csv', mimeType: 'text/csv', buffer: Buffer.from(csv) });
  let batch = 0;
  fake.failNext('POST', { test: (path) => path.endsWith('/samples') && ++batch === 2 }, 503, 'Tiles is busy');
  await page.click('[data-import-run]');
  await page.waitForSelector(
    '[data-import-progress]:has-text("Stopped by an error after 5,000 readings: Tiles is busy.")',
  );
  assert.ok(!fake.requests.some((r) => r.endsWith('/units')));
  assert.deepEqual(fake.signals.map((s) => [s.tag, s.unit]).sort(), [
    ['a1', null],
    ['b1', null],
  ]);
});

test('an import that cannot be marked finished says so, rather than done', async (t) => {
  const fake = createFakeApi({ failImportFinish: true });
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  const { page } = await openPage();
  t.after(() => page.close());
  await page.goto(`${httpBase}?api=${encodeURIComponent(apiUrl)}#/import`);
  const csv = 'time,temp\n2026-10-01T08:00:00Z,21.5\n';
  await page.setInputFiles('[data-import-file]', { name: 'x.csv', mimeType: 'text/csv', buffer: Buffer.from(csv) });
  await page.click('[data-import-run]');
  await page.waitForSelector('[data-import-progress]:has-text("All readings sent, but not finished")');
  assert.match(
    await page.locator('[data-import-progress]').innerText(),
    /could not be marked finished \(Tiles is restarting\)/,
  );
  await page.waitForSelector('[data-import-history] td:has-text("not finished")');
});

test('viewers see past imports but cannot run one', async (t) => {
  const fake = createFakeApi({ roles: { 'demo@example.com': 'viewer' } });
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  const eng = { 'content-type': 'application/json', 'x-tiles-user': 'eng@example.com' };
  const sites = `${apiUrl}/sites/11111111-1111-1111-1111-111111111111/imports`;
  const run = await (await fetch(sites, { method: 'POST', headers: eng, body: '{"name":"line-2.csv"}' })).json();
  await fetch(`${sites}/${run.id}/finish`, { method: 'POST', headers: eng });
  const { page, errors } = await openPage();
  t.after(() => page.close());
  await page.goto(`${httpBase}?api=${encodeURIComponent(apiUrl)}#/import`);
  await page.waitForSelector('[data-import-history] td:has-text("line-2.csv")');
  assert.match(await page.locator('#view').innerText(), /Your role on this site is viewer/);
  assert.equal(await page.locator('[data-import-file]').count(), 0);
  assert.deepEqual(errors, []);
});

test('tables v2: sort, choose columns, compact rows, select to plot, export CSV, virtual rows (U5.02)', async (t) => {
  const fake = createFakeApi();
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  fake.addSignals(
    Array.from({ length: 300 }, (_, i) => ({
      tag: `press${String(i).padStart(3, '0')}.temp`,
      unit: i % 2 ? '°C' : 'bar',
      description: `Sensor ${300 - i}`,
    })),
  );
  const { page, errors } = await openAs(t, apiUrl, null, 'signals');
  const table = page.locator('[data-table="signals"]');
  await table.locator('tbody tr').first().waitFor();
  // 300 rows: only those in view are drawn, the table says how many there are.
  assert.equal(await table.locator('table').getAttribute('aria-rowcount'), '301');
  assert.ok((await table.locator('tbody tr:not(.spacer)').count()) < 120);
  const firstTag = () => table.locator('tbody tr:not(.spacer) td:nth-child(2) code').first().innerText();
  assert.equal(await firstTag(), 'press000.temp');
  // Sort by description: ascending, then descending, said with aria-sort.
  await table.locator('[data-sort="description"]').click();
  assert.equal(await table.locator('th[data-col="description"]').getAttribute('aria-sort'), 'ascending');
  assert.equal(await firstTag(), 'press299.temp'); // Sensor 1
  await table.locator('[data-sort="description"]').click();
  assert.equal(await table.locator('th[data-col="description"]').getAttribute('aria-sort'), 'descending');
  // Hide a column, go compact: remembered after a reload.
  await table.locator('.table-columns summary').click();
  await table.locator('[data-table-col="source"]').uncheck();
  assert.equal(await table.locator('th[data-col="source"]').count(), 0);
  await table.locator('[data-table-density]').click();
  await page.reload();
  await table.locator('tbody tr').first().waitFor();
  assert.equal(await table.locator('th[data-col="source"]').count(), 0);
  assert.equal(await table.getAttribute('class'), 'data-table density-compact');
  assert.equal(await table.locator('th[data-col="description"]').getAttribute('aria-sort'), 'descending');
  // Scrolled to the end (the drawn rows' heights settle the frame's as it goes), the last rows are
  // drawn; and back at the top, the first.
  const scrollTo = async (end, tag) => {
    try {
      await page.waitForFunction(
        ([end, tag]) => {
          const f = document.querySelector('[data-table="signals"] .table-frame');
          // Each poll moves it (an unchanged scrollTop fires no scroll event), as a user scrolling
          // would, and says so: a browser may hold back the event of a move made by script.
          f.scrollTop = end ? f.scrollHeight - (f.scrollTop % 2) : f.scrollTop === 0 ? 1 : 0;
          f.dispatchEvent(new Event('scroll'));
          return [...f.querySelectorAll('tbody code')].some((c) => c.textContent === tag);
        },
        [end, tag],
        { polling: 100, timeout: 10_000 },
      );
    } catch (e) {
      const seen = await page.evaluate(() => {
        const f = document.querySelector('[data-table="signals"] .table-frame');
        const tags = [...f.querySelectorAll('tbody code')].map((c) => c.textContent);
        return {
          scrollTop: f.scrollTop,
          scrollHeight: f.scrollHeight,
          height: f.clientHeight,
          tags: [tags[0], tags.at(-1), tags.length],
        };
      });
      throw new Error(`${tag} never drawn: ${JSON.stringify(seen)}`, { cause: e });
    }
  };
  await scrollTo(true, 'press299.temp');
  // A row drawn as the table scrolled works like the first ones: its Edit opens the form.
  await table.locator('tr[data-row]:has(code:text("press299.temp")) [data-edit]').click();
  await page.waitForSelector('#signal-form');
  await page.click('[data-cancel-edit]');
  await scrollTo(false, 'press000.temp');
  // Export the view as CSV: its columns, every row, in its order.
  const [download] = await Promise.all([page.waitForEvent('download'), table.locator('[data-table-csv]').click()]);
  assert.equal(download.suggestedFilename(), 'signals.csv');
  const csv = readFileSync(await download.path(), 'utf8')
    .trim()
    .split('\r\n');
  assert.equal(csv.length, 301);
  assert.match(csv[0], /^Tag,Events,Asset,Description,Unit,Rate,Ontology node,Latest reading,Quality$/);
  assert.equal(csv[1], 'press000.temp,,,Sensor 300,bar,—,,—,not checked');
  // Select two and plot them; the bar says how many.
  await table.locator('tbody tr:not(.spacer) [data-table-row]').nth(0).check();
  await table.locator('tbody tr:not(.spacer) [data-table-row]').nth(1).check();
  await table.locator('.bulk-bar:has-text("2 selected")').waitFor();
  await table.locator('[data-table-action="plot"]').click();
  await page.waitForFunction(() => location.hash.startsWith('#/explorer?signals='));
  await page.waitForSelector('.explorer-chart');
  assert.deepEqual(errors, []);
});

test('the signal catalogue: search, describe a signal and link it to its ontology node', async (t) => {
  const fake = createFakeApi();
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  fake.commitAs(
    'maria',
    [
      {
        kind: 'addNode',
        node: { id: 'sig-p1-temp', type: 'Signal', label: 'Press 1 temperature', props: { unit: '°C' } },
      },
    ],
    'add signal node',
  );
  fake.addSignal('press1.temperature', { source: 'edge:press-shop-edge' });
  fake.addSignal('press1.force', { source: 'edge:press-shop-edge' });
  fake.addSignal('oven.temp', { source: 'import:oven.csv' });
  fake.samples.set('press1.temperature|2026-10-08T06:00:00.000000Z', 21.5);
  const { page, errors } = await openPage();
  t.after(() => page.close());
  await page.goto(`${httpBase}?api=${encodeURIComponent(apiUrl)}#/signals`);
  await page.waitForSelector('[data-signal-count]:has-text("3 signals.")');
  await page.fill('#signal-search [name=q]', 'press1');
  await page.waitForSelector('[data-signal-count]:has-text("2 signals.")');
  await page.selectOption('#signal-search [name=linked]', 'no');
  await page.waitForSelector('[data-signal-count]:has-text("2 signals.")');

  const row = page.locator('tr', { hasText: 'press1.temperature' }).first();
  assert.match(await row.innerText(), /Edge agent press-shop-edge/);
  await row.locator('[data-edit]').click();
  await page.fill('#signal-form [name=unit]', '°C');
  await page.fill('#signal-form [name=rate]', '10');
  await page.fill('#signal-form [name=description]', 'Platen, upper');
  await page.selectOption('#signal-form [name=node]', 'sig-p1-temp');
  await page.click('#signal-form button[type=submit]');
  // Linked now, it leaves the "Not linked" list.
  await page.waitForSelector('[data-signal-count]:has-text("1 signal.")');
  assert.equal(await page.locator('tr', { hasText: 'press1.temperature' }).count(), 0);
  assert.equal(await page.locator('#signal-form').count(), 0);

  await page.selectOption('#signal-search [name=linked]', 'yes');
  await page.waitForSelector('[data-signal-results] a:has-text("Press 1 temperature")');
  assert.match(await page.locator('tr', { hasText: 'press1.temperature' }).first().innerText(), /21\.5 °C/);
  assert.deepEqual(errors, []);
});

test("switching to another Tiles API never shows the previous one's signals", async (t) => {
  const first = createFakeApi();
  const second = createFakeApi();
  const [firstUrl, secondUrl] = await Promise.all([first.listen(), second.listen()]);
  t.after(() => Promise.all([first.close(), second.close()]));
  first.addSignal('first.tag');
  second.addSignal('second.tag');
  second.slowSearch('', 1500);
  const { page, errors } = await openPage();
  t.after(() => page.close());
  const show = (hash) => page.evaluate((h) => (location.hash = h), hash); // the same page, not a reload
  const useApi = async (url) => {
    await show('#/settings');
    await page.waitForSelector('#datasource');
    await page.fill('#datasource [name=apiUrl]', url);
    await page.check('#datasource [name=mode][value=api]');
    await page.click('#datasource button[type=submit]');
  };
  await page.goto(`${httpBase}#/settings`);
  await useApi(firstUrl);
  await show('#/signals');
  await page.waitForSelector('[data-signal-results] code:has-text("first.tag")');
  await useApi(secondUrl);
  await show('#/signals');
  await page.waitForSelector('[data-signal-results]:has-text("Loading")');
  assert.equal(await page.locator('[data-signal-results] code:has-text("first.tag")').count(), 0);
  await page.waitForSelector('[data-signal-results] code:has-text("second.tag")');
  assert.deepEqual(errors, []);
});

test('leaving the signals page mid-search never leaves it loading', async (t) => {
  const fake = createFakeApi();
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  fake.addSignal('press1.temperature');
  fake.addSignal('oven.temp');
  const { page, errors } = await openPage();
  t.after(() => page.close());
  await page.goto(`${httpBase}?api=${encodeURIComponent(apiUrl)}#/signals`);
  await page.waitForSelector('[data-signal-count]:has-text("2 signals.")');
  fake.slowSearch('oven', 600);
  await page.fill('#signal-search [name=q]', 'oven');
  // Away and back before the typed search is sent, while the page's own search is still waiting.
  await page.evaluate(() => {
    location.hash = '#/import';
    location.hash = '#/signals';
  });
  await page.waitForSelector('[data-signal-count]:has-text("1 signal.")');
  await page.waitForTimeout(800);
  assert.match(await page.locator('[data-signal-results]').innerText(), /oven\.temp/);
  assert.deepEqual(errors, []);
});

test('an edit started while the list refreshes survives the refresh, and a failed one', async (t) => {
  const fake = createFakeApi();
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  fake.addSignal('oven.temp');
  const { page, errors } = await openPage();
  t.after(() => page.close());
  await page.goto(`${httpBase}?api=${encodeURIComponent(apiUrl)}#/signals`);
  await page.waitForSelector('[data-signal-count]:has-text("1 signal.")');
  await page.evaluate(() => (location.hash = '#/import'));
  // Back on the page: the last list shows at once while a slow refresh runs.
  fake.slowSearch('', 1200);
  await page.evaluate(() => (location.hash = '#/signals'));
  await page.click('[data-edit]');
  await page.fill('#signal-form [name=unit]', 'bar');
  await page.waitForTimeout(1500); // the refresh lands
  assert.equal(await page.inputValue('#signal-form [name=unit]'), 'bar');
  assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('name')), 'unit');
  // A refresh that fails keeps the list and the form.
  fake.failSearch('');
  await page.evaluate(() => (location.hash = '#/import'));
  await page.evaluate(() => (location.hash = '#/signals'));
  await page.fill('#signal-form [name=unit]', 'kPa'); // the form is still open
  await page.waitForSelector('#toast:has-text("The catalogue is busy")');
  assert.equal(await page.inputValue('#signal-form [name=unit]'), 'kPa');
  assert.match(await page.locator('[data-signal-results]').innerText(), /oven\.temp/);
  assert.deepEqual(
    errors.filter((e) => !/status of 503/.test(e)), // the browser logs the failed request
    [],
  );
});

test("a refresh keeps only the fields being edited, and another engineer's change shows", async (t) => {
  const fake = createFakeApi();
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  fake.addSignal('oven.temp', { description: 'Zone 1' });
  const { page, errors } = await openPage();
  t.after(() => page.close());
  await page.goto(`${httpBase}?api=${encodeURIComponent(apiUrl)}#/signals`);
  await page.waitForSelector('[data-signal-count]:has-text("1 signal.")');
  await page.evaluate(() => (location.hash = '#/import'));
  fake.slowSearch('', 1200);
  await page.evaluate(() => (location.hash = '#/signals'));
  await page.click('[data-edit]');
  fake.addSignal('oven.temp', { description: 'Zone 1, upper' }); // another engineer, meanwhile
  await page.fill('#signal-form [name=unit]', '°C');
  await page.waitForTimeout(1500); // the refresh lands
  assert.equal(await page.inputValue('#signal-form [name=unit]'), '°C');
  assert.equal(await page.inputValue('#signal-form [name=description]'), 'Zone 1, upper');
  assert.deepEqual(errors, []);
});

test('a description with line breaks is not rewritten by an edit to another field', async (t) => {
  const fake = createFakeApi();
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  const sig = fake.addSignal('oven.temp', { description: 'Zone 1\nupper heater' }); // as the API allows
  const { page, errors } = await openPage();
  t.after(() => page.close());
  await page.goto(`${httpBase}?api=${encodeURIComponent(apiUrl)}#/signals`);
  await page.click('[data-edit]');
  await page.fill('#signal-form [name=rate]', '5');
  await page.click('#signal-form button[type=submit]');
  await page.waitForSelector('#toast:has-text("Saved oven.temp")');
  assert.equal(sig.sample_rate_hz, 5);
  assert.equal(sig.description, 'Zone 1\nupper heater');
  assert.deepEqual(errors, []);
});

test('the edit form is locked while its change is saved', async (t) => {
  const fake = createFakeApi();
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  fake.addSignal('oven.temp');
  fake.slowSave(800);
  const { page, errors } = await openPage();
  t.after(() => page.close());
  await page.goto(`${httpBase}?api=${encodeURIComponent(apiUrl)}#/signals`);
  await page.click('[data-edit]');
  await page.fill('#signal-form [name=unit]', '°C');
  await page.click('#signal-form button[type=submit]');
  await page.waitForSelector('#signal-form button[type=submit][aria-busy=true]');
  assert.equal(await page.locator('#signal-form [name=description]').isDisabled(), true);
  await page.locator('#signal-form').evaluate((f) => f.requestSubmit()); // a second submit is ignored
  await page.waitForSelector('#toast:has-text("Saved oven.temp")');
  assert.equal(fake.requests.filter((r) => r.startsWith('PATCH ')).length, 1);
  assert.deepEqual(errors, []);
});

test('a save that finishes late never closes another signal opened meanwhile', async (t) => {
  const fake = createFakeApi();
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  fake.addSignal('a.flow');
  fake.addSignal('b.flow');
  fake.slowSave(800);
  const { page, errors } = await openPage();
  t.after(() => page.close());
  await page.goto(`${httpBase}?api=${encodeURIComponent(apiUrl)}#/signals`);
  await page.locator('tr', { hasText: 'a.flow' }).first().locator('[data-edit]').click();
  await page.fill('#signal-form [name=unit]', 'm³/h');
  await page.click('#signal-form button[type=submit]');
  await page.locator('tr', { hasText: 'b.flow' }).first().locator('[data-edit]').click(); // while a.flow saves
  await page.fill('#signal-form [name=description]', 'Return line');
  await page.click('#signal-form button[type=submit]'); // b.flow can't be saved until a.flow is
  await page.waitForSelector('#toast:has-text("Wait for a.flow to be saved, then save this one")');
  await page.waitForSelector('#toast:has-text("Saved a.flow")');
  await page.waitForTimeout(300);
  assert.equal(await page.inputValue('#signal-form [name=description]'), 'Return line');
  assert.match(await page.locator('[data-signal-results]').innerText(), /m³\/h/);
  assert.deepEqual(errors, []);
});

test('changing a filter just before leaving never shows the old results on return', async (t) => {
  const fake = createFakeApi();
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  fake.addSignal('oven.temp', { source: 'import:oven.csv' });
  const { page, errors } = await openPage();
  t.after(() => page.close());
  await page.goto(`${httpBase}?api=${encodeURIComponent(apiUrl)}#/signals`);
  await page.waitForSelector('[data-signal-results] code:has-text("oven.temp")');
  fake.slowSearch('', 1500);
  await page.selectOption('#signal-search [name=source]', 'edge');
  await page.evaluate(() => (location.hash = '#/import')); // within the debounce
  await page.evaluate(() => (location.hash = '#/signals'));
  await page.waitForSelector('[data-signal-results]:has-text("Loading")');
  assert.equal(await page.locator('[data-signal-results] code:has-text("oven.temp")').count(), 0);
  await page.waitForSelector('[data-signal-results]:has-text("No signals match")');
  // The empty state's way out: clear the search.
  await page.click('[data-clear-search]');
  await page.waitForSelector('[data-signal-results] code:has-text("oven.temp")');
  assert.equal(await page.inputValue('#signal-search [name=source]'), '');
  assert.deepEqual(errors, []);
});

test('a search typed just before leaving the signals page is never sent', async (t) => {
  const fake = createFakeApi();
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  fake.addSignal('oven.temp');
  const { page, errors } = await openPage();
  t.after(() => page.close());
  await page.goto(`${httpBase}?api=${encodeURIComponent(apiUrl)}#/signals`);
  await page.waitForSelector('[data-signal-count]:has-text("1 signal.")');
  const searches = () => fake.requests.filter((r) => /^GET \/sites\/[^/]+\/signals$/.test(r)).length;
  const before = searches();
  await page.fill('#signal-search [name=q]', 'oven');
  await page.evaluate(() => (location.hash = '#/settings'));
  await page.waitForTimeout(600); // past the debounce
  assert.equal(searches(), before);
  assert.deepEqual(errors, []);
});

test('a slow answer to an earlier search never replaces the current one', async (t) => {
  const fake = createFakeApi();
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  fake.addSignal('press1.temperature', { source: 'edge:press-shop-edge' });
  fake.addSignal('oven.temp', { source: 'import:oven.csv' });
  fake.slowSearch('press', 1500);
  const { page, errors } = await openPage();
  t.after(() => page.close());
  await page.goto(`${httpBase}?api=${encodeURIComponent(apiUrl)}#/signals`);
  await page.waitForSelector('[data-signal-count]:has-text("2 signals.")');
  await page.fill('#signal-search [name=q]', 'press');
  await page.waitForTimeout(400); // the slow search is sent
  await page.fill('#signal-search [name=q]', 'oven');
  await page.waitForSelector('[data-signal-count]:has-text("1 signal.")');
  await page.waitForTimeout(1600); // the slow answer arrives, and is dropped
  assert.match(await page.locator('[data-signal-results] tbody').innerText(), /oven\.temp/);
  assert.doesNotMatch(await page.locator('[data-signal-results] tbody').innerText(), /press1/);
  assert.deepEqual(errors, []);
});

test('quality badges: check the signals listed, read a report, filter by badge', async (t) => {
  const fake = createFakeApi();
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  fake.addSignal('press1.temperature', { source: 'edge:press-shop-edge', unit: '°C' });
  fake.addSignal('press1.force', { source: 'edge:press-shop-edge' });
  fake.qualityWillBe('press1.force', {
    badge: 'bad',
    issues: [{ check: 'silent', severity: 'bad', message: 'No reading for 2.5 h; the edge agent may be down' }],
  });
  const { page, errors } = await openPage();
  t.after(() => page.close());
  await page.goto(`${httpBase}?api=${encodeURIComponent(apiUrl)}#/signals`);
  await page.waitForSelector('[data-signal-count]:has-text("2 signals.")');
  assert.equal(await page.locator('[data-signal-results] .badge:has-text("Not checked")').count(), 2);

  await page.click('[data-check-quality]');
  await page.waitForSelector('#toast:has-text("Checked 2 signals: 1 good, 0 with warnings, 1 with problems")');
  await page.waitForSelector('[data-signal-results] .badge.bad:has-text("Problems")');
  await page.locator('tr', { hasText: 'press1.force' }).first().locator('[data-quality]').click();
  await page.waitForSelector('.quality-row:has-text("No reading for 2.5 h")');

  await page.selectOption('#signal-search [name=quality]', 'good');
  await page.waitForSelector('[data-signal-count]:has-text("1 signal.")');
  assert.match(await page.locator('[data-signal-results] tbody').innerText(), /press1\.temperature/);

  // The expected range is set in the edit form.
  await page.selectOption('#signal-search [name=quality]', '');
  await page.waitForSelector('[data-signal-count]:has-text("2 signals.")');
  await page.locator('tr', { hasText: 'press1.temperature' }).first().locator('[data-edit]').click();
  await page.fill('#signal-form [name=min]', '5');
  await page.fill('#signal-form [name=max]', '5');
  await page.click('#signal-form button[type=submit]');
  // Said under the field to change (U2.07), not in a toast.
  await page.waitForSelector(
    '#signal-form .field-error:has-text("The expected range\'s maximum must be above its minimum.")',
  );
  assert.equal(await page.getAttribute('#signal-form [name=max]', 'aria-invalid'), 'true');
  await page.fill('#signal-form [name=max]', '250');
  await page.click('#signal-form button[type=submit]');
  await page.waitForSelector('#toast:has-text("Saved press1.temperature")');
  assert.deepEqual(errors, []);
});

test('a quality check still shows as running after leaving the page and coming back', async (t) => {
  const fake = createFakeApi();
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  fake.addSignal('oven.temp');
  fake.slowCheck(1200);
  const { page, errors } = await openPage();
  t.after(() => page.close());
  await page.goto(`${httpBase}?api=${encodeURIComponent(apiUrl)}#/signals`);
  await page.waitForSelector('[data-signal-count]:has-text("1 signal.")');
  await page.click('[data-check-quality]');
  await page.evaluate(() => (location.hash = '#/import'));
  await page.evaluate(() => (location.hash = '#/signals'));
  await page.waitForSelector('[data-check-quality][aria-busy=true]');
  assert.equal(await page.locator('[data-check-quality]').isDisabled(), true);
  await page.waitForSelector('#toast:has-text("Checked 1 signal")');
  await page.waitForSelector('[data-check-quality]:not([aria-busy]):not([disabled])');
  assert.equal(await page.locator('[data-check-quality]').isDisabled(), false);
  assert.deepEqual(errors, []);
});

test('charts v2: exact values with a mouse, a finger and the keys; a legend; PNG and CSV; reset zoom (U5.03)', async (t) => {
  const fake = createFakeApi();
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  const temp = fake.addSignal('press1.temperature', { source: 'edge:press-shop-edge', unit: '°C' });
  const end = Date.parse('2026-09-05T06:00:00Z');
  for (let i = 0; i < 288; i++) {
    const at = new Date(end - i * 300_000).toISOString().replace('Z', '000Z');
    fake.samples.set(`press1.temperature|${at}`, 20 + (i % 12));
  }
  temp.last_at = new Date(end).toISOString();
  const ctxTouch = await browser.newContext({ hasTouch: true, viewport: { width: 1280, height: 900 } });
  t.after(() => ctxTouch.close());
  const page = await ctxTouch.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(`${httpBase}?api=${encodeURIComponent(apiUrl)}#/explorer?signals=${temp.id}`);
  const svg = page.locator('[data-charts] svg[data-chart]').first();
  await svg.waitFor();
  assert.match(await svg.getAttribute('aria-label'), /arrow keys/);
  const box = await svg.boundingBox();
  // A mouse: the crosshair at the nearest reading, with its time and value.
  await page.mouse.move(box.x + box.width * 0.5, box.y + box.height / 2);
  const readout = page.locator('[data-charts] svg g.crosshair');
  await readout.waitFor();
  assert.match(await readout.textContent(), /Sept? 2026, \d\d:\d\d(:\d\d)?( [\w+:-]+)?\d+(\.\d+)? °C/);
  // The keys: the latest reading first (the pointer gone), then one back, read out.
  await page.mouse.move(0, 0);
  await svg.focus();
  await page.waitForFunction(() =>
    /2026, \d\d:\d\d.*Reading: 20 °C/.test(document.querySelector('#announcer')?.textContent ?? ''),
  );
  await page.keyboard.press('ArrowLeft');
  await page.waitForFunction(() => /Reading: 21 °C/.test(document.querySelector('#announcer')?.textContent ?? ''));
  await page.keyboard.press('Home');
  await page.waitForFunction(() => /Reading: \d+ °C/.test(document.querySelector('#announcer')?.textContent ?? ''));
  await page.keyboard.press('Escape');
  assert.equal(await readout.count(), 0);
  // A finger: a tap shows the reading there.
  await page.mouse.move(0, 0);
  await page.touchscreen.tap(box.x + box.width * 0.25, box.y + box.height / 2);
  await readout.waitFor();
  // CSV: every reading, with its time; PNG: an image of it.
  const [csv] = await Promise.all([page.waitForEvent('download'), page.locator('[data-chart-csv]').first().click()]);
  const rows = readFileSync(await csv.path(), 'utf8')
    .trim()
    .split('\r\n');
  assert.equal(rows[0], 'time,value');
  assert.equal(rows.length, 289);
  assert.match(rows[1], /^2026-09-0[45]T\d\d:\d\d:00\.000Z,\d+$/);
  const [png] = await Promise.all([page.waitForEvent('download'), page.locator('[data-chart-png]').first().click()]);
  assert.match(png.suggestedFilename(), /\.png$/);
  assert.deepEqual([...readFileSync(await png.path()).subarray(0, 4)], [0x89, 0x50, 0x4e, 0x47]);
  // Dragged to zoom in, Reset zoom goes back to the range it started from.
  await page.mouse.move(box.x + box.width * 0.3, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.7, box.y + box.height / 2, { steps: 5 });
  await page.mouse.up();
  await page.waitForSelector('[data-zoom-reset]');
  await page.click('[data-zoom-reset]');
  await page.waitForSelector('[data-series-note]:has-text("288 readings")');
  assert.equal(await page.locator('[data-zoom-reset]').count(), 0);
  assert.deepEqual(errors, []);
});

test('charts v2: a legend shows and hides each part of a chart (U5.03)', async () => {
  const { page, errors } = await openPage();
  await page.goto(`${httpBase}#/physics`);
  const key = page.locator('.chart-key').first();
  await key.waitFor();
  const part = await key.getAttribute('data-chart-toggle');
  const svg = page.locator('.chart-box', { has: key }).locator('svg[data-chart]');
  assert.equal(await key.getAttribute('aria-pressed'), 'true');
  assert.ok(await svg.locator(`[data-part="${part}"]`).first().isVisible());
  await key.click();
  assert.equal(await key.getAttribute('aria-pressed'), 'false');
  assert.equal(await svg.locator(`[data-part="${part}"]`).first().isVisible(), false);
  await key.click();
  assert.ok(await svg.locator(`[data-part="${part}"]`).first().isVisible());
  assert.deepEqual(errors, []);
  await page.close();
});

test('compare mode: this day against a week earlier, shift-aligned with the difference; two machines (U5.09)', async (t) => {
  const fake = createFakeApi();
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  const dc1 = fake.addSignal('dc1.friction', { source: 'edge:edge-01', unit: 'N' });
  const dc2 = fake.addSignal('dc2.friction', { source: 'edge:edge-01', unit: 'N' });
  // Eight days, every 15 minutes: the last day reads 10 N higher than a week before it.
  const end = Date.parse('2026-09-08T00:00:00Z');
  const day = 86_400_000;
  for (let i = 0; i < 8 * 96; i++) {
    const t = end - (i + 1) * 900_000;
    const at = new Date(t).toISOString().replace('Z', '000Z');
    const base = 1800 + 50 * Math.sin((t / day) * 2 * Math.PI);
    fake.samples.set(`dc1.friction|${at}`, base + (t >= end - day ? 10 : 0));
    fake.samples.set(`dc2.friction|${at}`, base + 25);
  }
  dc1.last_at = dc2.last_at = new Date(end - 900_000).toISOString();
  const { page, errors } = await openPage();
  t.after(() => page.close());
  const from = new Date(end - day).toISOString();
  const to = new Date(end).toISOString();
  await page.goto(
    `${httpBase}?api=${encodeURIComponent(apiUrl)}#/explorer?signals=${dc1.id},${dc2.id}&from=${from}&to=${to}`,
  );
  const card = page.locator('[data-compare]');
  await card.waitFor();
  assert.equal(await card.locator('[data-compare-mode="off"]').getAttribute('aria-pressed'), 'true');

  // From and To are drawn in the browser's language; the line under them says the range Tiles'
  // way, on the site's clock, and follows what is typed (review H-18).
  // The presets' durations as the guide writes them (review H-17).
  assert.deepEqual(await page.locator('#explorer-range [data-preset]:not([data-preset="data"])').allInnerTexts(), [
    'Last 1 h',
    'Last 24 h',
    'Last 7 days',
    'Last 30 days',
  ]);
  const readsAs = page.locator('[data-range-reads-as]');
  assert.match(await readsAs.innerText(), /^From 7 Sep\S* 2026, 00:00 UTC to 8 Sep\S* 2026, 00:00 UTC$/);
  assert.equal(await page.getAttribute('#explorer-range [name=to]', 'aria-describedby'), 'reads-as-to');
  await page.fill('#explorer-range [name=to]', '2026-09-07T12:30');
  assert.match(await readsAs.innerText(), /to 7 Sep\S* 2026, 12:30 UTC$/);
  // Half a range isn't written out (review).
  await page.fill('#explorer-range [name=from]', '');
  assert.equal(await readsAs.isVisible(), false);
  await page.fill('#explorer-range [name=from]', '2026-09-07T00:00');
  assert.equal(await readsAs.isVisible(), true);
  await page.fill('#explorer-range [name=to]', '2026-09-08T00:00');

  // Two ranges: this day against the same day a week earlier, each from its own start.
  await card.locator('[data-compare-mode="ranges"]').click();
  await page.selectOption('#compare-form [name=against]', 'week');
  const summary = card.locator('[data-compare-summary]');
  await summary.waitFor();
  assert.match(await summary.textContent(), /^On average this range is higher by 10 N \(0\.[0-9]+%\)/);
  assert.match(await card.innerText(), /The other range: 31 Aug 2026, \d\d:00( UTC)? to 1 Sept? 2026, \d\d:00( UTC)?/);
  assert.equal(await card.locator('svg.chart').count(), 2); // the overlay and the difference
  assert.match(await card.locator('svg.chart').first().getAttribute('aria-label'), /since its start/);
  assert.match(page.url(), /compare=ranges&cs=[^&]+&against=week/);
  // From a start you choose: asked for first; the main charts aren't drawn again meanwhile.
  const chart = await page.locator('[data-charts] svg[data-chart]').first().elementHandle();
  // An answer still on its way is not drawn over a later choice.
  const slow = fake.holdNext('GET', /\/series$/);
  await page.selectOption('#compare-form [name=against]', 'day');
  await slow.arrived;
  await page.selectOption('#compare-form [name=against]', 'custom');
  await card.locator('[data-compare-result]:has-text("Choose where the other range starts")').waitFor();
  slow.release();
  await quiet(page);
  await page.waitForTimeout(200);
  assert.match(await card.locator('[data-compare-result]').innerText(), /^Choose where the other range starts/);
  assert.ok(await chart.evaluate((el) => el.isConnected), 'the charts stay as they are');
  // The start's line follows what is typed, before the field is left (#432): input alone, no change.
  const start = page.locator('#compare-form [name=start]');
  assert.equal(await start.getAttribute('aria-describedby'), 'reads-as-start');
  assert.equal(await page.locator('#reads-as-start').innerText(), '');
  await start.evaluate((el) => {
    el.value = '2026-08-31T06:30';
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
  assert.match(await page.locator('#reads-as-start').innerText(), /^31 Aug 2026, 06:30 UTC$/);
  await page.selectOption('#compare-form [name=against]', 'week');
  await summary.waitFor();
  // In the address: a reload shows the same comparison.
  await page.reload();
  await page.locator('[data-compare-summary]').waitFor();
  assert.equal(await page.inputValue('#compare-form [name=against]'), 'week');

  // Two machines over the same day: the second runs 25 N above the first... except where dc1 was raised.
  await page.locator('[data-compare-mode="signals"]').click();
  await page.selectOption('#compare-form [name=a]', dc1.id);
  await page.selectOption('#compare-form [name=b]', dc2.id);
  await page.waitForFunction(() =>
    /dc2\.friction is higher by 15 N/.test(document.querySelector('[data-compare-summary]')?.textContent ?? ''),
  );
  assert.match(page.url(), /compare=signals&ca=[^&]+&cb=/);
  // Off: the card stays, the charts go.
  await page.locator('[data-compare-mode="off"]').click();
  await page.waitForSelector('[data-compare-result]', { state: 'detached' });
  assert.doesNotMatch(page.url(), /compare=/);
  assert.deepEqual(errors, []);
});

test('the data explorer: plot signals, zoom in by dragging, zoom out into buckets', async (t) => {
  const fake = createFakeApi();
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  const temp = fake.addSignal('press1.temperature', { source: 'edge:press-shop-edge', unit: '°C' });
  fake.addSignal('oven.temp', { source: 'import:oven.csv', unit: '°C' });
  // Four days of readings every five minutes, ending 2026-09-05 06:00 UTC.
  const end = Date.parse('2026-09-05T06:00:00Z');
  for (let i = 0; i < 1152; i++) {
    const at = new Date(end - i * 300_000).toISOString().replace('Z', '000Z');
    fake.samples.set(`press1.temperature|${at}`, 20 + (i % 12));
  }
  fake.samples.set('oven.temp|2026-09-05T05:00:00.000000Z', 180);
  temp.last_at = new Date(end).toISOString();
  const { page, errors } = await openPage();
  t.after(() => page.close());
  await page.goto(`${httpBase}?api=${encodeURIComponent(apiUrl)}#/signals`);
  // The Signals page links each tag to the explorer.
  await page.click('[data-signal-results] a:has-text("press1.temperature")');
  await page.waitForSelector('[data-series-note]:has-text("288 readings")'); // the day up to the latest
  assert.match(await page.locator('[data-charts] svg').first().innerHTML(), /<path data-part="line" d="M/);

  // Drag across the middle half of the chart: about half a day. In view first: the range's line
  // above it (review H-18) puts its middle near the window's foot.
  await page.locator('[data-zoom] svg').first().scrollIntoViewIfNeeded();
  const box = await page.locator('[data-zoom] svg').first().boundingBox();
  await page.mouse.move(box.x + box.width * 0.3, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.7, box.y + box.height / 2, { steps: 5 });
  await page.mouse.up();
  await page.waitForFunction(() => {
    const note = document.querySelector('[data-series-note]')?.textContent ?? '';
    const n = Number(note.replace(/[^0-9]/g, ''));
    return /readings?\b/.test(note) && n > 80 && n < 200;
  });

  // More readings than the chart's points: the API averages them.
  await page.click('[data-preset="data"]');
  await page.waitForSelector('[data-series-note]:has-text("288 readings")');
  for (let i = 0; i < 3; i++) await page.click('[data-zoom-out]'); // eight days, around the same middle
  await page.waitForSelector('[data-series-note]:has-text("1,152 readings, as")');
  assert.match(await page.locator('[data-zoom] svg').first().innerHTML(), /fill-opacity/);

  // Add a second signal from the search, then remove it.
  await page.fill('#explorer-search [name=q]', 'oven');
  await page.click('[data-explorer-found] [data-add]');
  await page.waitForSelector('[data-picked] .badge:has-text("oven.temp")');
  assert.equal(await page.locator('[data-charts] > .card').count(), 2);
  await page.click('[data-remove]:right-of(:text("oven.temp"))');
  await page.waitForFunction(() => document.querySelectorAll('[data-charts] > .card').length === 1);
  assert.deepEqual(errors, []);
});

test('the data explorer: a slow answer for an earlier range never replaces the later one’s chart', async (t) => {
  const fake = createFakeApi();
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  const temp = fake.addSignal('press1.temperature', { unit: '°C' });
  const end = Date.now();
  for (let i = 1; i <= 6000; i++)
    fake.samples.set(`press1.temperature|${new Date(end - i * 300_000).toISOString()}`, 20 + (i % 12));
  temp.last_at = new Date(end - 300_000).toISOString();
  const { page, errors } = await openPage();
  t.after(() => page.close());
  await page.goto(`${httpBase}?api=${encodeURIComponent(apiUrl)}#/explorer?signals=${temp.id}`);
  await page.waitForSelector('[data-series-note]');
  const slow = fake.holdNext('GET', /\/series/);
  await page.click('[data-preset="30d"]');
  await slow.arrived;
  await page.click('[data-preset="1h"]');
  const hour = /^1[12] readings$/;
  await page.waitForFunction(
    (said) => new RegExp(said).test(document.querySelector('[data-series-note]')?.textContent.trim() ?? ''),
    hour.source,
  );
  const answered = page.waitForResponse((r) => /\/series/.test(r.url()));
  slow.release();
  await (await answered).finished();
  await page.waitForTimeout(200); // time to draw it, were it let
  assert.match((await page.innerText('[data-series-note]')).trim(), hour);
  assert.deepEqual(errors, []);
});

test('on a wide screen, drag-zoom keeps the stretch dragged, and search text survives adding', async (t) => {
  const fake = createFakeApi();
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  const temp = fake.addSignal('press1.temperature', { unit: '°C' });
  fake.addSignal('press1.force');
  const end = Date.parse('2026-09-05T06:00:00Z');
  for (let i = 0; i < 288; i++)
    fake.samples.set(`press1.temperature|${new Date(end - i * 300_000).toISOString()}`, 20 + (i % 12));
  temp.last_at = new Date(end).toISOString();
  const { page, errors } = await openPage({ viewport: { width: 2400, height: 1000 } });
  t.after(() => page.close());
  await page.goto(`${httpBase}?api=${encodeURIComponent(apiUrl)}#/explorer`);
  await page.fill('#explorer-search [name=q]', 'press1');
  await page.click('[data-explorer-found] [data-add]:has-text("press1.temperature")');
  await page.waitForSelector('[data-series-note]:has-text("288 readings")');
  assert.equal(await page.inputValue('#explorer-search [name=q]'), 'press1'); // still there to add the next
  // Drag over the second fifth of the chart: about a fifth of the day.
  const box = await page.locator('[data-zoom] svg').first().boundingBox();
  await page.mouse.move(box.x + box.width * 0.2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.4, box.y + box.height / 2, { steps: 5 });
  await page.mouse.up();
  await page.waitForFunction(() => {
    const note = document.querySelector('[data-series-note]')?.textContent ?? '';
    const n = Number(note.replace(/[^0-9]/g, ''));
    return /readings?\b/.test(note) && n > 30 && n < 90;
  });
  assert.deepEqual(errors, []);
});

test('mapping suggestions: stage a new node, commit it, then link its tag', async (t) => {
  const fake = createFakeApi();
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  fake.commitAs(
    'maria',
    [
      {
        kind: 'addNode',
        node: { id: 'sig-oven', type: 'Signal', label: 'Oven temperature', props: { unit: '°C', tag: 'oven.temp' } },
      },
    ],
    'add oven signal',
  );
  fake.addSignal('oven.temp', { unit: '°C' });
  fake.addSignal('press1.temperature', { unit: '°C' });
  const { page, errors } = await openPage();
  t.after(() => page.close());
  await page.goto(`${httpBase}?api=${encodeURIComponent(apiUrl)}#/signals`);
  await page.click('[data-suggest]');
  await page.waitForSelector('[data-suggestion]:has-text("press1.temperature") .badge:has-text("New node")');
  // Link the tag whose node exists.
  await page.locator('[data-suggestion]', { hasText: 'oven.temp' }).locator('[data-accept]').click();
  await page.waitForSelector('#toast:has-text("Linked oven.temp")');
  await page.waitForSelector('[data-signal-results] a:has-text("Oven temperature")');
  // Stage the new node for the other; it waits on the Ontology page to be committed.
  await page.locator('[data-suggestion]', { hasText: 'press1.temperature' }).locator('[data-accept]').click();
  await page.waitForSelector('#toast:has-text("Staged press1.temperature")');
  assert.equal(await page.locator('[data-suggestion]').count(), 0);
  // Suggesting again doesn't offer it twice: it waits for the commit.
  await page.click('[data-suggest]');
  await page.waitForSelector(
    '[data-mapping-results]:has-text("Your staged change adds a node for press1.temperature")',
  );
  assert.equal(await page.locator('[data-suggestion]').count(), 0);
  await page.evaluate(() => (location.hash = '#/ontology'));
  await page.waitForSelector('#commit-form:has-text("1 uncommitted")');
  await page.fill('#commit-form [name=message]', 'add press1.temperature');
  await page.click('#commit-form button[type=submit]');
  await page.waitForSelector('#toast:has-text("Committed")');
  // Back on Signals, the tag now links to its node in one step.
  await page.evaluate(() => (location.hash = '#/signals'));
  await page.click('[data-suggest]');
  await page.waitForSelector('[data-suggestion]:has-text("press1.temperature") .badge:has-text("Link to")');
  await page.locator('[data-suggestion]').locator('[data-accept]').click();
  await page.waitForSelector('#toast:has-text("Linked press1.temperature")');
  // An event stream has no node and needs none: nothing waits, but not every tag is linked (#654).
  fake.addSignal('press1.stops', { event_kind: 'downtime' });
  await page.reload();
  await page.click('[data-suggest]');
  await page.waitForSelector('[data-mapping-results]:has-text("No tag is waiting for a node.")');
  assert.deepEqual(errors, []);
});

test('viewers browse the signal catalogue but cannot edit it', async (t) => {
  const fake = createFakeApi({ roles: { 'demo@example.com': 'viewer' } });
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  fake.addSignal('press1.temperature', { source: 'edge:press-shop-edge', unit: '°C' });
  const { page, errors } = await openPage();
  t.after(() => page.close());
  await page.goto(`${httpBase}?api=${encodeURIComponent(apiUrl)}#/signals`);
  await page.waitForSelector('[data-signal-count]:has-text("1 signal.")');
  assert.equal(await page.locator('[data-edit]').count(), 0);
  assert.equal(await page.locator('[data-check-quality]').count(), 0);
  assert.deepEqual(errors, []);
});

test('background updates never wipe what the user is typing', async (t) => {
  const fake = createFakeApi({ slowAuthConfigMs: 1500 });
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  const { page, errors } = await openPage();
  t.after(() => page.close());
  await page.goto(`${httpBase}?api=${encodeURIComponent(apiUrl)}#/settings`);
  await page.waitForSelector('#account:has-text("Checking")');
  // Edit the form while the sign-in settings are still loading...
  await page.fill('#datasource [name=apiUrl]', 'http://typed.example:9000');
  await page.check('#datasource [name=mode][value=local]');
  await page.focus('#datasource [name=apiUrl]');
  // ...then the answer arrives and the page re-renders around the edits.
  await page.waitForSelector('#account:has-text("development user")');
  assert.equal(await page.inputValue('#datasource [name=apiUrl]'), 'http://typed.example:9000');
  assert.equal(await page.locator('#datasource [name=mode][value=local]').isChecked(), true);
  assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('name')), 'apiUrl');
  assert.deepEqual(errors, []);
});

// Opens Tiles on the fake API as `email` (the development user when not given), on `route`.
async function openAs(t, apiUrl, email, route) {
  const { page, errors } = await openPage();
  t.after(() => page.close());
  if (email) {
    await page.goto(`${httpBase}?api=${encodeURIComponent(apiUrl)}#/settings`);
    // Settled: signed in and the site loaded (each re-renders the page, which would put the old email
    // back mid-typing, and this would quietly stay the default engineer).
    await page.waitForSelector('#account:has-text("development user")');
    await page.waitForSelector('#notifications');
    await page.fill('#profile [name=email]', email);
    await page.click('#profile button[type=submit]');
    await page.waitForSelector('#toast:has-text("Profile saved")');
    await page.waitForSelector(`#user:has-text("${email}")`);
    await page.evaluate((r) => (location.hash = r), `#/${route}`);
  } else await page.goto(`${httpBase}?api=${encodeURIComponent(apiUrl)}#/${route}`);
  return { page, errors };
}

test('change reviews: request a review, reject it, rework it, approve it', async (t) => {
  const fake = createFakeApi();
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  fake.commitAs(
    'maria',
    [{ kind: 'addNode', node: { id: 'line-1', type: 'Line', label: 'Line 1', props: {} } }],
    'add line 1',
  );
  const b = await openAs(t, apiUrl, 'eng2@example.com', 'reviews'); // a member, so A can ask them
  await b.page.waitForSelector('[data-review-list]:has-text("Nothing waits for a review")');
  fake.requireReview();

  const a = await openAs(t, apiUrl, null, 'ontology');
  await a.page.waitForSelector('.source-bar:has-text("Every change needs a review")');
  await a.page.fill('#node-form [name=label]', 'Alarm stream DC-02');
  await a.page.selectOption('#node-form [name=type]', 'Signal');
  await a.page.focus('#node-form [name=from]'); // its options come as it is first used (U3.07)
  await a.page.selectOption('#node-form [name=from]', 'line-1');
  // The data model has no relationship from a Line to a Signal: one is chosen (#432).
  await a.page.selectOption('#node-form [name=rel]', 'contains');
  await a.page.click('#node-form button');
  await a.page.waitForSelector('#commit-form');
  // The site requires a review: there is no Commit, only Request review.
  assert.equal(await a.page.locator('#commit-form [value=commit]').count(), 0);
  await a.page.fill('#commit-form [name=message]', 'add alarms node');
  await a.page.selectOption('#commit-form [name=reviewer]', 'eng2@example.com');
  await refusedOn(a.page, fake, '#commit-form', 'POST', /\/ontology\/reviews$/, 'reviewer_id', 'reviewer');
  await a.page.press('#commit-form [name=message]', 'Enter');
  // The request is named, the page says where it waits, and the toast opens it (review H-09).
  await a.page.waitForSelector('#toast:has-text("Sent change request #1 for review")');
  assert.equal(await a.page.locator('#commit-form').count(), 0);
  await a.page.waitForSelector('[data-waiting]:has-text("Change request #1 waits for review: add alarms node")');
  assert.equal(await a.page.locator('[data-waiting] a[href="#/reviews/1"]').count(), 1);
  await a.page.click('#toast [data-toast-action]:has-text("Open")');
  await a.page.waitForFunction(() => location.hash === '#/reviews/1');
  await a.page.waitForSelector('[data-review-detail]:has-text("#1 add alarms node")');
  await a.page.goBack(); // to the ontology, where the line still names it
  await a.page.waitForSelector('[data-waiting]:has-text("Change request #1 waits for review")');

  // B reads the diff and rejects it, saying why.
  await b.page.click('[data-state=closed]');
  await b.page.click('[data-state=open]');
  await b.page.click('[data-review="1"]');
  await b.page.waitForSelector('[data-review-detail]:has-text("#1 add alarms node")');
  const diff = await b.page.locator('.review-diff').innerText();
  assert.match(diff, /\+ Signal “Alarm stream DC-02”/);
  assert.match(diff, /\+ Line 1 —contains→ Alarm stream DC-02/);
  await b.page.click('[data-act=reject]');
  await b.page.waitForSelector('#toast:has-text("Say why you reject it")');
  await b.page.fill('#review-form textarea', 'Call it Alarms DC-02');
  await b.page.click('[data-act=reject]');
  await b.page.waitForSelector('#toast:has-text("#1 rejected")');
  await b.page.waitForSelector('[data-review-detail] .comment:has-text("Call it Alarms DC-02")');

  // A takes it back into their staged changes, fixes it and sends it again.
  await a.page.evaluate(() => (location.hash = '#/reviews'));
  await a.page.click('[data-state=closed]');
  await a.page.click('[data-review="1"]');
  await a.page.waitForSelector('[data-review-detail]:has-text("Call it Alarms DC-02")');
  assert.equal(await a.page.locator('[data-act=approve]').count(), 0); // not your own
  await a.page.click('[data-act=rework]');
  await a.page.waitForSelector('#commit-form:has-text("2 uncommitted")');
  await a.page.waitForSelector('[data-waiting]', { state: 'detached' }); // #1 no longer waits
  await a.page.click('[data-node="signal-alarm-stream-dc-02"]');
  await a.page.fill('#prop-form [name=key]', 'name');
  await a.page.fill('#prop-form [name=value]', 'Alarms DC-02');
  await a.page.click('#prop-form button');
  await a.page.waitForSelector('#commit-form:has-text("3 uncommitted")');
  await a.page.fill('#commit-form [name=message]', 'add alarms node, named');
  await a.page.click('[data-request-review]');
  await a.page.waitForSelector('#toast:has-text("Sent change request #2 for review")');
  await a.page.waitForSelector('[data-waiting]:has-text("Change request #2 waits for review")');

  // B approves it: it is committed, with A as author and B as reviewer.
  await b.page.click('[data-state=closed]');
  await b.page.click('[data-state=open]');
  await b.page.click('[data-review="2"]');
  await b.page.waitForSelector('[data-review-detail]:has-text("#2 add alarms node, named")');
  assert.match(await b.page.locator('.review-diff').innerText(), /\+ Alarm stream DC-02 · name = “Alarms DC-02”/);
  await b.page.fill('#review-form textarea', 'Good');
  await b.page.click('[data-act=approve]');
  await b.page.waitForSelector('#toast:has-text("#2 approved and committed")');
  // A's page asks again when its tab is shown: #2 no longer waits.
  assert.equal(await a.page.locator('[data-waiting]:has-text("Change request #2")').count(), 1);
  await a.page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await a.page.waitForSelector('[data-waiting]', { state: 'detached' });
  await b.page.click('[data-history]');
  await placed(b.page, '#/ontology?tab=history', 'Home › Ontology builder'); // (U1.06)
  await b.page.waitForSelector('.commit:has-text("add alarms node, named")');
  assert.match(await b.page.locator('.commit').first().innerText(), /demo · approved by eng2/);
  // Reverting it goes through a review too.
  assert.equal(await b.page.locator('[data-revert]').first().innerText(), 'Request revert');
  await b.page.locator('[data-revert]').first().click();
  await b.page.waitForSelector('#toast:has-text("Sent the revert as change request #3 for review")');

  assert.deepEqual(
    [...a.errors, ...b.errors].filter((e) => !/422/.test(e)),
    [],
  );
});

test('site admins require reviews; then nobody commits directly', async (t) => {
  const fake = createFakeApi({ roles: { 'demo@example.com': 'admin' } });
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  fake.stageAs('demo@example.com', [{ kind: 'addNode', node: { id: 'm', type: 'Machine', label: 'M', props: {} } }]);
  const { page, errors } = await openAs(t, apiUrl, null, 'reviews');
  await page.check('[data-policy]');
  await page.waitForSelector('#toast:has-text("Every change now needs a review")');
  await page.evaluate(() => (location.hash = '#/ontology'));
  await page.waitForSelector('#commit-form');
  assert.equal(await page.locator('#commit-form [value=commit]').count(), 0);
  await page.evaluate(() => (location.hash = '#/reviews'));
  await page.uncheck('[data-policy]');
  await page.waitForSelector('#toast:has-text("Reviews are optional again")');
  await page.evaluate(() => (location.hash = '#/ontology'));
  await page.waitForSelector('#commit-form [value=commit]');
  assert.deepEqual(errors, []);
});

test('in local mode the reviews page explains that reviews need the Tiles API', async (t) => {
  const { page, errors } = await openPage();
  t.after(() => page.close());
  await page.goto(`${httpBase}#/reviews`);
  await page.waitForSelector('#view:has-text("they need the Tiles API")');
  assert.deepEqual(errors, []);
});

test("coming back to change reviews shows others' new requests; a revert request is withdrawn, not staged", async (t) => {
  const fake = createFakeApi();
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  fake.commitAs(
    'maria',
    [{ kind: 'addNode', node: { id: 'line-1', type: 'Line', label: 'Line 1', props: {} } }],
    'add line 1',
  );
  const { page, errors } = await openAs(t, apiUrl, null, 'reviews');
  await page.waitForSelector('[data-review-list]:has-text("Nothing waits for a review")');
  await page.evaluate(() => (location.hash = '#/ontology'));
  await page.waitForSelector('.source-bar');
  fake.requestReviewAs(
    'maria@example.com',
    [{ kind: 'addNode', node: { id: 'm', type: 'Machine', label: 'Press 2', props: {} } }],
    'add press 2',
  );
  await page.evaluate(() => (location.hash = '#/reviews'));
  await page.waitForSelector('[data-review="1"]:has-text("add press 2")');

  // Ask to revert a commit, then think better of it.
  await page.evaluate(() => (location.hash = '#/ontology'));
  await page.click('[data-tab=history]');
  fake.requireReview();
  await page.click('[data-refresh]');
  await page.waitForSelector('[data-revert]:has-text("Request revert")');
  await page.locator('[data-revert]').first().click();
  await page.waitForSelector('#toast:has-text("Sent the revert as change request #2 for review")');
  await page.evaluate(() => (location.hash = '#/reviews'));
  await page.click('[data-review="2"]');
  await page.waitForSelector('[data-review-detail]:has-text(\'#2 Revert "add line 1"\')');
  await page.click('[data-act=rework]:has-text("Withdraw")');
  await page.waitForSelector('#toast:has-text("#2 withdrawn")');
  await page.evaluate(() => (location.hash = '#/ontology'));
  await page.waitForSelector('.source-bar');
  assert.equal(await page.locator('#commit-form').count(), 0); // nothing staged
  assert.deepEqual(errors, []);
});

test('ontology export as JSON and CSV, and import of a file as staged changes', async (t) => {
  const fake = createFakeApi();
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  fake.commitAs(
    'maria',
    [
      { kind: 'addNode', node: { id: 'line-1', type: 'Line', label: 'Line 1', props: {} } },
      { kind: 'addNode', node: { id: 'old', type: 'Document', label: 'Old manual', props: {} } },
    ],
    'add line 1',
  );
  const { page, errors } = await openAs(t, apiUrl, null, 'ontology');
  await page.waitForSelector('[data-export=json]');
  const saved = async (format) => {
    const [file] = await Promise.all([page.waitForEvent('download'), page.click(`[data-export=${format}]`)]);
    assert.equal(file.suggestedFilename(), `plant-1-ontology.${format}`);
    const chunks = [];
    for await (const chunk of await file.createReadStream()) chunks.push(chunk);
    return Buffer.concat(chunks).toString('utf8');
  };
  const json = JSON.parse(await saved('json'));
  assert.deepEqual(
    json.nodes.map((n) => n.id),
    ['line-1', 'old'],
  );
  assert.match(await saved('csv'), /^kind,id,type,label,from,rel,to\nnode,line-1,Line,Line 1,,,\n/);

  // Import a file: a new machine on line 1 and a property on the line.
  const file = {
    nodes: [
      { id: 'line-1', type: 'Line', label: 'Line 1', props: { shift: 'A' } },
      { id: 'press-2', type: 'Machine', label: 'Press 2', props: { vendor: 'Acme' } },
    ],
    edges: [{ id: 'line-1-contains-press-2', from: 'line-1', rel: 'contains', to: 'press-2' }],
  };
  const upload = (name, content) =>
    page.setInputFiles('[data-import-file]', { name, mimeType: 'application/json', buffer: Buffer.from(content) });
  await upload('plant.json', JSON.stringify(file));
  await page.waitForSelector('[data-import-summary]');
  assert.equal(
    await page.locator('[data-import-summary]').innerText(),
    '1 new node, 1 property set, 1 new relationship.',
  );
  assert.match(await page.locator('#import-card .review-diff').innerText(), /\+ Machine “Press 2”/);
  // Replace would also remove what the file doesn't have.
  await page.selectOption('[data-import-mode]', 'replace');
  await page.waitForSelector('[data-import-summary]:has-text("1 node removed")');
  await page.selectOption('[data-import-mode]', 'merge');
  await page.waitForSelector('[data-import-summary]:not(:has-text("removed"))');
  // Someone commits after the preview: staging is refused and the preview shows the new plan.
  fake.commitAs('maria', [{ kind: 'setProp', id: 'line-1', key: 'shift', value: 'A' }], 'shift A');
  await page.click('[data-import-stage]');
  await page.waitForSelector('#toast:has-text("changed since the preview")');
  await page.waitForSelector('[data-import-summary]:has-text("1 new node, 1 new relationship.")');
  await page.click('[data-import-stage]');
  await page.waitForSelector('#toast:has-text("Staged the changes from plant.json")');
  await page.waitForSelector('#commit-form:has-text("2 uncommitted")');
  assert.equal(await page.locator('#import-card').count(), 0);
  assert.equal(await page.locator('[data-import-file]').isDisabled(), true); // staged changes first

  // A file that can't be imported says why, and nothing is staged.
  await page.click('[data-discard]');
  await page.waitForSelector('#toast:has-text("Changes discarded")');
  await upload('bad.json', JSON.stringify({ nodes: [{ id: 'line-1', type: 'Line', label: 'Line One' }] }));
  await page.waitForSelector('#toast:has-text("rename it by hand")');
  assert.equal(await page.locator('#import-card').count(), 0);
  assert.deepEqual(
    errors.filter((e) => !/status of (409|422)/.test(e)), // the browser logs the refused imports
    [],
  );
});

test('a 2,000-node ontology: folded, zoomed, panned and searched on the canvas', async (t) => {
  const fake = createFakeApi();
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  fake.commitAs('maria', largePlantOps(), 'import the big plant');
  const { page, errors } = await openPage({ viewport: { width: 1600, height: 1000 } });
  t.after(() => page.close());
  const started = Date.now();
  await page.goto(`${httpBase}?api=${encodeURIComponent(apiUrl)}#/ontology`);
  // Large ontologies open with each PLC's signals folded into it.
  await page.waitForSelector('.statusbar:has-text("Nodes: 2069 (277 shown)")');
  assert.ok(Date.now() - started < 8000, `opened in ${Date.now() - started} ms`);
  assert.equal(await page.locator('[data-fold-level]').inputValue(), 'PLC');
  assert.equal(await page.locator('[data-node="wc1-line1-m1-plc"] .fold').textContent(), '+14');
  const viewBox = async () => (await page.getAttribute('svg[data-canvas]', 'viewBox')).split(' ').map(Number);

  // Wheel zooms in where the pointer is; dragging moves the view and selects nothing.
  const box = await page.locator('svg[data-canvas]').boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  const before = await viewBox();
  await page.mouse.wheel(0, -600);
  const zoomed = await viewBox();
  assert.ok(zoomed[2] < before[2] / 2, `zoomed in: ${before} → ${zoomed}`);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 - 200, box.y + box.height / 2 - 100, { steps: 5 });
  await page.mouse.up();
  const panned = await viewBox();
  assert.ok(panned[0] > zoomed[0] && panned[1] > zoomed[1], `panned: ${zoomed} → ${panned}`);
  assert.ok(Math.abs(panned[2] - zoomed[2]) < 0.01, 'panning keeps the zoom'); // view boxes are 32-bit floats
  assert.equal(await page.locator('#inspector [data-deselect]').count(), 0); // no node selected

  // Zoomed in, opening a PLC keeps it in view, though every PLC moves (columns get a row longer).
  const inView = async (id) => {
    const node = await page.locator(`[data-node="${id}"]`).boundingBox();
    const area = await page.locator('svg[data-canvas]').boundingBox();
    const [cx, cy] = [node.x + node.width / 2, node.y + node.height / 2]; // its centre is on screen
    return cx >= area.x && cx <= area.x + area.width && cy >= area.y && cy <= area.y + area.height;
  };
  await page.click('[data-zoom=fit]');
  const plc = await page.locator('[data-node="wc4-line4-m8-plc"]').boundingBox();
  await page.mouse.move(plc.x + plc.width / 2, plc.y + plc.height / 2);
  await page.mouse.wheel(0, -900);
  assert.ok(await inView('wc4-line4-m8-plc'));
  await page.dblclick('[data-node="wc4-line4-m8-plc"]');
  await page.waitForSelector('.statusbar:has-text("(291 shown)")');
  assert.ok(await inView('wc4-line4-m8-plc'), 'the opened PLC is still in view');

  // Search reaches a folded signal: its PLC opens, it is selected and brought into view.
  await page.fill('[data-onto-search]', 'signal 2.3.4.5');
  await page.waitForSelector('[data-search-count]:has-text("found (")'); // folded away so far
  await page.press('[data-onto-search]', 'Enter');
  await page.waitForSelector('#inspector h2:has-text("Signal 2.3.4.5")');
  await page.waitForSelector('[data-node="wc2-line3-m4-plc-s5"].sel.match');
  const centred = await viewBox();
  assert.ok(centred[2] <= 1400);
  assert.equal(await page.locator('[data-onto-search]').evaluate((el) => el === document.activeElement), true);
  await page.waitForSelector('.statusbar:has-text("(305 shown)")'); // that PLC's 14 signals opened too

  // Fold levels, and double-click to open one node.
  await page.selectOption('[data-fold-level]', 'Line');
  await page.waitForSelector('.statusbar:has-text("(21 shown)")');
  // The badge counts all a line holds: 8 machines, their PLCs and 112 signals.
  assert.equal(await page.locator('[data-node="wc1-line1"] .fold').textContent(), '+128');
  // A node's and a relationship's tooltip is made when it is first pointed at.
  const line = page.locator('[data-node="wc1-line1"]');
  assert.equal(await line.locator(':scope > title').count(), 0);
  await line.hover();
  assert.match(await line.locator(':scope > title').textContent(), /^Line: .* \(128 folded/);
  const edge = page.locator('svg[data-canvas] path.edge').first();
  await edge.dispatchEvent('pointerover');
  assert.match(await edge.locator('title').textContent(), / —\w+→ /);
  await page.dblclick('[data-node="wc1-line1"]');
  // Only the line was folded: its 8 machines, their PLCs and the PLCs' 112 signals show.
  await page.waitForSelector('.statusbar:has-text("(149 shown)")');
  await page.selectOption('[data-fold-level]', '');
  await page.waitForSelector('.statusbar:has-text("Nodes: 2069")');
  assert.equal(await page.locator('.statusbar:has-text("shown")').count(), 0);
  assert.equal(await page.locator('svg[data-canvas] [data-node]').count(), 2069);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  assert.ok(overflow <= 0, `page scrolls sideways by ${overflow}px`);
  assert.deepEqual(errors, []);
});

// A friction signal that climbs out of its band an hour ago, and a second warning that is over.
// This browser's plant made someone's own (#654): a line added to the demo's in the site wizard.
async function ownPlant(page) {
  await page.goto(`${httpBase}#/onboarding`);
  await page.click('button[data-step="outline"]');
  await page.fill('#outline [name=line]', 'Line of mine');
  await page.fill('#outline [name=machines]', 'Press of mine');
  await page.click('#outline button[type=submit]');
  await page.waitForSelector('#toast:has-text("Line of mine added to the ontology")');
}

function raiseFrictionWarnings(fake) {
  const now = Date.now();
  const minute = 60_000;
  const at = (m) => new Date(now - m * minute).toISOString();
  const readings = Array.from({ length: 240 }, (_, i) => {
    const m = 240 - i; // minutes ago
    return { at: at(m), value: m > 60 ? 1800 + 30 * Math.sin(i) : 2400 + (60 - m) * 20 };
  });
  const out = fake.raiseWarning('dc1.friction', readings, {
    started_at: at(57),
    last_at: at(1),
    peak: 3580,
    baseline: 1800,
    threshold: 2200,
    readings: 57,
  });
  const over = fake.raiseWarning('dc2.friction', [], {
    started_at: at(600),
    last_at: at(590),
    ended_at: at(589),
    peak: 2600,
    baseline: 1800,
    threshold: 2300,
    readings: 11,
  });
  return { out, over };
}

test('a warning shows its similar past warnings, how they ended and what followed, and batch tables to correlate (T10.02)', async (t) => {
  const fake = createFakeApi();
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  const { out } = raiseFrictionWarnings(fake);
  const day = 86_400_000;
  const before = fake.raiseWarning('dc1.friction', [], {
    started_at: new Date(Date.now() - 3 * day).toISOString(),
    last_at: new Date(Date.now() - 3 * day + 600_000).toISOString(),
    ended_at: new Date(Date.now() - 3 * day + 660_000).toISOString(),
    peak: 3400,
    baseline: 1800,
    threshold: 2200,
    readings: 10,
    resolved_at: new Date(Date.now() - 2 * day).toISOString(),
    outcome: 'true_alarm',
    resolution_note: 'Plunger seized',
  });
  fake.setSimilar({
    followed: { [before]: { kind: 'downtime', code: 'DT-SEIZURE', at: new Date().toISOString(), hours_after: 2.5 } },
    datasets: [{ id: 'ds-1', name: 'DC-01 batches', why: 'name', matched: 'DC-01' }],
  });
  fake.failNext('GET', /\/warnings\/[^/]+\/similar$/, 503, 'Tiles is restarting');
  const { page, errors } = await openAs(t, apiUrl, null, 'warnings');
  await page.evaluate((id) => (location.hash = `#/warnings?show=all&warning=${id}`), out);
  // A failed look-up says so, and Refresh asks again.
  await page.waitForSelector('[data-similar] p:has-text("couldn’t be loaded")');
  await page.click('[data-refresh-warnings]');
  await page.waitForSelector('[data-similar] table');
  assert.match(
    await page.locator('[data-similar] > p').first().innerText(),
    /1 similar warning, a true alarm; an event followed it\./,
  );
  const row = await page.locator('[data-similar] tbody tr').innerText();
  assert.match(
    row,
    /dc1-friction-detector dc1\.friction\s+90%\s+True alarm · Plunger seized\s+Stop DT-SEIZURE 2 h 30 min later/,
  );
  assert.equal(await page.getAttribute('[data-similar] tbody a', 'href'), `#/warnings?show=all&warning=${before}`);
  // The batch table that names the machine opens in the correlation finder.
  const open = page.locator('[data-similar] a:has-text("Open DC-01 batches")');
  assert.equal(await open.getAttribute('href'), '#/correlate?dataset=ds-1');
  // The past warning opens in its place, with nothing earlier like it (and no batch table, here).
  fake.setSimilar({});
  await page.click('[data-similar] tbody a');
  await page.waitForSelector('[data-similar] p:has-text("No earlier warning on this signal, detector or machine.")');
  assert.match(await page.locator('[data-similar]').innerText(), /No batch table names dc1\.friction yet\./);
  assert.deepEqual(
    errors.filter((e) => !/status of 503/.test(e)), // the browser logs the failed request
    [],
  );
});

test('a warning drafts a work order that someone else approves, exports as CSV and closes (T9.02)', async (t) => {
  const fake = createFakeApi();
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  const { out } = raiseFrictionWarnings(fake);
  const a = await openAs(t, apiUrl, null, 'warnings');
  await a.page.evaluate((id) => (location.hash = `#/warnings?show=all&warning=${id}`), out);
  await a.page.click('[data-draft-work-order]');
  await a.page.waitForSelector('#work-order-form');
  assert.match(a.page.url(), /#\/work-orders\?from=warning&id=/);
  assert.equal(
    await a.page.inputValue('#work-order-form [name=title]'),
    'Check dc1.friction (dc1-friction-detector warned)',
  );
  await a.page.fill('#work-order-form [name=description]', 'Friction up; check the plunger tip');
  await a.page.selectOption('#work-order-form [name=priority]', 'high');
  await a.page.click('#work-order-form button[type=submit]');
  await a.page.waitForSelector('[data-work-orders] tbody tr[data-key="1"]');
  assert.equal(await a.page.locator('#work-order-form').count(), 0);
  const row = await a.page.locator('[data-work-orders] tbody tr').innerText();
  assert.match(row, /Check dc1\.friction[\s\S]*From a warning on dc1\.friction[\s\S]*High[\s\S]*Draft/);
  assert.match(row, /You drafted it: someone else approves it\./);
  assert.equal(await a.page.locator('[data-work-order-act=approve]').count(), 0); // not its drafter
  assert.deepEqual(
    [fake.workOrders[0].source, fake.workOrders[0].warning_id, fake.workOrders[0].priority],
    ['warning', out, 'high'],
  );
  // Another engineer approves it, exports it and closes it.
  const b = await openAs(t, apiUrl, 'eng2@example.com', 'work-orders');
  await b.page.click('[data-work-order-act=approve]');
  await b.page.waitForSelector('[data-work-orders] tbody tr:has-text("Approved by eng2")');
  const [file] = await Promise.all([b.page.waitForEvent('download'), b.page.click('[data-work-orders-export]')]);
  assert.equal(file.suggestedFilename(), 'tiles-work-orders-1.csv');
  await b.page.waitForSelector('[data-work-orders] tbody tr:has-text("In tiles-work-orders-1.csv")');
  // A lost download comes again.
  const [again] = await Promise.all([b.page.waitForEvent('download'), b.page.click('[data-work-orders-again]')]);
  assert.equal(again.suggestedFilename(), 'tiles-work-orders-1.csv');
  assert.equal(await b.page.getAttribute('[data-work-order-act=done]', 'aria-label'), 'Mark work order 1 done');
  await b.page.click('[data-work-order-act=done]');
  await b.page.waitForSelector('[data-work-orders]:has-text("No work orders here")');
  await b.page.click('[data-work-orders-show=done]');
  await b.page.waitForSelector('[data-work-orders] tbody tr:has-text("Closed")');
  assert.equal(fake.workOrders[0].outcome, 'done');
  assert.deepEqual([...a.errors, ...b.errors], []);
});

// As many work orders by someone else, as the fake API keeps them, the first ones long ago.
const manyOrders = (fake, count) => {
  for (let number = 1; number <= count; number++)
    fake.workOrders.push({
      ...{ number, source: 'manual', warning_id: null, warning_tag: null, warning_started_at: null },
      ...{ signal_id: null, signal_tag: null, asset: 'DC-01', title: `Look at part ${number}`, description: '' },
      ...{ priority: 'medium', due_at: null, status: 'draft', drafted_by: 'eng2', drafted_by_id: 'someone-else' },
      ...{ drafted_at: '2026-10-01T08:00:00Z', approved_by: null, approved_at: null, exported_at: null },
      ...{ export_ref: null, outcome: null, outcome_note: '', closed_at: null },
    });
};
for (const [where, viewport, reducedMotion] of [
  ['a desktop', { width: 1280, height: 800 }, 'reduce'],
  ['a phone', { width: 390, height: 844 }, 'reduce'],
  ['a desktop with motion', { width: 1280, height: 800 }, 'no-preference'],
  ['a phone with motion', { width: 390, height: 844 }, 'no-preference'],
])
  test(`acting on one of forty work orders keeps the list, the place and the focus (on ${where}, #654)`, async (t) => {
    const fake = createFakeApi();
    const apiUrl = await fake.listen();
    t.after(() => fake.close());
    manyOrders(fake, 40);
    const { page, errors } = await openAs(t, apiUrl, null, 'work-orders');
    await page.setViewportSize(viewport);
    await page.emulateMedia({ reducedMotion });
    const row = (n) => page.locator(`[data-work-orders] tr[data-key="${n}"]`);
    const focused = () => page.evaluate(() => document.activeElement?.closest('tr')?.dataset.key ?? null);
    const top = async (n) => (await row(n).boundingBox()).y;
    await row(15).locator('[data-work-order-act=approve]').focus();
    await row(15).evaluate((el) => el.scrollIntoView({ block: 'center' }));
    const was = await top(15);
    assert.ok((await page.evaluate(() => scrollY)) > 300);
    // Nothing is taken away while the list is read again.
    await page.evaluate(() => {
      window.fewest = 40;
      new MutationObserver(() => {
        window.fewest = Math.min(window.fewest, document.querySelectorAll('[data-work-orders] tbody tr').length);
      }).observe(document.querySelector('#view'), { childList: true, subtree: true });
    });
    fake.slowNext('GET', /\/work-orders$/, 400);
    const read = page.waitForResponse((r) => /\/work-orders\?/.test(r.url()));
    await page.keyboard.press('Enter');
    await row(15).locator('.badge:text-is("Approved")').waitFor();
    assert.equal(await focused(), '15');
    await read;
    await page.waitForTimeout(200);
    assert.ok(Math.abs((await top(15)) - was) < 2, `${await top(15)}, not ${was}`);
    assert.equal(await focused(), '15');
    assert.equal(await page.evaluate(() => window.fewest), 40);
    // One that leaves the list hands the focus to the next, which takes its place.
    await row(15).locator('[data-work-order-act=done]').click();
    await row(15).waitFor({ state: 'detached' });
    assert.equal(await focused(), '14');
    assert.ok(Math.abs((await top(14)) - was) < 2, `${await top(14)}, not ${was}`);
    // So does one cancelled, and one approved under Draft.
    await row(14).locator('[data-work-order-act=cancel]').click();
    await page.click('dialog[open] .btn.destructive, [role=alertdialog] .btn.destructive');
    await row(14).waitFor({ state: 'detached' });
    assert.equal(await focused(), '13');
    assert.ok(Math.abs((await top(13)) - was) < 2, `${await top(13)}, not ${was}`);
    await page.click('[data-work-orders-show=draft]');
    await page.waitForSelector('[data-work-orders-show=draft][aria-pressed=true]');
    await row(13).locator('[data-work-order-act=approve]').focus();
    await row(13).evaluate((el) => el.scrollIntoView({ block: 'center' }));
    const then = await top(13);
    await page.keyboard.press('Enter');
    await row(13).waitFor({ state: 'detached' });
    assert.equal(await focused(), '12');
    assert.ok(Math.abs((await top(12)) - then) < 2, `${await top(12)}, not ${then}`);
    // Someone who has gone on elsewhere before the answer stays there.
    fake.slowNext('POST', /\/work-orders\/12\/approve$/, 400);
    await page.keyboard.press('Tab');
    await row(12).locator('[data-work-order-act=approve]').click();
    await page.focus('[data-work-orders-show=draft]');
    await row(12).waitFor({ state: 'detached' });
    await settled(page);
    assert.equal(await page.evaluate(() => document.activeElement.dataset.workOrdersShow), 'draft');
    // One drafted is shown, wherever its form was.
    await page.evaluate(() => scrollTo(0, 0));
    await page.click('[data-draft-manual]');
    await page.fill('#work-order-form [name=title]', 'Grease the press');
    await page.click('#work-order-form button[type=submit]');
    await row(41).waitFor();
    assert.equal(await focused(), '41');
    const box = await row(41).boundingBox();
    assert.ok(box.y >= 52 && box.y < viewport.height, `${box.y}`);
    assert.deepEqual(errors, []);
  });

test('a work order acted on keeps its place where its new words make the rows above it taller (#654)', async (t) => {
  const fake = createFakeApi();
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  manyOrders(fake, 40);
  for (const o of fake.workOrders)
    Object.assign(o, { title: `Look at the spray head and its valves on part ${o.number}`, drafted_by: 'e' });
  const { page } = await openAs(t, apiUrl, null, 'work-orders');
  await page.setViewportSize({ width: 1024, height: 800 });
  // Safari keeps no place by itself.
  await page.addStyleTag({ content: '* { overflow-anchor: none !important; }' });
  const row = page.locator('[data-work-orders] tr[data-key="5"]');
  await row.evaluate((el) => el.scrollIntoView({ block: 'center' }));
  // Where it is on the page, and on the screen.
  const at = () => row.evaluate((el) => [el.getBoundingClientRect().top + scrollY, el.getBoundingClientRect().top]);
  const [was, seen] = await at();
  await page.route(/\/work-orders\/5\/approve$/, async (route) => {
    const response = await route.fetch();
    fake.workOrders[4].approved_by = 'Maintenance-planning-of-the-whole-site';
    await route.fulfill({
      response,
      json: { ...(await response.json()), approved_by: fake.workOrders[4].approved_by },
    });
  });
  await row.locator('[data-work-order-act=approve]').click();
  await row.locator('.badge:text-is("Approved")').waitFor();
  await settled(page);
  const [now, sees] = await at();
  assert.ok(now > was + 20, `the rows above stayed as tall: ${was}, ${now}`);
  assert.ok(Math.abs(sees - seen) < 2, `${seen}, ${sees}`);
  // Gone from the list, with motion on: the rows above are as low again, and the next one is where it was.
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await row.locator('[data-work-order-act=done]').click();
  await row.waitFor({ state: 'detached' });
  await settled(page);
  const next = await page
    .locator('[data-work-orders] tr[data-key="4"]')
    .evaluate((el) => [el.getBoundingClientRect().top + scrollY, el.getBoundingClientRect().top]);
  assert.ok(next[0] < now - 20, `the rows above stayed as tall: ${now}, ${next[0]}`);
  assert.ok(Math.abs(next[1] - seen) < 2, `${seen}, ${next[1]}`);
});

test('a list of work orders that answers after the page was left isn’t shown on the next visit (#654)', async (t) => {
  const fake = createFakeApi();
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  manyOrders(fake, 1);
  const { page } = await openAs(t, apiUrl, null, 'glossary');
  const go = (id) => page.evaluate((to) => (location.hash = `#/${to}`), id);
  const held = await holdAnswer(t, page, '/work-orders');
  await go('work-orders');
  await held.taken();
  await go('glossary');
  await page.waitForSelector('#view h1:has-text("Glossary")');
  held.deliver();
  await settled(page);
  manyOrders(fake, 1);
  fake.workOrders[1].number = 2;
  await go('work-orders');
  await page.waitForSelector('[data-work-orders] tr[data-key="2"]');
  // Nor is what an action on it answers: the next visit reads the list itself.
  const acted = await holdAnswer(t, page, '/work-orders/2/approve', 'POST');
  await page.click('[data-work-orders] tr[data-key="2"] [data-work-order-act=approve]');
  await acted.taken();
  await go('glossary');
  await page.waitForSelector('#view h1:has-text("Glossary")');
  acted.deliver();
  await settled(page);
  fake.workOrders.length = 0;
  await go('work-orders');
  await page.waitForSelector('[data-work-orders]:has-text("No work orders here")');
});

test('what is answered after its page was left doesn’t move the next visit (#654)', async (t) => {
  const fake = createFakeApi();
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  manyOrders(fake, 40);
  const { page } = await openAs(t, apiUrl, null, 'work-orders');
  const go = (id) => page.evaluate((to) => (location.hash = `#/${to}`), id);
  const away = async () => {
    await go('glossary');
    await page.waitForSelector('#view h1:has-text("Glossary")');
  };
  const atTop = async (why) => {
    await page.waitForTimeout(300); // longer than the list takes to be read and drawn
    assert.ok((await page.evaluate(() => scrollY)) < 5, why);
    assert.equal(await page.evaluate(() => document.activeElement?.tagName), 'H1', why);
  };
  const row = (n) => page.locator(`[data-work-orders] tr[data-key="${n}"]`);
  // Approved: answered while away, and answered once back.
  for (const [n, back] of [
    [5, false],
    [6, true],
  ]) {
    await row(n).waitFor();
    const held = await holdAnswer(t, page, `/work-orders/${n}/approve`, 'POST');
    await row(n).locator('[data-work-order-act=approve]').click();
    await held.taken();
    await away();
    if (!back) {
      held.deliver();
      await settled(page);
    }
    await go('work-orders');
    await row(n).waitFor();
    if (back) held.deliver();
    await row(n).locator('.badge:text-is("Approved")').waitFor();
    await atTop(`approved, back: ${back}`);
  }
  // Drafted: the filter chosen stays too, and a draft begun meanwhile.
  await page.click('[data-work-orders-show=all]');
  await page.click('[data-draft-manual]');
  await page.fill('#work-order-form [name=title]', 'Grease the press');
  const held = await holdAnswer(t, page, '/work-orders', 'POST');
  await page.click('#work-order-form button[type=submit]');
  await held.taken();
  await away();
  await go('work-orders');
  await page.click('[data-draft-manual]');
  await page.fill('#work-order-form [name=title]', 'Another');
  held.deliver();
  await row(41).waitFor();
  assert.equal(await page.inputValue('#work-order-form [name=title]'), 'Another');
  assert.equal(await page.locator('[data-work-orders-show=all][aria-pressed=true]').count(), 1);
  assert.ok((await page.evaluate(() => scrollY)) < 5);
});

test('a year of more than four figures is refused on the form (#654)', async (t) => {
  const fake = createFakeApi();
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  const { page } = await openAs(t, apiUrl, null, 'work-orders');
  await page.click('[data-draft-manual]');
  await page.fill('#work-order-form [name=title]', 'Grease the press');
  await page.evaluate(() => (document.querySelector('#work-order-form [name=due]').value = '12026-01-02T03:04'));
  await page.click('#work-order-form button[type=submit]');
  await page.waitForSelector('#work-order-form [name=due][aria-invalid=true]');
  assert.equal(fake.workOrders.length, 0);
});

test('a draft left unsent is gone on the next visit (#654)', async (t) => {
  const fake = createFakeApi();
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  const { page } = await openAs(t, apiUrl, null, 'work-orders');
  const go = (id) => page.evaluate((to) => (location.hash = `#/${to}`), id);
  for (const way of ['by hand', 'from a link']) {
    if (way === 'by hand') await page.click('[data-draft-manual]');
    else await go('work-orders?from=warning&id=gone&title=Look');
    await page.fill('#work-order-form [name=title]', 'Grease the press');
    await go('glossary');
    await page.waitForSelector('#view h1:has-text("Glossary")');
    await go('work-orders');
    await page.waitForSelector('[data-work-orders]:has-text("No work orders here")');
    assert.equal(await page.locator('#work-order-form').count(), 0, way);
  }
});

test('what to do with a work order is in sight beside it at every width, in German too (#654)', async (t) => {
  const fake = createFakeApi();
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  manyOrders(fake, 1);
  const title =
    'Replace DC-03 shot cylinder pressure in the slow phase: rises with plunger friction before its wear limit';
  const approved = { status: 'approved', approved_by: 'Demo User', approved_at: '2026-10-01T09:00:00Z' };
  Object.assign(fake.workOrders[0], { title, due_at: '2026-10-01T12:00:00Z', ...approved });
  for (const lang of ['en', 'de'])
    for (const width of [720, 900, 960, 1024, 1100, 1280]) {
      const { page } = await openPage();
      await page.setViewportSize({ width, height: 800 });
      await page.goto(`${httpBase}?api=${encodeURIComponent(apiUrl)}&lang=${lang}#/work-orders`);
      const list = page.locator('[data-work-orders] .table-wrap');
      await list.locator('[data-work-order-act=done]').waitFor();
      const over = () => list.evaluate((el) => el.scrollWidth - el.clientWidth);
      assert.equal(await over(), 0, `${lang}, ${width} px`);
      // In a file too: its name, and the file once more.
      await Promise.all([page.waitForEvent('download'), page.click('[data-work-orders-export]')]);
      await list.locator('[data-work-orders-again]').waitFor();
      assert.equal(await over(), 0, `exported: ${lang}, ${width} px`);
      await page.close();
      Object.assign(fake.workOrders[0], { status: 'approved', export_ref: null, exported_at: null });
    }
  // On the smallest phone, the list's own buttons stay within it.
  const { page } = await openPage();
  await page.setViewportSize({ width: 320, height: 800 });
  await page.goto(`${httpBase}?api=${encodeURIComponent(apiUrl)}&lang=de#/work-orders`);
  const edge = (sel) => page.locator(sel).evaluate((el) => el.getBoundingClientRect().right);
  await page.waitForSelector('[data-work-orders-export]');
  assert.ok((await edge('[data-work-orders-export]')) <= (await edge('[data-work-orders] .card-head')) + 0.5);
  // Longer words (another language, a wider font) take a second line in it, rather than leave the card.
  await page.locator('[data-work-orders-export]').evaluate((el) => el.append(' und an die Instandhaltung weitergeben'));
  assert.ok((await edge('[data-work-orders-export]')) <= (await edge('[data-work-orders] .card-head')) + 0.5);
  assert.ok((await page.locator('[data-work-orders-export]').boundingBox()).height > 30);
});

test('how early Tiles drafts: Save is level with its field, what holds now below both, at any width', async (t) => {
  const fake = createFakeApi({ roles: { 'admin@example.com': 'admin' } });
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  const { page } = await openAs(t, apiUrl, 'admin@example.com', 'work-orders');
  await page.waitForSelector('#auto-drafts');
  // Below the work orders: they come first.
  assert.equal(await page.locator('[data-work-orders] ~ [data-auto-drafts]').count(), 1);
  const level = async (why) => {
    // All at one time: the page settles after a resize.
    const [field, save, now] = await page.evaluate(() =>
      ['input', 'button', ':scope > p'].map((sel) =>
        document.querySelector('#auto-drafts').querySelector(sel).getBoundingClientRect().toJSON(),
      ),
    );
    assert.ok(Math.abs(field.y + field.height / 2 - save.y - save.height / 2) < 2, `${why}: ${field.y}, ${save.y}`);
    assert.ok(save.x >= field.x + field.width && now.y >= save.y + save.height, why);
    assert.ok(now.width > field.width, why);
    // Its words have the card's width, not the field's alone.
    const label = await page.locator('#auto-drafts label').evaluate((el) => el.getBoundingClientRect().width);
    assert.ok(label > field.width + 20, `${why}: ${label}, ${field.width}`);
  };
  for (const width of [320, 390, 1024, 1280]) {
    await page.setViewportSize({ width, height: 800 });
    await level(`${width} px`);
  }
  await page.fill('#auto-drafts [name=leadDays]', '400');
  await page.click('#auto-drafts button');
  await page.waitForSelector('#auto-drafts .field-error');
  await level('with an error');
});

test('an admin has Tiles draft work orders for components nearing their wear limit; others read it (T9.02)', async (t) => {
  const fake = createFakeApi({ roles: { 'admin@example.com': 'admin' } });
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  const a = await openAs(t, apiUrl, 'admin@example.com', 'work-orders');
  await a.page.waitForSelector('#auto-drafts');
  assert.match(await a.page.locator('#auto-drafts').innerText(), /Tiles doesn’t draft work orders by itself\./);
  await a.page.fill('#auto-drafts [name=leadDays]', '7');
  await a.page.click('#auto-drafts button[type=submit]');
  await a.page.waitForSelector('#auto-drafts:has-text("within 7 days")');
  assert.equal(fake.workOrderLeadDays(), 7);
  // An engineer reads it, without the form.
  const e = await openAs(t, apiUrl, null, 'work-orders');
  await e.page.waitForSelector('[data-auto-drafts]:has-text("within 7 days")');
  assert.equal(await e.page.locator('#auto-drafts').count(), 0);
  // Emptied, it is off again.
  await a.page.fill('#auto-drafts [name=leadDays]', '');
  await a.page.click('#auto-drafts button[type=submit]');
  await a.page.waitForSelector('#auto-drafts:has-text("by itself")');
  assert.equal(fake.workOrderLeadDays(), null);
  assert.deepEqual([...a.errors, ...e.errors], []);
});

test('the notification centre: a review asked of me reaches my bell within a minute, then is read (U5.07)', async (t) => {
  const fake = createFakeApi();
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  const { page, errors } = await openPage();
  t.after(() => page.close());
  await page.clock.install(); // the minute between asks, run fast
  await page.goto(`${httpBase}?api=${encodeURIComponent(apiUrl)}#/warnings`);
  const bell = page.locator('#inbox-open');
  await page.waitForSelector('#inbox-open[aria-label="Notifications, none unread"]');
  assert.equal(await bell.locator('.bell-count').count(), 0);
  const reviewer = await page.evaluate(async (api) => {
    const sites = await (await fetch(`${api}/sites`)).json();
    return (await (await fetch(`${api}/sites/${sites[0].id}/me`)).json()).user_id;
  }, apiUrl);

  // Someone asks me for a review: within the minute, the bell says so, and it is announced.
  const node = { id: 'machine-press-9', type: 'Machine', label: 'Press 9', props: {} };
  fake.requestReviewAs('maria@example.com', [{ kind: 'addNode', node }], 'Add press 9', reviewer);
  await page.clock.fastForward(61_000);
  await page.waitForSelector('#inbox-open[aria-label="Notifications, 1 unread"]');
  assert.equal(await bell.locator('.bell-count').textContent(), '1');
  assert.equal(
    await page.locator('#announcer').textContent(),
    'New notification: Change request #1 waits for your review',
  );

  // The sheet lists it, linked; Mark read clears the count.
  await bell.click();
  const sheet = page.locator('dialog.sheet:has-text("Notifications")');
  await sheet.locator('.inbox-item.unread:has-text("Change request #1 waits for your review")').waitFor();
  assert.match(await sheet.locator('.inbox-item').innerText(), /Add press 9 \(from maria\)/);
  await sheet.locator('[data-inbox-read]').click();
  await sheet.locator('.inbox-item:not(.unread)').waitFor();
  await page.waitForSelector('#inbox-open[aria-label="Notifications, none unread"]');
  // Its link opens the review, and closes the sheet.
  await sheet.locator('[data-inbox-open]').click();
  await sheet.waitFor({ state: 'detached' });
  assert.match(page.url(), /#\/reviews\/1$/);

  // A second one, read by opening it; Mark all read takes the rest.
  fake.requestReviewAs(
    'maria@example.com',
    [{ kind: 'addNode', node: { ...node, id: 'machine-press-10' } }],
    'Add press 10',
  );
  await page.clock.fastForward(61_000);
  await page.waitForSelector('#inbox-open[aria-label="Notifications, 1 unread"]');
  await bell.click();
  await sheet.locator('[data-inbox-all]').click();
  await page.waitForSelector('#inbox-open[aria-label="Notifications, none unread"]');
  assert.equal(await sheet.locator('.inbox-item.unread').count(), 0);
  await page.keyboard.press('Escape');
  assert.deepEqual(errors, []);
});

test('with the API the bell keeps its place while the site loads (U2.04)', async (t) => {
  const fake = createFakeApi();
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  const sites = fake.holdNext('GET', /^\/sites$/);
  const { page, errors } = await openPage();
  t.after(() => page.close());
  await page.goto(`${httpBase}?api=${encodeURIComponent(apiUrl)}#/`);
  await sites.arrived;
  // Its place is kept, unseen and out of the tab order: the search box beside it doesn't move.
  const bell = page.locator('#inbox-open');
  await page.waitForSelector('#inbox-open.waiting:not([hidden])', { state: 'attached' });
  assert.equal(await bell.evaluate((b) => getComputedStyle(b).visibility), 'hidden');
  const search = await page.locator('#palette-open').boundingBox();
  sites.release();
  await page.waitForSelector('#inbox-open:not(.waiting)');
  assert.ok(await bell.isVisible());
  assert.deepEqual(await page.locator('#palette-open').boundingBox(), search);
  assert.deepEqual(errors, []);
});

test('the bell stays away in local mode', async (t) => {
  const { page, errors } = await openPage();
  t.after(() => page.close());
  await page.goto(`${httpBase}#/`);
  await page.waitForSelector('#view h1');
  assert.ok(await page.locator('#inbox-open').isHidden());
  assert.deepEqual(errors, []);
});

test('filter bar and saved views: chips, add filter, clear, save and share a view, the menu opens it (U5.06)', async (t) => {
  const fake = createFakeApi({ roles: { 'vic@example.com': 'viewer' } });
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  const at = (m) => new Date(Date.now() - m * 60_000).toISOString();
  for (const n of [1, 2, 3])
    fake.raiseWarning(`press${n}.temp`, [{ at: at(40), value: 9 }], {
      started_at: at(30 + n),
      last_at: at(1),
      peak: 9,
      baseline: 4,
      threshold: 7,
      readings: 12,
    });
  const { page, errors } = await openAs(t, apiUrl, null, 'warnings');
  const bar = page.locator('[data-filter-bar="warnings"]');
  await bar.locator('[data-filter-count]:has-text("3 warnings")').waitFor();
  assert.equal(await bar.locator('.filter-chips').innerText(), 'No filters');

  // A filter set shows as a chip; its × takes it off.
  await page.click('[data-show="raised"]');
  await bar.locator('.filter-chip:has-text("Status: New")').waitFor();
  await bar.locator('[data-filter-remove="show"]').click();
  await bar.locator('.filter-chips:has-text("No filters")').waitFor();
  assert.equal(await page.getAttribute('[data-show="unresolved"]', 'aria-pressed'), 'true');

  // Add filter goes to that filter's control.
  await bar.locator('[data-add-filter] summary').click();
  await bar.locator('[data-filter-add="who"]').click();
  assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('data-filter')), 'who');
  await page.selectOption('[data-filter="who"]', 'me');
  await bar.locator('.filter-chip:has-text("Assigned to: me")').waitFor();

  // Saved with a name and shared; the bar then names it.
  await bar.locator('[data-views-menu] summary').click();
  await bar.locator('[data-view-save]').click();
  const dialog = page.locator('dialog:has([data-save-view])');
  await dialog.locator('[name=name]').fill('Assigned to me');
  await dialog.locator('[name=shared]').check();
  await dialog.locator('button[type=submit]').click();
  await page.waitForSelector('#toast:has-text("Assigned to me saved and shared")');
  await bar.locator('[data-views-menu] summary:has-text("Assigned to me")').waitFor();
  assert.deepEqual(
    fake.savedViews.map((v) => [v.name, v.page, v.query, v.shared]),
    [['Assigned to me', 'warnings', { who: 'me' }, true]],
  );
  // A name used already on the page is refused, and the dialog stays.
  await bar.locator('[data-views-menu] summary').click();
  await bar.locator('[data-view-save]').click();
  await dialog.locator('[name=name]').fill('Assigned to me');
  await dialog.locator('button[type=submit]').click();
  await dialog.locator('.field-error:has-text("already have a view named")').waitFor(); // under the name
  assert.equal(await dialog.locator('[name=name]').getAttribute('aria-invalid'), 'true');
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'detached' });

  // Clear all, then the menu's saved view puts its filters back.
  await bar.locator('[data-filter-clear]').click();
  await bar.locator('.filter-chips:has-text("No filters")').waitFor();
  await page.click('#nav [data-nav-view]:has-text("Assigned to me")');
  await bar.locator('.filter-chip:has-text("Assigned to: me")').waitFor();
  assert.match(page.url(), /who=me/);

  // On Signals: a search kept as a private view, opened from the menu on another page.
  await page.evaluate(() => (location.hash = '#/signals'));
  const sbar = page.locator('[data-filter-bar="signals"]');
  await sbar.waitFor();
  await page.fill('#signal-search [name=q]', 'press');
  await sbar.locator('.filter-chip:has-text("Search: “press”")').waitFor();
  await sbar.locator('[data-views-menu] summary').click();
  await sbar.locator('[data-view-save]').click();
  await dialog.locator('[name=name]').fill('Presses');
  await dialog.locator('button[type=submit]').click();
  await page.waitForSelector('#toast:has-text("Presses saved")');
  await page.evaluate(() => (location.hash = '#/warnings'));
  await bar.waitFor();
  await page.click('#nav [data-nav-view]:has-text("Presses")');
  await sbar.locator('.filter-chip:has-text("Search: “press”")').waitFor();
  assert.equal(await page.inputValue('#signal-search [name=q]'), 'press');
  // Deleted at once, with Undo.
  await sbar.locator('[data-views-menu] summary').click();
  await sbar.locator('[data-view-delete]').click();
  await page.waitForSelector('#toast:has-text("Presses deleted")');
  assert.equal(await sbar.locator('[data-view-open]').count(), 0);
  await page.click('#toast button:has-text("Undo")');
  await sbar.locator('[data-view-open]:has-text("Presses")').waitFor();

  // On Documents, the search is a filter too, and in the address.
  await page.evaluate(() => (location.hash = '#/documents'));
  await page.fill('#doc-search [name=q]', 'valve');
  await page.click('#doc-search button[type=submit]');
  await page.locator('[data-filter-bar="documents"] .filter-chip:has-text("Search: “valve”")').waitFor();
  assert.match(page.url(), /q=valve/);
  // The one refusal asked for: the name used twice.
  assert.deepEqual(
    errors.filter((e) => !e.includes('409 (Conflict)')),
    [],
  );

  // A viewer sees the shared view, can't change it, and keeps views of their own only.
  const viewer = await openAs(t, apiUrl, 'vic@example.com', 'warnings');
  const vbar = viewer.page.locator('[data-filter-bar="warnings"]');
  await vbar.locator('[data-views-menu] summary').click();
  await vbar.locator('[data-view-open]:has-text("Assigned to me")').waitFor();
  assert.match(await vbar.locator('.views-list').innerText(), /By demo/);
  assert.equal(await vbar.locator('[data-view-share], [data-view-delete]').count(), 0);
  await vbar.locator('[data-view-save]').click();
  await viewer.page.waitForSelector('dialog:has-text("Only engineers and admins share views")');
  assert.equal(await viewer.page.locator('dialog [name=shared]').count(), 0);
  assert.deepEqual(viewer.errors, []);
});

test('warning triage by keyboard: j opens, s assigns to me, a acknowledges, r the outcome, n the next; bulk assign (U5.04)', async (t) => {
  const fake = createFakeApi();
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  const at = (m) => new Date(Date.now() - m * 60_000).toISOString();
  const ids = [3, 2, 1].map((n) =>
    fake.raiseWarning(`press${n}.temp`, [{ at: at(40), value: 9 }], {
      started_at: at(30 + n),
      last_at: at(1),
      peak: 9,
      baseline: 4,
      threshold: 7,
      readings: 12,
    }),
  );
  const { page, errors } = await openAs(t, apiUrl, null, 'warnings');
  await page.waitForSelector(`[data-warning="${ids[0]}"]`);
  await page.focus('#view h1');
  // j opens the first; s assigns it to me; Next warning (n) opens the one after it.
  await page.keyboard.press('j');
  await page.waitForSelector('[data-act="assign-me"]');
  await page.keyboard.press('s');
  await page.waitForSelector('#toast:has-text("Assigned to you")');
  await page.waitForSelector('[data-next-warning]');
  const opened = () => page.locator('[data-warning-list] tr.sel').getAttribute('data-warning');
  const first = await opened();
  await page.keyboard.press('n');
  await page.waitForFunction(
    (was) => document.querySelector('[data-warning-list] tr.sel')?.getAttribute('data-warning') !== was,
    first,
  );
  // a acknowledges it; r goes to its outcome, chosen with the keys, and Resolve.
  await page.waitForSelector('[data-act="acknowledge"]');
  // One primary button (review H-19): Acknowledge while it is new, then Resolve.
  const primaries = () => page.locator('#warning-form .btn.primary').evaluateAll((b) => b.map((e) => e.dataset.act));
  assert.deepEqual(await primaries(), ['acknowledge']);
  await page.keyboard.press('a');
  await page.waitForSelector('#toast:has-text("Acknowledged")');
  await page.waitForSelector('[data-act="resolve"]');
  await page.waitForSelector('#warning-form:not(:has([data-act="acknowledge"]))');
  assert.deepEqual(await primaries(), ['resolve']);
  await page.keyboard.press('r');
  assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('name')), 'outcome');
  await page.selectOption('#warning-form [name=outcome]', 'false_alarm');
  await page.click('[data-act="resolve"]');
  await page.waitForSelector('#toast:has-text("Resolved as")');
  await page.waitForSelector('[data-next-warning]');
  // Bulk: the rest assigned to me at once (the resolved one has left To do).
  await page.locator('[data-warning-list] [data-table-all]').check();
  await page.click('[data-table-action="assign-me"]');
  await page.waitForSelector('#toast:has-text("assigned to you")');
  await waitFor(() => fake.warnings.filter((w) => w.assignee_id === 'demo@example.com').length === 2);
  assert.deepEqual(errors, []);
});

test('the warnings inbox: see a warning on its signal, acknowledge, assign, resolve and reopen it', async (t) => {
  const fake = createFakeApi({ roles: { 'viewer@example.com': 'viewer' } });
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  const { out } = raiseFrictionWarnings(fake);
  const b = await openAs(t, apiUrl, 'eng2@example.com', 'warnings'); // a member, so A can assign them

  const a = await openAs(t, apiUrl, null, 'warnings');
  await a.page.waitForSelector('[data-warning-list] [data-warning]');
  assert.equal(await a.page.locator('[data-warning-list] [data-warning]').count(), 2);
  await a.page.click(`[data-warning="${out}"]`);
  await a.page.waitForSelector('[data-warning-detail] .chart .span');
  const detail = a.page.locator('[data-warning-detail]');
  assert.match(await detail.innerText(), /Signal still out/);
  assert.match(await detail.locator('[data-how-far]').innerText(), /Peak 3,580, above the threshold of 2,200/);
  assert.equal(await detail.locator('.chart .level').count(), 2); // threshold and baseline
  assert.match(await detail.locator('.thread').innerText(), /Raised by the detector/);

  // A comment needs words; acknowledging doesn't.
  await a.page.click('[data-act=comment]');
  await a.page.waitForSelector('#toast:has-text("Write the comment first")');
  // a acknowledges it (U4.03): the button's tooltip says so.
  await a.page.focus('[data-act=acknowledge]');
  await a.page.keyboard.press('Shift+Tab');
  await a.page.keyboard.press('Tab');
  assert.equal(await a.page.locator('#tooltip:not([hidden])').innerText(), 'Acknowledge a');
  assert.equal(await a.page.locator('#tooltip kbd').innerText(), 'a');
  await a.page.focus('#view h1');
  await a.page.keyboard.press('a');
  await a.page.waitForSelector('#toast:has-text("Acknowledged")');
  await a.page.waitForSelector('[data-warning-detail] .badge:has-text("Acknowledged")');
  assert.equal(await a.page.locator('[data-act=acknowledge]').count(), 0);

  // Assigned to eng2, who finds it under "assigned to me".
  await a.page.selectOption('#warning-form [name=assignee]', 'eng2@example.com');
  await a.page.fill('#warning-form textarea', 'Your line today');
  await a.page.click('[data-act=assign]');
  await a.page.waitForSelector('#toast:has-text("Assigned to eng2")');
  await a.page.waitForSelector('[data-warning-detail] .thread:has-text("demo assigned it to eng2")');
  await b.page.selectOption('[data-filter=who]', 'me');
  await b.page.waitForSelector(`[data-warning-list] [data-warning="${out}"]`);
  assert.equal(await b.page.locator('[data-warning-list] [data-warning]').count(), 1);

  // eng2 resolves it as a true alarm: it leaves "To do", and is under "Resolved".
  await b.page.click(`[data-warning="${out}"]`);
  await b.page.waitForSelector('#warning-form [name=outcome]');
  await b.page.selectOption('#warning-form [name=outcome]', 'true_alarm');
  await b.page.fill('#warning-form textarea', 'Plunger seized; tip replaced');
  await b.page.click('[data-act=resolve]');
  await b.page.waitForSelector('#toast:has-text("Resolved as true alarm")');
  await b.page.waitForSelector('[data-warning-detail]:has-text("True alarm, resolved by eng2")');
  await b.page.waitForSelector('[data-warning-list] .empty:has-text("No warnings match these filters")');
  assert.equal(await b.page.locator('[data-warning-list] [data-clear-filters]').count(), 1);
  await b.page.click('[data-show=resolved]');
  await b.page.waitForSelector(`[data-warning-list] [data-warning="${out}"]:has-text("True alarm")`);
  // Resolved: no primary button in its form (review H-19).
  const primaries = () => b.page.locator('#warning-form .btn.primary').evaluateAll((p) => p.map((e) => e.dataset.act));
  assert.deepEqual(await primaries(), []);

  // Reopened, it is acknowledged again, and back in "To do"; Resolve is its primary button.
  await b.page.click('[data-act=reopen]');
  await b.page.waitForSelector('#toast:has-text("Reopened")');
  await b.page.waitForSelector('#warning-form [data-act=resolve]');
  assert.deepEqual(await primaries(), ['resolve']);
  await b.page.click('[data-show=unresolved]');
  await b.page.waitForSelector(`[data-warning-list] [data-warning="${out}"]:has-text("eng2")`);
  assert.deepEqual([...a.errors, ...b.errors], []);
});

test('viewers read warnings but cannot act on them', async (t) => {
  const fake = createFakeApi({ roles: { 'viewer@example.com': 'viewer' } });
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  const { over } = raiseFrictionWarnings(fake);
  const v = await openAs(t, apiUrl, 'viewer@example.com', 'warnings');
  await v.page.click(`[data-warning="${over}"]`);
  await v.page.waitForSelector('[data-warning-detail]:has-text("Engineers and admins of the site act on warnings")');
  assert.equal(await v.page.locator('#warning-form').count(), 0);
  // The signal came back: no "still out" badge, and the filter for signals still out leaves it out.
  assert.doesNotMatch(await v.page.locator('[data-warning-detail]').innerText(), /Signal still out/);
  await v.page.selectOption('[data-filter=signal]', 'open');
  await v.page.waitForSelector(`[data-warning-list] [data-warning]:not([data-warning="${over}"])`);
  assert.equal(await v.page.locator(`[data-warning-list] [data-warning="${over}"]`).count(), 0);
  assert.deepEqual(v.errors, []);
});

test('the shopfloor field round: high contrast kept, offline said with the last data, back online refreshed, the screen kept on (U5.08)', async (t) => {
  const fake = createFakeApi();
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  raiseFrictionWarnings(fake);
  const { page, errors } = await openPage();
  t.after(() => page.close());
  // A wake lock that says what was asked of it (headless Chromium has none to give).
  await page.addInitScript(() => {
    window.wakeLocks = [];
    Object.defineProperty(navigator, 'wakeLock', {
      value: {
        request: async (type) => {
          const lock = { type, released: false, onrelease: null };
          lock.release = async () => {
            lock.released = true;
            lock.onrelease?.();
          };
          window.wakeLocks.push(lock);
          return lock;
        },
      },
    });
  });
  await page.goto(`${httpBase}?api=${encodeURIComponent(apiUrl)}#/shopfloor`);
  await page.waitForSelector('.floor-card');
  const locks = () => page.evaluate(() => window.wakeLocks.map((l) => [l.type, l.released]));
  await page.waitForFunction(() => window.wakeLocks.length === 1);
  assert.deepEqual(await locks(), [['screen', false]]);

  // High contrast for direct light: on, kept after a reload, greys made the ink.
  const colours = () =>
    page.evaluate(() => [
      // The line above the title ("Not on a machine": this site has no ontology), grey like a tag.
      getComputedStyle(document.querySelector('.floor-card .floor-where')).color,
      getComputedStyle(document.querySelector('.floor-card h2')).color,
    ]);
  const [tagBefore, nameBefore] = await colours();
  assert.notEqual(tagBefore, nameBefore, 'the place line is grey before');
  await page.click('[data-floor-contrast]');
  await page.waitForSelector('body.floor-contrast [data-floor-contrast][aria-pressed="true"]');
  await page.reload();
  await page.waitForSelector('body.floor-contrast .floor-card');
  const [tagAfter, nameAfter] = await colours();
  assert.equal(tagAfter, nameAfter, 'the place line is as dark as the title');

  // The network gone: the last list stays, "as of" its time, and the steps wait.
  await page.context().setOffline(true);
  await page.waitForSelector('[data-floor-updated]:has-text("Offline: as of")');
  assert.ok(await page.locator('.floor-card').count(), 'the last list is kept');
  for (const disabled of await page
    .locator('.floor-card [data-resolve]')
    .evaluateAll((els) => els.map((e) => e.disabled)))
    assert.ok(disabled, 'Resolve waits for the network');
  assert.match(await page.locator('[data-floor-alert]').textContent(), /^Offline: as of/); // read out
  // Back: refreshed at once.
  const refreshed = page.waitForRequest((r) => r.method() === 'GET' && /\/warnings\?/.test(r.url()));
  await page.context().setOffline(false);
  await refreshed;
  await page.waitForSelector('[data-floor-updated]:has-text("Updated")');
  assert.ok(await page.locator('.floor-card [data-resolve]').first().isEnabled());

  // Leaving lets the screen sleep, and takes the contrast with it.
  await page.evaluate(() => (location.hash = '#/warnings'));
  await page.waitForFunction(() => window.wakeLocks.every((l) => l.released));
  assert.ok(!(await page.evaluate(() => document.body.classList.contains('floor-contrast'))));
  assert.deepEqual(errors, []);
});

test('the shopfloor view: warnings first on their machines, taken and resolved with big buttons', async (t) => {
  const fake = createFakeApi({ roles: { 'viewer@example.com': 'viewer' } });
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  const node = (id, type, label, props = {}) => ({ kind: 'addNode', node: { id, type, label, props } });
  const edge = (from, rel, to) => ({ kind: 'addEdge', edge: { id: `${from}-${rel}-${to}`, from, rel, to } });
  fake.commitAs(
    'maria',
    [
      node('wc-cast', 'Workcenter', 'Casting'),
      node('ln-dc', 'Line', 'DC line 1'),
      node('m-dc1', 'Machine', 'Die-caster DC-01'),
      node('m-dc2', 'Machine', 'Die-caster DC-02'),
      node('plc-dc1', 'PLC', 'PLC DC-01', { protocol: 'OPC UA' }),
      node('sig-fr', 'Signal', 'Plunger friction', { unit: 'N', tag: 'dc1.friction' }),
      edge('wc-cast', 'contains', 'ln-dc'),
      edge('ln-dc', 'contains', 'm-dc1'),
      edge('ln-dc', 'contains', 'm-dc2'),
      edge('m-dc1', 'controlledBy', 'plc-dc1'),
      edge('plc-dc1', 'emits', 'sig-fr'),
    ],
    'the casting line',
  );
  const { out, over } = raiseFrictionWarnings(fake);

  const { page, errors } = await openAs(t, apiUrl, null, 'shopfloor');
  await page.setViewportSize({ width: 768, height: 1024 }); // a tablet, upright
  const headline = page.locator('.floor-headline');
  await page.waitForSelector('.floor-headline:has-text("2 open warnings: 1 signal still out, 2 nobody has taken")');
  // Still out first, on its machine; the other is named by its tag, which the ontology doesn't place.
  const cards = page.locator('.floor-card');
  await page.waitForSelector('.floor-card:first-child:has-text("Casting › DC line 1")');
  assert.match(await cards.nth(0).innerText(), /Die-caster DC-01[\s\S]*dc1\.friction[\s\S]*Signal still out/);
  assert.match(await cards.nth(1).innerText(), /dc2\.friction[\s\S]*Nobody has it/);
  // Nothing places it: it says so, and its tag (the title) isn't repeated under it (review H-04).
  assert.equal(await cards.nth(1).locator('.floor-where').innerText(), 'Not on a machine');
  assert.equal(await cards.nth(1).locator('.floor-tag').count(), 0);
  assert.equal(await cards.nth(0).locator('.floor-tag').innerText(), 'dc1.friction');
  await page.waitForSelector('[data-floor-unplaced].s-new:has-text("Not on a machine"):has-text("1 warning")');
  // Gloves: every button is at least 64 px each way (measured once the page has settled).
  // (Progress that loops, a spinner or a shimmer, never settles: only what ends is waited for.)
  await page.waitForFunction(() =>
    document.getAnimations().every((a) => a.effect?.getTiming().iterations === Infinity),
  );
  // Every control on the floor, not only its own buttons (U5.08's glove test).
  for (const box of await page
    .locator('.floor button, .floor a[href], .floor select, .floor input')
    .evaluateAll((els) => els.map((e) => e.getBoundingClientRect())))
    assert.ok(box.height >= 64 && box.width >= 64, `a ${box.width}×${box.height} control`);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  assert.ok(overflow <= 0, `page scrolls sideways by ${overflow}px`);

  // Taken: acknowledged and assigned to whoever pressed it.
  await page.click(`[data-take="${out}"]`);
  await page.waitForSelector('#toast:has-text("It\'s yours: dc1.friction")');
  await page.waitForSelector('.floor-card:first-child:has-text("demo has it")');
  assert.equal(await page.locator(`[data-take="${out}"]`).count(), 0);
  await page.waitForSelector('.floor-headline:has-text("2 open warnings: 1 signal still out, 1 nobody has taken")');

  // Resolved with what it was: it leaves the floor.
  await page.click(`[data-resolve="${over}"]`);
  await page.waitForSelector('.floor-ask:has-text("What was it?")');
  await page.click(`[data-outcome=false_alarm][data-id="${over}"]`);
  await page.waitForSelector('#toast:has-text("Resolved as false alarm")');
  await page.waitForSelector('.floor-headline:has-text("1 open warning: 1 signal still out")');
  assert.equal(await cards.count(), 1);
  assert.match(await headline.getAttribute('class'), /bad/);

  // A colleague's warning: taking it from them asks first.
  const theirs = fake.raiseWarning('dc1.pressure', [], {
    started_at: new Date(Date.now() - 5 * 60_000).toISOString(),
    last_at: new Date(Date.now() - 4 * 60_000).toISOString(),
    ended_at: new Date(Date.now() - 3 * 60_000).toISOString(),
    peak: 300,
    baseline: 200,
    threshold: 250,
    readings: 3,
    acknowledged_at: new Date().toISOString(),
    acknowledged_by: 'eng2@example.com',
    assignee_id: 'eng2@example.com',
  });
  await page.click('[data-floor-refresh]');
  await page.click(`[data-ask-take="${theirs}"]`);
  await page.waitForSelector('.floor-ask:has-text("Take it from eng2?")');
  await page.click('[data-cancel]');
  await page.waitForSelector(`.floor-card:has([data-ask-take="${theirs}"]):has-text("eng2 has it")`);
  await page.click(`[data-ask-take="${theirs}"]`);
  await page.click(`[data-take="${theirs}"]`);
  await page.waitForSelector('#toast:has-text("It\'s yours: dc1.pressure")');
  await page.waitForSelector(`.floor-card:has([data-resolve="${theirs}"]):has-text("demo has it")`);

  // A question about a warning someone else resolves meanwhile goes with it.
  await page.click(`[data-resolve="${theirs}"]`);
  await page.waitForSelector('.floor-ask:has-text("What was it?")');
  const b = await openAs(t, apiUrl, 'eng2@example.com', 'warnings');
  await b.page.click(`[data-warning="${theirs}"]`);
  await b.page.selectOption('#warning-form [name=outcome]', 'unknown');
  await b.page.click('[data-act=resolve]');
  await b.page.waitForSelector('#toast:has-text("Resolved as unknown")');
  await page.click('[data-floor-refresh]');
  await page.waitForSelector('.floor-headline:has-text("1 open warning: 1 signal still out")');
  assert.equal(await page.locator('.floor-ask').count(), 0);
  assert.deepEqual(b.errors, []);

  // The machines: DC-01 has its warning, DC-02 is fine.
  await page.waitForSelector('.floor-tile.s-out:has-text("Die-caster DC-01")');
  assert.notEqual(
    await page.$eval('.floor-tile.s-out', (el) => getComputedStyle(el).borderLeftColor),
    await page.$eval('.floor-tile.s-ok', (el) => getComputedStyle(el).borderLeftColor),
  );
  await page.waitForSelector('.floor-tile.s-ok:has-text("Die-caster DC-02")');

  // Full view hides the navigation, and gives it back.
  assert.ok((await page.locator('#sidebar').isVisible()) || (await page.locator('#menu').isVisible()));
  await page.click('[data-floor-full]');
  await page.waitForSelector('body.floor-full');
  assert.equal(await page.locator('.topbar').isVisible(), false);
  await page.click('[data-floor-full]');
  await page.waitForSelector('body:not(.floor-full) .topbar');

  // Details: the Warnings page, open on it.
  await page.click(`[data-open="${out}"]`);
  await page.waitForSelector('[data-warning-detail]:has-text("dc1.friction")');
  assert.deepEqual(errors, []);

  // Viewers see the floor but leave the steps to engineers.
  const v = await openAs(t, apiUrl, 'viewer@example.com', 'shopfloor');
  await v.page.waitForSelector('.floor-card:has-text("An engineer of the site acts on it")');
  assert.equal(await v.page.locator('[data-take], [data-resolve]').count(), 0);
  assert.deepEqual(v.errors, []);
});

test("warnings whose signal has no node are placed by their detector's asset, else shown as not on a machine (review H-04)", async (t) => {
  const fake = createFakeApi();
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  const node = (id, type, label, props = {}) => ({ kind: 'addNode', node: { id, type, label, props } });
  const edge = (from, rel, to) => ({ kind: 'addEdge', edge: { id: `${from}-${rel}-${to}`, from, rel, to } });
  fake.commitAs(
    'maria',
    [
      node('ln-dc', 'Line', 'DC line 1'),
      node('m-dc1', 'Machine', 'DC-01 die-casting cell', { asset: 'DC-01' }),
      node('m-dc2', 'Machine', 'DC-02'),
      edge('ln-dc', 'contains', 'm-dc1'),
      edge('ln-dc', 'contains', 'm-dc2'),
    ],
    'the casting line',
  );
  const at = (m) => new Date(Date.now() - m * 60_000).toISOString();
  const raise = (tag, asset, m) =>
    fake.raiseWarning(tag, [], {
      detector_asset: asset,
      started_at: at(m),
      last_at: at(m - 1),
      ended_at: at(m - 2),
      peak: 3,
      baseline: 1,
      threshold: 2,
      readings: 4,
    });
  raise('dc01.plunger_friction', 'DC-01', 30); // the machine's `asset` property
  raise('dc01.plunger_friction', 'DC-01', 20);
  raise('dc02.shot_speed', 'DC-02', 15); // the machine's label
  raise('x9.pressure', null, 10); // nothing places it

  const { page, errors } = await openAs(t, apiUrl, null, 'shopfloor');
  await page.waitForSelector('.floor-headline:has-text("4 open warnings: 4 nobody has taken")');
  // The board: DC-01 has its two, DC-02 its one, and the fourth is not on a machine, not left out.
  await page.waitForSelector('.floor-tile.s-new:has-text("DC-01 die-casting cell"):has-text("2 warnings")');
  await page.waitForSelector('.floor-tile.s-new:has-text("DC-02"):has-text("1 warning")');
  await page.waitForSelector('[data-floor-unplaced]:has-text("Not on a machine"):has-text("1 warning")');
  assert.equal(await page.locator('.floor-tile.s-ok').count(), 0);
  // Each card: the machine, then its tag; the unplaced one its tag once.
  const cards = page.locator('.floor-card');
  const texts = await cards.evaluateAll((els) =>
    els.map((e) => [e.querySelector('h2').textContent, e.querySelector('.floor-tag')?.textContent ?? null]),
  );
  assert.deepEqual(texts, [
    ['x9.pressure', null],
    ['DC-02', 'dc02.shot_speed'],
    ['DC-01 die-casting cell', 'dc01.plunger_friction'],
    ['DC-01 die-casting cell', 'dc01.plunger_friction'],
  ]);
  assert.match(await cards.nth(2).locator('.floor-where').innerText(), /DC line 1/);

  // The Plant page rolls them up the same way, and lists the unplaced one at the top (the line,
  // the only top place, opens at once).
  await page.evaluate(() => (location.hash = '#/plant'));
  await page.waitForSelector('.place-card:has-text("DC-01 die-casting cell"):has-text("2 warnings")');
  await page.waitForSelector('.place-card:has-text("DC-02"):has-text("1 warning")');
  const lost = page.locator('.card:has(h2:text-is("Open warnings not on a machine"))');
  await lost.waitFor();
  assert.match(await lost.innerText(), /x9\.pressure/);
  assert.deepEqual(errors, []);
});

test('beside an open warning the list is compact; the record names its machine; its chart keeps its text size (review H-05, H-06, H-07)', async (t) => {
  const fake = createFakeApi();
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  const node = (id, type, label, props = {}) => ({ kind: 'addNode', node: { id, type, label, props } });
  const edge = (from, rel, to) => ({ kind: 'addEdge', edge: { id: `${from}-${rel}-${to}`, from, rel, to } });
  fake.commitAs(
    'maria',
    [
      node('ln-dc', 'Line', 'DC line 1'),
      node('m-dc1', 'Machine', 'DC-01 die-casting cell', { asset: 'DC-01' }),
      edge('ln-dc', 'contains', 'm-dc1'),
    ],
    'the casting line',
  );
  const now = Date.now();
  const at = (m) => new Date(now - m * 60_000).toISOString();
  // Readings of 10 to 15 kN: ticks that need no decimals.
  const readings = Array.from({ length: 120 }, (_, i) => ({ at: at(120 - i), value: 10 + (5 * i) / 119 }));
  const raise = (tag, asset, m, values = []) =>
    fake.raiseWarning(tag, values, {
      detector_asset: asset,
      started_at: at(m),
      last_at: at(m - 1),
      peak: 15,
      baseline: 11,
      threshold: 14,
      readings: 4,
    });
  const first = raise('dc01.plunger_friction', 'DC-01', 30, readings); // the same tag twice
  raise('dc01.plunger_friction', 'DC-01', 20);
  raise('x9.pressure', 'DC-09', 10); // an asset the ontology doesn't have

  const { page, errors } = await openAs(t, apiUrl, null, 'warnings');
  await page.setViewportSize({ width: 1440, height: 900 });
  // The table names each warning's machine (H-06).
  await page.waitForSelector('[data-warning-list] [data-warning]:has-text("DC-01 die-casting cell")');
  assert.equal(await page.locator('[data-warning-list] [data-warning]:has-text("DC-09")').count(), 1);

  await page.click(`[data-warning="${first}"] .row-open`);
  await page.waitForSelector('[data-warning-detail] .chart .span');
  // Beside it, one column: signal and status, then machine and when it started; no two rows alike (H-05).
  const list = page.locator('[data-warning-list]');
  assert.equal(await list.locator('thead th:not(.select-col)').count(), 1);
  const rows = await list
    .locator('[data-warning]')
    .evaluateAll((els) => els.map((e) => e.innerText.replace(/\s+/g, ' ')));
  assert.equal(rows.length, 3);
  assert.equal(new Set(rows).size, 3, rows.join(' | '));
  assert.match(rows.find((r) => r.includes('x9.pressure')) ?? '', /New.*DC-09 · started/);
  assert.ok(rows.filter((r) => /dc01\.plunger_friction.*DC-01 die-casting cell · started/.test(r)).length === 2);
  const sideways = await list.evaluate((el) => el.scrollWidth - el.clientWidth);
  assert.ok(sideways <= 0, `the list scrolls sideways by ${sideways}px`);
  // The row opened is marked as the current one.
  assert.equal(await page.locator('[data-warning-list] [aria-current="true"]').count(), 1);

  // The record's head names the machine and where it is, linked to the Plant page (H-06).
  const where = page.locator('[data-warning-machine]');
  assert.match(await where.innerText(), /On DC-01 die-casting cell · DC line 1/);
  assert.equal(await where.locator('a').getAttribute('href'), '#/plant/m-dc1');

  // The chart is drawn at the width it is shown, so its 11 px labels stay 11 px (H-07)...
  const chart = page.locator('[data-warning-detail] svg.chart');
  const { drawn, shown } = await chart.evaluate((svg) => ({
    drawn: svg.viewBox.baseVal.width,
    shown: svg.getBoundingClientRect().width,
  }));
  assert.ok(Math.abs(drawn - shown) <= 2, `drawn ${drawn} wide, shown ${shown}`);
  const size = await chart
    .locator('.tick')
    .first()
    .evaluate((el) => {
      const svg = el.ownerSVGElement;
      return (
        parseFloat(getComputedStyle(el).fontSize) * (svg.getBoundingClientRect().width / svg.viewBox.baseVal.width)
      );
    });
  assert.ok(size >= 10.5, `tick labels at ${size}px`);
  // ...and its value ticks carry no digits they don't need ("10", not "10.00").
  const ticks = await chart.locator('.tick[text-anchor="end"]').allTextContents();
  assert.ok(ticks.length >= 3 && ticks.every((v) => /^\d+$/.test(v)), ticks.join(', '));
  assert.deepEqual(errors, []);
});

test('warnings sorted by machine are sorted again when the catalogue places them; its read fails quietly (review H-06)', async (t) => {
  const fake = createFakeApi();
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  const node = (id, type, label) => ({ kind: 'addNode', node: { id, type, label, props: {} } });
  const edge = (from, rel, to) => ({ kind: 'addEdge', edge: { id: `${from}-${rel}-${to}`, from, rel, to } });
  // Each signal's node is under its machine, and named otherwise than its tag: only the catalogue's
  // link places it.
  fake.commitAs(
    'maria',
    [
      node('m-a', 'Machine', 'Alpha press'),
      node('m-z', 'Machine', 'Zulu press'),
      node('s-a', 'Signal', 'Press force A'),
      node('s-z', 'Signal', 'Press force Z'),
      edge('m-a', 'contains', 's-a'),
      edge('m-z', 'contains', 's-z'),
    ],
    'two presses',
  );
  fake.addSignal('a.force', { node_id: 's-a' });
  fake.addSignal('z.force', { node_id: 's-z' });
  const at = (m) => new Date(Date.now() - m * 60_000).toISOString();
  const raise = (tag, m) =>
    fake.raiseWarning(tag, [], {
      started_at: at(m),
      last_at: at(m - 1),
      peak: 3,
      baseline: 1,
      threshold: 2,
      readings: 4,
    });
  raise('a.force', 30); // older: listed second
  raise('z.force', 10);

  // The catalogue answers late: the list is sorted by machine before the machines are known.
  fake.slowNext('GET', /\/signals/, 1500);
  const { page, errors } = await openAs(t, apiUrl, null, 'warnings');
  await page.waitForSelector('[data-warning-list] [data-warning]');
  await page.click('[data-warning-list] [data-sort="machine"]');
  const firstTag = () => page.locator('[data-warning-list] tbody tr .row-open').first().innerText();
  assert.equal(await firstTag(), 'z.force'); // no machines yet: the list's order
  await page.waitForSelector('[data-warning-list] [data-warning]:has-text("Alpha press")');
  assert.equal(await firstTag(), 'a.force'); // Alpha before Zulu

  // A failed read of the catalogue, in the background, says nothing: warnings are placed without it.
  fake.failNext('GET', /\/signals/, 500, 'The catalogue is down');
  await page.evaluate(() => (location.hash = '#/help'));
  await page.evaluate(() => (location.hash = '#/warnings'));
  await page.waitForSelector('[data-warning-list] [data-warning]');
  await page.waitForTimeout(500);
  assert.equal(await page.locator('#toast .toast-item').count(), 0);
  assert.deepEqual(
    errors.filter((e) => !/Failed to load resource/.test(e)),
    [],
  );
});

test("the shopfloor of one's own plant shows the demo detector's warnings, read-only", async (t) => {
  const { page, errors } = await openPage();
  t.after(() => page.close());
  await ownPlant(page);
  await page.goto(`${httpBase}#/shopfloor?plant=own`);
  await page.waitForSelector('.floor-headline:has-text("open warning")');
  await page.waitForSelector('.floor-card:has-text("Die-caster DC-02")');
  await page.waitForSelector('.floor-card:has-text("Connect to the Tiles API in Settings")');
  await page.waitForSelector('.floor-tile.s-new:has-text("Die-caster DC-02")');
  // The demo's one detector watches DC-02 alone: nothing says the cutter is OK.
  await page.click('.floor-quiet summary:has-text("machines not watched")');
  await page.waitForSelector('.floor-tile[data-unwatched]:has-text("Notching Cutter C-01"):has-text("Not watched")');
  assert.equal(await page.locator('.floor-tile.s-ok').count(), 0);
  assert.deepEqual(errors, []);
});

test('a machine nothing watches is said to be not watched, never OK, on the Shopfloor and Plant (#654)', async (t) => {
  const fake = createFakeApi();
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  const node = (id, type, label, props = {}) => ({ kind: 'addNode', node: { id, type, label, props } });
  const edge = (from, rel, to) => ({ kind: 'addEdge', edge: { id: `${from}-${rel}-${to}`, from, rel, to } });
  fake.commitAs(
    'maria',
    [
      node('l1', 'Line', 'Line 1'),
      node('l2', 'Line', 'Line 2'),
      node('l3', 'Line', 'Line 3'), // nothing in it
      ...['1', '2', '3'].map((n) => node(`m${n}`, 'Machine', `Press ${n}`, { asset: `P-${n}` })),
      edge('l1', 'contains', 'm1'),
      edge('l1', 'contains', 'm2'),
      edge('l2', 'contains', 'm3'),
    ],
    'two lines',
  );
  const on = (n, enabled = true) => ({
    id: `d${n}`,
    name: `d${n}`,
    signal_tag: `x${n}.y`,
    on_asset: `P-${n}`,
    enabled,
  });
  fake.setDetectors([on('1'), on('2', false)]); // the second is stopped
  const { page, errors } = await openAs(t, apiUrl, null, 'shopfloor');
  const tile = (name) => page.locator(`:is(.floor-tile, .place-card):has(b:text-is("${name}"))`);
  await tile('Press 1').locator('.badge.good:text-is("OK")').waitFor();
  // Folded under the ones something watches, and said how many.
  const fold = page.locator('.floor-quiet summary');
  assert.equal(await fold.innerText(), '2 machines not watched');
  assert.equal(await tile('Press 2').isVisible(), false);
  assert.ok((await fold.boundingBox()).height >= 64);
  await fold.click();
  for (const name of ['Press 2', 'Press 3']) {
    assert.match(await tile(name).innerText(), /Not watched\s+No detector/);
    assert.equal(await tile(name).evaluate((el) => /\bs-/.test(el.className)), false); // no colour of a state
  }
  await page.waitForSelector('.floor-headline.good:has-text("All clear")');
  await page.evaluate(() => (location.hash = '#/plant'));
  await tile('Line 1').locator('.badge.good:text-is("OK")').waitFor();
  assert.match(await tile('Line 1').innerText(), /1 of 2 machines not watched/);
  assert.match(await tile('Line 2').innerText(), /Not watched\s+No detector/);
  // A place with no machines has none that could be OK.
  assert.match(await tile('Line 3').innerText(), /^Line\s+Line 3\s+No machines$/);
  assert.match(await tile('Line 3').getAttribute('class'), /\bs-none\b/);
  assert.equal(await tile('Line 3').locator('.badge.good').count(), 0);
  await page.evaluate(() => (location.hash = '#/plant/l1'));
  await tile('Press 2').locator(':text("Not watched")').waitFor();
  assert.match(await tile('Press 1').innerText(), /OK$/);

  // Not one: no warnings then says nothing, and the headline doesn't call it clear.
  fake.setDetectors([]);
  await page.evaluate(() => (location.hash = '#/shopfloor'));
  await page.waitForSelector('.floor-headline.warn:has-text("No open warnings, but no machine is watched")');
  assert.equal(await page.locator('#view .badge.good').count(), 0);
  assert.equal(await page.locator('.floor-quiet').count(), 0); // nothing to fold them under
  assert.ok(await tile('Press 2').isVisible());
  assert.deepEqual(errors, []);

  // The detectors can't be read: not known, until they can.
  fake.setDetectors([on('1')]);
  fake.failNext('GET', /\/detectors$/, 503, 'Tiles is restarting');
  const b = await openAs(t, apiUrl, null, 'shopfloor');
  await b.page.waitForSelector('.floor-tile:has-text("Press 1"):has-text("Not known")');
  await b.page.waitForSelector('.floor-headline.warn:has-text("No open warnings, but what is watched isn’t known")');
  await b.page.waitForSelector('[role=alert]:has-text("The detectors")');
  assert.equal(await b.page.locator('#view :is(.badge, .floor-headline).good').count(), 0);
  await b.page.click('[role=alert] [data-reconnect]');
  await b.page.waitForSelector('.floor-tile.s-ok:has-text("Press 1")');
  await b.page.waitForSelector('.floor-headline.good');
  assert.equal(await b.page.locator('[role=alert]:has-text("The detectors")').count(), 0);
});

test('the Shopfloor left open notices a stopped detector, and slow detectors hold nothing back (#654)', async (t) => {
  const fake = createFakeApi();
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  const node = (id, type, label, props = {}) => ({ kind: 'addNode', node: { id, type, label, props } });
  fake.commitAs(
    'maria',
    [
      node('m1', 'Machine', 'Press 1'),
      node('m2', 'Machine', 'Press 2'),
      node('s2', 'Signal', 'Press force'),
      { kind: 'addEdge', edge: { id: 'e', from: 'm2', rel: 'contains', to: 's2' } },
    ],
    'two presses',
  );
  const on = (enabled) => [{ id: 'd1', name: 'd1', signal_tag: 'x.y', on_asset: 'Press 1', enabled }];
  fake.setDetectors(on(true));
  const a = await openPage();
  t.after(() => a.page.close());
  await a.page.clock.install();
  await a.page.goto(`${httpBase}?api=${encodeURIComponent(apiUrl)}#/shopfloor`);
  await a.page.waitForSelector('.floor-headline.good');
  await a.page.waitForSelector('.floor-tile.s-ok:has-text("Press 1")');
  fake.setDetectors(on(false));
  await a.page.clock.runFor(31_000);
  await a.page.waitForSelector('.floor-headline.warn:has-text("no machine is watched")');
  assert.equal(await a.page.locator('.floor-tile.s-ok').count(), 0);
  assert.deepEqual(a.errors, []);

  // Late: a warning is on its machine at once, nothing is called OK meanwhile, and in time it is said.
  fake.setDetectors(on(true));
  fake.addSignal('dc.force', { node_id: 's2' });
  const at = (m) => new Date(Date.now() - m * 60_000).toISOString();
  const w = { started_at: at(9), last_at: at(8), peak: 3, baseline: 1, threshold: 2, readings: 4 };
  fake.raiseWarning('dc.force', [], w);
  const late = fake.holdNext('GET', /\/detectors$/);
  const b = await openPage();
  t.after(() => b.page.close());
  await b.page.clock.install();
  await b.page.goto(`${httpBase}?api=${encodeURIComponent(apiUrl)}#/shopfloor`);
  await b.page.waitForSelector('.floor-card h2:text-is("Press 2")');
  await b.page.waitForSelector('.floor-tile:has-text("Press 1"):has-text("Not known")');
  assert.equal(await b.page.locator('[role=alert]:has-text("The detectors")').count(), 0);
  await b.page.clock.runFor(13_000);
  await b.page.waitForSelector('[role=alert]:has-text("The detectors")');
  late.release();
  await b.page.waitForSelector('.floor-tile.s-ok:has-text("Press 1")');
  await b.page.waitForSelector('[role=alert]:has-text("The detectors")', { state: 'detached' });
});

test('a machine a linked signal says is watched is not known until the links are read, never “Not watched” (#654)', async (t) => {
  const fake = createFakeApi();
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  const node = (id, type, label) => ({ kind: 'addNode', node: { id, type, label, props: {} } });
  const edge = (from, to) => ({ kind: 'addEdge', edge: { id: `${from}-${to}`, from, rel: 'contains', to } });
  fake.commitAs(
    'maria',
    [
      node('l1', 'Line', 'Line 1'),
      node('m1', 'Machine', 'Press 1'),
      node('m2', 'Machine', 'Press 2'),
      node('m3', 'Machine', 'Press 3'), // watched by its asset, so there is something to fold others under
      node('s1', 'Signal', 'Press force'),
      edge('l1', 'm1'),
      edge('l1', 'm2'),
      edge('l1', 'm3'),
      edge('m1', 's1'),
    ],
    'three presses',
  );
  fake.addSignal('dc.force', { node_id: 's1' });
  fake.setDetectors([
    { id: 'd1', name: 'd1', signal_tag: 'dc.force', on_asset: null, enabled: true },
    { id: 'd3', name: 'd3', signal_tag: 'x.y', on_asset: 'Press 3', enabled: true },
  ]);
  const signals = /\/signals(\?|$)/;
  const notWatched = (page) => page.locator('#view :is([data-unwatched], :text("machines not watched"))').count();
  const folded = (page) => page.locator('.floor-quiet').count();
  const links = '#view [role=alert]:has-text("The linked signals")';

  // Slow, then late, then there: the Shopfloor, whose first news isn’t that all is clear.
  const slow = fake.holdNext('GET', signals);
  const { page, errors } = await openPage();
  t.after(() => page.close());
  await page.clock.install();
  await page.goto(`${httpBase}?api=${encodeURIComponent(apiUrl)}#/shopfloor`);
  await page.waitForSelector('.floor-headline:text-is("No open warnings")');
  await page.waitForSelector('.floor-tile:has-text("Press 1"):has-text("Not known")');
  assert.equal(await notWatched(page), 0);
  assert.equal(await folded(page), 0); // nor folded as not watched when last read: it never was
  await page.clock.runFor(13_000);
  await page.waitForSelector(links); // said without an open warning too
  await page.waitForSelector('.floor-headline.warn:has-text("what is watched isn’t known")');
  assert.equal(await notWatched(page), 0);
  assert.equal(await folded(page), 0);
  assert.equal(await page.locator('#view :is(.badge, .floor-headline).good').count(), 0);
  slow.release();
  await page.waitForSelector('.floor-tile.s-ok:has-text("Press 1")');
  await page.waitForSelector('.floor-headline.good');
  assert.equal(await page.locator(links).count(), 0);
  assert.equal(await page.locator('.floor-quiet summary').innerText(), '1 machine not watched');
  assert.deepEqual(errors, []);

  // Read once, then a refresh fails: nothing is OK beside a headline that says it isn’t known.
  fake.failNext('GET', signals, 503, 'Tiles is restarting');
  await page.click('[data-floor-refresh]');
  await page.waitForSelector(links);
  await page.waitForSelector('.floor-headline.warn:has-text("what is watched isn’t known")');
  for (const press of ['Press 1', 'Press 3'])
    await page.waitForSelector(`.floor-tile:has-text("${press}"):has-text("Not known")`);
  assert.equal(await page.locator('#view :is(.badge, .floor-headline).good').count(), 0);
  assert.equal(await page.locator('.floor-quiet summary').innerText(), '1 machine that wasn’t watched when last read');
  await page.clock.runFor(31_000);
  await page.waitForSelector('.floor-tile.s-ok:has-text("Press 1")');

  // Failed: the machine’s page and its line’s.
  fake.failNext('GET', signals, 503, 'Tiles is restarting');
  const b = await openPage();
  t.after(() => b.page.close());
  const asked = [];
  b.page.on('request', (r) => {
    const what = /\/(warnings|signals|detectors)(\?|$)/.exec(r.url());
    if (what) asked.push(what[1]);
  });
  await b.page.goto(`${httpBase}?api=${encodeURIComponent(apiUrl)}#/plant/m1`);
  await b.page.waitForSelector(links);
  await b.page.waitForSelector('[data-life]:not(:has([aria-busy]))'); // what else the page asks for is there
  assert.deepEqual(asked.sort(), ['detectors', 'signals', 'warnings']); // once each, not again as it connects
  assert.equal(await notWatched(b.page), 0);
  await b.page.evaluate(() => (location.hash = '#/plant/l1'));
  await b.page.waitForSelector('.place-card:has-text("Press 1"):has-text("Not known")');
  assert.equal(await notWatched(b.page), 0);
});

test('a refresh of the detectors that fails leaves the machines not watched folded as they were (#654)', async (t) => {
  const fake = createFakeApi();
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  const node = (id, label) => ({ kind: 'addNode', node: { id, type: 'Machine', label, props: {} } });
  fake.commitAs('maria', [node('m1', 'Press 1'), node('m2', 'Press 2')], 'two presses');
  fake.setDetectors([{ id: 'd1', name: 'd1', signal_tag: 'x.y', on_asset: 'Press 1', enabled: true }]);
  const { page } = await openPage();
  t.after(() => page.close());
  await page.clock.install();
  await page.goto(`${httpBase}?api=${encodeURIComponent(apiUrl)}#/shopfloor`);
  const fold = page.locator('.floor-quiet summary');
  await fold.click();
  const kept = () =>
    page.evaluate(() => {
      const d = document.querySelector('.floor-quiet');
      return { open: d?.open, focus: document.activeElement === d?.querySelector('summary') };
    });
  assert.deepEqual(await kept(), { open: true, focus: true });
  fake.failNext('GET', /\/detectors$/, 503, 'Tiles is restarting');
  await page.clock.runFor(31_000);
  await page.waitForSelector('#view [role=alert]:has-text("The detectors")');
  assert.deepEqual(await kept(), { open: true, focus: true });
  assert.equal(await fold.innerText(), '1 machine that wasn’t watched when last read');
  assert.match(await page.locator('.floor-quiet .floor-tile').innerText(), /Not known/);
  assert.equal(await page.locator('#view :is(.badge, .floor-headline).good').count(), 0);
  await page.clock.runFor(31_000);
  await page.waitForSelector('#view [role=alert]:has-text("The detectors")', { state: 'detached' });
  assert.deepEqual(await kept(), { open: true, focus: true });
  assert.equal(await fold.innerText(), '1 machine not watched');
});

test('the plant navigator: drill from the workcenter to a machine, with its warnings and signals', async (t) => {
  const fake = createFakeApi();
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  const node = (id, type, label, props = {}) => ({ kind: 'addNode', node: { id, type, label, props } });
  const edge = (from, rel, to) => ({ kind: 'addEdge', edge: { id: `${from}-${rel}-${to}`, from, rel, to } });
  fake.commitAs(
    'maria',
    [
      node('wc-cast', 'Workcenter', 'Casting'),
      node('ln-dc', 'Line', 'DC line 1'),
      node('m-dc1', 'Machine', 'Die-caster DC-01', { vendor: 'Vendor C' }),
      node('m-dc2', 'Machine', 'Die-caster DC-02'),
      node('plc-dc1', 'PLC', 'PLC DC-01', { protocol: 'OPC UA' }),
      node('sig-fr', 'Signal', 'Plunger friction', { unit: 'N' }),
      node('doc-dc1', 'Document', 'DC-01 manual'),
      edge('wc-cast', 'contains', 'ln-dc'),
      edge('ln-dc', 'contains', 'm-dc1'),
      edge('ln-dc', 'contains', 'm-dc2'),
      edge('m-dc1', 'controlledBy', 'plc-dc1'),
      edge('plc-dc1', 'emits', 'sig-fr'),
      edge('doc-dc1', 'describes', 'm-dc1'),
      edge('m-dc1', 'feeds', 'm-dc2'),
    ],
    'the casting line',
  );
  const { out } = raiseFrictionWarnings(fake);
  // The friction tag is linked to its Signal node in the catalogue, as an engineer would on the Signals page.
  const eng = { 'content-type': 'application/json', 'x-tiles-user': 'eng@example.com' };
  const signals = `${apiUrl}/sites/11111111-1111-1111-1111-111111111111/signals`;
  const [friction] = (await (await fetch(`${signals}?q=dc1.friction`, { headers: eng })).json()).signals;
  const linked = await fetch(`${signals}/${friction.id}`, {
    method: 'PATCH',
    headers: eng,
    body: JSON.stringify({ node_id: 'sig-fr' }),
  });
  assert.equal(linked.status, 200);

  const { page, errors } = await openAs(t, apiUrl, null, 'plant');
  // One place at the top: the page opens on it.
  await page.waitForSelector('.page-head h1:has-text("Casting")');
  await page.waitForSelector('.place-card:has-text("DC line 1"):has-text("1 warning")');
  await page.click('.place-card:has-text("DC line 1")');
  // The breadcrumbs say where: links above, this place current; a reload shows the same.
  const trail = async () =>
    page.$$eval('#crumbs li', (lis) =>
      lis.map(
        (li) =>
          `${li.querySelector('a') ? 'a' : 'b'}:${li.textContent?.trim()}${li.querySelector('[aria-current=page]') ? '*' : ''}`,
      ),
    );
  await page.waitForSelector('#crumbs [aria-current=page]:has-text("DC line 1")');
  assert.deepEqual(await trail(), ['a:Home', 'a:Plant', 'a:Casting', 'b:DC line 1*']);
  assert.match(await page.evaluate(() => location.hash), /^#\/plant\/ln-dc$/);
  await page.reload();
  await page.waitForSelector('#crumbs [aria-current=page]:has-text("DC line 1")');
  assert.deepEqual(await trail(), ['a:Home', 'a:Plant', 'a:Casting', 'b:DC line 1*']);
  await page.waitForSelector('.place-card.s-out:has-text("Die-caster DC-01")');
  await page.waitForSelector('.place-card.s-ok:has-text("Die-caster DC-02")');
  // The state shows as the card's colour, not only in its badge.
  // Kept from the loading state and recoloured (U3.03): read once the colour has faded in.
  const border = async (sel) => {
    await page.waitForFunction(() => document.getAnimations().length === 0);
    return page.$eval(sel, (el) => getComputedStyle(el).borderLeftColor);
  };
  const bad = await page.evaluate(() => {
    const probe = document.body.appendChild(document.createElement('i'));
    probe.style.color = 'var(--bad)';
    const color = getComputedStyle(probe).color;
    probe.remove();
    return color;
  });
  assert.equal(await border('.place-card.s-out'), bad);
  assert.notEqual(await border('.place-card.s-ok'), bad);

  // The machine: its warning, its signal with the latest reading and a link to plot it, what it has.
  await page.click('.place-card:has-text("Die-caster DC-01")');
  await page.waitForSelector('.page-head h1:has-text("Die-caster DC-01")');
  await page.waitForSelector('.plant-warning:has-text("dc1.friction")');
  const signalRow = page.locator('tr:has-text("Plunger friction")');
  await page.waitForSelector('tr:has-text("Plunger friction"):has-text("dc1.friction"):has-text("N")');
  assert.match(await signalRow.innerText(), /\d/); // the latest reading
  assert.equal(
    await signalRow.locator('a:has-text("Plot")').getAttribute('href'),
    `#/explorer?signal=${encodeURIComponent(friction.id)}`,
  );
  const sheet = await page.locator('.plant-sheet').innerText();
  for (const text of ['Vendor C', 'PLC DC-01', 'OPC UA', 'DC-01 manual', 'Die-caster DC-02'])
    assert.ok(sheet.includes(text), `${text} missing`);

  // Back up the trail, and on to the next machine through what it feeds.
  await page.click('#crumbs a:has-text("DC line 1")');
  await page.waitForSelector('.place-grid');
  await page.goBack();
  await page.click('.plant-sheet a:has-text("Die-caster DC-02")');
  await page.waitForSelector('.page-head h1:has-text("Die-caster DC-02")');

  // Finding a place: typing carries on while the list renders; Enter goes to the best match.
  await page.click('[data-plant-search] input');
  await page.keyboard.type('dc');
  await page.waitForSelector('[data-plant-results] a:has-text("Die-caster DC-02")');
  await page.keyboard.type('-01');
  assert.equal(await page.inputValue('[data-plant-search] input'), 'dc-01');
  await page.waitForSelector('[data-plant-results]:not(:has-text("Die-caster DC-02"))');
  await page.waitForSelector('[data-plant-results] a:has-text("Die-caster DC-01")');
  await page.press('[data-plant-search] input', 'Enter');
  await page.waitForSelector('.page-head h1:has-text("Die-caster DC-01")');
  assert.equal(await page.locator('[data-plant-results]').count(), 0);
  await page.fill('[data-plant-search] input', 'kiln');
  await page.waitForSelector('[data-plant-results]:has-text("No place is called")');

  // Details: the warning on the Warnings page.
  await page.click(`[data-open-warning="${out}"]`);
  await page.waitForSelector('[data-warning-detail]:has-text("dc1.friction")');

  // A link to a place the ontology no longer has.
  await page.evaluate(() => (location.hash = '#/plant/gone'));
  await page.waitForSelector('[role=alert]:has-text("isn’t in the ontology any more")');
  assert.deepEqual(errors, []);
});

test('a place’s warnings keep a German noun’s capital, and English reads as a sentence', async (t) => {
  const fake = createFakeApi();
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  const node = (id, type, label) => ({ kind: 'addNode', node: { id, type, label, props: {} } });
  const has = (from, to) => ({ kind: 'addEdge', edge: { id: `${from}-${to}`, from, rel: 'contains', to } });
  const now = new Date().toISOString();
  // A machine for each state a warning can be in.
  const states = {
    out: { is: {}, en: 'signal still out', de: 'Signal noch außerhalb' },
    new: { is: { ended_at: now }, en: 'nobody has it', de: 'niemand zuständig' },
    taken: { is: { ended_at: now, acknowledged_at: now }, en: 'being handled', de: 'in Bearbeitung' },
  };
  const ids = Object.keys(states);
  fake.commitAs(
    'maria',
    [
      node('l1', 'Line', 'Line 1'),
      ...ids.flatMap((id) => [
        node(id, 'Machine', `Press ${id}`),
        node(`${id}-s`, 'Signal', 'Force'),
        has('l1', id),
        has(id, `${id}-s`),
      ]),
    ],
    'add line 1',
  );
  for (const id of ids) {
    fake.addSignal(`${id}.force`, { node_id: `${id}-s` });
    fake.raiseWarning(`${id}.force`, [], {
      started_at: new Date(Date.now() - 600_000).toISOString(),
      last_at: now,
      peak: 9,
      baseline: 1,
      threshold: 3,
      readings: 5,
      ...states[id].is,
    });
  }
  for (const [lang, one] of [
    ['en', '1 warning'],
    ['de', '1 Warnung'],
  ]) {
    const { page, errors } = await openPage();
    t.after(() => page.close());
    await page.goto(`${httpBase}?lang=${lang}&api=${encodeURIComponent(apiUrl)}#/plant/l1`);
    for (const id of ids) {
      const badge = page.locator(`.place-card[data-place="${id}"] .badge:has-text("${one}")`);
      await badge.waitFor({ timeout: 5000 });
      assert.equal(await badge.innerText(), `${one}: ${states[id][lang]}`);
    }
    assert.deepEqual(errors, []);
  }
});

// German writes its nouns with a capital, also in a sentence (#613): each place that put a label into
// one, read on its page.
test('labels put into a German sentence keep their nouns’ capitals (#613)', async (t) => {
  const fake = createFakeApi({ roles: { 'demo@example.com': 'admin' } });
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  const { out, over } = raiseFrictionWarnings(fake);
  const signal = fake.addSignal('dc1.friction', { source: 'edge:edge-01', unit: 'N' });
  const end = Date.parse('2026-09-08T00:00:00Z');
  const day = 86_400_000;
  for (let i = 0; i < 8 * 96; i++)
    fake.samples.set(`dc1.friction|${new Date(end - (i + 1) * 900_000).toISOString().replace('Z', '000Z')}`, i % 7);
  signal.last_at = new Date(end - 900_000).toISOString();
  for (let i = 0; i < 30; i++) fake.auditAs('site.review_policy', { required: false }, { required: true });

  let page;
  const failed = [];
  const open = async (hash) => {
    const opened = await openPage(); // its own, so no page keeps what another chose
    t.after(() => opened.page.close());
    failed.push(opened.errors);
    page = opened.page;
    await page.goto(`${httpBase}?lang=de&api=${encodeURIComponent(apiUrl)}#/${hash}`);
  };
  const toast = async (start) =>
    (await page.locator(`.toast-item .toast-title:has-text("${start}")`).first().innerText()).trim();
  const said = {};

  await open(`warnings?warning=${out}`);
  await page.selectOption('#warning-form [name=outcome]', 'true_alarm');
  await page.click('[data-act=resolve]');
  said.warning = await toast('Abgeschlossen als');
  await page.waitForSelector('[data-warning-detail] .thread:has-text("abgeschlossen:")');
  said.activity = (await page.locator('[data-warning-detail] .thread').innerText()).match(
    /abgeschlossen: .*?larm/i,
  )?.[0];

  await open('shopfloor');
  await page.click(`[data-resolve="${over}"]`);
  await page.click(`[data-outcome=false_alarm][data-id="${over}"]`);
  said.shopfloor = await toast('Abgeschlossen als');

  const held = fake.holdNext('GET', /\/agents$/);
  await open('home');
  said.home = (await page.locator('[aria-labelledby=home-agents] .loading').textContent()).trim();
  held.release();

  await open('onboarding');
  await page.click('.wizard [data-step=outline]');
  said.wizard = await page.locator('.wizard-panel p.mt-4 [data-step=agent]').innerText();

  const range = `from=${new Date(end - day).toISOString()}&to=${new Date(end).toISOString()}`;
  await open(`explorer?signals=${signal.id}&${range}`);
  await page.click('[data-compare-mode=ranges]');
  await page.selectOption('#compare-form [name=against]', 'week');
  said.compare = (await page.locator('[data-compare] svg.chart').first().getAttribute('aria-label')).match(
    /^dc1\.friction: .*? früher/,
  )?.[0];

  await open('settings');
  said.table = await page.locator('#audit .table-paging').getAttribute('aria-label');
  await page.click('#agent-form [type=submit]');
  said.form = await page.locator('#agent-form .field-error').innerText();

  assert.deepEqual(said, {
    warning: 'Abgeschlossen als echter Alarm',
    activity: 'abgeschlossen: echter Alarm',
    shopfloor: 'Abgeschlossen als Fehlalarm',
    home: 'Wird geladen: Edge-Agents…',
    wizard: 'Weiter: Edge-Agent verbinden',
    compare: 'dc1.friction: dieser Zeitraum und dieselbe Zeit eine Woche früher',
    table: 'Seiten von Audit-Log',
    form: 'Name des neuen Agents eingeben',
  });
  assert.deepEqual(failed.flat(), []);
});

// An error names its field, also where the label isn't the field's name or has code inside (#613).
test('errors name the fields whose labels are a sentence or hold code (#613)', async (t) => {
  const fake = createFakeApi({ oidc: true, roles: { 'demo@example.com': 'admin' } });
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  const example = (tenant) => `https://login.microsoftonline.com/<${tenant}>/v2.0`;
  for (const [lang, label, said] of [
    [
      'en',
      "Or with your organisation's own sign-in",
      {
        orgFormat: 'Check the format of the organisation’s short name',
        org: 'Enter the organisation’s short name',
        issuer: `Enter the issuer (the tokens’ iss; Entra ID: ${example('tenant ID')})`,
        audience: 'Enter the audience (the API app’s ID, as the tokens’ aud names it)',
        token: 'Enter the new token’s name',
      },
    ],
    [
      'de',
      'Oder mit der eigenen Anmeldung Ihrer Organisation',
      {
        orgFormat: 'Format von Kurznamen der Organisation prüfen',
        org: 'Kurznamen der Organisation eingeben',
        issuer: `Issuer (iss der Tokens; Entra ID: ${example('Mandanten-ID')}) eingeben`,
        audience: 'Audience (die ID der API-App, wie aud in den Tokens sie nennt) eingeben',
        token: 'Namen des neuen Tokens eingeben',
      },
    ],
  ]) {
    const { page, errors } = await openPage();
    t.after(() => page.close());
    await page.goto(`${httpBase}?lang=${lang}&api=${encodeURIComponent(apiUrl)}#/settings`);
    await page.waitForSelector('#scim-token-form');
    const refused = async (form, name, value) => {
      await page.fill(`${form} [name=${name}]`, value);
      await page.click(`${form} [type=submit]`);
      return page.locator(`${form} label:has([name=${name}]) .field-error`).innerText();
    };
    const org = page.locator('#org-sign-in-form').getByRole('textbox', { name: label, exact: true });
    assert.equal(await org.getAttribute('name'), 'org'); // still called what its label says
    assert.deepEqual(
      {
        orgFormat: await refused('#org-sign-in-form', 'org', 'a b'),
        org: await refused('#org-sign-in-form', 'org', ''),
        issuer: await refused('#org-provider-form', 'issuer', ''),
        audience: await refused('#org-provider-form', 'audience', ''),
        token: await refused('#scim-token-form', 'name', ''),
      },
      said,
    );
    assert.deepEqual(errors, []);
  }
});

test('the plant navigator walks one’s own plant', async (t) => {
  const { page, errors } = await openPage();
  t.after(() => page.close());
  await ownPlant(page);
  await page.goto(`${httpBase}#/plant?plant=own`);
  await page.waitForSelector('.page-head h1:has-text("Demo Cell Plant")');
  await page.waitForSelector('.place-card:has-text("Housing Casting"):has-text("3 warnings")');
  await page.click('.place-card:has-text("Housing Casting")');
  await page.click('.place-card:has-text("Die-cast Line 1")');
  await page.click('.place-card:has-text("Die-caster DC-02")');
  await page.waitForSelector('tr:has-text("Plunger velocity"):has-text("m/s")');
  await page.waitForSelector('.plant-sheet:has-text("Plunger friction virtual sensor")');
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  assert.ok(overflow <= 0, `page scrolls sideways by ${overflow}px`);
  assert.deepEqual(errors, []);
});

// The mapping step's words for what is left (#545), in English and German: a tag that reads as an event
// stream waits for its kind, the tags left to map with what to do (a renamed tag that stopped says so), and
// how many more there are; and with only event streams, one without its kind counts among them.
for (const [lang, say] of [
  [
    'en',
    {
      eventLike: '1 tag looks like an event stream (mes.p1.downtime): set its kind',
      left: 'Tags left to map',
      stopped: 'No readings for over a week, while other tags still send',
      create: 'Create a Signal node for it',
      more: '2 more tags are left on the Signals page.',
      eventsOnly: 'Only event streams have arrived so far (1 tag',
      sensor: 'It’s a sensor',
      sensorDone: 'dc01.emergency.stop is a sensor',
    },
  ],
  [
    'de',
    {
      eventLike: '1 Tag sieht wie ein Ereignisstrom aus (mes.p1.downtime): Legen Sie seine Art',
      left: 'Noch zuzuordnende Tags',
      stopped: 'Seit über einer Woche keine Messwerte, während andere Tags weiter senden',
      create: 'Einen Signal-Knoten dafür anlegen',
      more: '2 weitere Tags sind auf der Seite Signale noch zuzuordnen.',
      eventsOnly: 'Bisher sind nur Ereignisströme angekommen (1 Tag',
      sensor: 'Es ist ein Sensor',
      sensorDone: 'dc01.emergency.stop ist ein Sensor',
    },
  ],
]) {
  test(`the mapping step names what is left and why, in ${lang} (#545)`, async (t) => {
    const open = async (fake) => {
      const apiUrl = await fake.listen();
      t.after(() => fake.close());
      const { page, errors } = await openPage();
      t.after(() => page.close());
      await page.goto(`${httpBase}?lang=${lang}&api=${encodeURIComponent(apiUrl)}#/onboarding`);
      await page.click('[data-step=mapping]');
      await page.waitForSelector('.wizard-panel [data-step=dashboard]');
      return { page, errors };
    };
    const now = Date.now();
    const at = (days) => [{ at: new Date(now - days * 86_400_000).toISOString(), value: 1 }];

    // Only an event stream whose kind isn't set: it counts among the event streams, not as no tags at all.
    const first = createFakeApi();
    first.addSignals([{ tag: 'mes.p1.downtime', source: 'edge:edge-01', readings: at(0) }]);
    const a = await open(first);
    await a.page.waitForSelector(`.wizard-panel:has-text("${say.eventsOnly}")`);
    await a.page.waitForSelector(`.wizard-panel:has-text("${say.eventLike}")`);
    assert.deepEqual(a.errors, []);

    // Then 22 tags of readings, one renamed a month ago, and the same event stream.
    const fake = createFakeApi();
    fake.addSignals([
      { tag: 'mes.p1.downtime', source: 'edge:edge-01', readings: at(0) },
      { tag: 'ep01.current_ripple', source: 'edge:edge-01', readings: at(0) },
      { tag: 'ep01.ripple_pct', source: 'edge:edge-01', readings: at(30) },
      ...Array.from({ length: 20 }, (_, i) => ({
        tag: `p1.t${String(i + 1).padStart(2, '0')}`,
        source: 'edge:edge-01',
        readings: at(0),
      })),
    ]);
    const { page, errors } = await open(fake);
    await page.waitForSelector(`.wizard-panel:has-text("${say.eventLike}")`); // with tags of readings too
    await page.waitForSelector(`.wizard-panel h3:has-text("${say.left}")`);
    await page.waitForSelector(`tr[data-key="left-ep01.ripple_pct"]:has-text("${say.stopped}")`);
    await page.waitForSelector(`tr[data-key="left-ep01.current_ripple"]:has-text("${say.create}")`);
    assert.equal(await page.locator('tr[data-key^="left-"]').count(), 20);
    await page.waitForSelector(`.wizard-panel:has-text("${say.more}")`);
    assert.deepEqual(errors, []);

    // A reading named like an event (an emergency stop's state): "It's a sensor" makes it a tag to map.
    const third = createFakeApi();
    third.addSignals([
      { tag: 'dc01.emergency.stop', source: 'edge:edge-01', readings: at(0) },
      { tag: 'dc01.force', source: 'edge:edge-01', readings: at(0) },
    ]);
    const c = await open(third);
    await c.page.waitForSelector('tr[data-key="left-dc01.force"]');
    assert.equal(await c.page.locator('tr[data-key="left-dc01.emergency.stop"]').count(), 0);
    const mark = c.page.locator('li:has(code:text-is("dc01.emergency.stop")) [data-sensor]');
    assert.equal((await mark.innerText()).trim(), say.sensor);
    await mark.click();
    await c.page.waitForSelector(`#toast:has-text("${say.sensorDone}")`);
    await c.page.waitForSelector('tr[data-key="left-dc01.emergency.stop"]');
    assert.equal(await c.page.locator('[data-sensor]').count(), 0); // no longer waiting for its kind
    assert.deepEqual(c.errors, []);

    // A viewer sees the note but no button: marking is for engineers and admins.
    const fourth = createFakeApi({ roles: { 'demo@example.com': 'viewer' } });
    fourth.addSignals([
      { tag: 'dc01.emergency.stop', source: 'edge:edge-01', readings: at(0) },
      { tag: 'dc01.force', source: 'edge:edge-01', readings: at(0) },
    ]);
    const v = await open(fourth);
    await v.page.waitForSelector('.wizard-panel code:text-is("dc01.emergency.stop")');
    assert.equal(await v.page.locator('[data-sensor]').count(), 0);
    assert.deepEqual(v.errors, []);
  });
}

test('setting up a site: outline the plant, connect an agent, map a tag, open the first dashboard', async (t) => {
  const fake = createFakeApi({ roles: { 'demo@example.com': 'admin', 'viewer@example.com': 'viewer' } });
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  const { page, errors } = await openAs(t, apiUrl, null, 'onboarding');
  await page.waitForSelector('.wizard-panel h2:has-text("Outline the plant")'); // the first step not done
  assert.match(await page.locator('.wizard-steps li.done').first().innerText(), /Create the site/);

  // Another site, by an admin: the slug follows the name.
  await page.click('[data-step=site]');
  await page.fill('#new-site [name=name]', 'Plant 2');
  assert.equal(await page.inputValue('#new-site [name=slug]'), 'plant-2');
  await page.click('#new-site button[type=submit]');
  await page.waitForSelector('#toast:has-text("Plant 2 created")');
  await page.waitForSelector('[data-open-site]:has-text("Set up Plant 2 now")');
  await page.click('#new-site button[type=submit]');
  await page.fill('#new-site [name=name]', 'Plant 2');
  await page.click('#new-site button[type=submit]');
  await page.waitForSelector('#new-site [name=slug][aria-invalid=true]'); // refused on the slug (U2.07)
  await page.waitForSelector('#new-site .field-error:has-text("already has a site called plant-2")');

  // The plant outlined: a line of two machines, each with its PLC.
  await page.click('[data-step=outline]');
  await page.fill('#outline [name=line]', 'Line 1');
  await page.fill('#outline [name=machines]', 'Press 1\nPress 2');
  await page.click('#outline button[type=submit]');
  await page.waitForSelector('#toast:has-text("Line 1 added to the ontology")');
  await page.waitForSelector('.wizard-steps li.done:has-text("2 machines in the ontology")');
  await page.waitForSelector('.wizard-panel h2:has-text("Connect an edge agent")');

  // An agent: its token once, with its config; the page sees its first heartbeat by itself.
  await page.click('#new-agent button[type=submit]');
  await page.waitForSelector('[data-agent-token]');
  const token = (await page.locator('[data-agent-token] pre').first().innerText()).trim();
  assert.match(token, /^tla_/);
  assert.match(await page.locator('[data-agent-token]').innerText(), new RegExp(`url = "${apiUrl}"`));
  await page.waitForSelector('[role=status]:has-text("Waiting for the agent’s first heartbeat")');
  // The page checks every 5 s, and leaves what is being typed alone until there is news.
  await page.click('[data-step=outline]');
  await page.fill('#outline [name=line]', 'Line 2');
  await page.waitForTimeout(6_000);
  assert.equal(await page.inputValue('#outline [name=line]'), 'Line 2');
  await page.click('[data-step=agent]');
  fake.heartbeat(token);
  await page.waitForSelector('.wizard-steps li.done:has-text("1 agent has called in")', { timeout: 15_000 });
  await page.waitForSelector('.wizard-panel h2:has-text("Map the tags")');
  await page.waitForSelector('.wizard-panel:has-text("No tags have arrived yet")');

  // A tag arrives and is mapped to a Signal node of Press 1's PLC: Press 1 is the first dashboard.
  fake.commitAs(
    'maria',
    [
      { kind: 'addNode', node: { id: 'sig-force', type: 'Signal', label: 'Force', props: { unit: 'kN' } } },
      { kind: 'addEdge', edge: { id: 'e-force', from: 'plc-press-1', rel: 'emits', to: 'sig-force' } },
    ],
    'force',
  );
  // An event stream first: it has no Signal node to map, so it isn't among the tags (review H-08).
  fake.addSignal('p1.downtime', { source: 'edge:edge-01', event_kind: 'downtime' });
  // One whose kind isn't set yet waits for it, said as such, rather than counting as a tag to map (#545).
  fake.addSignal('p1.scrap', { source: 'edge:edge-01' });
  await page.click('[data-onboarding-refresh]');
  await page.waitForSelector('.wizard-panel:has-text("Only event streams have arrived so far (2 tags")');
  await page.waitForSelector('.wizard-panel:has-text("1 tag looks like an event stream (p1.scrap): set its kind")');
  fake.addSignal('p1.force', { source: 'edge:edge-01' });
  await page.click('[data-onboarding-refresh]');
  await page.waitForSelector('.wizard-panel:has-text("0 of 1 tags are mapped")');
  // The tags left are named, each with what to do.
  await page.waitForSelector('.wizard-panel h3:has-text("Tags left to map")');
  await page.waitForSelector('.wizard-panel tr:has-text("p1.force"):has-text("Create a Signal node for it")');
  assert.equal(await page.locator('.wizard-steps li.done:has-text("Map the tags")').count(), 0);
  fake.addSignal('p1.force', { node_id: 'sig-force' });
  await page.click('[data-onboarding-refresh]');
  await page.waitForSelector('.wizard-panel h2:has-text("Open the first dashboard")');
  await page.waitForSelector('.wizard-panel [role=status]:has-text("This site is set up")');
  assert.equal(await page.locator('.wizard-steps li.done').count(), 5);
  await page.click('.wizard-panel a:has-text("Open Press 1")');
  await page.waitForSelector('.page-head h1:has-text("Press 1")');
  await page.waitForSelector('tr:has-text("Force"):has-text("p1.force")');
  assert.deepEqual(
    errors.filter((e) => !/status of 409/.test(e)), // the second Plant 2, refused
    [],
  );

  // Viewers follow the progress but leave the steps to engineers and admins.
  const v = await openAs(t, apiUrl, 'viewer@example.com', 'onboarding');
  await v.page.click('[data-step=outline]');
  await v.page.waitForSelector('.wizard-panel:has-text("Engineers and admins of the site outline the plant")');
  await v.page.click('[data-step=agent]');
  await v.page.waitForSelector('.wizard-panel:has-text("Admins of the site register edge agents")');
  assert.equal(await v.page.locator('#outline, #new-agent').count(), 0);
  assert.deepEqual(v.errors, []);
});

test('the ontology’s line of change requests waiting is read quietly: a failure says nothing (H-09)', async (t) => {
  const fake = createFakeApi();
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  const node = { id: 'm9', type: 'Machine', label: 'Press 9', props: { vendor: 'Bühler' } };
  fake.requestReviewAs('demo@example.com', [{ kind: 'addNode', node }], 'Add press 9');
  fake.failNext('GET', /\/reviews$/, 500, 'The reviews could not be read');
  const { page, errors } = await openAs(t, apiUrl, null, 'ontology');
  await page.waitForSelector('.source-bar:has-text("Shared through the Tiles API")');
  await waitFor(() => errors.some((e) => /status of 500/.test(e))); // the line's read, refused
  await page.waitForTimeout(500);
  assert.equal(await page.locator('#toast .toast-item').count(), 0);
  assert.equal(await page.locator('#toast:has-text("could not be read")').count(), 0);
  assert.equal(await page.locator('[data-waiting]').count(), 0);
  // Asked again when the tab is shown, it is there.
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await page.waitForSelector('[data-waiting]:has-text("Change request #1 waits for review: Add press 9")');
  assert.deepEqual(
    errors.filter((e) => !/status of 500/.test(e)),
    [],
  );
});

test('outlining a plant on a site that requires reviews names the change request made (H-09)', async (t) => {
  const fake = createFakeApi({ roles: { 'demo@example.com': 'admin' } });
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  fake.requireReview();
  const { page, errors } = await openAs(t, apiUrl, null, 'onboarding');
  await page.waitForSelector('.wizard-panel h2:has-text("Outline the plant")');
  await page.fill('#outline [name=line]', 'Line 1');
  await page.fill('#outline [name=machines]', 'Press 1');
  await page.click('#outline button[type=submit]');
  await page.waitForSelector('#toast:has-text("Sent change request #1 for review")');
  await page.click('#toast [data-toast-action]:has-text("Open")');
  await page.waitForFunction(() => location.hash === '#/reviews/1');
  await page.waitForSelector('[data-review-detail]:has-text("#1")');
  assert.deepEqual(errors, []);
});

test('the site wizard runs to its end on the demo plant, without the API (U4.10)', async () => {
  const { page, errors } = await openPage({ viewport: { width: 1280, height: 900 } });
  await page.goto(`${httpBase}#/onboarding`);
  await page.waitForSelector('#view [role=note]:has-text("demo plant")');
  // The site is this browser's, and the demo is outlined: on to the agent.
  assert.equal(await page.locator('.wizard-steps li.done').count(), 2);
  assert.equal(await page.locator('#wizard-title').innerText(), 'Connect an edge agent');
  await page.waitForSelector('.code-block:has-text("https://tiles.example.com")');
  await page.click('[data-demo-agent]');
  await page.waitForSelector('#toast:has-text("edge-01 (demo) called in")');
  // Its tags, each with a suggestion: one mapped, then the rest.
  await page.waitForSelector('#wizard-title:has-text("Map the tags")');
  assert.equal(await page.locator('#view tbody tr').count(), 6);
  await page.click('[data-map-tag="dc02.hyd_pressure"]');
  await page.waitForSelector('#toast:has-text("dc02.hyd_pressure mapped")');
  await page.waitForSelector('tr[data-key="tag-dc02.hyd_pressure"]:has-text("Mapped")');
  assert.match(await page.locator('tr[data-key="tag-dc02.die_temp"]').innerText(), /New Signal node Die temperature/);
  await page.click('[data-map-all]');
  await page.waitForSelector('#toast:has-text("Tags mapped")');
  await page.waitForFunction(() => document.querySelectorAll('#view tbody tr:has(.badge.good)').length === 6);
  assert.equal(await page.locator('[data-map-tag], [data-map-all]').count(), 0);
  // The first dashboard: every step done.
  await page.click('button[data-step="dashboard"]');
  await page.waitForSelector('#view [role=status]:has-text("This site is set up")');
  assert.equal(await page.locator('.wizard-steps li.done').count(), 5);
  await page.click('a:has-text("Open Die-caster DC-02")');
  await page.waitForFunction(() => location.hash === '#/plant/m-dc02?plant=own');
  await page.waitForSelector('#view h1:has-text("Die-caster DC-02")');
  // The mapping is in the ontology: the new Signal node, under the die-caster's PLC.
  await page.waitForSelector('#view:has-text("Die temperature")');
  // Another line, outlined in this browser's ontology.
  await page.goto(`${httpBase}#/onboarding`);
  await page.click('button[data-step="outline"]');
  await page.fill('#outline [name=line]', 'Die-cast Line 2');
  await page.fill('#outline [name=machines]', 'Die-caster DC-03');
  await page.click('#outline button[type=submit]');
  await page.waitForSelector('#toast:has-text("Die-cast Line 2 added to the ontology")');
  await page.waitForSelector('.wizard-steps li.done:has-text("4 machines in the ontology")');
  assert.deepEqual(errors, []);
  await page.close();
});

test('assigning never unassigns someone the list of people lacks, and a no-op assign says so', async (t) => {
  const fake = createFakeApi();
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  const id = fake.raiseWarning('dc3.friction', [], {
    started_at: new Date(Date.now() - 30 * 60_000).toISOString(),
    last_at: new Date(Date.now() - 60_000).toISOString(),
    peak: 3000,
    baseline: 1800,
    threshold: 2200,
    readings: 29,
    acknowledged_at: new Date().toISOString(),
    acknowledged_by: 'gone@example.com',
    assignee_id: 'gone@example.com', // someone who has left the site: not among its members
  });
  const a = await openAs(t, apiUrl, null, 'warnings');
  await a.page.click(`[data-warning="${id}"]`);
  await a.page.waitForSelector('#warning-form [name=assignee]');
  assert.equal(await a.page.locator('#warning-form [name=assignee]').inputValue(), 'gone@example.com');
  await a.page.click('[data-act=assign]');
  await a.page.waitForSelector('#toast:has-text("Already assigned to gone")');
  assert.match(await a.page.locator('[data-warning-detail]').innerText(), /for gone/);
  assert.deepEqual(a.errors, []);
});

test('the inbox pages through older warnings, and a warning that fails to load stays selected', async (t) => {
  const fake = createFakeApi();
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  const ids = Array.from({ length: 105 }, (_, i) =>
    fake.raiseWarning(`line${String(i).padStart(3, '0')}.friction`, [], {
      started_at: new Date(Date.now() - (200 - i) * 60_000).toISOString(),
      last_at: new Date(Date.now() - (199 - i) * 60_000).toISOString(),
      peak: 3000,
      baseline: 1800,
      threshold: 2200,
      readings: 2,
    }),
  );
  const a = await openAs(t, apiUrl, null, 'warnings');
  await a.page.waitForSelector('[data-more-warnings]');
  assert.equal(await a.page.locator('[data-warning-list] [data-warning]').count(), 100);
  await a.page.click('[data-more-warnings]');
  await a.page.waitForSelector(`[data-warning="${ids[0]}"]`); // the oldest
  assert.equal(await a.page.locator('[data-warning-list] [data-warning]').count(), 105);
  assert.equal(await a.page.locator('[data-more-warnings]').count(), 0);

  fake.failWarningGets(1);
  await a.page.click(`[data-warning="${ids[0]}"]`);
  await a.page.waitForSelector('[data-warning-detail]:has-text("could not be loaded")');
  assert.equal(await a.page.locator(`[data-warning="${ids[0]}"].sel`).count(), 1); // still selected
  await a.page.click('[data-refresh-warnings]');
  await a.page.waitForSelector('[data-warning-detail]:has-text("line000.friction")');
  await a.page.waitForSelector('#crumbs [aria-current=page]:has-text("line000.friction")');
  // The failed read showed a toast; nothing else went wrong.
  assert.deepEqual(
    a.errors.filter((e) => !/503/.test(e)),
    [],
  );
});

test('people promoted while you were elsewhere can be assigned when you come back', async (t) => {
  const fake = createFakeApi({ roles: { 'viewer@example.com': 'viewer' } });
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  const { out } = raiseFrictionWarnings(fake);
  await openAs(t, apiUrl, 'viewer@example.com', 'warnings'); // a member of the site, as a viewer
  const a = await openAs(t, apiUrl, null, 'warnings');
  await a.page.click(`[data-warning="${out}"]`);
  await a.page.waitForSelector('#warning-form [name=assignee]');
  assert.equal(await a.page.locator('#warning-form [name=assignee] option[value="viewer@example.com"]').count(), 0);
  fake.setRole('viewer@example.com', 'engineer');
  // Away and straight back: both navigations' events run once the hash is back on Warnings.
  await a.page.evaluate(() => {
    location.hash = '#/signals';
    location.hash = '#/warnings';
  });
  await a.page.waitForSelector('#warning-form [name=assignee] option[value="viewer@example.com"]', {
    state: 'attached',
  });
  assert.deepEqual(a.errors, []);
});

test('notifications: people choose their emails; admins set the Teams channel and see what failed', async (t) => {
  const fake = createFakeApi({ roles: { 'demo@example.com': 'admin', 'viewer@example.com': 'viewer' } });
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  fake.addDelivery({
    recipient: 'eng2@example.com',
    signal_tag: 'dc1.friction',
    sent_at: new Date().toISOString(),
    attempts: 1,
  });
  fake.addDelivery({
    channel: 'teams',
    recipient: 'Teams channel',
    signal_tag: 'dc1.friction',
    attempts: 6,
    failed_at: new Date().toISOString(),
    last_error: 'Teams answered 404',
  });
  const a = await openAs(t, apiUrl, null, 'settings');
  await a.page.waitForSelector('#notify-prefs [data-notify-email]:has-text("Emails go to demo@example.com")');
  assert.equal(await a.page.isChecked('#notify-prefs [name=on_assigned]'), true);
  assert.equal(await a.page.isChecked('#notify-prefs [name=on_raised]'), false);
  await a.page.check('#notify-prefs [name=on_raised]');
  // The page re-renders as the API answers; a choice not yet saved survives it.
  await rerender(a.page);
  await a.page.waitForSelector('#notify-prefs [data-notify-email]:has-text("Emails go to")');
  assert.equal(await a.page.isChecked('#notify-prefs [name=on_raised]'), true);
  await a.page.click('#notify-prefs button[type=submit]');
  await a.page.waitForSelector('#toast:has-text("Notification preferences saved")');

  // The Teams channel: a URL elsewhere is refused; a Teams one is kept, and only its host shown.
  await a.page.waitForSelector('[data-teams-status]:has-text("No channel yet")');
  await a.page.fill('#teams-form [name=url]', 'https://intranet.example.com/hook');
  await a.page.click('#teams-form button[type=submit]');
  // The API's refusal is under the field and in the summary, which has the focus; no toast (U2.07).
  const urlBox = a.page.locator('#teams-form [name=url]');
  await a.page.waitForSelector('#teams-form .field-error:has-text("Not a Microsoft Teams webhook: its host must end")');
  assert.equal(await urlBox.getAttribute('aria-invalid'), 'true');
  const refusedId = await a.page.locator('#teams-form .field-error').getAttribute('id');
  assert.ok((await urlBox.getAttribute('aria-describedby')).split(' ').includes(refusedId));
  await a.page.waitForSelector('#teams-form > .error-summary a:has-text("Not a Microsoft Teams webhook")');
  assert.equal(await a.page.evaluate(() => document.activeElement?.className), 'error-summary');
  assert.equal(await a.page.locator('.toast-item:has-text("Teams webhook")').count(), 0);
  a.errors.length = 0; // the refusal: "Failed to load resource" (422)
  // Drawn again, the form keeps what was typed, the focus and the error, to put right.
  await urlBox.focus();
  await refresh(a.page);
  assert.equal(await urlBox.inputValue(), 'https://intranet.example.com/hook');
  assert.equal(await urlBox.evaluate((el) => document.activeElement === el), true);
  await a.page.waitForSelector('#teams-form .field-error:has-text("Not a Microsoft Teams webhook")');
  assert.deepEqual(a.errors, []);
  const hook = 'https://acme.webhook.office.com/webhookb2/secret-part/IncomingWebhook/1/2';
  await a.page.fill('#teams-form [name=url]', hook);
  await rerender(a.page);
  await a.page.waitForSelector('[data-teams-status]:has-text("No channel yet")');
  assert.equal(await a.page.inputValue('#teams-form [name=url]'), hook);
  await a.page.click('#teams-form button[type=submit]');
  await a.page.waitForSelector('[data-teams-status]:has-text("Connected to a channel at acme.webhook.office.com")');
  assert.equal(fake.teamsUrl(), hook);
  assert.equal(await a.page.inputValue('#teams-form [name=url]'), '');
  assert.doesNotMatch(await a.page.content(), /secret-part/);
  // Pausing it needs no URL again: the one set is kept.
  await a.page.uncheck('#teams-form [name=on_raised]');
  await a.page.click('#teams-form button[type=submit]');
  await a.page.waitForSelector('[data-teams-status]:has-text("posting nothing for now")');
  assert.equal(fake.teamsUrl(), hook);

  // What was sent, and what failed with why.
  const rows = a.page.locator('[data-deliveries] tbody tr');
  await rows.first().waitFor();
  assert.match(
    await rows.nth(0).innerText(),
    /New warning · dc1\.friction\s+Teams channel\s+Gave up\s+Teams answered 404/,
  );
  assert.match(await rows.nth(1).innerText(), /eng2@example\.com\s+Sent/);

  // A reload shows the choices saved.
  await a.page.reload();
  await a.page.waitForSelector('#notify-prefs [data-notify-email]:has-text("Emails go to")');
  assert.equal(await a.page.isChecked('#notify-prefs [name=on_raised]'), true);

  const v = await openAs(t, apiUrl, 'viewer@example.com', 'settings');
  await v.page.waitForSelector('#notifications:has-text("Engineers and admins of the site choose")');
  assert.equal(await v.page.locator('#teams-form').count(), 0);
  assert.deepEqual(
    [...a.errors, ...v.errors].filter((e) => !/422/.test(e)),
    [],
  );
});

// Re-renders the current page, as the app does when an answer from the API arrives.
// Draws the page again as a background refresh does (the browser back online: js/app.ts), not as a
// navigation: focus stays where it is.
async function refresh(page) {
  await page.evaluate(() => {
    document.querySelector('#view').insertAdjacentHTML('beforeend', '<i data-rerender-mark></i>');
    window.dispatchEvent(new Event('online'));
  });
  await page.waitForFunction(() => !document.querySelector('[data-rerender-mark]'));
}

async function rerender(page) {
  await page.evaluate(() => {
    document.querySelector('#view').insertAdjacentHTML('beforeend', '<i data-rerender-mark></i>');
    window.dispatchEvent(new HashChangeEvent('hashchange'));
  });
  await page.waitForFunction(() => !document.querySelector('[data-rerender-mark]')); // drawn afresh
}

function performanceReport() {
  const now = Date.now();
  const iso = (minutesAgo) => new Date(now - minutesAgo * 60_000).toISOString();
  const scores = (extra = {}) => ({
    warnings: 3,
    true_warnings: 3,
    false_warnings: 0,
    pending_warnings: 0,
    events: 4,
    caught: 3,
    recall: 0.75,
    precision: 1,
    false_per_day: 0,
    warning_seconds: { count: 3, min: 6080, p10: 6175, median: 6555, p90: 7543, max: 7790 },
    confirmed: { true_alarm: 1, false_alarm: 0, unknown: 0, unresolved: 2 },
    ...extra,
  });
  return {
    start: iso(30 * 24 * 60),
    end: iso(0),
    horizon_seconds: 28_800,
    totals: scores(),
    detectors: [
      { id: 'd1', name: 'dc1-friction', signal_tag: 'dc1.friction', asset: 'DC-01', matched: true, ...scores() },
      {
        id: 'd2',
        name: 'dc2-friction',
        signal_tag: 'dc2.friction',
        asset: null,
        matched: false,
        ...scores({ warnings: 1, events: 0 }),
      },
    ],
    unwatched: [{ asset: 'DC-02', events: 1 }],
    events: [
      {
        at: iso(30),
        asset: 'DC-01',
        kind: 'scrap',
        signal_tag: 'mes.dc1.scrap',
        code: '3',
        warned_at: null,
        warning_seconds: null,
        detector: null,
        cause_seconds: null,
      },
      {
        at: iso(120),
        asset: 'DC-01',
        kind: 'downtime',
        signal_tag: 'mes.dc1.downtime',
        code: 'DT-SEIZURE',
        warned_at: iso(229),
        warning_seconds: 6555,
        detector: 'dc1-friction',
        cause_seconds: 2700,
      },
    ],
    time_to_cause: [
      { month: '2026-09', stops: 3, median_seconds: 5400 },
      { month: '2026-10', stops: 1, median_seconds: 2700 },
    ],
  };
}

test('warning performance: what the warnings caught, per detector, for the codes chosen', async (t) => {
  const fake = createFakeApi({ roles: { 'viewer@example.com': 'viewer' } });
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  fake.setPerformance(performanceReport());
  const a = await openAs(t, apiUrl, null, 'performance');
  await a.page.waitForSelector('[data-kpis]');
  const tiles = await a.page.locator('[data-kpis] .kpi').allInnerTexts();
  assert.match(tiles[0], /Events warned of \(recall\)\s+75\.0%\s+3 of 4/);
  assert.match(tiles[1], /Warnings an event followed \(precision\)\s+100\.0%/);
  assert.match(tiles[2], /Confirmed true by people\s+100\.0%\s+1 true, 0 false, 0 unknown, 2 open/);
  assert.match(tiles[3], /Warning time \(median\)\s+1 h 49 min/);
  const events = a.page.locator('tbody tr', { hasText: 'DT-SEIZURE' });
  assert.match(await events.innerText(), /warned\s+1 h 49 min ahead, by dc1-friction/);
  assert.match(await a.page.locator('tbody tr', { hasText: 'scrap' }).innerText(), /missed/);
  await a.page.waitForSelector('[data-unwatched]:has-text("No detector watches DC-02 (1 event)")');
  assert.match(await a.page.locator('[data-detector-row="d2"]').innerText(), /Set its asset/);
  // Time to cause (T10.04): the median per month, on the site's clock.
  const causes = await a.page.locator('[data-cause] tbody tr').allInnerTexts();
  assert.match(causes[0], /Sept? 2026\s+3\s+1 h 30 min/);
  assert.match(causes[1], /Oct 2026\s+1\s+45 min/);

  // Another period, horizon and codes: asked for as such.
  await a.page.selectOption('#performance-form [name=days]', '7');
  await a.page.selectOption('#performance-form [name=horizon]', '2');
  await a.page.fill('#performance-form [name=codes]', 'DT-SEIZURE, DT-LUBRICATION,DT-SEIZURE');
  await rerender(a.page); // an answer arriving meanwhile keeps what is being typed
  assert.equal(await a.page.inputValue('#performance-form [name=codes]'), 'DT-SEIZURE, DT-LUBRICATION,DT-SEIZURE');
  assert.equal(await a.page.inputValue('#performance-form [name=days]'), '7');
  await a.page.click('#performance-form button[type=submit]');
  await a.page.waitForSelector('[data-kpis]');
  assert.equal(fake.performanceQueries().at(-1), 'days=7&horizon_hours=2&codes=DT-SEIZURE&codes=DT-LUBRICATION');

  // Matching the second detector to its asset's events.
  await a.page.fill('[data-asset-form="d2"] [name=asset]', 'DC-02');
  await a.page.click('[data-asset-form="d2"] button');
  await a.page.waitForSelector('#toast:has-text("Matched to DC-02’s events")');
  await a.page.waitForSelector('[data-detector-row="d2"]:not(:has-text("Set its asset"))');

  const v = await openAs(t, apiUrl, 'viewer@example.com', 'performance');
  await v.page.waitForSelector('[data-detector-row="d1"]');
  assert.equal(await v.page.locator('[data-asset-form]').count(), 0);
  assert.deepEqual([...a.errors, ...v.errors], []);
});

test('warning performance: detectors with something to show first, those with nothing to count folded', async (t) => {
  const fake = createFakeApi();
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  const report = performanceReport();
  const [one] = report.detectors;
  const nothing = { warnings: 0, true_warnings: 0, caught: 0, recall: null, precision: null, warning_seconds: null };
  const detector = (name, extra) => ({ ...one, ...nothing, events: 0, id: name, name, ...extra });
  fake.setPerformance({
    ...report,
    detectors: [
      detector('a-nothing'),
      detector('b-missed', { events: 2, recall: 0 }),
      detector('c-no-asset', { asset: null, matched: false }),
      detector('d-earlier', { events: 1, caught: 1, recall: 1 }), // by a warning from before the period
      detector('e-many', { warnings: 1234 }),
    ],
  });
  const a = await openAs(t, apiUrl, null, 'performance');
  const names = () => a.page.locator('[data-detector-row] b').filter({ visible: true }).allInnerTexts();
  await a.page.waitForSelector('[data-detector-row]');
  const shown = ['d-earlier', 'e-many', 'b-missed', 'c-no-asset'];
  assert.deepEqual(await names(), shown);
  assert.equal(await a.page.locator('[data-detector-row="e-many"] td').nth(2).innerText(), '1,234');
  const fold = a.page.locator('[data-whole=quiet]');
  assert.equal(await fold.innerText(), 'Show 1 detector with nothing to count');
  await fold.click();
  await a.page.waitForSelector('[data-whole=quiet][aria-expanded=true]');
  assert.deepEqual(await names(), [...shown, 'a-nothing']);
  await a.page.evaluate(() => (location.hash = '#/signals'));
  await a.page.waitForSelector('[data-detector-row]', { state: 'detached' });
  await a.page.evaluate(() => (location.hash = '#/performance'));
  await a.page.waitForSelector('[data-detector-row]');
  assert.deepEqual(await names(), shown);
  // On paper every one is there.
  await a.page.emulateMedia({ media: 'print' });
  assert.equal((await names()).length, 5);
  assert.deepEqual(a.errors, []);
});

function roiReport() {
  const period = (start, end, downtime, scrap, warnings) => ({
    start,
    end,
    days: 30,
    parts: null,
    counts: { downtime: downtime * 30, scrap: scrap * 30 },
    rates: { downtime, scrap },
    by_asset: [{ asset: 'DC-01', downtime: downtime * 30, scrap: scrap * 30 }],
    warnings,
  });
  const none = {
    warnings: 0,
    events: 15,
    caught: 0,
    recall: null,
    precision: null,
    false_per_day: null,
    median_warning_seconds: null,
  };
  return {
    periods: {
      baseline: period('2026-05-01T00:00:00Z', '2026-05-31T00:00:00Z', 0.5, 0.2, none),
      pilot: period('2026-06-01T00:00:00Z', '2026-07-01T00:00:00Z', 0.125, 0.1, {
        warnings: 4,
        events: 4,
        caught: 3,
        recall: 0.75,
        precision: 1,
        false_per_day: 0,
        median_warning_seconds: 6540,
      }),
    },
    avoided: { stops: 11.25, downtime_hours: 28.125, scrap: 3, cost: 28275 },
    by_machine: [
      {
        asset: 'DC-01',
        baseline: { downtime: 15, scrap: 6 },
        pilot: { downtime: 3, scrap: 3 },
        avoided: { stops: 12.25, downtime_hours: 30.625, scrap: 3, cost: 30775 },
      },
      {
        asset: 'DC-02',
        baseline: { downtime: 0, scrap: 0 },
        pilot: { downtime: 1, scrap: 0 },
        avoided: { stops: -1, downtime_hours: -2.5, scrap: 0, cost: -2500 },
      },
    ],
    by_model: [
      { detector: 'dc1-friction', stops_warned: 2, share: 2 / 3, stops: 7.5, downtime_hours: 18.75, cost: 18750 },
      { detector: 'dc1-current', stops_warned: 1, share: 1 / 3, stops: 3.75, downtime_hours: 9.375, cost: 9375 },
    ],
    inputs: { currency: 'EUR' },
    digest: 'a'.repeat(64),
    markdown: '# ROI report\n',
  };
}

test('the ROI report: the periods and costs asked for, the numbers shown, the Markdown downloaded', async (t) => {
  const fake = createFakeApi();
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  fake.setPerformance(performanceReport());
  fake.setRoi(roiReport());
  const a = await openAs(t, apiUrl, null, 'performance');
  await a.page.waitForSelector('#roi-form');
  // The first periods: the last 30 days, and the 90 before them.
  const pilotFrom = await a.page.inputValue('#roi-form [name=pilotFrom]');
  const baselineTo = await a.page.inputValue('#roi-form [name=baselineTo]');
  assert.equal(Date.parse(pilotFrom) - Date.parse(baselineTo), 86_400_000);

  // A baseline that ends before it starts is refused on the form.
  await a.page.fill('#roi-form [name=baselineFrom]', '2026-05-01');
  assert.equal(await a.page.locator('#reads-as-baselineFrom').innerText(), '1 May 2026'); // review H-18
  await a.page.fill('#roi-form [name=baselineTo]', '2026-04-01');
  await a.page.fill('#roi-form [name=pilotFrom]', '2026-06-01');
  await a.page.fill('#roi-form [name=pilotTo]', '2026-06-30');
  await a.page.click('#roi-form button[type=submit]');
  await a.page.waitForSelector('#roi-form [name=baselineTo][aria-invalid=true]');
  assert.match(await a.page.locator('#roi-form').innerText(), /Choose a last day on or after the first/);
  assert.equal(fake.roiRequests().length, 0);

  await a.page.fill('#roi-form [name=baselineTo]', '2026-05-30');
  await a.page.fill('#roi-form [name=hoursPerStop]', '2.5');
  await a.page.fill('#roi-form [name=hoursSource]', 'MES export, June');
  await a.page.fill('#roi-form [name=costPerHour]', '1000');
  await a.page.fill('#roi-form [name=costPerScrap]', '50');
  await a.page.fill('#roi-form [name=currency]', 'eur');
  await a.page.click('#roi-form button[type=submit]');
  await a.page.waitForSelector('[data-roi-result]');
  assert.match(await a.page.locator('[data-roi-result]').innerText(), /Median warning time\s+–\s+1 h 49 min/);
  const sent = fake.roiRequests().at(-1);
  const day = 86_400_000;
  assert.equal(Date.parse(sent.baseline_end) - Date.parse(sent.baseline_start), 30 * day);
  assert.equal(Date.parse(sent.pilot_start) - Date.parse(sent.baseline_end), day);
  assert.equal(Date.parse(sent.pilot_end) - Date.parse(sent.pilot_start), 30 * day);
  assert.deepEqual(
    [sent.hours_per_stop, sent.hours_source, sent.cost_per_hour, sent.cost_per_scrap, sent.currency, sent.pilot_parts],
    [2.5, 'MES export, June', 1000, 50, 'EUR', null],
  );
  assert.deepEqual([sent.horizon_hours, sent.codes], [8, []]); // the page's own horizon and codes

  const result = a.page.locator('[data-roi-result]');
  assert.match(
    await result.locator('tbody tr', { hasText: 'Unplanned stops per day' }).innerText(),
    /0\.50\s+0\.13\s+−75%/,
  );
  assert.match(await result.locator('tbody tr', { hasText: 'Stops warned of' }).innerText(), /–\s+75\.0%/);
  assert.match(await result.locator('tbody tr', { hasText: 'Downtime hours' }).innerText(), /28\.1/);
  assert.match(await result.locator('tbody tr', { hasText: 'Cost' }).innerText(), /28,275\sEUR/);
  assert.equal(await a.page.locator('[data-roi-digest]').innerText(), 'a'.repeat(64));
  // Per machine and per model (T12.01).
  const machines = await a.page.locator('[data-roi-machines] tbody tr').allInnerTexts();
  assert.match(machines[0], /DC-01\s+12\.3\s+30\.6\s+3\.0\s+30,775\sEUR/);
  assert.match(machines[1], /DC-02\s+−1\.0\s+−2\.5\s+0\.0\s+−2,500\sEUR/);
  const models = await a.page.locator('[data-roi-models] tbody tr').allInnerTexts();
  assert.match(models[0], /dc1-friction\s+2\s+67%\s+7\.5\s+18,750\sEUR/);
  assert.match(models[1], /dc1-current\s+1\s+33%/);
  // On a phone too a dash is said: nobody could tell it from a figure left out.
  await a.page.setViewportSize({ width: 390, height: 844 });
  const warned = result.locator('tbody tr', { hasText: 'Stops warned of' }).first();
  assert.match(await warned.innerText(), /–\s+75\.0%/);
  await a.page.setViewportSize({ width: 1280, height: 800 });
  // The form keeps what was sent.
  assert.equal(await a.page.inputValue('#roi-form [name=hoursSource]'), 'MES export, June');

  const [download] = await Promise.all([a.page.waitForEvent('download'), a.page.click('[data-roi-download]')]);
  assert.equal(download.suggestedFilename(), 'roi-2026-06-01-2026-06-30.md');
  assert.equal(readFileSync(await download.path(), 'utf8'), '# ROI report\n');
  assert.deepEqual(a.errors, []);
});

test('planned stops: engineers enter them and the MES codes, viewers only read them (T7.03)', async (t) => {
  const fake = createFakeApi();
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  fake.setPerformance(performanceReport());
  fake.setRoi(roiReport());
  const a = await openAs(t, apiUrl, null, 'performance');
  await a.page.waitForSelector('#planned-form');
  assert.match(await a.page.locator('[data-planned]').innerText(), /No planned stops/);

  // A stop that ends before it starts is refused on the form.
  await a.page.fill('#planned-form [name=asset]', 'DC-01');
  await a.page.fill('#planned-form [name=from]', '2026-06-02T08:00');
  await a.page.fill('#planned-form [name=to]', '2026-06-02T06:00');
  await a.page.click('#planned-form button[type=submit]');
  await a.page.waitForSelector('#planned-form [name=to][aria-invalid=true]');
  assert.equal(fake.planned().stops.length, 0);

  // A report made before the stop is entered goes: it counted that stop.
  await a.page.click('#roi-form button[type=submit]');
  await a.page.waitForSelector('[data-roi-result]');
  await a.page.fill('#planned-form [name=to]', '2026-06-02T10:00');
  await a.page.fill('#planned-form [name=reason]', 'Die change');
  await a.page.click('#planned-form button[type=submit]');
  await a.page.waitForSelector('[data-planned-remove]');
  await a.page.waitForSelector('[data-roi-result]', { state: 'detached' });
  const [stop] = fake.planned().stops;
  assert.deepEqual([stop.asset, stop.reason], ['DC-01', 'Die change']);
  assert.equal(Date.parse(stop.ends_at) - Date.parse(stop.starts_at), 2 * 3_600_000);
  assert.match(await a.page.locator('[data-planned] tbody').innerText(), /DC-01[\s\S]*Die change/);

  await a.page.fill('#planned-codes [name=codes]', 'PM, changeover , PM');
  await a.page.click('#planned-codes button[type=submit]');
  await a.page.waitForFunction(() => document.querySelector('#planned-codes [name=codes]')?.value === 'PM, changeover');
  assert.deepEqual(fake.planned().codes, ['PM', 'changeover']);

  await a.page.click('[data-planned-remove]');
  await a.page.waitForSelector('[data-planned-remove]', { state: 'detached' });
  assert.equal(fake.planned().stops.length, 0);
  assert.deepEqual(a.errors, []);

  // One far from now is shown in a long list too: the list opens.
  const day = (n) => new Date(Date.now() + n * 86_400_000).toISOString();
  fake.setPlannedStops(
    // The latest first, as the API lists them: the ten nearest aren't its first ten.
    Array.from({ length: 12 }, (_, n) => ({
      ...{ id: `p${n}`, asset: `DC-${12 - n}`, reason: '' },
      ...{ starts_at: day(12 - n), ends_at: day(12.1 - n) },
    })),
  );
  await a.page.reload();
  const rows = a.page.locator('[data-planned] tbody tr');
  await rows.first().waitFor();
  const nearest = Array.from({ length: 10 }, (_, n) => `DC-${10 - n}`);
  assert.deepEqual(await rows.locator('td:first-child').allInnerTexts(), nearest);
  await a.page.fill('#planned-form [name=from]', '2020-06-02T08:00');
  await a.page.fill('#planned-form [name=to]', '2020-06-02T10:00');
  await a.page.fill('#planned-form [name=reason]', 'Long ago');
  await a.page.click('#planned-form button[type=submit]');
  await a.page.waitForSelector('[data-planned] tbody tr:has-text("Long ago")');
  assert.equal(await rows.count(), 13);
  // Left and opened again, it is folded again.
  await a.page.evaluate(() => (location.hash = '#/signals'));
  await a.page.waitForSelector('#planned-form', { state: 'detached' });
  await a.page.evaluate(() => (location.hash = '#/performance'));
  await rows.first().waitFor();
  assert.equal(await rows.count(), 10);
  fake.setPlannedStops([]);

  // A viewer sees the codes, not the forms.
  fake.setRole('demo@example.com', 'viewer');
  const v = await openAs(t, apiUrl, null, 'performance');
  await v.page.waitForSelector('[data-planned] p', { hasText: 'PM' });
  assert.match(await v.page.locator('[data-planned]').innerText(), /PM, changeover/);
  assert.equal(await v.page.locator('#planned-form, #planned-codes').count(), 0);
  assert.deepEqual(v.errors, []);
});

test('a line shows what is watched on each machine and what is missing (T7.01)', async (t) => {
  const fake = createFakeApi();
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  const node = (id, type, label) => ({ kind: 'addNode', node: { id, type, label, props: {} } });
  const edge = (from, rel, to) => ({ kind: 'addEdge', edge: { id: `${from}-${rel}-${to}`, from, rel, to } });
  fake.commitAs(
    'maria',
    [
      node('site', 'Site', 'Plant'),
      node('line-a', 'Line', 'Line A'),
      node('m1', 'Machine', 'Press 1'),
      node('m2', 'Machine', 'Press 2'),
      edge('site', 'contains', 'line-a'),
      edge('line-a', 'contains', 'm1'),
      edge('line-a', 'contains', 'm2'),
    ],
    'Line A',
  );
  const machine = (id, label, extra) => ({
    id,
    label,
    asset: label,
    signal_nodes: 2,
    signals: 2,
    detectors: 1,
    models: 0,
    event_streams: [{ tag: `mes.${id}.downtime`, kind: 'downtime' }],
    missing: [],
    ...extra,
  });
  fake.setCoverage({
    place: 'line-a',
    machines: [
      machine('m1', 'Press 1', {}),
      machine('m2', 'Press 2', {
        signals: 0,
        detectors: 0,
        event_streams: [],
        missing: ['linked_tags', 'event_stream'],
      }),
    ],
    totals: { machines: 2, covered: 1, with_signals: 1, with_detectors: 1, with_events: 1 },
  });
  const a = await openAs(t, apiUrl, null, 'plant');
  await a.page.evaluate(() => (location.hash = '#/plant/line-a'));
  await a.page.waitForSelector('[data-coverage] table');
  assert.equal(await a.page.innerText('[data-coverage-summary]'), '1 of 2 machines fully watched.');
  const p1 = await a.page.locator('[data-coverage] tr[data-key="m1"]').innerText();
  assert.match(p1, /Press 1\s+Complete\s+2 of 2 linked\s+1\s+0\s+mes\.m1\.downtime/);
  const p2 = await a.page.locator('[data-coverage] tr[data-key="m2"]').innerText();
  assert.match(p2, /No tags linked[\s\S]*No event stream[\s\S]*0 of 2 linked[\s\S]*None for Press 2/);
  assert.deepEqual(fake.coverageQueries(), ['line-a']);
  // Refresh asks again; coming back from another page (a tag linked there) asks again too.
  await a.page.click('[data-plant-refresh]');
  await a.page.waitForFunction(() => document.querySelector('[data-coverage] table'));
  assert.equal(fake.coverageQueries().length, 2);
  await a.page.evaluate(() => (location.hash = '#/signals'));
  await a.page.waitForSelector('#view h1:has-text("Signals")');
  await a.page.evaluate(() => (location.hash = '#/plant/line-a'));
  await a.page.waitForSelector('[data-coverage] table');
  assert.equal(fake.coverageQueries().length, 3);
  // A machine's own page has no coverage card; its link opens it.
  await a.page.click('[data-coverage] a[data-place="m2"]');
  await a.page.waitForSelector('.page-head h1:has-text("Press 2")');
  await a.page.waitForSelector('[data-coverage]', { state: 'detached' }); // the line's card goes with it
  assert.deepEqual(a.errors, []);
});

test('remaining life: each component’s time to its wear limit on a line and a machine (T9.01)', async (t) => {
  const fake = createFakeApi();
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  const node = (id, type, label) => ({ kind: 'addNode', node: { id, type, label, props: {} } });
  fake.commitAs(
    'maria',
    [
      node('line-a', 'Line', 'Line A'),
      node('w1', 'Machine', 'Welder 1'),
      { kind: 'addEdge', edge: { id: 'e1', from: 'line-a', rel: 'contains', to: 'w1' } },
    ],
    'Line A',
  );
  const component = (tag, label, extra) => ({
    machine: 'w1',
    machine_label: 'Welder 1',
    node_id: tag,
    component: label,
    signal_id: `id-${tag}`,
    tag,
    unit: 'W',
    limit: 200,
    direction: 'up',
    verdict: 'wearing',
    level: 150,
    slope_per_day: 48,
    end: new Date().toISOString(),
    window: null,
    window_needed: false,
    window_safe: null,
    ...extra,
  });
  fake.setRemainingLife({
    place: 'line-a',
    components: [
      component('w1.tip', 'Tip power', {
        hours_to_limit: 25,
        hours_earliest: 20,
        hours_latest: 31,
        window_needed: true,
        window: {
          id: 'stop-1',
          asset: 'Welder 1',
          starts_at: '2026-06-02T06:00:00Z',
          ends_at: '2026-06-02T08:00:00Z',
          reason: 'Tip change',
        },
        window_safe: false,
      }),
      component('w1.arm', 'Arm current', {
        hours_to_limit: 400,
        hours_earliest: 200,
        hours_latest: null,
        window_needed: true,
      }),
      component('w1.gas', 'Gas flow', {
        verdict: 'stable',
        hours_to_limit: null,
        hours_earliest: null,
        hours_latest: null,
      }),
    ],
    more: false,
  });
  const a = await openAs(t, apiUrl, null, 'plant');
  await a.page.evaluate(() => (location.hash = '#/plant/line-a'));
  await a.page.waitForSelector('[data-life] table');
  const rows = await a.page.locator('[data-life] tbody tr').allInnerTexts();
  assert.match(rows[0], /Welder 1\s+Tip power w1\.tip\s+150\.0 W \/ 200\.0 W\s+In about 25 h \(20 h to 31 h\)/);
  assert.match(rows[0], /Tip change, 2 Jun 2026[^\n]*May be too late/); // the next planned stop (T9.03)
  assert.match(rows[1], /In about 17 days, at the earliest in 8 days, or maybe never\s+None before the limit/);
  assert.match(rows[2], /Not at this pace/);
  assert.equal(await a.page.locator('[data-life] tbody tr:first-child td.text-bad').count(), 1); // within a week
  assert.deepEqual(fake.lifeQueries(), ['line-a']);
  // A component heading for its limit drafts a work order (T9.02); a stable one doesn't.
  const draft = await a.page.getAttribute('[data-life] tbody tr:first-child a', 'href');
  assert.match(draft, /^#\/work-orders\?from=component&id=id-w1\.tip&title=Replace\+Tip\+power\+on\+Welder\+1/);
  assert.equal(await a.page.locator('[data-life] tbody tr:nth-child(3) a').count(), 0);
  // On the machine's own page, without the machine column; Refresh asks again.
  await a.page.evaluate(() => (location.hash = '#/plant/w1'));
  await a.page.waitForSelector('.page-head h1:has-text("Welder 1")');
  // Without the machine column; with the engineer's column of draft links (T9.02).
  await a.page.waitForFunction(() => document.querySelectorAll('[data-life] thead th').length === 5);
  assert.deepEqual(fake.lifeQueries(), ['line-a', 'w1']);
  // Its rows stay while it does.
  const held = fake.holdNext('GET', /\/remaining-life$/);
  await a.page.click('[data-plant-refresh]');
  await a.page.waitForSelector('[data-life] [aria-busy=true]');
  assert.equal(await a.page.locator('[data-life] tbody tr:has-text("w1.tip"):has-text("150.0 W")').count(), 1);
  held.release();
  await a.page.waitForSelector('[data-life]:not(:has([aria-busy=true]))');
  assert.equal(fake.lifeQueries().length, 3);
  assert.deepEqual(a.errors, []);
});

// A line with one machine and `count` open warnings of it, for the open-warnings card (#654).
async function warnedPlant(t, count, over = false) {
  const fake = createFakeApi();
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  const node = (id, type, label) => ({ kind: 'addNode', node: { id, type, label, props: {} } });
  fake.commitAs(
    'maria',
    [
      node('line-a', 'Line', 'Line A'),
      node('w1', 'Machine', 'Welder 1'),
      node('s1', 'Signal', 'Tip power'),
      { kind: 'addEdge', edge: { id: 'e1', from: 'line-a', rel: 'contains', to: 'w1' } },
      { kind: 'addEdge', edge: { id: 'e2', from: 'w1', rel: 'contains', to: 's1' } },
    ],
    'Line A',
  );
  fake.addSignal('w1.tip', { node_id: 's1' });
  for (let i = 0; i < count; i++) {
    const at = new Date(Date.now() - (i + 1) * 3_600_000).toISOString();
    const its = { peak: 9, baseline: 1, threshold: 3, readings: 5 };
    fake.raiseWarning('w1.tip', [], {
      detector: `tip-${i}`,
      started_at: at,
      last_at: at,
      ended_at: over ? at : null,
      ...its,
    });
  }
  return { fake, apiUrl };
}
const reads = (page) => {
  const asked = { warnings: 0, signals: 0, detectors: 0 };
  page.on('request', (r) => {
    const what = new URL(r.url()).pathname.split('/').at(-1);
    const its = what !== 'signals' || r.url().includes('linked=yes');
    if (r.method() === 'GET' && what in asked && its && !r.url().includes('count')) asked[what]++;
  });
  return asked;
};

test('Plant shows the first three open warnings, and all of them at a press (#654)', async (t) => {
  const { fake, apiUrl } = await warnedPlant(t, 8);
  const { page, errors } = await openAs(t, apiUrl, null, 'plant');
  await page.evaluate(() => (location.hash = '#/plant/w1'));
  const rows = page.locator('[data-warnings] .plant-warning');
  const more = page.locator('[data-all-warnings]');
  await page.waitForSelector('[data-all-warnings]:has-text("Show all 8 warnings")');
  assert.equal(await rows.count(), 3);
  const first = await rows.allInnerTexts();
  // On paper there is no button: it says how many aren't shown.
  await page.emulateMedia({ media: 'print' });
  assert.equal(await more.isVisible(), false);
  assert.match(await page.locator('[data-warnings] .on-paper').innerText(), /\b5\b.*not shown here/);
  await page.emulateMedia({ media: 'screen' });
  assert.equal(await page.locator('[data-warnings] .on-paper').isVisible(), false);
  await more.focus();
  await page.keyboard.press('Enter');
  await page.waitForSelector('[data-all-warnings][aria-expanded=true]:has-text("Show fewer")');
  assert.equal(await rows.count(), 8);
  assert.deepEqual((await rows.allInnerTexts()).slice(0, 3), first); // the same three, in the same order
  assert.equal(await more.evaluate((b) => b === document.activeElement), true);
  // Kept from place to place and over a refresh, as long as the page is open.
  await page.click('[data-plant-refresh]');
  await page.evaluate(() => (location.hash = '#/plant/line-a'));
  await page.waitForSelector('[data-all-warnings][aria-expanded=false]'); // its own choice
  await page.evaluate(() => (location.hash = '#/plant/w1'));
  await page.waitForSelector('[data-all-warnings][aria-expanded=true]');
  assert.equal(await rows.count(), 8);
  // A later visit: what was known at once, its warnings asked for again.
  await page.evaluate(() => (location.hash = '#/help'));
  await page.waitForSelector('#view h1:has-text("Help")');
  const held = fake.holdNext('GET', /\/warnings$/);
  await page.evaluate(() => (location.hash = '#/plant/w1'));
  await page.waitForSelector('[data-all-warnings][aria-expanded=false]');
  assert.equal(await rows.count(), 3);
  held.release();
  assert.deepEqual(errors, []);
});

test('as many rows are held for the open warnings as the place had last in this tab (#654)', async (t) => {
  const { fake, apiUrl } = await warnedPlant(t, 5);
  const { page } = await openAs(t, apiUrl, null, 'plant');
  await page.evaluate(() => (location.hash = '#/plant/w1'));
  await page.waitForSelector('[data-all-warnings]');
  const box = () => page.locator('[data-warnings]').evaluate((e) => e.getBoundingClientRect().height);
  const full = await box();
  const held = fake.holdNext('GET', /\/warnings$/);
  await page.reload();
  await page.waitForSelector('[data-warnings] .skeleton-item');
  assert.equal(await page.locator('[data-warnings] .skeleton-item').count(), 3);
  assert.ok(Math.abs((await box()) - full) < 8, `${await box()}, not ${full}`);
  held.release();
  await page.waitForSelector('[data-all-warnings]');
});

test('Plant’s answers are asked for as its link is pointed at, once, and a failure is said only there (#654)', async (t) => {
  const { fake, apiUrl } = await warnedPlant(t, 2);
  const { page } = await openAs(t, apiUrl, null, 'help');
  const asked = reads(page);
  await quiet(page);
  assert.deepEqual(asked, { warnings: asked.warnings, signals: 0, detectors: 0 }); // never for everybody
  const before = asked.warnings; // the menu's count
  await page.hover('#nav a[href="#/plant"]');
  await quiet(page);
  await page.hover('#nav a[href="#/shopfloor"]'); // theirs are the same
  await page.hover('#nav a[href="#/plant"]');
  assert.deepEqual(asked, { warnings: before + 1, signals: 1, detectors: 1 });
  await page.click('#nav a[href="#/plant"]');
  await page.waitForSelector('[data-warnings] .plant-warning');
  await quiet(page);
  assert.deepEqual(asked, { warnings: before + 1, signals: 1, detectors: 1 });

  const other = await openAs(t, apiUrl, null, 'help');
  await quiet(other.page);
  fake.failNext('GET', /\/detectors$/, 500, 'broken');
  const failed = other.page.waitForResponse((r) => r.url().endsWith('/detectors') && r.status() >= 400);
  await other.page.hover('#nav a[href="#/plant"]');
  await failed;
  await other.page.waitForTimeout(200);
  assert.equal(await other.page.locator('#toast :text("detectors"), #toast [role=alert]').count(), 0);
  await other.page.click('#nav a[href="#/plant"]'); // asked for again there
  await other.page.waitForSelector('[data-warnings] .plant-warning');
  await other.page.waitForSelector('[data-warnings]:not(:has([role=alert]))');
});

test('a warning taken after Plant’s link was pointed at is shown there as taken, also when its answer came later (#654)', async (t) => {
  for (const late of [false, true]) {
    const { fake, apiUrl } = await warnedPlant(t, 1, true);
    const { page } = await openAs(t, apiUrl, null, 'warnings');
    await page.click('[data-warning-list] .row-open');
    await page.waitForSelector('[data-act=acknowledge]');
    await quiet(page);
    const plant = page.locator('#nav a[href="#/plant"]');
    const answered = page.waitForResponse((r) => r.url().endsWith('/acknowledge'));
    if (late)
      fake.slowNext('POST', /\/acknowledge$/, 1000); // under way as the link is pointed at
    else {
      await plant.hover();
      await quiet(page);
    }
    await page.click('[data-act=acknowledge]');
    if (late) await plant.hover();
    await answered;
    // By the keyboard's way, well within the ten seconds: nothing is pointed at again.
    await page.evaluate(() => (location.hash = '#/plant'));
    await page.waitForSelector('[data-warnings] .plant-warning:has-text("Being handled")', { timeout: 5000 });
  }
});

test('back online, Plant asks again for what it shows (#654)', async (t) => {
  const { fake, apiUrl } = await warnedPlant(t, 0);
  fake.setDetectors([{ name: 'tip', signal_tag: 'w1.tip', on_asset: null, enabled: true }]);
  const { page } = await openAs(t, apiUrl, null, 'plant/w1');
  await page.waitForSelector('[data-warnings]:has-text("No open warnings")');
  await quiet(page);
  await page.context().setOffline(true);
  await page.waitForSelector('[data-warnings]:has-text("Not known now")');
  const asked = reads(page);
  fake.raiseWarning('w1.tip', [], { detector: 'tip', peak: 9, baseline: 1, threshold: 3, readings: 5 });
  await page.context().setOffline(false);
  await page.waitForSelector('[data-warnings] .plant-warning');
  await quiet(page);
  assert.ok(asked.warnings && asked.signals && asked.detectors, JSON.stringify(asked));
});

test('nothing on Plant or the Shopfloor changes its size or covers a button while it is checked again (#654)', async (t) => {
  const { fake, apiUrl } = await warnedPlant(t, 0);
  fake.setDetectors([{ name: 'tip', signal_tag: 'w1.tip', on_asset: null, enabled: true }]);
  const { page } = await openAs(t, apiUrl, null, 'help');
  const waiting = [];
  let hold = false;
  await page.route(
    (u) => /\/(warnings|signals|detectors)$/.test(u.pathname) && !u.searchParams.has('count'),
    (r) => (hold ? waiting.push(r) : r.continue()),
  );
  const box = (sel) => page.locator(sel).boundingBox();
  for (const [route, sel, width] of [
    ['shopfloor', '.floor-headline', 390],
    ['plant/w1', '[data-warnings] .card-head', 320],
  ]) {
    await page.setViewportSize({ width, height: 844 });
    await page.goto(`${httpBase}?lang=de&api=${encodeURIComponent(apiUrl)}#/${route}`);
    await page.waitForSelector(`${sel}:visible`);
    await page.waitForFunction(() => /Alles in Ordnung|Keine offenen Warnungen/.test(document.body.innerText));
    await quiet(page);
    const { height } = await box(sel);
    await page.evaluate(() => (location.hash = '#/help'));
    await page.waitForSelector('#view h1:has-text("Hilfe")');
    hold = true;
    await page.evaluate((to) => (location.hash = `#/${to}`), route);
    await page.waitForSelector(`#view:has-text("Wird erneut geprüft…")`);
    assert.equal((await box(sel)).height, height, route);
    if (route !== 'shopfloor') {
      const button = await box('[data-warnings] .card-head .btn');
      const says = await box('[data-checking]');
      const apart =
        says.y >= button.y + button.height ||
        says.y + says.height <= button.y ||
        says.x >= button.x + button.width ||
        says.x + says.width <= button.x;
      assert.ok(apart, JSON.stringify({ button, says }));
    }
    hold = false;
    await Promise.all(waiting.splice(0).map((r) => r.continue()));
  }
});

// What says that all is well, on either page.
const WELL = /All clear|No open warnings|(^|\s)OK(\s|$)/m;
for (const route of ['shopfloor', 'plant', 'plant/w1'])
  test(
    `${route} come back to never says that all is well before this visit’s answers are there (#654)`,
    { timeout: 90_000 },
    async (t) => {
      const { fake, apiUrl } = await warnedPlant(t, 0);
      fake.setDetectors([{ name: 'tip', signal_tag: 'w1.tip', on_asset: null, enabled: true }]);
      const { page } = await openAs(t, apiUrl, null, route);
      const text = () => page.locator('#view').innerText();
      const well = () =>
        page.waitForFunction((re) => new RegExp(re, 'm').test(document.querySelector('#view').innerText), WELL.source);
      const drawn = { shopfloor: '.floor-board', plant: '.place-card', 'plant/w1': '[data-warnings]' }[route];
      // The page's own requests, held until let go (not the menu's count of warnings).
      let held = [];
      const waiting = [];
      await page.route(
        (u) => u.href.startsWith(apiUrl) && !u.searchParams.has('count'),
        (r) =>
          held.some((path) => new URL(r.request().url()).pathname.endsWith(`/${path}`))
            ? waiting.push(r)
            : r.continue(),
      );
      const letGo = async () => {
        held = [];
        await Promise.all(waiting.splice(0).map((r) => r.continue()));
      };
      const away = async () => {
        await page.evaluate(() => (location.hash = '#/help'));
        await page.waitForSelector('#view h1:has-text("Help")'); // not the page left, still there
        await quiet(page);
      };
      const back = async () => {
        await page.evaluate((to) => (location.hash = to), `#/${route}`);
        await page.waitForSelector(drawn);
        while (waiting.length < held.length) await page.waitForTimeout(20);
        await page.waitForTimeout(200);
      };
      const nothingSaid = async (what) => {
        assert.doesNotMatch(await text(), WELL, what);
        assert.equal(
          await page.locator('#view :is(.floor-headline.good, .badge.good, .place-card.s-ok)').count(),
          0,
          what,
        );
      };
      await well();
      await quiet(page);

      // Each answer late in turn, then all of them.
      const all = ['warnings', 'signals', 'detectors'];
      for (const late of [...all.map((path) => [path]), all]) {
        await away();
        held = late;
        await back();
        await nothingSaid(late.join());
        if (route !== 'plant') assert.match(await text(), /Checking again…/, late.join());
        await letGo();
        await well();
        await page.waitForFunction(() => !/Checking again/.test(document.querySelector('#view').innerText));
      }

      // Pointed at just before, the answers not here yet.
      await away();
      held = all;
      await page.hover(`#nav a[href="#/${route.split('/')[0]}"]`);
      await back();
      await nothingSaid('pointed at');
      await letGo();
      await well();
      await page.mouse.move(700, 700);

      // A tab shown again after a while.
      await page.clock.install();
      held = ['warnings'];
      await page.clock.setFixedTime(Date.now() + 3 * 3_600_000);
      await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
      while (!waiting.length) await new Promise((r) => setTimeout(r, 20));
      await nothingSaid('shown again');
      await letGo();
      await well();
    },
  );

test('what can’t be read is said in the card of open warnings, which stays where it is (#654)', async (t) => {
  for (const [path, words, keeps] of [
    ['warnings', 'Warnings could not be loaded', 0],
    ['signals', 'The linked signals could not be loaded', null],
    ['detectors', 'The detectors could not be loaded What is watched isn’t known.', 2],
  ]) {
    const { apiUrl } = await warnedPlant(t, 2);
    // Refused each time but for the menu's own count, until it isn't.
    let down = true;
    const refuse = (page) =>
      page.route(
        (u) => u.href.startsWith(apiUrl) && u.pathname.endsWith(`/${path}`) && !u.searchParams.has('count'),
        (r) => (down ? r.fulfill({ status: 500, json: { detail: 'broken' } }) : r.continue()),
      );
    const { page } = await openAs(t, apiUrl, null, 'help');
    await refuse(page);
    await page.evaluate(() => (location.hash = '#/plant/w1'));
    const note = page.locator('[data-warnings] [role=alert]');
    await note.waitFor();
    assert.ok((await note.innerText()).replace(/\s+/g, ' ').startsWith(words), await note.innerText());
    assert.equal(await page.locator('#view > .card [role=alert]').count(), 0); // nothing above the page
    if (keeps !== null) assert.equal(await page.locator('[data-warnings] .plant-warning').count(), keeps);
    down = false;
    await note.locator('[data-reconnect]').click();
    await note.waitFor({ state: 'detached' });
    await page.waitForFunction(() => document.querySelectorAll('[data-warnings] .plant-warning').length === 2);
  }
});

test('a machine’s timeline puts its warnings, events, stops and changes over its readings (T10.01)', async (t) => {
  const fake = createFakeApi();
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  const node = (id, type, label) => ({ kind: 'addNode', node: { id, type, label, props: {} } });
  fake.commitAs(
    'maria',
    [
      node('line-a', 'Line', 'Line A'),
      node('dc1', 'Machine', 'Die-caster 1'),
      { kind: 'addEdge', edge: { id: 'e1', from: 'line-a', rel: 'contains', to: 'dc1' } },
    ],
    'Line A',
  );
  const hour = 3_600_000;
  const ago = (h) => new Date(Date.now() - h * hour).toISOString();
  fake.setTimeline({
    label: 'Die-caster 1',
    signals: [
      {
        signal_id: 's1',
        tag: 'dc1.friction',
        unit: 'kN',
        start: ago(168),
        end: ago(0),
        bucket_s: null,
        points: Array.from({ length: 48 }, (_, i) => ({
          at: ago(48 - i),
          value: 10 + (i % 5),
          min: null,
          max: null,
          n: 1,
          text: null,
        })),
      },
    ],
    warnings: [
      {
        id: 'w-1',
        detector: 'dc1-friction',
        tag: 'dc1.friction',
        started_at: ago(30),
        ended_at: ago(28),
        status: 'resolved',
        outcome: 'true_alarm',
      },
    ],
    events: [{ at: ago(27), kind: 'downtime', code: 'DT-SEIZURE', tag: 'mes.dc1.downtime', planned: false }],
    planned: [{ id: 'p-1', asset: 'DC-01', starts_at: ago(10), ends_at: ago(8), reason: 'Die change' }],
    changes: [{ at: ago(50), kind: 'ontology', action: 'New PLC', subject: '#3', author: 'Maria' }],
  });
  const a = await openAs(t, apiUrl, null, 'plant');
  await a.page.evaluate(() => (location.hash = '#/plant/dc1'));
  await a.page.waitForSelector('[data-timeline] table');
  const lanes = await a.page.getAttribute('[data-timeline] svg.lanes', 'aria-label');
  assert.match(
    lanes,
    /What happened on Die-caster 1\..*Warnings: 1; Stops: 1; Other events: 0; Planned stops: 1; Changes: 1/,
  );
  assert.equal(await a.page.locator('[data-timeline] svg[data-chart]').count(), 1); // the friction readings
  const rows = await a.page.locator('[data-timeline] tbody tr').allInnerTexts();
  assert.equal(rows.length, 4);
  assert.match(rows[0], /Planned stop\s+Die change DC-01/); // newest first
  assert.match(rows[1], /Stop\s+DT-SEIZURE mes\.dc1\.downtime/);
  assert.match(rows[2], /Warning\s+dc1-friction dc1\.friction, resolved as a true alarm/);
  assert.match(rows[3], /Change\s+New PLC Plant model change #3 by Maria/);
  assert.equal(await a.page.getAttribute('[data-timeline] tbody a', 'href'), '#/warnings?show=all&warning=w-1');
  const [first] = fake.timelineQueries();
  assert.equal(first.machine, 'dc1');
  assert.ok(Math.abs(Date.parse(first.to) - Date.parse(first.from) - 7 * 24 * hour) < 1000); // a week by default
  // Another range asks again.
  await a.page.click('[data-timeline-range="day"]');
  await a.page.waitForFunction(
    () => document.querySelector('[data-timeline-range="day"]')?.getAttribute('aria-pressed') === 'true',
  );
  await a.page.waitForSelector('[data-timeline] table');
  const day = fake.timelineQueries().at(-1);
  assert.ok(Math.abs(Date.parse(day.to) - Date.parse(day.from) - 24 * hour) < 1000);
  // The range chosen stays across a reload.
  await a.page.reload();
  await a.page.waitForSelector('[data-timeline] table');
  const reloaded = fake.timelineQueries().at(-1);
  assert.ok(Math.abs(Date.parse(reloaded.to) - Date.parse(reloaded.from) - 24 * hour) < 1000);
  assert.deepEqual(a.errors, []);
});

test('a timeline with nothing but a history cut short says from when, not that there is nothing (#654)', async (t) => {
  const fake = createFakeApi();
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  fake.commitAs(
    'maria',
    [{ kind: 'addNode', node: { id: 'dc1', type: 'Machine', label: 'Die-caster 1', props: {} } }],
    'a machine',
  );
  const at = new Date(Date.now() - 24 * 3_600_000).toISOString();
  const none = { signals: [], warnings: [], events: [], planned: [], changes: [] };
  fake.setTimeline({ label: 'Die-caster 1', ...none, given_from: { changes: at } });
  const { page } = await openAs(t, apiUrl, null, 'plant/dc1');
  const card = page.locator('[data-timeline]');
  await card.locator('[data-left-out]').waitFor();
  assert.equal(await card.locator('svg.lanes').count(), 1);
  assert.doesNotMatch(await card.innerText(), /Nothing to show yet|No warnings, events/);

  // Nothing at all, and nothing left out: what to do about it.
  fake.setTimeline({ label: 'Die-caster 1', ...none, given_from: {} });
  await page.click('[data-timeline-range="day"]');
  await page.waitForSelector('[data-timeline]:has-text("Nothing to show yet")');
});

test('the Plant page’s cards from a file of their own hold their shape while it loads, say when it can’t be, and come with Try again', async (t) => {
  const fake = createFakeApi();
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  fake.commitAs(
    'maria',
    [
      { kind: 'addNode', node: { id: 'line-a', type: 'Line', label: 'Line A', props: {} } },
      { kind: 'addNode', node: { id: 'dc1', type: 'Machine', label: 'Die-caster 1', props: { asset: 'DC-01' } } },
      { kind: 'addEdge', edge: { id: 'e1', from: 'line-a', rel: 'contains', to: 'dc1' } },
    ],
    'Line A',
  );
  const CARDS = { '#/plant/dc1': '[data-recs]', '#/plant/line-a': '[data-templates]' };
  for (const [hash, card] of Object.entries(CARDS)) {
    const { page, errors } = await openPage();
    t.after(() => page.close());
    let release;
    const held = new Promise((r) => (release = r));
    let answer = 'abort';
    await page.route('**/page-cards.js*', async (r) => {
      await held;
      if (answer === 'abort') return r.abort();
      if (answer === 'old') {
        const file = await r.fetch();
        return r.fulfill({
          response: file,
          body: (await file.text()).replace(/build: '\w+'/, "build: '000000000000'"),
        });
      }
      return r.continue();
    });
    const url = `${httpBase}?api=${encodeURIComponent(apiUrl)}${hash}`;
    await page.goto(url, { waitUntil: 'commit' }); // the load event waits for the file
    // The rest of the page doesn't wait for it; the card has its head and its shape.
    await page.waitForSelector(`${card} h2`);
    await page.waitForSelector(`${card} [aria-busy=true]`);
    release();
    await page.waitForSelector(`${card} [role=alert]`);
    // So do the others that it draws: a machine's timeline, a place's coverage.
    const other = card === '[data-recs]' ? '[data-timeline]' : '[data-coverage]';
    await page.waitForSelector(`${other} [role=alert] [data-cards-retry]`);
    answer = 'continue';
    await page.click(`${card} [role=alert] button`);
    await page.waitForSelector(card === '[data-recs]' ? '[data-rec-limits]' : '[data-template-new]');
    await page.waitForSelector(`${other}:not(:has([role=alert], [aria-busy=true]))`);
    // A file of another build (Tiles updated meanwhile) is never run: reloading is what helps.
    answer = 'old';
    await page.reload();
    await page.waitForSelector(`${card} [data-page-reload]`);
    answer = 'continue';
    await page.click(`${card} [data-page-reload]`);
    await page.waitForSelector(card === '[data-recs]' ? '[data-rec-limits]' : '[data-template-new]');
    assert.deepEqual(
      errors.filter((e) => !/ERR_FAILED|page-cards/.test(e)),
      [],
    );
  }
});

test('a setpoint recommendation is asked for within its limits, approved by someone else and applied (T11.02)', async (t) => {
  const fake = createFakeApi();
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  fake.commitAs(
    'maria',
    [
      { kind: 'addNode', node: { id: 'line-a', type: 'Line', label: 'Line A', props: {} } },
      { kind: 'addNode', node: { id: 'dc1', type: 'Machine', label: 'Die-caster 1', props: { asset: 'DC-01' } } },
      { kind: 'addEdge', edge: { id: 'e1', from: 'line-a', rel: 'contains', to: 'dc1' } },
    ],
    'Line A',
  );
  const a = await openAs(t, apiUrl, null, 'plant');
  await a.page.evaluate(() => (location.hash = '#/plant/dc1'));
  await a.page.waitForSelector('[data-recs] [data-rec-limits]');
  assert.match(await a.page.innerText('[data-recs]'), /No recommendations for this machine yet/);
  // Without a limit nothing can be recommended: the limits are open to set one.
  assert.match(await a.page.innerText('[data-recs]'), /Set a limit for at least one parameter/);
  await a.page.fill('#rec-limits [name="min:die_temp_set"]', '242');
  await a.page.fill('#rec-limits [name="max:die_temp_set"]', '222');
  await a.page.click('[data-limit-save="die_temp_set"]');
  await a.page.waitForSelector('#rec-limits [name="max:die_temp_set"][aria-invalid=true]');
  assert.equal(fake.recommendationLimits().length, 0); // refused on the form: the maximum below the minimum
  await a.page.fill('#rec-limits [name="min:die_temp_set"]', '222');
  await a.page.fill('#rec-limits [name="max:die_temp_set"]', '242');
  await a.page.click('[data-limit-save="die_temp_set"]');
  await a.page.waitForSelector('[data-rec-new]');
  assert.deepEqual(
    fake.recommendationLimits().map((l) => [l.model, l.param, l.min, l.max]),
    [['die-porosity', 'die_temp_set', 222, 242]],
  );

  // Asked for: the machine's state as typed, lowering the scrap chance.
  await a.page.click('[data-rec-new] summary');
  await a.page.fill('#rec-form [name="value:die_temp"]', '214');
  // The API's refusals land on the parameter they name (U2.07).
  await refusedOn(a.page, fake, '#rec-form', 'POST', /\/recommendations$/, 'state.die_temp', 'value:die_temp');
  await refusedOn(a.page, fake, '#rec-form', 'POST', /\/recommendations$/, 'settable', 'settable');
  await a.page.click('#rec-form button[type=submit]');
  await a.page.waitForSelector('[data-recs] tr[data-rec="1"]');
  const [rec] = fake.recommendations();
  assert.deepEqual(
    [rec.request.model, rec.request.objective, rec.request.settable, rec.request.state, rec.request.asset],
    ['die-porosity', 'scrap_chance', ['die_temp_set'], { die_temp: 214 }, 'DC-01'],
  );
  const row = await a.page.innerText('[data-recs] tr[data-rec="1"]');
  assert.match(row, /#1\s+Proposed/);
  assert.match(row, /die_temp_set from 232 °C to 222 °C \(limit 222 °C to 242 °C\)/);
  assert.match(row, /Expected scrap_chance: 2\.0% now, 0\.4% with it/);
  // Its proposer may withdraw it, not approve it.
  assert.equal(await a.page.locator('[data-rec-approve]').count(), 0);
  assert.match(await a.page.innerText('[data-rec-reject]'), /Withdraw/);

  // Another engineer's: approved, then marked as applied once the line has set it.
  rec.proposed_by = 'maria';
  rec.proposed_by_email = 'maria@example.com';
  await a.page.click('[data-plant-refresh]');
  await a.page.click('[data-rec-approve="1"]');
  await a.page.waitForSelector('[data-rec-applied="1"]');
  assert.match(await a.page.innerText('[data-recs] tr[data-rec="1"]'), /Approved/);
  await a.page.click('[data-rec-applied="1"]');
  await a.page.waitForFunction(() =>
    /Applied by demo/.test(document.querySelector('[data-recs] tr[data-rec="1"]')?.textContent ?? ''),
  );
  assert.equal(rec.status, 'applied');
  assert.equal(rec.request.outcome_days, 7);
  // What followed (T11.03): what was expected, what the outcome signal and the machine's events measured.
  Object.assign(rec, {
    outcome_state: 'complete',
    outcome_signal_tag: 'dc01.porosity',
    outcome_before: { mean: 0.9, readings: 168 },
    outcome_after: { mean: 0.72, readings: 168 },
    outcome_change: -0.2,
    events_before: { scrap: 2, downtime: 0.5, days: 7 },
    events_after: { scrap: 1, downtime: 0, days: 7 },
  });
  await a.page.click('[data-plant-refresh]');
  await a.page.waitForSelector('[data-recs] tr[data-rec="1"] [data-rec-outcome] li');
  const followed = await a.page.innerText('[data-recs] tr[data-rec="1"] [data-rec-outcome]');
  assert.match(followed, /What followed, 7 days either side:/);
  assert.match(followed, /Expected scrap_chance: 2\.0% to 0\.4% \(-80%\)/);
  assert.match(followed, /Measured dc01\.porosity: mean 0\.9 before, 0\.72 after \(-20%\)/);
  assert.match(followed, /Scrap a day: 2\.0 before, 1\.0 after\. Unplanned stops a day: 0\.5 before, 0\.0 after\./);
  assert.deepEqual(
    a.errors.filter((e) => !/422/.test(e)), // the refusals above
    [],
  );

  // A viewer sees the recommendations and limits, not the actions or the form.
  fake.setRole('demo@example.com', 'viewer');
  const v = await openAs(t, apiUrl, null, 'plant');
  await v.page.evaluate(() => (location.hash = '#/plant/dc1'));
  await v.page.waitForSelector('[data-recs] tr[data-rec="1"]');
  assert.equal(await v.page.locator('#rec-form, [data-rec-approve], [data-limit-save]').count(), 0);
  assert.deepEqual(v.errors, []);
});

test('a detector template is applied to every die-caster on a line, each with its report (T7.02)', async (t) => {
  const fake = createFakeApi();
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  const node = (id, type, label) => ({ kind: 'addNode', node: { id, type, label, props: {} } });
  fake.commitAs(
    'maria',
    [
      node('line-a', 'Line', 'Line A'),
      node('dc1', 'Machine', 'Die-caster 1'),
      { kind: 'addEdge', edge: { id: 'e1', from: 'line-a', rel: 'contains', to: 'dc1' } },
    ],
    'Line A',
  );
  const machine = (id, label, result, extra = {}) => ({
    machine: id,
    label,
    asset: label,
    result,
    signal_tag: null,
    detector_id: null,
    detector: null,
    config: null,
    readings: null,
    events: null,
    recall: null,
    precision: null,
    false_per_day: null,
    ...extra,
  });
  fake.setTemplateApply({
    template: 'dc-friction',
    place: 'line-a',
    machines: [
      machine('dc3', 'Die-caster 3', 'no_tag'),
      machine('dc1', 'Die-caster 1', 'created', {
        signal_tag: 'dc1.friction',
        detector_id: 'det-1',
        detector: 'dc-friction-dc-01',
        config: { k: 4 },
        readings: 1600,
        events: 3,
        recall: 1,
        precision: 1,
        false_per_day: 0,
      }),
    ],
  });
  const a = await openAs(t, apiUrl, null, 'plant');
  await a.page.evaluate(() => (location.hash = '#/plant/line-a'));
  await a.page.waitForSelector('[data-templates] [data-template-new]');
  assert.match(await a.page.innerText('[data-templates]'), /No templates yet/);

  // Values that aren't numbers are refused on the form, and what was typed stays.
  await a.page.click('[data-template-new] summary');
  await a.page.fill('#template-form [name=name]', 'dc-friction');
  await a.page.fill('#template-form [name=kind]', 'die-caster');
  await a.page.fill('#template-form [name=measure]', 'friction');
  await a.page.fill('#template-form [name=k]', '3 four');
  await a.page.click('#template-form button[type=submit]');
  await a.page.waitForSelector('#template-form [name=k][aria-invalid=true]');
  assert.equal(fake.detectorTemplates().length, 0);
  await a.page.fill('#template-form [name=k]', '3 4 5');
  await a.page.fill('#template-form [name=unit]', 'N');
  await a.page.fill('#template-form [name=persist]', '2 3');
  await a.page.fill('#template-form [name=codes]', 'DT-SEIZURE');
  for (const [field, name] of [
    ['machine_kind', 'kind'],
    ['horizon_seconds', 'horizon'],
    ['grid.k.0', 'k'],
    ['name', 'name'],
  ])
    await refusedOn(a.page, fake, '#template-form', 'POST', /\/detector-templates$/, field, name);
  await a.page.click('#template-form button[type=submit]');
  await a.page.waitForSelector('[data-template-apply]');
  const [tpl] = fake.detectorTemplates();
  assert.deepEqual(
    [tpl.machine_kind, tpl.measure, tpl.unit, tpl.grid.k, tpl.grid.persist, tpl.codes, tpl.horizon_seconds],
    ['die-caster', 'friction', 'N', [3, 4, 5], [2, 3], ['DT-SEIZURE'], 8 * 3600],
  );
  assert.match(
    await a.page.locator('[data-templates] tbody').innerText(),
    /dc-friction\s+die-caster\s+friction in N\s+6 settings/,
  );

  // Applied here: what was made first, each with its backtest report.
  const asked = fake.coverageQueries().length;
  await a.page.click('[data-template-apply]');
  await a.page.waitForSelector('[data-template-applied] table');
  assert.deepEqual(fake.templateApplies(), [{ template: tpl.id, place: 'line-a' }]);
  const rows = await a.page.locator('[data-template-applied] tbody tr').allInnerTexts();
  assert.match(rows[0], /Die-caster 1\s+Made\s+dc-friction-dc-01\s+3\s+100%\s+0\.00/);
  assert.match(rows[1], /Die-caster 3\s+No linked tag/);
  const [download] = await Promise.all([a.page.waitForEvent('download'), a.page.click('[data-template-report]')]);
  assert.equal(download.suggestedFilename(), 'backtest-dc-friction-dc-01.md');
  assert.equal(readFileSync(await download.path(), 'utf8'), '# Backtest: dc1.friction\n');
  assert.ok(fake.coverageQueries().length > asked); // the line's coverage asked again
  assert.deepEqual(
    a.errors.filter((e) => !/422/.test(e)), // the refusals above
    [],
  );

  // A viewer sees the templates, not the actions.
  fake.setRole('demo@example.com', 'viewer');
  const v = await openAs(t, apiUrl, null, 'plant');
  await v.page.evaluate(() => (location.hash = '#/plant/line-a'));
  await v.page.waitForSelector('[data-templates] tbody tr');
  assert.equal(await v.page.locator('[data-template-apply], #template-form').count(), 0);
  assert.deepEqual(v.errors, []);
});

test('a signal is marked as an MES event stream with its asset', async (t) => {
  const fake = createFakeApi();
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  fake.raiseWarning('mes.dc1.downtime', [{ at: new Date().toISOString(), value: 'DT-SEIZURE' }], {
    started_at: new Date().toISOString(),
    last_at: new Date().toISOString(),
    peak: 1,
    baseline: 0,
    threshold: 0.5,
    readings: 1,
  }); // only to create the signal with a reading
  const a = await openAs(t, apiUrl, null, 'signals');
  await a.page.click('tr:has-text("mes.dc1.downtime") [data-edit]');
  await a.page.selectOption('#signal-form [name=events]', 'downtime');
  await a.page.fill('#signal-form [name=asset]', ' DC-01 ');
  await a.page.click('#signal-form button[type=submit]');
  await a.page.waitForSelector(
    'tr:has-text("mes.dc1.downtime") [data-event-badge]:has-text("downtime events · DC-01")',
  );
  assert.deepEqual(a.errors, []);
});

test('an asset being typed survives a re-render of the performance page', async (t) => {
  const fake = createFakeApi();
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  fake.setPerformance(performanceReport());
  const a = await openAs(t, apiUrl, null, 'performance');
  await a.page.waitForSelector('[data-asset-form="d2"]');
  await a.page.fill('[data-asset-form="d2"] [name=asset]', 'DC-0');
  await rerender(a.page);
  assert.equal(await a.page.inputValue('[data-asset-form="d2"] [name=asset]'), 'DC-0');
  assert.deepEqual(a.errors, []);
});

function cutterCsv() {
  const rows = generateCutterBatches();
  const keys = ['id', 'material', 'tension', 'speed', 'humidity', 'bladeAge', 'rollDiameter', 'ng'];
  return [
    keys.join(','),
    ...rows.map((r) => keys.map((k) => (k === 'ng' ? (r.ng ? 'yes' : 'no') : r[k])).join(',')),
  ].join('\n');
}

test('the correlation finder: upload a batch table, split it, and read the effects', async (t) => {
  const fake = createFakeApi({ roles: { 'viewer@example.com': 'viewer' } });
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  const a = await openAs(t, apiUrl, null, 'correlate');
  await a.page.waitForSelector('#dataset-form');
  await a.page.click('#dataset-form button[type=submit]');
  await a.page.waitForSelector('#toast:has-text("Choose the CSV file first")');
  await a.page.setInputFiles('#dataset-form [name=file]', {
    name: 'cutter.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from(cutterCsv()),
  });
  await a.page.waitForSelector('[data-chosen-file]:has-text("cutter.csv")');
  assert.equal(await a.page.inputValue('#dataset-form [name=name]'), 'cutter'); // from the file's name
  await rerender(a.page); // the list arriving meanwhile keeps the file chosen
  await a.page.waitForSelector('[data-chosen-file]:has-text("cutter.csv")');
  await a.page.fill('#dataset-form [name=name]', 'Cutter batches');
  await a.page.click('#dataset-form button[type=submit]');
  await a.page.waitForSelector('#toast:has-text("Cutter batches: 720 batches uploaded")');
  await a.page.waitForSelector('[data-analysis]:has-text("720 batches")');
  // A file named like a table is offered a free name; a name taken is said under Name (review H-10).
  await a.page.setInputFiles('#dataset-form [name=file]', {
    name: 'Cutter batches.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from(cutterCsv()),
  });
  await a.page.waitForSelector('[data-chosen-file]:has-text("Cutter batches.csv")');
  assert.equal(await a.page.inputValue('#dataset-form [name=name]'), 'Cutter batches (2)');
  await a.page.fill('#dataset-form [name=name]', 'Cutter batches');
  await a.page.click('#dataset-form button[type=submit]');
  await a.page.waitForSelector(
    '#dataset-form .field-error:has-text("A batch table is already called Cutter batches. Choose another name.")',
  );
  assert.equal(await a.page.getAttribute('#dataset-form [name=name]', 'aria-invalid'), 'true');
  assert.equal(await a.page.inputValue('#dataset-form [name=name]'), 'Cutter batches (2)'); // offered instead
  assert.equal(await a.page.locator('#toast:has-text("changed while you were working")').count(), 0);
  // The file stays chosen, to send again under another name.
  await a.page.waitForSelector('[data-chosen-file]:has-text("Cutter batches.csv")');
  assert.equal(fake.datasets.length, 1);
  a.errors.length = 0; // the refused name: "Failed to load resource" (409)
  // yes/no became a true/false column, the outcome by default.
  assert.equal(await a.page.inputValue('#correlate-form [name=outcome]'), 'ng');
  assert.match(
    await a.page.locator('#correlate-form label:has([name=ng])').innerText(),
    /^A batch failed when this is: \(true if empty\)/, // review H-23
  );
  // Only columns with few values are splits: not id, one per batch (review H-11).
  const splits = await a.page
    .locator('#correlate-form [name=split] option')
    .evaluateAll((os) => os.map((o) => o.getAttribute('value')));
  assert.deepEqual(splits, ['', 'material']);
  // Pooled, nothing large: the splits are tried, and the one that shows effects is offered.
  await a.page.click('#correlate-form button[type=submit]');
  await a.page.waitForSelector(
    '[data-hints]:has-text("Split by material, the batches show effects that pooling hides")',
  );
  assert.match(await a.page.locator('[data-hints]').innerText(), /anode: failed batches ran tension higher/);
  // The size of d between its bars, no brackets in them.
  assert.match(await a.page.locator('[data-explanations]').innerText(), /\(\|d\| ≥ 0\.8 with/);
  await a.page.click('[data-split-by="material"]');
  await a.page.waitForSelector('[data-explanations]:has-text("cathode: failed batches ran tension lower")');
  assert.equal(await a.page.inputValue('#correlate-form [name=split]'), 'material');
  assert.equal(await a.page.locator('[data-hints]').count(), 0);
  await a.page.selectOption('#correlate-form [name=split]', 'material');
  await a.page.uncheck('#correlate-form [name=variable][value=speed]');
  await rerender(a.page); // the choices survive an answer arriving
  assert.equal(await a.page.inputValue('#correlate-form [name=split]'), 'material');
  assert.equal(await a.page.isChecked('#correlate-form [name=variable][value=speed]'), false);
  await a.page.click('#correlate-form button[type=submit]');
  await a.page.waitForSelector('[data-explanations]');
  const said = await a.page.locator('[data-explanations]').innerText();
  assert.match(said, /anode: failed batches ran tension higher/);
  assert.match(said, /cathode: failed batches ran tension lower/);
  assert.equal(await a.page.locator('[data-result] tbody tr').count(), 8); // 4 variables x 2 materials
  assert.doesNotMatch(await a.page.locator('[data-result] tbody').innerText(), /speed/);
  // d, its interval and r with a true minus, and never −0.00 (review H-17).
  const table = await a.page.locator('[data-result] tbody').innerText();
  assert.match(table, /−\d/);
  assert.doesNotMatch(table, /(^|\s)-\d|−0\.00\b/);
  assert.equal((await a.page.locator('.forest circle.ci.bad').count()) >= 1, true);
  assert.equal((await a.page.locator('.forest circle.ci.good').count()) >= 1, true);

  // Viewers read and run it, but don't upload.
  const v = await openAs(t, apiUrl, 'viewer@example.com', 'correlate');
  await v.page.click('[data-dataset]');
  await v.page.waitForSelector('#correlate-form');
  assert.equal(await v.page.locator('#dataset-form').count(), 0);
  assert.equal(await v.page.locator('[data-delete-dataset]').count(), 0);
  await v.page.click('#correlate-form button[type=submit]');
  await v.page.waitForSelector('[data-result]');
  assert.deepEqual([...a.errors, ...v.errors], []);
});

test('the correlation finder: a failed upload leaves nothing behind, and engineers delete tables', async (t) => {
  const fake = createFakeApi();
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  const a = await openAs(t, apiUrl, null, 'correlate');
  await a.page.waitForSelector('#dataset-form');
  const file = { name: 'cutter.csv', mimeType: 'text/csv', buffer: Buffer.from(cutterCsv()) };
  await a.page.setInputFiles('#dataset-form [name=file]', file);
  await a.page.waitForSelector('[data-chosen-file]');
  fake.failDatasetRows('Row 1: tension must be a number');
  await a.page.click('#dataset-form button[type=submit]');
  await a.page.waitForSelector('#toast:has-text("tension must be a number")');
  await a.page.waitForSelector('[data-dataset-list]:has-text("No batch tables yet")');
  assert.deepEqual(fake.datasets, []);

  // Splitting by the outcome is dropped when the outcome changes to the split column.
  await a.page.setInputFiles('#dataset-form [name=file]', file);
  await a.page.waitForSelector('[data-chosen-file]');
  await a.page.click('#dataset-form button[type=submit]');
  await a.page.waitForSelector('[data-analysis]:has-text("720 batches")');
  await a.page.selectOption('#correlate-form [name=split]', 'material');
  await a.page.selectOption('#correlate-form [name=outcome]', 'material');
  await a.page.fill('#correlate-form [name=ng]', 'anode');
  await a.page.click('#correlate-form button[type=submit]');
  await a.page.waitForSelector('[data-result]');
  assert.equal(fake.correlations.at(-1).split, null);

  // A file chosen before the list of tables arrives is offered a free name once it does (H-10).
  fake.slowNext('GET', /\/datasets$/, 1500);
  await a.page.reload();
  await a.page.waitForSelector('#dataset-form');
  await a.page.setInputFiles('#dataset-form [name=file]', file);
  await a.page.waitForSelector('[data-chosen-file]');
  await a.page.waitForFunction(() => document.querySelector('#dataset-form [name=name]')?.value === 'cutter (2)');
  // A name typed is the person's: the list arriving again leaves it.
  await a.page.fill('#dataset-form [name=name]', 'cutter, by hand');
  await rerender(a.page);
  assert.equal(await a.page.inputValue('#dataset-form [name=name]'), 'cutter, by hand');

  // Deleted at once, with Undo (U2.03): nothing is sent until the toast goes.
  await a.page.click('[data-delete-dataset]');
  await a.page.waitForSelector('[data-dataset-list]:has-text("No batch tables yet")');
  assert.equal(fake.datasets.length, 1);
  await undoToast(a.page, 'cutter deleted');
  await a.page.waitForSelector('[data-dataset-list]:has-text("cutter")');
  assert.equal(fake.datasets.length, 1);
  await a.page.click('[data-delete-dataset]');
  await a.page.waitForSelector('[data-dataset-list]:has-text("No batch tables yet")');
  // Left with its toast showing, it is sent by the next load of the page.
  await a.page.reload();
  await waitFor(() => fake.datasets.length === 0);
  assert.deepEqual(
    a.errors.filter((e) => !/Failed to load resource/.test(e)), // the refused batch
    [],
  );
});

test('saved insights: save a correlation, another engineer reviews it, its author reworks it', async (t) => {
  const fake = createFakeApi({ roles: { 'viewer@example.com': 'viewer' } });
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  const a = await openAs(t, apiUrl, null, 'correlate');
  await a.page.waitForSelector('#dataset-form');
  await a.page.setInputFiles('#dataset-form [name=file]', {
    name: 'cutter.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from(cutterCsv()),
  });
  await a.page.waitForSelector('[data-chosen-file]');
  await a.page.click('#dataset-form button[type=submit]');
  await a.page.waitForSelector('[data-analysis]:has-text("720 batches")');
  await a.page.selectOption('#correlate-form [name=split]', 'material');
  await a.page.click('#correlate-form button[type=submit]');
  await a.page.waitForSelector('[data-explanations]');
  await a.page.click('[data-save-insight]');
  // A first draft from the strongest clear effect.
  assert.equal(await a.page.inputValue('#insight-save [name=title]'), 'tension separates failed batches (anode)');
  assert.match(await a.page.inputValue('#insight-save [name=summary]'), /cutter: 720 batches/);
  await a.page.fill('#insight-save [name=actions]', 'Lower anode tension\n\n- Check cathode rolls ');
  await rerender(a.page); // what is typed survives
  assert.equal(
    await a.page.inputValue('#insight-save [name=actions]'),
    'Lower anode tension\n\n- Check cathode rolls ',
  );
  await a.page.click('#insight-save button[type=submit]');
  await a.page.waitForSelector('#toast:has-text("Insight #1 saved")');
  await a.page.waitForSelector('[data-insight-detail]:has-text("#1 tension separates failed batches (anode)")');
  assert.equal(await a.page.evaluate(() => location.hash), '#/insights/1');
  assert.deepEqual(await a.page.locator('[data-actions] li').allInnerTexts(), [
    'Lower anode tension',
    'Check cathode rolls',
  ]);
  assert.equal(fake.insights[0].query.split, 'material');
  assert.match(
    await a.page.locator('[data-source]').innerText(),
    /Correlation of cutter: outcome ng .*split by material/,
  );
  assert.equal((await a.page.locator('[data-insight-detail] .forest circle.ci.bad').count()) >= 1, true);
  assert.equal(await a.page.locator('#insight-review').count(), 0); // not its own reviewer

  // Another engineer, following the link: rejecting says why.
  const b = await openAs(t, apiUrl, 'eng2@example.com', 'insights/1');
  await b.page.waitForSelector('#insight-review');
  // The shared link shows the record in the breadcrumbs.
  assert.deepEqual(await b.page.$$eval('#crumbs li', (lis) => lis.map((li) => li.textContent?.trim())), [
    'Home',
    'Insights',
    '#1',
  ]);
  assert.equal(await b.page.locator('#crumbs [aria-current=page]').innerText(), '#1');
  assert.equal(await b.page.locator('[data-insight-list] [data-insight="1"].sel').count(), 1);
  await b.page.click('#insight-review [data-decision=rejected]');
  await b.page.waitForSelector('#toast:has-text("Say why the insight is rejected")');
  await b.page.fill('#insight-review [name=note]', 'Only one month of batches');
  await rerender(b.page);
  assert.equal(await b.page.inputValue('#insight-review [name=note]'), 'Only one month of batches');
  await b.page.click('#insight-review [data-decision=rejected]');
  await b.page.waitForSelector('[data-review]:has-text("Rejected by eng2")');
  assert.match(await b.page.locator('[data-review]').innerText(), /Only one month of batches/);
  assert.equal(await b.page.locator('[data-reopen]').count(), 0); // not theirs

  // Its author reopens and reworks it; the other engineer accepts it.
  await a.page.evaluate(() => (location.hash = '#/insights'));
  await a.page.click('[data-status=""]');
  await a.page.click('[data-insight="1"]');
  await a.page.click('[data-reopen]');
  await a.page.waitForSelector('#toast:has-text("Insight reopened")');
  await a.page.click('[data-edit]');
  await a.page.fill('#insight-edit [name=title]', 'Anode tension drives tab failures');
  await a.page.click('#insight-edit button[type=submit]');
  await a.page.waitForSelector('[data-insight-detail]:has-text("#1 Anode tension drives tab failures")');
  await b.page.evaluate(() => (location.hash = '#/insights'));
  await b.page.waitForSelector('[data-insight-list]:has-text("Anode tension drives tab failures")');
  await b.page.click('[data-insight="1"]');
  await b.page.fill('#insight-review [name=note]', 'Matches the October trial');
  await b.page.click('#insight-review [data-decision=accepted]');
  await b.page.waitForSelector('[data-review]:has-text("Accepted by eng2")');

  // Viewers read insights, but don't save or review them.
  const v = await openAs(t, apiUrl, 'viewer@example.com', 'insights/1');
  await v.page.waitForSelector('[data-insight-detail]:has-text("Accepted by eng2")');
  assert.equal(await v.page.locator('#insight-review, [data-edit], [data-remove], [data-reopen]').count(), 0);
  await v.page.evaluate(() => (location.hash = '#/correlate'));
  await v.page.click('[data-dataset]');
  await v.page.click('#correlate-form button[type=submit]');
  await v.page.waitForSelector('[data-result]');
  assert.equal(await v.page.locator('[data-save-insight]').count(), 0);

  // Its author deletes it.
  await a.page.click('[data-remove]');
  await confirmIn(a.page);
  await a.page.waitForSelector('#toast:has-text("Insight deleted")');
  assert.deepEqual(fake.insights, []);
  assert.deepEqual([...a.errors, ...b.errors, ...v.errors], []);
});

test('saved insights: signals over a range, kept as plotted and opened again in the explorer', async (t) => {
  const fake = createFakeApi();
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  const temp = fake.addSignal('press1.temperature', { source: 'edge:edge-01', unit: '°C' });
  const force = fake.addSignal('press1.force', { source: 'edge:edge-01', unit: 'kN' });
  const end = Date.parse('2026-09-05T06:00:00Z');
  for (let i = 0; i < 288; i++) {
    const at = new Date(end - i * 300_000).toISOString().replace('Z', '000Z');
    fake.samples.set(`press1.temperature|${at}`, 20 + (i % 12));
    fake.samples.set(`press1.force|${at}`, 300 + i);
  }
  temp.last_at = force.last_at = new Date(end).toISOString();
  const from = new Date(end - 6 * 3_600_000).toISOString();
  const to = new Date(end).toISOString();
  // A link with signals and a range shows them (as a saved insight links back).
  const a = await openAs(t, apiUrl, null, `explorer?signals=${temp.id},${force.id}&from=${from}&to=${to}`);
  await a.page.waitForSelector('[data-picked]:has-text("press1.force")');
  await a.page.waitForSelector('[data-plot] svg');
  // The address keeps showing them (U3.05): a reload or the link copied shows the same charts.
  const shown = new URLSearchParams((await a.page.evaluate(() => location.hash)).split('?')[1]);
  assert.deepEqual([shown.get('signals'), shown.get('from'), shown.get('to')], [`${temp.id},${force.id}`, from, to]);
  await a.page.click('[data-save-insight]');
  assert.equal(await a.page.inputValue('#insight-save [name=title]'), 'press1.temperature, press1.force');
  await a.page.fill('#insight-save [name=title]', 'Force climbs while temperature cycles');
  await a.page.dblclick('#insight-save button[type=submit]'); // saved once
  await a.page.waitForSelector('[data-insight-detail]:has-text("Force climbs while temperature cycles")');
  assert.equal(fake.insights.length, 1);
  assert.equal(await a.page.locator('[data-evidence-series] svg').count(), 2);
  assert.deepEqual(fake.insights[0].query, {
    kind: 'series',
    signals: [temp.id, force.id],
    start: from,
    end: to,
    points: 900, // as the charts were drawn
  });
  assert.equal(fake.insights[0].evidence.series[1].points.length, 72); // 6 h of 5-minute readings
  await a.page.click('[data-source] a');
  await a.page.waitForSelector('[data-picked]:has-text("press1.force")');
  assert.equal(await a.page.inputValue('#explorer-range [name=from]').then(Boolean), true);
  assert.deepEqual(a.errors, []);
});

test('the wear check: a welder tip climbing in its last day, with a limit', async (t) => {
  const fake = createFakeApi();
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  const power = fake.addSignal('w03.cathode_power', { source: 'edge:edge-01', unit: 'W' });
  const end = Date.parse('2026-09-05T06:00:00Z');
  for (let h = 0; h < 96; h++) {
    const wear = h >= 72 ? 0.12 * ((h - 72) / 24) : 0;
    fake.samples.set(
      `w03.cathode_power|${new Date(end - (96 - h) * 3_600_000).toISOString()}`,
      1620 * (1 + wear) + (h % 3),
    );
  }
  const from = new Date(end - 96 * 3_600_000).toISOString();
  const to = new Date(end).toISOString();
  const a = await openAs(t, apiUrl, null, `explorer?signals=${power.id}&from=${from}&to=${to}`);
  await a.page.waitForSelector('[data-plot] svg');
  const form = `[data-wear-form="${power.id}"]`;
  await a.page.selectOption(`${form} [name=direction]`, 'up');
  await a.page.fill(`${form} [name=limit]`, '1900');
  await rerender(a.page); // the choices survive
  assert.equal(await a.page.inputValue(`${form} [name=limit]`), '1900');
  assert.equal(await a.page.inputValue(`${form} [name=direction]`), 'up');
  const loads = () => fake.requests.filter((r) => r.endsWith('/series')).length;
  const before = loads();
  await a.page.click(`${form} button[type=submit]`);
  await a.page.waitForSelector('[data-wear-result]:has-text("Wearing")');
  assert.equal(loads(), before); // only its own section is redrawn, not the charts
  await a.page.waitForSelector(`${form} button[type=submit]:enabled`); // it can be asked again
  // The last day against the three before it, in 15-minute buckets.
  assert.deepEqual(fake.wearChecks.at(-1), {
    end: to,
    recent_hours: 24,
    baseline_hours: 72,
    bucket_minutes: 15,
    direction: 'up',
    limit: 1900,
  });
  assert.equal((await a.page.locator('[data-wear-result] svg .level').count()) >= 2, true); // baseline and limit
  // Another question: the answer to the old one goes.
  await a.page.selectOption(`${form} [name=direction]`, 'down');
  await a.page.waitForSelector('[data-wear-result]', { state: 'detached' });
  await a.page.selectOption(`${form} [name=direction]`, 'up');
  await a.page.waitForSelector('[data-wear-result]:has-text("Wearing")'); // the same question again
  await a.page.fill(`${form} [name=limit]`, 'high');
  await a.page.click(`${form} button[type=submit]`);
  await a.page.waitForSelector('#toast:has-text("The limit is a number")');
  // A different range is a different question: its answer goes.
  await a.page.fill(`${form} [name=limit]`, '1,900');
  await a.page.click(`${form} button[type=submit]`);
  await a.page.waitForSelector('[data-wear-result]:has-text("Wearing")');
  assert.equal(fake.wearChecks.at(-1).limit, 1900);
  await a.page.click('[data-preset="24h"]');
  await a.page.waitForSelector('[data-wear-result]', { state: 'detached' });
  assert.deepEqual(a.errors, []);
});

test('a background refresh keeps typing, focus, a scrolled table and an open trace (U3.03)', async (t) => {
  const fake = createFakeApi({ copilot: true });
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  fake.copilotScripts.push({
    tools: [{ name: 'find_signals', input: { query: 'oil' }, result: { signals: [{ tag: 'press9.oil_temp' }] } }],
    answer: '`press9.oil_temp` is the press oil [1].',
  });
  const a = await openAs(t, apiUrl, null, 'chat');
  await a.page.waitForSelector('[data-new-conversation]');
  await a.page.fill('#composer [name=q]', 'Which signal is the press oil?');
  await a.page.press('#composer [name=q]', 'Enter');
  await a.page.waitForSelector('[data-answer-text]:has-text("is the press oil")');
  await a.page.waitForSelector('[data-live]', { state: 'detached' });
  // Open the trace, start the next question, and leave the caret mid-word.
  await a.page.click('details[data-trace] summary');
  await a.page.click('#composer [name=q]');
  await a.page.keyboard.type('And the coolant');
  await a.page.keyboard.press('Home');
  const trace = await a.page.locator('details[data-trace]').elementHandle();
  for (let i = 0; i < 3; i++) await refresh(a.page);
  assert.deepEqual(
    await a.page.evaluate((trace) => {
      const q = document.querySelector('#composer [name=q]');
      return {
        open: trace.isConnected && trace.open, // the same element, still open
        typed: q.value,
        focused: document.activeElement === q,
        caret: q.selectionStart,
      };
    }, trace),
    { open: true, typed: 'And the coolant', focused: true, caret: 0 },
  );

  // A table scrolled sideways in a narrow window stays where it was.
  for (let i = 0; i < 3; i++) fake.addSignal(`press${i}.a_long_name_of_a_temperature`, { unit: '°C' });
  await a.page.setViewportSize({ width: 660, height: 844 });
  await a.page.evaluate(() => (location.hash = '#/signals'));
  const wrap = a.page.locator('[data-signal-results] .table-frame');
  await wrap.waitFor();
  assert.ok(await wrap.evaluate((w) => w.scrollWidth > w.clientWidth), 'the table is wider than its card');
  await wrap.evaluate((w) => (w.scrollLeft = 60));
  await refresh(a.page);
  assert.equal(await wrap.evaluate((w) => w.scrollLeft), 60);
  assert.deepEqual(a.errors, []);
});

test('a view is in its address: a reload or a copied link shows the same, and back puts the scroll back (U3.05)', async (t) => {
  const fake = createFakeApi();
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  const { out } = raiseFrictionWarnings(fake);
  const temp = fake.addSignal('press1.temperature', { unit: '°C' });
  fake.addSignal('oven.temp', { unit: '°C' });
  const end = Date.parse('2026-09-05T06:00:00Z');
  for (let i = 0; i < 288; i++)
    fake.samples.set(
      `press1.temperature|${new Date(end - i * 300_000).toISOString().replace('Z', '000Z')}`,
      20 + (i % 12),
    );
  temp.last_at = new Date(end).toISOString();
  const a = await openAs(t, apiUrl, null, 'warnings');
  const hash = () => a.page.evaluate(() => location.hash);

  // Warnings: a filter and the warning open.
  await a.page.waitForSelector('[data-warning-list] [data-warning]');
  await a.page.click('[data-show="all"]');
  await a.page.click(`[data-warning="${out}"]`);
  await a.page.waitForSelector('[data-warning-detail] .chart');
  assert.equal(await hash(), `#/warnings?show=all&warning=${out}`);
  await a.page.reload();
  await a.page.waitForSelector('[data-warning-detail] .chart');
  assert.equal(await a.page.getAttribute('[data-show="all"]', 'aria-pressed'), 'true');
  assert.equal(await a.page.getAttribute(`[data-warning="${out}"]`, 'class'), 'sel');
  // The same link in another tab.
  const b = await openPage();
  t.after(() => b.page.close());
  await b.page.goto(`${httpBase}?api=${encodeURIComponent(apiUrl)}#/warnings?show=all&warning=${out}`);
  await b.page.waitForSelector(`[data-warning="${out}"].sel`);
  await b.page.waitForSelector('[data-warning-detail] .chart');

  // Signals: what is searched, as it is typed.
  await a.page.evaluate(() => (location.hash = '#/signals'));
  await a.page.waitForSelector('[data-signal-count]:has-text("signal")');
  await a.page.fill('#signal-search [name=q]', 'press');
  await a.page.selectOption('#signal-search [name=linked]', 'no');
  assert.equal(await hash(), '#/signals?q=press&linked=no');
  await a.page.reload();
  await a.page.waitForSelector('[data-signal-count]:has-text("1 signal.")');
  assert.equal(await a.page.inputValue('#signal-search [name=q]'), 'press');
  assert.equal(await a.page.inputValue('#signal-search [name=linked]'), 'no');

  // The explorer: the signals plotted and their range.
  await a.page.click('[data-signal-results] a:has-text("press1.temperature")');
  await a.page.waitForSelector('[data-series-note]:has-text("288 readings")');
  const plotted = await hash();
  assert.match(plotted, new RegExp(`^#/explorer\\?signals=${temp.id}&from=.+&to=.+$`));
  await a.page.reload();
  await a.page.waitForSelector('[data-series-note]:has-text("288 readings")');
  assert.equal(await hash(), plotted);

  // Back: the page where it was scrolled to; a new visit starts at the top.
  await a.page.setViewportSize({ width: 1280, height: 500 });
  await a.page.evaluate(() => (location.hash = '#/styleguide'));
  await a.page.waitForSelector('#sg-sec-motion');
  // Left straight after scrolling: the place is noted as it is scrolled, not some time later.
  await a.page.evaluate(() => {
    scrollTo(0, 1500);
    requestAnimationFrame(() => (location.hash = '#/settings'));
  });
  await a.page.waitForSelector('#view h1:has-text("Settings")');
  assert.equal(await a.page.evaluate(() => scrollY), 0);
  await a.page.goBack();
  await a.page.waitForSelector('#sg-sec-motion');
  await a.page.waitForFunction(() => Math.abs(scrollY - 1500) < 2);
  assert.deepEqual(a.errors, []);
  assert.deepEqual(b.errors, []);
});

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

// Long lists on every page that has one (60 warnings, reviews, insights, documents and work orders)
// and 4 signals of 2 hours to plot; gives the signals' ids.
async function seedLongLists(fake, apiUrl) {
  const site = '11111111-1111-1111-1111-111111111111';
  const post = (path, body, type = 'application/json') =>
    fetch(`${apiUrl}/sites/${site}${path}`, {
      method: 'POST',
      headers: { 'content-type': type, 'x-tiles-user': 'demo@example.com' },
      body,
    });
  const now = Date.now();
  const at = (m) => new Date(now - m * 60_000).toISOString();
  const tags = Array.from({ length: 4 }, (_, i) => `press${i}.temp`);
  fake.addSignals(
    tags.map((tag, n) => ({
      tag,
      unit: 'bar',
      readings: Array.from({ length: 120 }, (_, i) => ({ at: at(120 - i), value: 10 + n + (i % 7) })),
    })),
  );
  const ids = (
    await (
      await fetch(`${apiUrl}/sites/${site}/signals?q=press`, { headers: { 'x-tiles-user': 'demo@example.com' } })
    ).json()
  ).signals.map((s) => s.id);
  for (let i = 0; i < 60; i++) {
    fake.raiseWarning(`line${i}.friction`, [], { started_at: at(600 + i), last_at: at(590 + i), peak: 2600 });
    fake.requestReviewAs(
      'maria@example.com',
      [{ kind: 'addNode', node: { id: `line-${i}`, type: 'Line', label: `Line ${i}`, props: {} } }],
      `add line ${i}`,
    );
    await post(
      '/insights',
      JSON.stringify({
        title: `Finding ${i}`,
        source: { kind: 'series', signals: [ids[0]], start: at(120), end: at(0) },
      }),
    );
    await post(
      `/documents?title=${encodeURIComponent(`SOP ${i}`)}&filename=sop.txt`,
      `The text of SOP ${i}.`,
      'text/plain',
    );
    await post('/work-orders', JSON.stringify({ source: 'manual', title: `Check press ${i}`, priority: 'medium' }));
  }
  return ids;
}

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

test('split view: a record beside its list, j and k move through it and the address names it; one at a time on a narrow screen (U3.08)', async (t) => {
  const fake = createFakeApi();
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  raiseFrictionWarnings(fake); // two warnings
  for (const n of [1, 2])
    fake.requestReviewAs(
      'maria@example.com',
      [{ kind: 'addNode', node: { id: `line-${n}`, type: 'Line', label: `Line ${n}`, props: {} } }],
      `add line ${n}`,
    );
  const site = '11111111-1111-1111-1111-111111111111';
  const post = (path, body, type = 'application/json') =>
    fetch(`${apiUrl}/sites/${site}${path}`, {
      method: 'POST',
      headers: { 'content-type': type, 'x-tiles-user': 'demo@example.com' },
      body,
    });
  const signal = (
    await (
      await fetch(`${apiUrl}/sites/${site}/signals?q=dc1`, { headers: { 'x-tiles-user': 'demo@example.com' } })
    ).json()
  ).signals[0].id;
  const end = new Date().toISOString();
  const start = new Date(Date.now() - 3_600_000).toISOString();
  for (const title of ['Friction climbs', 'Friction settles'])
    await post('/insights', JSON.stringify({ title, source: { kind: 'series', signals: [signal], start, end } }));
  for (const title of ['SOP 1', 'SOP 2'])
    await post(`/documents?title=${encodeURIComponent(title)}&filename=sop.txt`, `The text of ${title}.`, 'text/plain');

  const pages = [
    { id: 'warnings', rows: '[data-warning-list] [data-warning]', record: '[data-warning-detail]', at: /[?&]warning=/ },
    {
      id: 'reviews',
      rows: '[data-review-list] [data-review]',
      record: '[data-review-detail]',
      at: /^#\/reviews\/\d+$/,
    },
    {
      id: 'insights',
      rows: '[data-insight-list] [data-insight]',
      record: '[data-insight-detail]',
      at: /^#\/insights\/\d+$/,
    },
    { id: 'documents', rows: '[data-doc-list] [data-doc]', record: '[data-doc-record]', at: /^#\/documents\/\d+$/ },
  ];
  const wide = await openPage({ viewport: { width: 1400, height: 900 } });
  t.after(() => wide.page.close());
  const page = wide.page;
  const home = `${httpBase}?api=${encodeURIComponent(apiUrl)}`;
  const opened = (rows) => page.locator(rows).evaluateAll((els) => els.findIndex((e) => e.classList.contains('sel')));
  const addresses = {};
  for (const p of pages) {
    await page.goto(`${home}#/${p.id}`);
    await page.waitForFunction((sel) => document.querySelectorAll(sel).length >= 2, p.rows);
    assert.equal(await opened(p.rows), -1, `${p.id}: nothing open yet`);
    // j opens the first, then the next; k the one before. The list stays beside the record.
    await page.focus('#view h1');
    await page.keyboard.press('j');
    await page.waitForSelector(p.record);
    assert.equal(await opened(p.rows), 0, `${p.id}: j opens the first`);
    await page.keyboard.press('j');
    await page.waitForFunction(
      ([rows]) => [...document.querySelectorAll(rows)][1]?.classList.contains('sel'),
      [p.rows],
    );
    assert.match(await page.evaluate(() => location.hash), p.at, `${p.id}: the address names the record`);
    addresses[p.id] = await page.evaluate(() => location.hash);
    assert.ok(await page.locator('.split-list').isVisible());
    await page.waitForSelector(p.record); // an insight is read first
    assert.ok(await page.locator(p.record).isVisible());
    // The list had the whole width, so there is a way back to it (#653).
    assert.ok(await page.locator('.split-back').isVisible(), `${p.id}: a way back`);
    // The focus moves with it, on the row (or its link), once the page has drawn it (the next frame).
    await page.waitForFunction((rows) => document.querySelectorAll(rows)[1]?.contains(document.activeElement), p.rows, {
      timeout: 5000,
    });
    await page.keyboard.press('k');
    await page.waitForFunction(
      ([rows]) => [...document.querySelectorAll(rows)][0]?.classList.contains('sel'),
      [p.rows],
    );
    // Typing in a field is not moving through the list.
    const field = page.locator('#view input[type=search], #view input[type=text]').first();
    if (await field.count()) {
      await field.focus();
      await page.keyboard.press('j');
      assert.equal(await opened(p.rows), 0, `${p.id}: j typed into a field stays there`);
    }
  }
  assert.deepEqual(wide.errors, []);

  // A narrow screen: the record a link names takes the list's place, with a way back to the list.
  const narrow = await openPage({ viewport: { width: 800, height: 900 } });
  t.after(() => narrow.page.close());
  for (const p of pages) {
    await narrow.page.goto(`${home}${addresses[p.id]}`);
    await narrow.page.waitForSelector(p.record);
    assert.equal(await narrow.page.locator('.split-list').isVisible(), false, `${p.id}: the list waits`);
    await narrow.page.click('.split-back');
    await narrow.page.waitForSelector(`${p.rows}`);
    assert.ok(await narrow.page.locator('.split-list').isVisible());
    assert.equal(await narrow.page.locator('.split-record').isVisible(), false, `${p.id}: no record open`);
    assert.doesNotMatch(await narrow.page.evaluate(() => location.hash), p.at);
  }
  assert.deepEqual(narrow.errors, []);
});

test('the menu: groups fold, pages pin, recent pages, counts and an icon rail, all by keyboard; a phone menu with a scrim (U3.06)', async (t) => {
  const fake = createFakeApi();
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  raiseFrictionWarnings(fake); // two open warnings
  fake.requestReviewAs(
    'maria@example.com',
    [{ kind: 'addNode', node: { id: 'line-9', type: 'Line', label: 'Line 9', props: {} } }],
    'add line 9',
  );
  const a = await openAs(t, apiUrl, null, 'plant');
  const page = a.page;
  await page.waitForSelector('#view h1');
  // Counts: open warnings, and reviews waiting for me, each said in words too.
  const warnings = page.locator('#nav [data-key="nav-menu-warnings"] a');
  await warnings.locator('.badge').waitFor();
  assert.match(await warnings.innerText(), /Warnings\s*2/);
  assert.match(await warnings.locator('.sr-only').innerText(), /2 open warnings/);
  assert.match(await page.locator('#nav [data-key="nav-menu-reviews"] a').innerText(), /1/);

  // A group folds from the keyboard, and stays folded after a reload.
  await page.focus('[data-nav-fold="design"]');
  await page.keyboard.press('Enter');
  assert.equal(await page.getAttribute('[data-nav-fold="design"]', 'aria-expanded'), 'false');
  assert.equal(await page.locator('#nav-list-design').isHidden(), true);
  assert.equal(await page.locator('[data-nav-fold="design"]').isVisible(), true); // its name stays, to open it
  // A page pinned from the keyboard (its pin is reached with Tab after its link).
  await page.focus('#nav [data-key="nav-menu-explorer"] a');
  await page.keyboard.press('Tab');
  assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('aria-label')), 'Pin Data explorer');
  await page.keyboard.press('Enter');
  await page.waitForSelector('#nav [data-key="nav-pinned-explorer"]');
  // Pages visited show as recent (not the one shown, nor a pinned one).
  for (const p of ['signals', 'warnings', 'documents']) {
    await page.evaluate((h) => (location.hash = h), `#/${p}`);
    await page.waitForSelector(`#nav a[aria-current="page"][href="#/${p}"]`);
  }
  const recent = () =>
    page.locator('#nav-list-recent .nav-link').evaluateAll((els) => els.map((e) => e.getAttribute('href')));
  assert.deepEqual(await recent(), ['#/warnings', '#/signals', '#/plant']);
  await page.reload();
  await page.waitForSelector('#nav [data-key="nav-pinned-explorer"]');
  assert.equal(await page.getAttribute('[data-nav-fold="design"]', 'aria-expanded'), 'false');
  assert.deepEqual(await recent(), ['#/warnings', '#/signals', '#/plant']);

  // The icon rail: names in tooltips (and for screen readers), kept too.
  await page.focus('[data-nav-rail]');
  await page.keyboard.press('Enter');
  assert.equal(await page.evaluate(() => document.body.classList.contains('nav-rail')), true);
  assert.equal(await page.getAttribute('#nav [data-key="nav-menu-signals"] a', 'data-tooltip'), 'Signals');
  await page.waitForFunction(() => document.querySelector('#sidebar').getBoundingClientRect().width < 80);
  // Reloaded, before the API says who is signed in: laid out as before (the rail), without anyone's
  // pages (pins wait for the person to be known).
  fake.slowNext('GET', /\/sites\/[^/]+\/me$/, 1500);
  await page.reload();
  await page.waitForSelector('#view h1');
  assert.equal(await page.evaluate(() => document.body.classList.contains('nav-rail')), true);
  assert.equal(await page.locator('#nav [data-key="nav-pinned-explorer"]').count(), 0);
  await page.waitForSelector('#nav [data-key="nav-pinned-explorer"]');
  assert.equal(await page.evaluate(() => document.body.classList.contains('nav-rail')), true);
  await page.click('[data-nav-rail]');
  assert.deepEqual(a.errors, []);

  // A phone 320 px wide: the menu opens over a scrim with the focus in it, Tab stays in it, the scrim
  // or a swipe to the left closes it and the focus goes back to the menu button.
  const phone = await browser.newPage({
    viewport: { width: 320, height: 640 },
    hasTouch: true,
    reducedMotion: 'reduce',
  });
  t.after(() => phone.close());
  await phone.goto(`${httpBase}#/plant`);
  await phone.waitForSelector('#view h1');
  assert.equal(await phone.evaluate(() => document.documentElement.scrollWidth - innerWidth), 0);
  await phone.focus('#menu');
  await phone.keyboard.press('Enter');
  await phone.waitForSelector('#scrim:not([hidden])');
  assert.equal(await phone.evaluate(() => document.activeElement?.getAttribute('href')), '#/plant');
  for (let i = 0; i < 40; i++) await phone.keyboard.press('Tab');
  assert.ok(await phone.evaluate(() => document.querySelector('#sidebar').contains(document.activeElement)));
  await phone.mouse.click(300, 300); // the scrim, beside the menu
  await phone.waitForSelector('#sidebar:not(.open)');
  assert.equal(await phone.evaluate(() => document.activeElement?.id), 'menu');
  await phone.keyboard.press('Enter');
  await phone.waitForSelector('#sidebar.open');
  await phone.evaluate(() => {
    const sidebar = document.querySelector('#sidebar');
    const touch = (x) => new Touch({ identifier: 1, target: sidebar, clientX: x, clientY: 300 });
    sidebar.dispatchEvent(new TouchEvent('touchstart', { touches: [touch(200)], bubbles: true }));
    sidebar.dispatchEvent(new TouchEvent('touchmove', { touches: [touch(100)], bubbles: true }));
  });
  await phone.waitForSelector('#sidebar:not(.open)');
  await phone.waitForSelector('#scrim[hidden]', { state: 'attached' });
});

test('the copilot: a streamed answer with its tools, citations, a withdrawn draft and feedback', async (t) => {
  const fake = createFakeApi({ copilot: true });
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  fake.copilotScripts.push({
    drafts: [{ text: 'It runs at 99 °C.', reason: 'it cites no tool result; no cited result holds 99' }],
    tools: [
      {
        name: 'find_signals',
        input: { query: 'oil' },
        result: { signals: [{ tag: 'press9.oil_temp', last_value: 42 }] },
      },
    ],
    answer: '`press9.oil_temp` reads **42 °C** [1].',
  });
  const a = await openAs(t, apiUrl, null, 'chat');
  await a.page.waitForSelector('[data-new-conversation]');
  await a.page.fill('#composer [name=q]', 'How hot is the press oil?');
  await rerender(a.page); // what is typed survives
  assert.equal(await a.page.inputValue('#composer [name=q]'), 'How hot is the press oil?');
  fake.slowCopilot(150);
  await a.page.click('#composer button[type=submit]');
  // It streams in: the draft, its withdrawal, the tool, then the answer word by word.
  await a.page.waitForSelector('[data-live] [data-retracted]');
  await a.page.waitForSelector('[data-live] [data-answer-text]:has-text("reads")');
  assert.equal(await a.page.locator('#composer button[type=submit]').isDisabled(), true);
  await a.page.waitForSelector('[data-live]', { state: 'detached' });
  fake.slowCopilot(5);
  await a.page.waitForSelector('[data-answer-text]:has-text("reads 42 °C")');
  await a.page.waitForSelector('[data-conversations]:has-text("How hot is the press oil?")');
  const answer = a.page.locator('.copilot-answer').last();
  assert.match(await answer.locator('[data-retracted]').innerText(), /A first draft was withdrawn: it cites no tool/);
  assert.equal(await answer.locator('[data-answer-text] code').innerText(), 'press9.oil_temp');
  assert.equal(await answer.locator('[data-answer-text] b').innerText(), '42 °C');
  assert.match(await answer.locator('summary').innerText(), /Used 1 tool/);
  // A citation opens the tool behind it, with where to see the evidence.
  assert.equal(await answer.locator('details[data-trace]').evaluate((d) => d.open), false);
  await answer.locator('a.cite').click();
  assert.equal(await answer.locator('details[data-trace]').evaluate((d) => d.open), true);
  const tool = answer.locator('[data-tool="find_signals"]');
  assert.match(await tool.innerText(), /\[1\] find_signals\(query=oil\) ✓/);
  assert.match(await tool.innerText(), /press9\.oil_temp/); // what it gave
  assert.equal(await tool.locator('a').getAttribute('href'), '#/signals');
  assert.deepEqual(fake.copilotQuestions, ['How hot is the press oil?']);

  // Not helpful: a thumbs down asks what was wrong, for the site's admins.
  await answer.locator('[data-rate="down"]').click();
  await a.page.waitForSelector('[data-rate-form]');
  await a.page.fill('[data-rate-form] [name=comment]', 'It should say which press');
  await a.page.click('[data-rate-form] button[type=submit]');
  await a.page.waitForSelector('#toast:has-text("your site’s admins will see it")');
  await a.page.waitForSelector('[data-feedback]:has-text("It should say which press")');
  assert.deepEqual(
    fake.copilotFeedback.map((f) => [f.seq, f.rating, f.comment]),
    [[3, 'down', 'It should say which press']],
  );
  assert.equal(await a.page.locator('[data-rate="down"]').getAttribute('aria-pressed'), 'true');

  // Rating updates the answer as stored, without fetching the conversation again.
  const reads = () => fake.requests.filter((r) => /^GET .*\/copilot\/conversations\/[^/]+$/.test(r)).length;
  const before = reads();
  await answer.locator('[data-rate="up"]').click();
  await a.page.waitForSelector('[data-rate="up"][aria-pressed="true"]');
  assert.equal(reads(), before);
  await answer.locator('[data-rate="down"]').click(); // back to the thumbs down
  await a.page.waitForSelector('[data-rate-form]');
  await a.page.fill('[data-rate-form] [name=comment]', 'It should say which press');
  await a.page.click('[data-rate-form] button[type=submit]');
  await a.page.waitForSelector('[data-feedback]:has-text("It should say which press")');

  // A rating shows at once (U2.08); refused, it goes back to what it was.
  fake.slowNext('PUT', /\/feedback$/, 800);
  fake.failNext('PUT', /\/feedback$/, 500, 'Database unavailable');
  await answer.locator('[data-rate="up"]').click();
  await a.page.waitForSelector('[data-rate="up"][aria-pressed="true"]', { timeout: 600 });
  await a.page.waitForSelector('[data-rate="down"][aria-pressed="true"]');
  assert.equal(await a.page.locator('[data-rate="up"]').getAttribute('aria-pressed'), 'false');
  assert.match(await a.page.locator('[data-feedback]').innerText(), /It should say which press/);

  // A later answer can cite an earlier one's result; its link opens that result.
  fake.copilotScripts.push({ answer: 'As before, `press9.oil_temp` reads 42 °C [1].' });
  await a.page.fill('#composer [name=q]', 'Still 42?');
  await a.page.press('#composer [name=q]', 'Enter');
  await a.page.waitForSelector('[data-answer-text]:has-text("As before")');
  await a.page.locator('.copilot-answer').last().locator('a.cite').click();
  assert.equal(
    await a.page
      .locator('details[data-trace]')
      .first()
      .evaluate((d) => d.open),
    true,
  );

  // An answer that fails says so, and still does after the conversation reloads.
  fake.copilotScripts.push({ error: 'Stopped after 8 rounds of tool calls without an answer' });
  await a.page.fill('#composer [name=q]', 'Dig deeper');
  await a.page.press('#composer [name=q]', 'Enter');
  await a.page.waitForSelector('.copilot-answer [role=alert]:has-text("Stopped after 8 rounds")');
  await a.page.waitForSelector('[data-live]', { state: 'detached' });
  await rerender(a.page);
  assert.match(await a.page.locator('.copilot-answer').last().innerText(), /Stopped after 8 rounds/);
  assert.equal(await a.page.inputValue('#composer [name=q]'), ''); // it was sent: not put back to ask again

  // An answer that still states what no tool returned is shown with a warning.
  fake.copilotScripts.push({
    answer: 'It will reach 1,900 W tomorrow.',
    grounding: {
      grounded: false,
      declined: false,
      cited: [],
      unknown_citations: [],
      unsupported_numbers: ['1,900'],
      unsupported_names: [],
      uncited: true,
    },
  });
  await a.page.fill('#composer [name=q]', 'When does the welder fail?');
  await a.page.press('#composer [name=q]', 'Enter');
  await a.page.waitForSelector('[data-grounding-warning]');
  assert.equal(
    await a.page.locator('[data-grounding-warning]').innerText(),
    '⚠ Check this answer: it cites no tool result; no tool returned 1,900.',
  );

  // The conversation is kept: back on the page, it is there with its rating.
  await a.page.goto(`${httpBase}?api=${encodeURIComponent(apiUrl)}#/home`);
  await a.page.evaluate(() => (location.hash = '#/chat'));
  await a.page.click('[data-conversation]');
  await a.page.waitForSelector('[data-answer-text]:has-text("reads 42 °C")');
  assert.equal(await a.page.locator('.copilot-answer').count(), 4);
  assert.equal(await a.page.locator('[data-rate="down"]').first().getAttribute('aria-pressed'), 'true');

  // Deleted at once, with Undo (U2.03): nothing is sent until the toast goes.
  const deletes = () => fake.requests.filter((r) => /^DELETE .*\/copilot\/conversations\/[^/]+$/.test(r)).length;
  await a.page.click('[data-delete-conversation]');
  await a.page.waitForSelector('[data-conversations]:not(:has([data-conversation]))');
  await undoToast(a.page, 'Conversation deleted');
  await a.page.waitForSelector('[data-answer-text]:has-text("reads 42 °C")'); // open again
  assert.equal(deletes(), 0);
  await a.page.click('[data-delete-conversation]');
  await a.page.waitForSelector('[data-conversations]:not(:has([data-conversation]))');
  await a.page.click('.toast-item:has-text("Conversation deleted") .toast-close');
  await waitFor(() => deletes() === 1);
  await a.page.reload();
  await a.page.waitForSelector('[data-new-conversation]');
  assert.equal(await a.page.locator('[data-conversation]').count(), 0);

  await a.page.click('[data-new-conversation]');
  await a.page.waitForSelector('#chat-log:has-text("Ask about your plant")');
  assert.deepEqual(
    a.errors.filter((e) => !/status of 500/.test(e)), // the rating refused on purpose
    [],
  );
});

test('the copilot: with the service off, the built-in skills answer and say so', async (t) => {
  const fake = createFakeApi();
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  const a = await openAs(t, apiUrl, null, 'chat');
  await a.page.waitForSelector('[data-copilot-off]');
  // Not an admin (review H-02): who can turn it on, without the settings' names.
  const said = await a.page.locator('[data-copilot-off]').innerText();
  // The service is the installation's: a site admin can't set it up, so the words don't say they can.
  assert.match(
    said,
    /The copilot isn’t set up for this Tiles installation yet\. Whoever runs Tiles for your organisation can set it up\./,
  );
  assert.doesNotMatch(said, /site admin/);
  assert.doesNotMatch(said, /TILES_/);
  // The built-in skills' questions say they are about the demo plant.
  assert.equal(
    await a.page.locator('[data-demo-questions]').innerText(),
    'Questions the built-in skills answer on the demo plant',
  );
  await a.page.click('.chip >> nth=0');
  await a.page.waitForSelector('.msg.bot');
  assert.deepEqual(a.errors, []);
});

test('the copilot: a status that fails to load says so, not "not set up", and can be checked again', async (t) => {
  const fake = createFakeApi({ copilot: true });
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  fake.failNext('GET', /\/copilot$/, 503, 'The service is restarting');
  const a = await openAs(t, apiUrl, null, 'chat');
  const said = a.page.locator('[data-copilot-unchecked]');
  await said.waitFor();
  assert.match(await said.innerText(), /couldn’t check whether the copilot is on/);
  assert.equal(await a.page.locator('[data-copilot-off], [data-copilot-site-off]').count(), 0);
  await a.page.click('[data-copilot-retry]');
  await a.page.waitForSelector('[data-new-conversation]'); // on, the second time
  assert.equal(await said.count(), 0);
  assert.deepEqual(
    a.errors.filter((e) => !/status of 503/.test(e)),
    [],
  );
});

test('the copilot with the service off: an admin is told what the API needs (review H-02)', async (t) => {
  const fake = createFakeApi({ roles: { 'admin@example.com': 'admin' } });
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  const a = await openAs(t, apiUrl, 'admin@example.com', 'chat');
  await a.page.waitForSelector('[data-copilot-off]');
  const said = await a.page.locator('[data-copilot-off]').innerText();
  assert.match(said, /TILES_ANTHROPIC_API_KEY and TILES_COPILOT_MODEL/);
  assert.match(said, /built-in skills answer on the demo plant/);
  assert.deepEqual(a.errors, []);
});

test('the demo pages say so with the API, and the menu has no demo count (review H-01)', async (t) => {
  const fake = createFakeApi();
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  const a = await openAs(t, apiUrl, null, 'physics');
  await a.page.waitForSelector('#view h1');
  const notice = a.page.locator('#view [data-demo-notice]');
  await notice.waitFor();
  assert.match(await notice.innerText(), /Demo data[\s\S]*built-in demo plant .*not this site’s data/);
  assert.equal(await a.page.locator('.nav-link[href="#/physics"] .badge').count(), 0);
  await a.page.evaluate(() => (location.hash = '#/quality'));
  await a.page.waitForSelector('#view h1:has-text("Process & quality")');
  assert.match(await a.page.locator('#view [data-demo-notice]').innerText(), /built-in demo plant/);
  assert.deepEqual(a.errors, []);

  // Without the API: no notice, and the demo's count stays.
  const { page, errors } = await openPage();
  t.after(() => page.close());
  await page.goto(`${httpBase}#/physics`);
  await page.waitForSelector('.nav-link[href="#/physics"] .badge');
  assert.equal(await page.locator('#view [data-demo-notice]').count(), 0);
  assert.deepEqual(errors, []);
});

test('Settings with the API says what Reset workspace clears, without pointers for developers (review H-12)', async (t) => {
  const fake = createFakeApi({ roles: { 'demo@example.com': 'admin' } });
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  const { page, errors } = await openAs(t, apiUrl, null, 'settings');
  await page.waitForSelector('#agents');
  const view = page.locator('#view');
  assert.doesNotMatch(await view.innerText(), /docker compose|edge\/README|tiles-notify|port 8000/);
  const demo = page.locator('.card:has([data-reset])');
  assert.equal(await demo.locator('h2').innerText(), 'This browser’s data');
  assert.match(await demo.innerText(), /The site’s data is kept by the Tiles API, and nothing here changes it/);
  await page.click('[data-reset]');
  const dialog = page.locator('dialog.dialog[open]');
  await dialog.waitFor();
  assert.match(await dialog.innerText(), /The site’s data on the Tiles API doesn’t change/);
  await page.keyboard.press('Escape');
  await page.waitForSelector('dialog.dialog', { state: 'detached' });
  // Admins are pointed at the help's Edge agents, which leads to the admin guide's chapter.
  assert.match(await page.locator('#agents').innerText(), /To install one, see Edge agents in the help\./);
  assert.equal(
    await page.locator('#agents a:text-is("Edge agents in the help")').getAttribute('href'),
    '#/help/edge-agents',
  );
  // The example address is a neutral one, not a developer's.
  assert.equal(await page.getAttribute('#datasource [name=apiUrl]', 'placeholder'), 'https://tiles.example.com');

  // Without the API, the card is about the demo, as before.
  const local = await openPage();
  t.after(() => local.page.close());
  await local.page.goto(`${httpBase}#/settings`);
  const card = local.page.locator('.card:has([data-reset])');
  await card.waitFor();
  assert.equal(await card.locator('h2').innerText(), 'Demo data');
  assert.doesNotMatch(await local.page.locator('#view').innerText(), /docker compose/);
  assert.deepEqual([...errors, ...local.errors], []);
});

test('Reset workspace clears the menu kept in this browser: a pin is gone, and stays gone after a reload', async (t) => {
  const { page, errors } = await openPage();
  t.after(() => page.close());
  await page.goto(`${httpBase}#/help`);
  await page.click('#nav [data-nav-pin="help"]', { force: true });
  await page.waitForSelector('#nav [data-key="nav-pinned-help"]');
  await page.evaluate(() => (location.hash = '#/settings'));
  await page.click('[data-reset]');
  await confirmIn(page, 'reset');
  await page.waitForSelector('#toast:has-text("Demo data reset")');
  assert.equal(await page.locator('#nav [data-key^="nav-pinned-"]').count(), 0);
  // Another page visited (which keeps the recent pages) doesn't write the old pin back.
  await page.evaluate(() => (location.hash = '#/help'));
  await page.waitForSelector('#view h1');
  assert.equal(await page.locator('#nav [data-key^="nav-pinned-"]').count(), 0);
  await page.reload();
  await page.waitForSelector('#view h1');
  assert.equal(await page.locator('#nav [data-key^="nav-pinned-"]').count(), 0);
  assert.deepEqual(errors, []);
});

test('Reset workspace puts the preferences in effect back to the defaults; a later change keeps them (#425)', async (t) => {
  const { page, errors } = await openPage();
  t.after(() => page.close());
  await page.goto(`${httpBase}#/settings`);
  await page.waitForSelector('[data-reset]');
  await page.click('#theme');
  await page.waitForFunction(() => document.documentElement.dataset.theme === 'dark');
  // Compact table rows and German too.
  await page.evaluate(() => (location.hash = '#/preferences'));
  await page.selectOption('#preferences [name=density]', 'compact');
  await page.selectOption('#preferences [name=language]', 'de');
  await page.waitForFunction(() => document.documentElement.lang === 'de');
  await page.evaluate(() => (location.hash = '#/settings'));
  await page.click('[data-reset]');
  await confirmIn(page, 'reset');
  await page.waitForSelector('#toast:has-text("Demo data reset")'); // English already: back to the browser's
  assert.equal(await page.evaluate(() => document.documentElement.dataset.theme ?? null), null);
  await page.waitForFunction(() => document.documentElement.lang === 'en');
  await page.evaluate(() => (location.hash = '#/preferences'));
  assert.equal(await page.inputValue('#preferences [name=density]'), 'comfortable');
  assert.equal(await page.inputValue('#preferences [name=language]'), 'auto');
  // Another preference changed since doesn't write the dark theme back.
  await page.selectOption('#preferences [name=numbers]', 'de-DE');
  await page.waitForFunction(() => JSON.parse(localStorage.getItem('tiles:preferences') ?? '{}').numbers === 'de-DE');
  const kept = await page.evaluate(() => JSON.parse(localStorage.getItem('tiles:preferences') ?? '{}'));
  assert.equal(kept.theme, 'system');
  assert.equal(await page.evaluate(() => document.documentElement.dataset.theme ?? null), null);
  assert.deepEqual(errors, []);
});

test('Reset workspace with the API: your preferences stay, here and with your account, and Settings says so (#425)', async (t) => {
  const fake = createFakeApi({ roles: { 'demo@example.com': 'admin' } });
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  fake.userPreferences.set('demo@example.com', {
    preferences: { theme: 'light' },
    updated_at: new Date().toISOString(),
  });
  const { page, errors } = await openAs(t, apiUrl, null, 'settings');
  // Every preference the page sends to the account, and each time it reads them.
  const sent = [];
  let reads = 0;
  page.on('request', (r) => {
    if (r.method() === 'PUT' && r.url().endsWith('/me/preferences')) sent.push(r.postDataJSON());
  });
  page.on('requestfinished', (r) => {
    if (r.method() === 'GET' && r.url().endsWith('/me/preferences')) reads++;
  });
  // Once the site is open, preferences are the account's (before, this browser's).
  await page.waitForSelector('.card:has([data-reset]):has-text("Your preferences stay with your account")');
  await page.waitForFunction(() => document.documentElement.dataset.theme === 'light');
  // Dark, chosen just before the reset: its save (sent 300 ms after a change) still waits when the
  // reset comes, with the page's clock held; the site answers late after it.
  await page.clock.install();
  await page.clock.pauseAt(Date.now() + 60_000);
  await page.click('#theme');
  await page.click('[data-reset]');
  assert.match(await page.locator('dialog.dialog[open]').innerText(), /Your preferences stay with your account/);
  fake.slowNext('GET', /^\/sites$/, 3000);
  const readsBefore = reads;
  await confirmIn(page, 'reset');
  await page.waitForSelector('#toast:has-text("Demo data reset")');
  assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), 'dark');
  await page.clock.resume();
  // The waiting save went to the site it was made on; the account's read once the site reopens
  // finds it, not the light from before.
  await waitFor(() => reads > readsBefore, 10_000);
  await page.waitForTimeout(300);
  assert.equal(fake.userPreferences.get('demo@example.com')?.preferences.theme, 'dark');
  assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), 'dark');
  assert.deepEqual(
    sent.map((p) => p.theme),
    ['dark'],
    'the defaults were sent to the account',
  );
  assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('tiles:preferences')).theme), 'dark');
  assert.deepEqual(errors, []);
});

test('Reset workspace asks again when where preferences are kept changes while it asks (#425)', async (t) => {
  const fake = createFakeApi({ roles: { 'demo@example.com': 'admin' } });
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  // The site opens late: until then the preferences are this browser's.
  fake.slowNext('GET', /^\/sites$/, 2500);
  const { page, errors } = await openAs(t, apiUrl, null, 'settings');
  await page.waitForSelector('[data-reset]');
  await page.click('#theme');
  await page.click('[data-reset]');
  assert.match(await page.locator('dialog.dialog[open]').innerText(), /Your preferences go back to the defaults/);
  // The site opens meanwhile: confirmed, the dialog asks again, now saying they stay.
  await page.waitForSelector('.card:has([data-reset]):has-text("Your preferences stay with your account")');
  const first = page.locator('dialog.dialog[open]');
  await first.locator('input[name=typed]').fill('reset');
  await first.locator('[data-confirm]').click();
  await page.waitForSelector('dialog.dialog[open]:has-text("Your preferences stay with your account")');
  await confirmIn(page, 'reset');
  await page.waitForSelector('#toast:has-text("Demo data reset")');
  assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), 'dark');
  assert.deepEqual(errors, []);
});

test('Reset workspace before the site opens drops a waiting save: nothing re-saved, and the account read after (#425)', async (t) => {
  const fake = createFakeApi({ roles: { 'demo@example.com': 'admin' } });
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  fake.userPreferences.set('demo@example.com', {
    preferences: { theme: 'light' },
    updated_at: new Date().toISOString(),
  });
  // The site opens late: until then the preferences are this browser's, and a reset puts them back.
  fake.slowNext('GET', /^\/sites$/, 4000);
  const { page, errors } = await openAs(t, apiUrl, null, 'settings');
  const sent = [];
  page.on('request', (r) => {
    if (r.method() === 'PUT' && r.url().endsWith('/me/preferences')) sent.push(r.postDataJSON());
  });
  await page.waitForSelector('[data-reset]');
  // Dark, its save (300 ms after the change) still waiting when the reset comes.
  await page.clock.install();
  await page.clock.pauseAt(Date.now() + 60_000);
  await page.click('#theme');
  await page.click('[data-reset]');
  assert.match(await page.locator('dialog.dialog[open]').innerText(), /Your preferences go back to the defaults/);
  await confirmIn(page, 'reset');
  await page.waitForSelector('#toast:has-text("Demo data reset")');
  assert.equal(await page.evaluate(() => document.documentElement.dataset.theme ?? null), null);
  // The site opens: the account's light is read and shown; the dropped save never goes.
  await page.waitForSelector('.card:has([data-reset]):has-text("Your preferences stay with your account")');
  // The clock runs again (a page waiting on frames needs it): a save still waiting would go now.
  await page.clock.resume();
  await page.waitForFunction(() => document.documentElement.dataset.theme === 'light');
  await page.waitForTimeout(600);
  assert.deepEqual(sent, [], 'a save from before the reset was sent');
  assert.equal(fake.userPreferences.get('demo@example.com')?.preferences.theme, 'light');
  assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), 'light');
  assert.deepEqual(errors, []);
});

test('a change made before the site opens goes to an account with none yet, so it stays with it (#425)', async (t) => {
  const fake = createFakeApi();
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  fake.slowNext('GET', /^\/sites$/, 2500);
  const { page, errors } = await openAs(t, apiUrl, null, 'settings');
  await page.waitForSelector('[data-reset]');
  await page.click('#theme');
  await page.waitForFunction(() => document.documentElement.dataset.theme === 'dark');
  await waitFor(() => fake.userPreferences.get('demo@example.com')?.preferences.theme === 'dark', 10_000);
  assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), 'dark');
  assert.deepEqual(errors, []);
});

test("preferences chosen in this browser before signing in to the API become the account's (#425)", async (t) => {
  const fake = createFakeApi();
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  const { page, errors } = await openPage();
  t.after(() => page.close());
  await page.goto(`${httpBase}#/settings`);
  await page.click('#theme');
  await page.waitForFunction(() => document.documentElement.dataset.theme === 'dark');
  await page.goto(`${httpBase}?api=${encodeURIComponent(apiUrl)}#/settings`);
  await waitFor(() => fake.userPreferences.get('demo@example.com')?.preferences.theme === 'dark', 10_000);
  assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), 'dark');
  assert.deepEqual(errors, []);
});

test("a change made while the site opens isn't undone by the account's older preferences (#425)", async (t) => {
  const fake = createFakeApi();
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  fake.userPreferences.set('demo@example.com', {
    preferences: { theme: 'light' },
    updated_at: new Date().toISOString(),
  });
  fake.slowNext('GET', /^\/sites$/, 2500);
  const { page, errors } = await openAs(t, apiUrl, null, 'settings');
  await page.waitForSelector('[data-reset]');
  await page.click('#theme'); // light from this browser's defaults ('system'): the button makes it dark
  const chosen = await page.evaluate(() => document.documentElement.dataset.theme);
  await page.waitForSelector('.card:has([data-reset]):has-text("Your preferences stay with your account")');
  await waitFor(() => fake.userPreferences.get('demo@example.com')?.preferences.theme === chosen, 10_000);
  await page.waitForTimeout(300);
  assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), chosen);
  assert.deepEqual(errors, []);
});

test('a change waiting when someone else signs in goes to the account of who made it, not theirs (#425)', async (t) => {
  const fake = createFakeApi();
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  fake.userPreferences.set('demo@example.com', {
    preferences: { theme: 'light' },
    updated_at: new Date().toISOString(),
  });
  const { page, errors } = await openAs(t, apiUrl, null, 'settings');
  await page.waitForSelector('#account:has-text("development user")');
  await page.waitForSelector('.card:has([data-reset]):has-text("Your preferences stay with your account")');
  await page.waitForFunction(() => document.documentElement.dataset.theme === 'light');
  await page.clock.install();
  await page.clock.pauseAt(Date.now() + 60_000);
  await page.click('#theme');
  await page.fill('#profile [name=email]', 'other@example.com');
  await page.click('#profile button[type=submit]');
  await page.waitForSelector('#user:has-text("other@example.com")');
  await page.clock.resume();
  await waitFor(() => fake.userPreferences.get('demo@example.com')?.preferences.theme === 'dark', 10_000);
  await page.waitForFunction(() => document.documentElement.dataset.theme === undefined);
  await page.waitForTimeout(600);
  assert.equal(fake.userPreferences.has('other@example.com'), false, "the first person's change went to the next");
  assert.deepEqual(errors, []);
});

test("a change waiting when another API is chosen goes to the API it was made with; the other's account gets nothing (#425)", async (t) => {
  const first = createFakeApi();
  const firstUrl = await first.listen();
  t.after(() => first.close());
  const second = createFakeApi();
  const secondUrl = await second.listen();
  t.after(() => second.close());
  first.userPreferences.set('demo@example.com', {
    preferences: { theme: 'light' },
    updated_at: new Date().toISOString(),
  });
  const { page, errors } = await openAs(t, firstUrl, null, 'settings');
  await page.waitForSelector('.card:has([data-reset]):has-text("Your preferences stay with your account")');
  await page.waitForFunction(() => document.documentElement.dataset.theme === 'light');
  let reads = 0;
  page.on('requestfinished', (r) => {
    if (r.method() === 'GET' && r.url().startsWith(secondUrl) && r.url().endsWith('/me/preferences')) reads++;
  });
  await page.clock.install();
  await page.clock.pauseAt(Date.now() + 60_000);
  await page.click('#theme');
  await page.fill('#datasource [name=apiUrl]', secondUrl);
  await page.click('#datasource button[type=submit]');
  await page.clock.resume();
  await waitFor(() => first.userPreferences.get('demo@example.com')?.preferences.theme === 'dark', 10_000);
  await waitFor(() => reads > 0, 10_000);
  await page.waitForTimeout(600);
  assert.equal(second.userPreferences.has('demo@example.com'), false, 'sent to the API chosen after it');
  assert.equal(await page.evaluate(() => document.documentElement.dataset.theme ?? null), null);
  assert.deepEqual(errors, []);
});

test("a read of one person's preferences answered after someone else signed in isn't put into effect (#425)", async (t) => {
  const fake = createFakeApi();
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  fake.userPreferences.set('demo@example.com', {
    preferences: { theme: 'light' },
    updated_at: new Date().toISOString(),
  });
  fake.userPreferences.set('other@example.com', {
    preferences: { theme: 'dark' },
    updated_at: new Date().toISOString(),
  });
  const { page, errors } = await openPage();
  t.after(() => page.close());
  // The first person's read answers late, after the second's.
  let firstAnswered = false;
  let held = 0;
  await page.route(/\/me\/preferences$/, async (route) => {
    if (route.request().method() !== 'GET' || held++ > 0) return route.continue();
    const response = await route.fetch();
    await new Promise((r) => setTimeout(r, 4000));
    await route.fulfill({ response });
    firstAnswered = true;
  });
  const asked = page.waitForRequest((r) => r.method() === 'GET' && r.url().endsWith('/me/preferences'));
  await page.goto(`${httpBase}?api=${encodeURIComponent(apiUrl)}#/settings`);
  await page.waitForSelector('#account:has-text("development user")');
  await page.waitForSelector('#notifications');
  await asked;
  await page.fill('#profile [name=email]', 'other@example.com');
  await page.click('#profile button[type=submit]');
  await page.waitForSelector('#user:has-text("other@example.com")');
  await page.waitForFunction(() => document.documentElement.dataset.theme === 'dark');
  await waitFor(() => firstAnswered, 10_000);
  await page.waitForTimeout(300);
  assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), 'dark');
  assert.deepEqual(errors, []);
});

test("a change made as the site opens, then someone else signs in: theirs aren't overwritten (#425)", async (t) => {
  const fake = createFakeApi();
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  fake.userPreferences.set('other@example.com', {
    preferences: { theme: 'light' },
    updated_at: new Date().toISOString(),
  });
  fake.slowNext('GET', /^\/sites$/, 3000);
  const { page, errors } = await openAs(t, apiUrl, null, 'settings');
  await page.waitForSelector('#account:has-text("development user")');
  await page.click('#theme');
  await page.waitForFunction(() => document.documentElement.dataset.theme === 'dark');
  await page.waitForTimeout(800); // its save's timer has gone, with no site open
  await page.fill('#profile [name=email]', 'other@example.com');
  await page.click('#profile button[type=submit]');
  await page.waitForSelector('#user:has-text("other@example.com")');
  await page.waitForFunction(() => document.documentElement.dataset.theme === 'light', null, { timeout: 15_000 });
  await page.waitForTimeout(600);
  assert.equal(fake.userPreferences.get('other@example.com')?.preferences.theme, 'light');
  assert.equal(fake.userPreferences.has('demo@example.com'), false);
  assert.deepEqual(errors, []);
});

test("a change made as the site opens, then another API is chosen: that API's preferences aren't overwritten (#425)", async (t) => {
  const first = createFakeApi();
  const firstUrl = await first.listen();
  t.after(() => first.close());
  const second = createFakeApi();
  const secondUrl = await second.listen();
  t.after(() => second.close());
  second.userPreferences.set('demo@example.com', {
    preferences: { theme: 'light' },
    updated_at: new Date().toISOString(),
  });
  first.slowNext('GET', /^\/sites$/, 3000);
  const { page, errors } = await openAs(t, firstUrl, null, 'settings');
  await page.waitForSelector('#datasource');
  await page.click('#theme');
  await page.waitForFunction(() => document.documentElement.dataset.theme === 'dark');
  await page.waitForTimeout(800); // its save's timer has gone, with no site open
  await page.fill('#datasource [name=apiUrl]', secondUrl);
  await page.click('#datasource button[type=submit]');
  await page.waitForFunction(() => document.documentElement.dataset.theme === 'light', null, { timeout: 15_000 });
  await page.waitForTimeout(600);
  assert.equal(second.userPreferences.get('demo@example.com')?.preferences.theme, 'light');
  assert.equal(first.userPreferences.has('demo@example.com'), false);
  assert.deepEqual(errors, []);
});

test('Reset workspace after a change made as the site opens drops it: the account read, nothing sent (#425)', async (t) => {
  const fake = createFakeApi({ roles: { 'demo@example.com': 'admin' } });
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  fake.userPreferences.set('demo@example.com', {
    preferences: { theme: 'light' },
    updated_at: new Date().toISOString(),
  });
  fake.slowNext('GET', /^\/sites$/, 4000);
  const { page, errors } = await openAs(t, apiUrl, null, 'settings');
  const sent = [];
  page.on('request', (r) => {
    if (r.method() === 'PUT' && r.url().endsWith('/me/preferences')) sent.push(r.postDataJSON());
  });
  await page.waitForSelector('[data-reset]');
  await page.click('#theme');
  await page.waitForTimeout(800); // its save's timer has gone, with no site open
  await page.click('[data-reset]');
  assert.match(await page.locator('dialog.dialog[open]').innerText(), /Your preferences go back to the defaults/);
  await confirmIn(page, 'reset');
  await page.waitForSelector('#toast:has-text("Demo data reset")');
  await page.waitForFunction(() => document.documentElement.dataset.theme === 'light', null, { timeout: 15_000 });
  await page.waitForTimeout(600);
  assert.deepEqual(sent, [], 'a change from before the reset was sent');
  assert.equal(fake.userPreferences.get('demo@example.com')?.preferences.theme, 'light');
  assert.deepEqual(errors, []);
});

test('signing out sends a change still waiting to the account first, and waits for it (#425)', async (t) => {
  const fake = createFakeApi({ oidc: true, requireSignIn: true });
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  const { page, errors } = await openPage();
  t.after(() => page.close());
  // Saves of preferences started so far (the first sign-in's own); the test counts only those after them.
  const earlier = new Set();
  const noteEarlier = (r) => {
    if (r.method() === 'PUT' && r.url().endsWith('/me/preferences')) earlier.add(r);
  };
  page.on('request', noteEarlier);
  await page.goto(`${httpBase}?api=${encodeURIComponent(apiUrl)}#/settings`);
  await page.waitForSelector('#account [data-sign-in]');
  await page.click('#account [data-sign-in]');
  await page.waitForSelector('#account [data-sign-out]');
  await page.waitForSelector('.card:has([data-reset]):has-text("Your preferences stay with your account")');
  const kept = () => [...fake.userPreferences.values()][0]?.preferences.theme;
  await waitFor(() => kept() !== undefined, 10_000); // this browser's, kept with the account on the first read
  const before = kept();
  // The fake stores a save before its answer reaches the page: wait for the first sign-in's to be answered.
  await Promise.all([...earlier].map((r) => r.response()));
  page.off('request', noteEarlier);
  // The order of things: the save's answer, then the provider's sign-out.
  const order = [];
  page.on('requestfinished', (r) => {
    if (r.method() === 'PUT' && r.url().endsWith('/me/preferences') && !earlier.has(r)) order.push('saved');
  });
  page.on('request', (r) => {
    if (r.url().includes('/idp/logout')) order.push('logout');
  });
  // A change, its save still waiting (the clock held) when the person signs out, twice; the save slow.
  await page.clock.install();
  await page.clock.pauseAt(Date.now() + 60_000);
  await page.click('#theme');
  const chosen = await page.evaluate(() => document.documentElement.dataset.theme);
  assert.notEqual(chosen, before);
  fake.slowNext('PUT', /\/me\/preferences$/, 1500);
  await page.click('#account [data-sign-out]');
  await page.click('#account [data-sign-out]');
  await page.waitForSelector('#account [data-sign-in]');
  await waitFor(() => kept() === chosen, 10_000);
  await page.waitForTimeout(300);
  assert.deepEqual(order, ['saved', 'logout'], 'signed out before the save was done, or twice');
  // Only the expected 401s, from before signing in and after signing out, reach the console.
  assert.deepEqual(
    errors.filter((e) => !/Failed to load resource: the server responded with a status of 401/.test(e)),
    [],
  );
});

test("a change made before a page knew who it was for, then someone else signs in: it isn't theirs (#425)", async (t) => {
  const fake = createFakeApi();
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  const { page, errors } = await openAs(t, apiUrl, null, 'settings');
  // The first person's preferences, kept with them: this browser's are theirs.
  await waitFor(() => fake.userPreferences.has('demo@example.com'), 10_000);
  // On the next load, a change before the site opens (whose, not known yet), then someone else.
  fake.slowNext('GET', /^\/sites$/, 3000);
  await page.reload();
  await page.waitForSelector('#account:has-text("development user")');
  await page.click('#theme');
  await page.waitForFunction(() => document.documentElement.dataset.theme === 'dark');
  await page.waitForTimeout(800); // its save's timer has gone, with no site open
  await page.fill('#profile [name=email]', 'other@example.com');
  await page.click('#profile button[type=submit]');
  await page.waitForSelector('#user:has-text("other@example.com")');
  await page.waitForSelector('.card:has([data-reset]):has-text("Your preferences stay with your account")');
  await page.waitForFunction(() => document.documentElement.dataset.theme === undefined, null, { timeout: 15_000 });
  await page.waitForTimeout(600);
  assert.equal(fake.userPreferences.has('other@example.com'), false, "the first person's change went to the next");
  assert.deepEqual(errors, []);
});

test("someone else's preferences in this browser aren't copied to an account with none: theirs, the defaults (#425)", async (t) => {
  const fake = createFakeApi();
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  const { page, errors } = await openAs(t, apiUrl, null, 'settings');
  await page.waitForSelector('.card:has([data-reset]):has-text("Your preferences stay with your account")');
  // The first person chooses dark, kept with their account.
  await page.click('#theme');
  await waitFor(() => fake.userPreferences.get('demo@example.com')?.preferences.theme === 'dark', 10_000);
  // Someone else signs in here, with nothing kept yet.
  let reads = 0;
  page.on('requestfinished', (r) => {
    if (r.method() === 'GET' && r.url().endsWith('/me/preferences')) reads++;
  });
  await page.waitForSelector('#account:has-text("development user")');
  await page.fill('#profile [name=email]', 'other@example.com');
  await page.click('#profile button[type=submit]');
  await page.waitForSelector('#user:has-text("other@example.com")');
  await waitFor(() => reads > 0, 10_000);
  await page.waitForFunction(() => document.documentElement.dataset.theme === undefined);
  await page.waitForTimeout(600);
  assert.equal(fake.userPreferences.has('other@example.com'), false, "the first person's were sent to theirs");
  assert.equal(fake.userPreferences.get('demo@example.com')?.preferences.theme, 'dark');
  assert.deepEqual(errors, []);
});

test('a change made just before the data source is saved again is sent, not read back over (#425)', async (t) => {
  const fake = createFakeApi();
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  fake.userPreferences.set('demo@example.com', {
    preferences: { theme: 'light' },
    updated_at: new Date().toISOString(),
  });
  const { page, errors } = await openAs(t, apiUrl, null, 'settings');
  let reads = 0;
  page.on('requestfinished', (r) => {
    if (r.method() === 'GET' && r.url().endsWith('/me/preferences')) reads++;
  });
  await page.waitForSelector('.card:has([data-reset]):has-text("Your preferences stay with your account")');
  await page.waitForFunction(() => document.documentElement.dataset.theme === 'light');
  const readsBefore = reads;
  // Dark, its save still waiting (the clock held) when the data source is saved; the site opens
  // late, and the clock runs again meanwhile, so the save's timer finds no site open.
  await page.clock.install();
  await page.clock.pauseAt(Date.now() + 60_000);
  await page.click('#theme');
  fake.slowNext('GET', /^\/sites$/, 2500);
  await page.click('#datasource button[type=submit]');
  await page.clock.resume();
  await waitFor(() => reads > readsBefore, 10_000);
  await page.waitForTimeout(300);
  assert.equal(fake.userPreferences.get('demo@example.com')?.preferences.theme, 'dark');
  assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), 'dark');
  assert.deepEqual(errors, []);
});

test("a read of the account's preferences while a save is on its way doesn't put the older ones back (#425)", async (t) => {
  const fake = createFakeApi();
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  fake.userPreferences.set('demo@example.com', {
    preferences: { theme: 'light' },
    updated_at: new Date().toISOString(),
  });
  const { page, errors } = await openAs(t, apiUrl, null, 'settings');
  await page.waitForSelector('.card:has([data-reset]):has-text("Your preferences stay with your account")');
  await page.waitForFunction(() => document.documentElement.dataset.theme === 'light');
  // Dark's save is slow; a read asked for meanwhile answers what the account held before it (light),
  // late, once the save is done.
  fake.slowNext('PUT', /\/me\/preferences$/, 1500);
  let saved = false;
  page.on('requestfinished', (r) => {
    if (r.method() === 'PUT' && r.url().endsWith('/me/preferences')) saved = true;
  });
  let staleSent = false;
  await page.route(/\/me\/preferences$/, async (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    const response = await route.fetch();
    await waitFor(() => saved, 10_000);
    await new Promise((r) => setTimeout(r, 500));
    staleSent = true;
    return route.fulfill({ response, json: { preferences: { theme: 'light' }, updated_at: null } });
  });
  const putting = page.waitForRequest((r) => r.method() === 'PUT' && r.url().endsWith('/me/preferences'));
  await page.click('#theme');
  await putting;
  await page.click('#datasource button[type=submit]');
  await waitFor(() => staleSent, 15_000);
  await page.waitForTimeout(500);
  assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), 'dark');
  assert.equal(fake.userPreferences.get('demo@example.com')?.preferences.theme, 'dark');
  assert.deepEqual(errors, []);
});

test('Reset workspace without the API says your preferences go back to the defaults (#425)', async (t) => {
  const { page, errors } = await openPage();
  t.after(() => page.close());
  await page.goto(`${httpBase}#/settings`);
  await page.waitForSelector('[data-reset]');
  assert.match(
    await page.locator('.card:has([data-reset])').innerText(),
    /Reset workspace also puts your preferences back to the defaults/,
  );
  await page.click('[data-reset]');
  assert.match(await page.locator('dialog.dialog[open]').innerText(), /Your preferences go back to the defaults/);
  assert.deepEqual(errors, []);
});

test('Reset workspace clears the tables kept in this browser: sort and hidden columns gone, and not written back (#425)', async (t) => {
  const fake = createFakeApi({ roles: { 'demo@example.com': 'admin' } });
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  fake.addSignals([
    { tag: 'press1.temp', unit: '°C', description: 'Sensor B' },
    { tag: 'press2.temp', unit: 'bar', description: 'Sensor A' },
  ]);
  const { page, errors } = await openAs(t, apiUrl, null, 'signals');
  const table = page.locator('[data-table="signals"]');
  await table.locator('tbody tr').first().waitFor();
  await table.locator('[data-sort="description"]').click();
  assert.equal(await table.locator('th[data-col="description"]').getAttribute('aria-sort'), 'ascending');
  await table.locator('.table-columns summary').click();
  await table.locator('[data-table-col="source"]').uncheck();
  assert.equal(await table.locator('th[data-col="source"]').count(), 0);
  await page.evaluate(() => (location.hash = '#/settings'));
  await page.click('[data-reset]');
  await confirmIn(page, 'reset');
  await page.waitForSelector('#toast:has-text("Demo data reset")');
  await page.evaluate(() => (location.hash = '#/signals'));
  await table.locator('tbody tr').first().waitFor();
  assert.equal(await table.locator('th[data-col="source"]').count(), 1);
  assert.equal(await table.locator('th[data-col="description"]').getAttribute('aria-sort'), 'none');
  // The table's next change keeps the cleared settings cleared, after a reload too.
  await table.locator('[data-sort="unit"]').click();
  await page.reload();
  await table.locator('tbody tr').first().waitFor();
  assert.equal(await table.locator('th[data-col="source"]').count(), 1);
  assert.equal(await table.locator('th[data-col="description"]').getAttribute('aria-sort'), 'none');
  assert.equal(await table.locator('th[data-col="unit"]').getAttribute('aria-sort'), 'ascending');
  assert.deepEqual(errors, []);
});

test("menu names aren't cut at 1440 px; on a phone the breadcrumb shows this page in full after a back arrow (review H-20, H-21)", async (t) => {
  const { page, errors } = await openPage({ viewport: { width: 1440, height: 900 } });
  t.after(() => page.close());
  await page.goto(`${httpBase}#/ontology`);
  await page.waitForSelector('#nav [data-key="nav-menu-ontology"] .badge');
  const cut = () =>
    page.evaluate(() =>
      [...document.querySelectorAll('#nav .nav-label')]
        .filter((l) => l.scrollWidth > l.clientWidth)
        .map((l) => l.textContent),
    );
  assert.deepEqual(await cut(), []);
  // Room for the pin only on pinned rows: the count has none kept beside it until the page is
  // pinned (how many lines a name takes depends on the fonts: CI's runner wraps "Ontology builder").
  const label = page.locator('#nav [data-key="nav-menu-ontology"] .nav-label');
  const room = () =>
    page.locator('#nav [data-key="nav-menu-ontology"] .badge').evaluate((b) => getComputedStyle(b).marginRight);
  assert.equal(await room(), '0px');
  await page.click('#nav [data-nav-pin="ontology"]', { force: true });
  await page.waitForSelector('#nav [data-key="nav-pinned-ontology"]');
  assert.equal(await room(), '24px');
  await page.click('#nav [data-key="nav-menu-ontology"] [data-nav-pin]', { force: true });
  await page.waitForSelector('#nav [data-key="nav-pinned-ontology"]', { state: 'detached' });
  // Pointed at, the pin shows over the count; the name doesn't move.
  const before = await label.boundingBox();
  await page.hover('#nav [data-key="nav-menu-ontology"]');
  assert.deepEqual(await label.boundingBox(), before);
  // On a phone: the place above as a back arrow, named for screen readers; this page whole.
  await page.setViewportSize({ width: 390, height: 844 });
  for (const route of ['warnings', 'performance', 'glossary/baseline']) {
    await page.goto(`${httpBase}#/${route}`);
    await page.waitForSelector('#view h1');
    const back = page.locator('#crumbs li:nth-last-child(2) a');
    const arrow = await back.evaluate((a) => ({
      mask: getComputedStyle(a, '::before').maskImage,
      text: getComputedStyle(a).fontSize,
      name: a.textContent,
    }));
    assert.match(arrow.mask, /svg/, `${route}: no back arrow`);
    assert.equal(arrow.text, '0px', `${route}: the place above is shown in words`);
    assert.ok(arrow.name, `${route}: the back arrow has no name`);
    assert.ok(await back.isVisible());
    const here = page.locator('#crumbs b[aria-current=page]');
    const fits = await here.evaluate((b) => b.scrollWidth <= b.clientWidth && b.scrollHeight <= b.clientHeight + 1);
    assert.ok(fits, `${route}: "${await here.innerText()}" is cut`);
  }
  // The place above the record: its page (the glossary's crumbs need nothing loaded, unlike a help
  // section's, which come with the help file).
  assert.equal(await page.locator('#crumbs li:nth-last-child(2) a').getAttribute('href'), '#/glossary');
  // At 320 px a long name takes more lines rather than an ellipsis (without the API it fits with
  // Inter, DejaVu Sans and Liberation Sans).
  await page.setViewportSize({ width: 320, height: 700 });
  for (const route of ['performance', 'preferences', 'correlate']) {
    await page.goto(`${httpBase}#/${route}`);
    await page.waitForSelector('#view h1');
    const here = await page.locator('#crumbs b[aria-current=page]').evaluate((b) => ({
      text: b.textContent,
      cut: b.scrollWidth > b.clientWidth || b.scrollHeight > b.clientHeight + 1,
    }));
    assert.ok(!here.cut, `${route}: "${here.text}" is cut at 320 px`);
  }
  assert.deepEqual(errors, []);
});

test('with the API at 320 px, a long page name in the top bar takes a second line rather than being cut (review H-21)', async (t) => {
  const fake = createFakeApi();
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  const { page, errors } = await openPage({ viewport: { width: 320, height: 700 } });
  t.after(() => page.close());
  // Five controls in the bar (the bell with the API) leave the name the least room.
  await page.goto(`${httpBase}?api=${encodeURIComponent(apiUrl)}#/preferences`);
  await page.waitForSelector('#inbox-open:not([hidden]):not(.waiting)');
  const here = await page.locator('#crumbs b[aria-current=page]').evaluate((b) => ({
    cut: b.scrollWidth > b.clientWidth || b.scrollHeight > b.clientHeight + 1,
    inBar: b.getBoundingClientRect().bottom <= document.querySelector('.topbar').getBoundingClientRect().bottom,
  }));
  assert.ok(!here.cut, '"Your preferences" is cut at 320 px with the API');
  assert.ok(here.inBar, 'the name spills out of the top bar');
  assert.deepEqual(errors, []);
});

test("on a phone with the API, the theme is switched in the menu and the page's name gets the top bar's room", async (t) => {
  const fake = createFakeApi();
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  const { page, errors } = await openPage({ viewport: { width: 320, height: 700 } });
  t.after(() => page.close());
  await page.goto(`${httpBase}?lang=de&api=${encodeURIComponent(apiUrl)}#/reviews`);
  await page.waitForSelector('#inbox-open:not([hidden]):not(.waiting)');
  await page.waitForSelector('.card:has([data-reset]), #view h1');
  // No theme button in the top bar.
  assert.equal(await page.locator('.topbar #theme').isVisible(), false, 'the theme button is still in the top bar');
  // The page's name has the room: at 320 px it was 64 px wide, three or four lines and cut in some fonts.
  const name = await page.locator('#crumbs b[aria-current=page]').evaluate((b) => ({
    text: b.textContent,
    width: b.clientWidth,
    cut: b.scrollWidth > b.clientWidth || b.scrollHeight > b.clientHeight + 1,
  }));
  assert.equal(name.text, 'Änderungsprüfungen');
  assert.ok(!name.cut, '"Änderungsprüfungen" is cut');
  assert.ok(name.width >= 96, `the name has ${name.width} px`);
  // The menu's switch, by the keyboard: the dark theme, kept with the account and after a reload.
  await page.click('#menu');
  await page.waitForSelector('#sidebar.open #theme-menu');
  assert.equal(await page.locator('#theme-menu').innerText(), 'Dunkles Design');
  assert.equal(await page.getAttribute('#theme-menu', 'aria-pressed'), 'false');
  await page.focus('#theme-menu');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => document.documentElement.dataset.theme === 'dark');
  assert.equal(await page.getAttribute('#theme-menu', 'aria-pressed'), 'true');
  assert.ok(await page.locator('#sidebar.open').isVisible(), 'the menu closed');
  await waitFor(() => fake.userPreferences.get('demo@example.com')?.preferences.theme === 'dark', 10_000);
  await page.reload();
  await page.waitForSelector('#inbox-open:not([hidden]):not(.waiting)');
  assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), 'dark');
  assert.equal(await page.getAttribute('#theme-menu', 'aria-pressed'), 'true');
  assert.deepEqual(errors, []);
});

test('from 640 px the theme button stays in the top bar, and the menu has no switch', async (t) => {
  const { page, errors } = await openPage({ viewport: { width: 640, height: 800 } });
  t.after(() => page.close());
  for (const width of [640, 820, 1280]) {
    await page.setViewportSize({ width, height: 800 });
    await page.goto(`${httpBase}#/reviews`);
    await page.waitForSelector('#view h1');
    assert.ok(await page.locator('.topbar #theme').isVisible(), `no theme button at ${width} px`);
    if (await page.locator('#menu').isVisible()) {
      await page.click('#menu');
      await page.waitForSelector('#sidebar.open');
    }
    assert.equal(await page.locator('#theme-menu').isVisible(), false, `a theme switch in the menu at ${width} px`);
    await page.keyboard.press('Escape');
    await page.waitForSelector('#sidebar:not(.open)', { state: 'attached' });
    const theme = await page.evaluate(() => document.documentElement.dataset.theme ?? null);
    await page.click('.topbar #theme');
    await page.waitForFunction((was) => (document.documentElement.dataset.theme ?? null) !== was, theme);
  }
  assert.deepEqual(errors, []);
});

test('without the API, the menu marks the pages that need it and Home says what connecting adds (review H-15)', async (t) => {
  const { page, errors } = await openPage({ viewport: { width: 1440, height: 900 } });
  t.after(() => page.close());
  await page.goto(`${httpBase}#/`);
  await page.waitForSelector('[data-home-connect]');
  assert.match(await page.locator('[data-home-connect]').innerText(), /the pages marked with\s*in the menu work too/);
  assert.equal(await page.locator('[data-home-connect] svg[role=img]').getAttribute('aria-label'), 'a plug');
  const links = page.locator('#nav .nav-section:not(:has([data-nav-fold=pinned], [data-nav-fold=recent])) .nav-link');
  const menu = await links.evaluateAll((els) =>
    els.map((a) => ({ route: a.getAttribute('href'), marked: Boolean(a.querySelector('.nav-hint')) })),
  );
  const marked = menu.filter((m) => m.marked).map((m) => m.route);
  assert.ok(marked.length > 0, 'no page is marked'); // which: each page's own needsApi, checked below
  assert.match(await page.locator('#nav a[href="#/reviews"]').innerText(), /needs the Tiles API/);
  assert.equal(await page.locator('#nav a[href="#/reviews"]').getAttribute('data-tooltip'), 'Needs the Tiles API');
  // Each page marked shows only that it needs the API; no page unmarked does.
  for (const { route, marked: needs } of menu) {
    await page.goto(`${httpBase}${route}`);
    await page.waitForSelector('#view > *');
    // The connect state (ui.ts's needsApi), or Import data's own words for it.
    const dead = await page
      .locator('#view .empty:has-text("Connect to the Tiles API"), #view :text("Imports go into the Tiles API")')
      .count();
    assert.equal(dead > 0, needs, `${route}: ${needs ? 'marked, but works' : 'a dead end, but not marked'}`);
  }
  assert.deepEqual(errors, []);
});

test('with the API, the menu marks nothing as needing it (review H-15)', async (t) => {
  const fake = createFakeApi();
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  const { page, errors } = await openAs(t, apiUrl, null, 'warnings');
  await page.waitForSelector('[data-warning-list]');
  assert.equal(await page.locator('#nav .nav-hint').count(), 0);
  await page.goto(`${httpBase}?api=${encodeURIComponent(apiUrl)}#/`);
  await page.waitForSelector('#view h1');
  assert.equal(await page.locator('[data-home-connect]').count(), 0);
  assert.deepEqual(errors, []);
});

test('the copilot per site: off until an admin turns it on in Settings, knowing what it sends', async (t) => {
  const fake = createFakeApi({
    copilot: true,
    copilotEnabled: false,
    roles: { 'admin@example.com': 'admin' },
  });
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  const e = await openAs(t, apiUrl, null, 'chat');
  await e.page.waitForSelector('[data-copilot-site-off]');
  // An engineer is told who can turn it on, not sent to Settings (review H-02).
  assert.match(await e.page.locator('[data-copilot-site-off]').innerText(), /A site admin can turn it on/);
  assert.equal(await e.page.locator('[data-copilot-site-off] a').count(), 0);
  await e.page.click('.chip >> nth=0'); // the built-in skills still answer
  await e.page.waitForSelector('.msg.bot');
  assert.deepEqual(fake.copilotQuestions, []); // nothing reached the copilot service

  // An admin is sent to Settings, where they turn it on.
  const a = await openAs(t, apiUrl, 'admin@example.com', 'chat');
  await a.page.waitForSelector('[data-copilot-site-off] a[href="#/settings"]');
  await a.page.click('[data-copilot-site-off] a[href="#/settings"]');
  const box = a.page.locator('[data-copilot-enabled]');
  await a.page.waitForSelector('[data-copilot-enabled]:not([disabled])');
  assert.equal(await box.isChecked(), false);
  assert.match(await a.page.locator('#copilot-policy').innerText(), /goes to Anthropic's API/);
  await box.check();
  await a.page.waitForSelector('text=The copilot is on for this site');
  assert.match(await a.page.locator('[data-copilot-policy]').innerText(), /^On for this site\.$/);

  await e.page.reload();
  await e.page.waitForSelector('[data-new-conversation]'); // the copilot service answers now
  assert.equal(await e.page.locator('[data-copilot-site-off]').count(), 0);
  // Turned off while the page is open: the next question is refused, and the page falls back.
  await a.page.locator('[data-copilot-enabled]').uncheck();
  await a.page.waitForSelector('text=The copilot is off for this site');
  await e.page.fill('#composer [name=q]', 'How hot is the press oil?');
  await e.page.click('#composer button[type=submit]');
  await e.page.waitForSelector('[data-copilot-site-off]');
  assert.deepEqual(fake.copilotQuestions, []);
  // Not for engineers.
  await e.page.goto(`${e.page.url().split('#')[0]}#/settings`);
  await e.page.waitForSelector('#notifications');
  assert.equal(await e.page.locator('#copilot-policy').count(), 0);
  assert.deepEqual(a.errors, []);
  assert.deepEqual(
    e.errors.filter((m) => !/status of 403/.test(m)), // the refused question
    [],
  );
});

test('copilot usage: admins see questions, tokens, the cache and times; a refused question says why', async (t) => {
  const fake = createFakeApi({ copilot: true, roles: { 'admin@example.com': 'admin' } });
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  const day = (d, over = {}) => ({
    day: d,
    questions: 12,
    answered: 10,
    failed: 1,
    over_budget: 1,
    ungrounded: 2,
    model_calls: 30,
    input_tokens: 20000,
    output_tokens: 4000,
    cache_write_tokens: 30000,
    cache_read_tokens: 150000,
    billed_tokens: 69000,
    first_text_p50_ms: 850,
    first_text_p95_ms: 2400,
    total_p50_ms: 5200,
    total_p95_ms: 14000,
    ...over,
  });
  fake.copilotUsage.days.push(
    day('2026-10-09'),
    day('2026-10-08', { questions: 3, answered: 3, failed: 0, over_budget: 0 }),
  );
  fake.copilotUsage.users.push({ user: 'Eng', email: 'eng@example.com', questions: 15, billed_tokens: 138000 });
  fake.copilotUsage.today = { org_billed_tokens: 1250000, site_billed_tokens: 69000 };

  const a = await openAs(t, apiUrl, 'admin@example.com', 'settings');
  await a.page.waitForSelector('[data-copilot-budget]');
  assert.equal(
    await a.page.locator('[data-copilot-budget]').innerText(),
    'Today the organisation has used 1.25M of its 5M tokens (25%); this site 69k.',
  );
  const totals = await a.page.locator('[data-copilot-totals]').innerText();
  assert.match(totals, /Questions\s+15/);
  assert.match(totals, /Over budget\s+1/);
  assert.match(totals, /Tokens\s+138k/);
  assert.match(totals, /From cache\s+75%/);
  const row = await a.page.locator('#copilot-usage tbody tr').first().innerText();
  assert.match(row, /2026-10-09\s+12\s+10\s+1\s+1\s+2\s+69k\s+75%\s+850 ms · 2\.4 s\s+5\.2 s · 14 s/);
  assert.match(await a.page.locator('#copilot-usage').innerText(), /Eng eng@example\.com\s+15\s+138k/);
  assert.match(await a.page.locator('#copilot-usage').innerText(), /6 questions a minute per person/);

  // Not for engineers.
  const e = await openAs(t, apiUrl, null, 'settings');
  await e.page.waitForSelector('#notifications');
  assert.equal(await e.page.locator('#copilot-usage').count(), 0);

  // A question over a limit is refused, and the page says why.
  fake.copilotScripts.push({ refuse: 'You have asked 6 questions in the last minute: wait a moment' });
  await e.page.evaluate(() => (location.hash = '#/chat'));
  await e.page.waitForSelector('[data-new-conversation]');
  await e.page.fill('#composer [name=q]', 'How hot is the press oil?');
  await e.page.press('#composer [name=q]', 'Enter');
  await e.page.waitForSelector('#toast:has-text("6 questions in the last minute")');
  await e.page.waitForFunction(
    () => document.querySelector('#composer [name=q]')?.value === 'How hot is the press oil?',
  );
  assert.equal(await e.page.locator('.copilot-answer').count(), 0); // not stored: ask again later
  assert.deepEqual(a.errors, []);
  assert.deepEqual(
    e.errors.filter((m) => !/429/.test(m)),
    [],
  );
});

test('the copilot proposes an ontology change, which waits for another engineer', async (t) => {
  const fake = createFakeApi({ copilot: true });
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  const ops = [{ kind: 'addNode', node: { id: 'line-3', type: 'Line', label: 'Assembly Line 3', props: {} } }];
  const number = fake.addCopilotProposal({ message: 'Add Assembly Line 3', ops, author: 'demo@example.com' });
  fake.copilotScripts.push({
    tools: [
      {
        name: 'propose_ontology_change',
        input: { message: 'Add Assembly Line 3', ops },
        result: { change_request: number, status: 'open', committed: false },
      },
    ],
    answer: 'I proposed it as change request 1 [1]; another engineer must approve it before it is committed.',
  });
  const a = await openAs(t, apiUrl, null, 'chat');
  await a.page.waitForSelector('[data-new-conversation]');
  await a.page.fill('#composer [name=q]', 'Add Assembly Line 3 to the plant');
  await a.page.press('#composer [name=q]', 'Enter');
  await a.page.waitForSelector('[data-answer-text]:has-text("another engineer must approve it")');
  await a.page.locator('.copilot-answer a.cite').click(); // opens the trace
  const link = a.page.locator('[data-tool="propose_ontology_change"] a');
  assert.equal(await link.innerText(), 'Review change request #1 →');
  assert.equal(await link.getAttribute('href'), '#/reviews/1');
  await link.click();
  await a.page.waitForSelector('[data-review-detail]:has-text("Add Assembly Line 3")');
  assert.equal(await a.page.evaluate(() => location.hash), '#/reviews/1'); // the address names it (U3.08)
  // The breadcrumbs follow the request shown, not the link that is gone.
  await a.page.waitForSelector('#crumbs [aria-current=page]:has-text("#1")');
  const detail = a.page.locator('[data-review-detail]');
  assert.match(await detail.innerText(), /Proposed by the copilot/);
  assert.match(await a.page.locator('[data-review="1"]').innerText(), /Proposed by the copilot/);
  // The person who asked can't approve it.
  assert.equal(await detail.locator('[data-act="approve"]').count(), 0);
  assert.deepEqual(a.errors, []);
});

test('design studio with the API: runs are stored in shared projects', async (t) => {
  const fake = createFakeApi({ roles: { 'viewer@example.com': 'viewer' } });
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  const a = await openAs(t, apiUrl, null, 'design');
  await a.page.waitForSelector('[data-projects]:has-text("No projects yet")');
  assert.equal(await a.page.locator('#run-form button[type=submit]').isDisabled(), true); // no project yet
  await a.page.fill('#new-project [name=name]', 'Pack B');
  await a.page.click('#new-project button[type=submit]');
  await a.page.waitForSelector('#toast:has-text("Project “Pack B” created")');
  await a.page.fill('#run-form [name=note]', 'Baseline');
  await a.page.click('#run-form button[type=submit]:has-text("Save run to Pack B")');
  await a.page.waitForSelector('#toast:has-text("Run saved to Pack B")');
  await a.page.waitForSelector('[data-run="1"]:has-text("Baseline")');
  assert.equal(fake.designRuns[0].model, 'cell-swelling');
  assert.equal(fake.designRuns[0].version, '2.0.0');
  assert.equal(fake.designRuns[0].parent, null);

  // Someone else on the site sees it, changes the design and saves after it.
  const b = await openAs(t, apiUrl, 'eng2@example.com', 'design');
  await b.page.waitForSelector('#project option:has-text("Pack B (1 run)")', { state: 'attached' });
  await b.page.waitForSelector('[data-run="1"]:has-text("Baseline")');
  await b.page.locator('[data-param="soc"]').fill('60');
  await b.page.fill('#run-form [name=note]', 'Lower charge');
  await b.page.click('#run-form button[type=submit]');
  await b.page.waitForSelector('[data-run="2"]:has-text("Lower charge")');
  assert.match(await b.page.locator('[data-run="2"]').innerText(), /State of charge: 80\.0% → 60\.0%/);
  assert.equal(fake.designRuns[1].parent, 1);
  assert.equal(fake.designRuns[1].params.soc, 60);
  await b.page.waitForSelector('#project option:has-text("Pack B (2 runs)")', { state: 'attached' }); // counted in place
  // The latest run's audit record and report, from the API (T4.13).
  const [json] = await Promise.all([b.page.waitForEvent('download'), b.page.click('[data-audit="json"]')]);
  assert.equal(json.suggestedFilename(), 'tiles-run-2-audit.json');
  const record = JSON.parse(await (await import('node:fs/promises')).readFile(await json.path(), 'utf8'));
  assert.deepEqual([record.format, record.lineage], ['tiles-design-audit/1', [2, 1]]);
  const [report] = await Promise.all([b.page.waitForEvent('download'), b.page.click('[data-audit="pdf"]')]);
  assert.equal(report.suggestedFilename(), 'tiles-run-2-audit.pdf');
  // A run's parameters come back with a click.
  await b.page.click('[data-run="1"]');
  await b.page.waitForSelector('#toast:has-text("Restored run “Baseline”")');
  assert.equal(await b.page.locator('[data-param="soc"]').inputValue(), '80');

  // Viewers read the runs but don't make projects or runs.
  const v = await openAs(t, apiUrl, 'viewer@example.com', 'design');
  await v.page.waitForSelector('[data-run="2"]');
  assert.equal(await v.page.locator('#new-project').count(), 0);
  assert.equal(await v.page.locator('#run-form button[type=submit]').isDisabled(), true);
  for (const p of [a, b, v]) assert.deepEqual(p.errors, []);

  // A run isn't saved before the project's history is known: it would lose its parent.
  fake.slowDesignRuns(1500);
  const c = await openAs(t, apiUrl, 'eng3@example.com', 'design');
  await c.page.waitForSelector('.loading:has-text("Loading runs…")');
  assert.equal(await c.page.locator('#run-form button[type=submit]').isDisabled(), true);
  await c.page.waitForSelector('[data-run="2"]');
  assert.equal(await c.page.locator('#run-form button[type=submit]').isDisabled(), false);
  fake.slowDesignRuns(0);
});

test("design studio: with the API unreachable, runs aren't kept in the browser instead", async (t) => {
  const a = await openAs(t, 'http://127.0.0.1:1', null, 'design');
  await a.page.waitForSelector('[data-projects]:has-text("Can\'t reach the Tiles API")');
  assert.equal(await a.page.locator('#run-form button[type=submit]').isDisabled(), true);
  assert.equal(await a.page.locator('[data-run]').count(), 0);
});

test('design studio: a fine sweep runs on the API with its progress, and can be cancelled', async (t) => {
  const fake = createFakeApi({ roles: { 'viewer@example.com': 'viewer' } });
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  const a = await openAs(t, apiUrl, null, 'design');
  await a.page.waitForSelector('[data-sweep-start]');
  await a.page.selectOption('#sweep-steps', '25');
  fake.failSweepReads(1); // a blip while following it
  await a.page.click('[data-sweep-start]');
  await a.page.waitForSelector('[data-sweep-progress]'); // it runs, and says how far it got
  await a.page.waitForSelector('[data-sweep-state]:has-text("API sweep: 625 points")', { timeout: 15000 });
  assert.equal(await a.page.locator('[data-sweep-progress]').count(), 0);
  // The same sweep again comes from the one kept.
  await a.page.click('[data-sweep-start]');
  await a.page.waitForSelector('[data-sweep-state]:has-text("from an identical earlier sweep")');
  // Another one, cancelled while it runs.
  await a.page.selectOption('#sweep-steps', '50');
  await a.page.click('[data-sweep-start]');
  await a.page.click('[data-sweep-cancel]');
  await a.page.waitForSelector('[data-sweep-state]:has-text("Cancelled after")');
  assert.deepEqual(
    a.errors.filter((e) => !/503/.test(e)),
    [],
  );
  // Viewers see the sweep, but don't start one on the API.
  const v = await openAs(t, apiUrl, 'viewer@example.com', 'design');
  await v.page.waitForSelector('[data-projects]');
  assert.equal(await v.page.locator('[data-sweep-start]').count(), 0);
  assert.deepEqual(v.errors, []);
});
