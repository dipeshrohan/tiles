// Pages used before the API has answered (#617, #614, #606): a form sent or a button clicked while
// the site loads waits and is then acted on, never left to the browser (which would load the app
// afresh) nor lost, and what is typed stays when the page is drawn again. The pages are read from
// js/views/, so a new one is tried too. Run with `npm run test:e2e`.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { createTilesServer } from '../server.js';
import { createFakeApi } from './fake-api.js';
import { holdAnswer, settled } from './held.js';

const VIEWS = join(import.meta.dirname, '../js/views');
const PAGES = readdirSync(VIEWS)
  .map((f) => readFileSync(join(VIEWS, f), 'utf8'))
  .filter((source) => /^export default /m.test(source))
  .map((source) => /^ {2}id: '([\w-]+)',$/m.exec(source)?.[1]);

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

// A tab on `route` of a site with two signals. `held`: the site's answer waits for `release()`.
// `holdReads()` holds every read from then on, until `release()`. `loads` counts the app loading.
async function open(t, route, { held = true, seed, ...options } = {}) {
  const fake = createFakeApi({ roles: { 'demo@example.com': 'admin' }, ...options });
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  fake.addSignal('press1.temperature', { source: 'edge:shop' });
  fake.addSignal('oven.pressure', { source: 'edge:shop' });
  seed?.(fake);
  const page = await browser.newPage({ reducedMotion: 'reduce' });
  t.after(() => page.close());
  page.setDefaultTimeout(5000);
  const tab = { fake, apiUrl, page, loads: 0, errors: [] };
  page.on('pageerror', (e) => tab.errors.push(e.message));
  page.on('load', () => tab.loads++);
  const waiting = [];
  let holding = (r) => held && new URL(r.url()).pathname.endsWith('/sites');
  await page.route(`${apiUrl}/**`, (r) =>
    r.request().method() === 'GET' && holding(r.request()) ? void waiting.push(r) : r.continue(),
  );
  tab.holdReads = () => (holding = () => true);
  tab.release = async () => {
    holding = () => false;
    for (const r of waiting.splice(0)) await r.continue();
  };
  tab.sent = (method, path) => fake.requests.filter((r) => r.startsWith(`${method} `) && path.test(r)).length;
  await page.goto(`${httpBase}?api=${encodeURIComponent(apiUrl)}#/${route}`);
  await page.waitForSelector('#view > *');
  return tab;
}

// The page drawn again, as when the connection comes back; done when the call returns.
const redraw = (page) => page.evaluate(() => void window.dispatchEvent(new Event('online')));
const busy = (page, sel) => page.waitForSelector(`${sel}[aria-busy=true]`);
const idle = (page, sel) => page.waitForSelector(`${sel}:not([aria-busy])`);

test('no form on any page is left to the browser while the site loads (#617)', async (t) => {
  const native = [];
  const found = [];
  const left = [...PAGES];
  const worker = async () => {
    for (let id = left.shift(); id !== undefined; id = left.shift()) {
      const { page } = await open(t, id === 'home' ? '' : id);
      const forms = await page.evaluate(() => {
        const seen = [];
        // Last of all: whether anything in the app took it.
        window.addEventListener('submit', (e) => {
          seen.push([e.target.id, e.defaultPrevented]);
          e.preventDefault();
        });
        for (const f of document.querySelectorAll('#view form')) {
          if (!f.checkVisibility() || f.closest('[inert]')) continue;
          f.noValidate = true;
          f.requestSubmit();
        }
        return seen;
      });
      for (const [form, taken] of forms) (taken ? found : native).push(`${id} #${form}`);
      await page.close();
    }
  };
  await Promise.all([worker(), worker(), worker()]);
  assert.deepEqual(native, []);
  for (const form of ['documents #doc-search', 'signals #signal-search', 'performance #performance-form'])
    assert.ok(found.includes(form), `${form} is on screen while the site loads`);
});

test('Documents: a search sent while the site loads waits, then searches once (#617)', async (t) => {
  const tab = await open(t, 'documents');
  const { page } = tab;
  await page.fill('#doc-search [name=q]', 'torque');
  await page.click('#doc-search [type=submit]');
  await busy(page, '#doc-search [type=submit]');
  // Drawn again, still without its site: it goes on waiting.
  await redraw(page);
  await busy(page, '#doc-search [type=submit]');
  assert.equal(await page.inputValue('#doc-search [name=q]'), 'torque');
  await tab.release();
  await page.waitForSelector('#view :text("No matches"), #view .empty:has-text("torque")');
  await idle(page, '#doc-search [type=submit]');
  assert.equal(await page.inputValue('#doc-search [name=q]'), 'torque');
  assert.equal(tab.sent('GET', /\/documents\/search/), 1);
  assert.equal(tab.loads, 1);
});

test('Warning performance: Show pressed while the site loads waits, then asks with what was typed (#617)', async (t) => {
  const tab = await open(t, 'performance');
  const { page } = tab;
  const asked = page.waitForRequest((r) => /\/performance\?/.test(r.url()) && /E12/.test(r.url()));
  await page.fill('#performance-form [name=codes]', 'E12');
  await page.selectOption('#performance-form [name=days]', '90');
  await page.click('#performance-form [type=submit]');
  await busy(page, '#performance-form [type=submit]');
  await tab.release();
  await asked;
  await idle(page, '#performance-form [type=submit]');
  assert.equal(await page.inputValue('#performance-form [name=codes]'), 'E12');
  assert.equal(await page.inputValue('#performance-form [name=days]'), '90');
  assert.equal(tab.loads, 1);
});

for (const enter of [true, false])
  test(`Signals: a search typed while the site loads${enter ? ', and sent with Enter,' : ''} is made once it has (#617)`, async (t) => {
    const tab = await open(t, 'signals');
    const { page } = tab;
    await page.fill('#signal-search [name=q]', 'press1');
    if (enter) await page.press('#signal-search [name=q]', 'Enter');
    await tab.release();
    await page.waitForSelector('[data-signal-results] tr:has-text("press1.temperature")');
    assert.equal(await page.locator('[data-signal-results] tr:has-text("oven.pressure")').count(), 0);
    assert.equal(await page.inputValue('#signal-search [name=q]'), 'press1');
    assert.match(page.url(), /#\/signals\?q=press1$/);
    assert.equal(await page.locator('[data-filter-remove=q]').count(), 1, 'the filter bar shows it too');
    assert.equal(tab.loads, 1);
  });

const question = '#composer [name=q]';
const SITE = '11111111-1111-1111-1111-111111111111';
const askButton = '#composer [type=submit]';

test('Copilot: a question sent while the site loads waits, then goes to the site’s copilot once (#617)', async (t) => {
  const tab = await open(t, 'chat', { copilot: true });
  const { page, fake } = tab;
  await page.fill(question, 'Which warnings are open?');
  await page.press(question, 'Enter');
  await busy(page, askButton);
  await redraw(page);
  await busy(page, askButton);
  assert.equal(await page.inputValue(question), 'Which warnings are open?');
  assert.equal(await page.locator('.msg').count(), 0, 'the built-in skills have not answered');
  // The site is there, but not yet whether its copilot is on: it goes on waiting.
  const status = fake.holdNext('GET', /\/copilot$/);
  await tab.release();
  await status.arrived;
  await busy(page, askButton);
  assert.equal(await page.locator('.msg').count(), 0);
  status.release();
  await page.waitForSelector('.copilot-answer:has-text("Which press do you mean?")');
  await page.waitForSelector(`${question}:enabled`);
  assert.deepEqual(fake.copilotQuestions, ['Which warnings are open?']);
  assert.equal(await page.locator('.msg.user').count(), 1);
  assert.equal(await page.inputValue(question), '');
  await oneConversation(page);
});

test('Copilot: an example clicked while the site loads is asked of the site’s copilot (#617)', async (t) => {
  const tab = await open(t, 'chat', { copilot: true });
  const { page, fake } = tab;
  const example = page.locator('[data-q]').first();
  const words = await example.innerText();
  await example.click();
  await busy(page, askButton);
  await tab.release();
  await page.waitForSelector('.copilot-answer:has-text("Which press do you mean?")');
  assert.deepEqual(fake.copilotQuestions, [words]);
});

test('Copilot: a question sent while the site loads is answered by the built-in skills where there is no copilot (#617)', async (t) => {
  const tab = await open(t, 'chat');
  const { page } = tab;
  await page.fill(question, 'Check the ontology health');
  await page.click(askButton);
  await busy(page, askButton);
  assert.equal(await page.locator('.msg').count(), 0);
  await tab.release();
  await page.waitForSelector('.msg.bot');
  await idle(page, askButton);
  assert.equal(await page.locator('.msg.user').count(), 1);
  assert.equal(await page.inputValue(question), '');
});

test('Copilot: a question stays in the box when who answers could not be found out, or the page is left (#617)', async (t) => {
  const tab = await open(t, 'chat', { copilot: true });
  const { page, fake } = tab;
  await page.fill(question, 'Which warnings are open?');
  await page.click(askButton);
  await busy(page, askButton);
  // Left, and come back to: not asked meanwhile.
  await page.evaluate(() => (location.hash = '#/glossary'));
  await page.waitForSelector('#view h1:has-text("Glossary")');
  await page.evaluate(() => (location.hash = '#/chat'));
  await page.waitForSelector(question);
  await idle(page, askButton);
  assert.equal(await page.inputValue(question), 'Which warnings are open?');
  // An example clicked instead, and the copilot's status can't be read.
  const example = page.locator('[data-q]').first();
  const words = await example.innerText();
  await example.click();
  await busy(page, askButton);
  fake.failNext('GET', /\/copilot$/, 500, 'down');
  await tab.release();
  await page.waitForSelector('[data-copilot-unchecked]');
  await idle(page, askButton);
  assert.equal(await page.inputValue(question), words);
  assert.equal(await page.locator('.msg').count(), 0);
  assert.deepEqual(fake.copilotQuestions, []);
});

test('Copilot: what is typed while the site loads stays when its copilot takes over the page (#617)', async (t) => {
  const tab = await open(t, 'chat', { copilot: true });
  const { page } = tab;
  await page.fill(question, 'Which warn');
  await tab.release();
  await page.waitForSelector('[data-new-conversation]');
  assert.equal(await page.inputValue(question), 'Which warn');
});

// Makes a conversation of the page's user, as another tab would, with a question asked before.
async function conversation(tab, before) {
  const url = new URL(tab.page.url()).searchParams.get('api') + '/sites/' + SITE + '/copilot/conversations';
  const send = (path, body) =>
    fetch(url + path, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-tiles-user': 'demo@example.com' },
      body: JSON.stringify(body),
    });
  const { id } = await (await send('', {})).json();
  if (before) await (await send(`/${id}/messages`, { text: before })).text();
  return id;
}
// The list is read again after an answer.
const oneConversation = (page) =>
  page.waitForFunction(() => document.querySelectorAll('[data-conversation]').length === 1);
const inConversation = (page, id) => page.waitForFunction((x) => location.hash === `#/chat?conversation=${x}`, id);

test('Copilot: a question sent while the site loads goes to the conversation the link names (#617)', async (t) => {
  const tab = await open(t, 'glossary', { copilot: true });
  const { page, fake } = tab;
  const id = await conversation(tab, 'How hot is it?');
  await page.evaluate((x) => (location.hash = `#/chat?conversation=${x}`), id);
  await page.fill(question, 'And the oil?');
  await page.press(question, 'Enter');
  await busy(page, askButton);
  await tab.release();
  await page.waitForFunction(() => document.querySelectorAll('.copilot-answer [data-rate=up]').length === 2);
  assert.deepEqual(await page.locator('.msg.user').allInnerTexts(), ['How hot is it?', 'And the oil?']);
  await inConversation(page, id);
  assert.deepEqual(fake.copilotQuestions, ['How hot is it?', 'And the oil?']);
  await oneConversation(page);
});

test('Copilot: a question sent while the site loads goes to a new conversation when the one linked is gone (#617)', async (t) => {
  const tab = await open(t, 'chat?conversation=gone', { copilot: true });
  const { page, fake } = tab;
  await page.fill(question, 'And the oil?');
  await page.press(question, 'Enter');
  await busy(page, askButton);
  await tab.release();
  await page.waitForSelector('.copilot-answer [data-rate=up]');
  await page.waitForSelector('.toast-item:has-text("That conversation isn’t among yours")');
  assert.deepEqual(await page.locator('.msg.user').allInnerTexts(), ['And the oil?']);
  assert.deepEqual(fake.copilotQuestions, ['And the oil?']);
  await oneConversation(page);
  assert.equal(tab.sent('POST', /\/conversations\/gone/), 0);
});

for (const there of [true, false])
  test(`Copilot: a question sent while a linked conversation is looked up waits for it${there ? '' : ', gone by then'} (#617)`, async (t) => {
    const tab = await open(t, 'chat', { copilot: true, held: false });
    const { page, fake } = tab;
    await page.waitForSelector('[data-new-conversation]');
    await page.waitForLoadState('networkidle');
    const id = there ? await conversation(tab) : 'gone';
    const list = fake.holdNext('GET', /\/copilot\/conversations$/);
    await page.evaluate((x) => (location.hash = `#/chat?conversation=${x}`), id);
    await list.arrived;
    await page.fill(question, 'And the oil?');
    await page.press(question, 'Enter');
    await page.waitForSelector(`${question}:disabled`);
    await redraw(page);
    assert.equal(await page.inputValue(question), 'And the oil?');
    assert.deepEqual(fake.copilotQuestions, []);
    list.release();
    await page.waitForSelector('.copilot-answer [data-rate=up]');
    assert.deepEqual(fake.copilotQuestions, ['And the oil?']);
    assert.equal(tab.sent('POST', /\/conversations\/gone/), 0);
    if (there) await inConversation(page, id);
    await oneConversation(page);
    assert.equal(await page.inputValue(question), '');
    assert.deepEqual(tab.errors, []);
  });

// The question back in the box, as typed, and never sent, whatever is answered from then on.
async function notAsked(tab, text) {
  const { page, fake } = tab;
  await page.waitForFunction(
    (x) => document.querySelector('#composer [name=q]:enabled:not([readonly])')?.value === x,
    text,
  );
  await idle(page, askButton);
  return async () => {
    await page.waitForSelector('[data-new-conversation]');
    await page.waitForLoadState('networkidle');
    await redraw(page);
    await page.waitForLoadState('networkidle');
    assert.equal(await page.inputValue(question), text);
    assert.deepEqual(fake.copilotQuestions, []);
    assert.equal(tab.sent('POST', /\/copilot\/conversations/), tab.made);
    assert.deepEqual(tab.errors, []);
  };
}

// A second site, served by the fake as its first: only its list and its requests tell them apart.
async function secondSite(tab) {
  const { page } = tab;
  const apiUrl = new URL(page.url()).searchParams.get('api');
  const made = await fetch(`${apiUrl}/sites`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-tiles-user': 'demo@example.com' },
    body: JSON.stringify({ name: 'Plant Two', slug: 'plant-two', timezone: 'Europe/Berlin' }),
  });
  const { id } = await made.json();
  await page.route(`${apiUrl}/sites/${id}/**`, (r) => r.continue({ url: r.request().url().replace(id, SITE) }));
  return async () => {
    await page.keyboard.press('Control+k');
    await page.keyboard.type('Switch to Plant Two');
    // The site itself, not the offer to ask the copilot these words.
    await page
      .getByRole('option')
      .filter({ hasText: /^\s*Switch to Plant Two/ })
      .click();
    await page.waitForFunction((x) => localStorage.getItem('tiles:datasource')?.includes(x), id);
  };
}

for (const asked of ['before the first has opened', 'while its copilot’s status is read'])
  test(`Copilot: a question asked ${asked} is not sent to a site switched to meanwhile (#617)`, async (t) => {
    const tab = await open(t, 'chat', { copilot: true });
    const { page, fake } = tab;
    tab.made = 0;
    const toPlantTwo = await secondSite(tab);
    const status = fake.holdNext('GET', /\/copilot$/);
    const ask = async () => {
      await page.fill(question, ' How hot is Plant 1? ');
      await page.press(question, 'Enter');
      await busy(page, askButton);
    };
    if (asked.startsWith('before')) await ask();
    await tab.release();
    await status.arrived;
    if (!asked.startsWith('before')) await ask();
    await busy(page, askButton);
    await toPlantTwo();
    const stays = await notAsked(tab, ' How hot is Plant 1? ');
    status.release();
    await stays();
  });

test('Copilot: a question asked before any site has answered goes to the one that opens (#617)', async (t) => {
  // Plant Two, as this browser had it open last.
  const tab = await open(t, 'glossary', { copilot: true, held: false });
  const { page, fake } = tab;
  const toPlantTwo = await secondSite(tab);
  await page.reload();
  await page.waitForFunction(() => document.querySelector('#inbox-open')?.checkVisibility());
  await toPlantTwo();
  await page.waitForLoadState('networkidle');
  tab.holdReads();
  await page.goto(`${httpBase}#/chat`); // without ?api=, which opens the API's first site
  await page.fill(question, 'How hot is it?');
  await page.press(question, 'Enter');
  await busy(page, askButton);
  const asked = page.waitForRequest((r) => r.method() === 'POST' && r.url().endsWith('/messages'));
  await tab.release();
  assert.ok(!(await asked).url().includes(SITE), 'asked of Plant Two');
  await page.waitForSelector('.copilot-answer [data-rate=up]');
  assert.deepEqual(fake.copilotQuestions, ['How hot is it?']);
});

const ELSEWHERE = {
  'another conversation clicked': (page, y) => page.click(`[data-conversation="${y}"]`),
  'a link to another followed': (page, y) => page.evaluate((id) => (location.hash = `#/chat?conversation=${id}`), y),
  'New conversation pressed': (page) => page.click('[data-new-conversation]'),
  // As the breadcrumb does, which isn't a link until the conversation is known to be there.
  'the page itself asked for in the menu': (page) => page.click('#nav a[href="#/chat"]'),
};
for (const [what, go] of Object.entries(ELSEWHERE))
  test(`Copilot: a question for a linked conversation is not sent elsewhere: ${what} (#617)`, async (t) => {
    const tab = await open(t, 'glossary', { copilot: true, held: false });
    const { page, fake } = tab;
    const other = await conversation(tab);
    await page.evaluate(() => (location.hash = '#/chat'));
    await page.waitForSelector(`[data-conversation="${other}"]`);
    await page.waitForLoadState('networkidle');
    const id = await conversation(tab);
    tab.made = 2;
    const list = fake.holdNext('GET', /\/copilot\/conversations$/);
    await page.evaluate((x) => (location.hash = `#/chat?conversation=${x}`), id);
    await list.arrived;
    await page.fill(question, ' And the oil? ');
    await page.press(question, 'Enter');
    await page.waitForSelector(`${question}:disabled`);
    await go(page, other);
    const stays = await notAsked(tab, ' And the oil? ');
    list.release();
    await stays();
  });

test('Copilot: a question for a linked conversation that could not be looked up stays in the box (#617)', async (t) => {
  const tab = await open(t, 'chat?conversation=unknown', { copilot: true });
  const { page, fake } = tab;
  await page.fill(question, 'And the oil?');
  await page.press(question, 'Enter');
  await busy(page, askButton);
  fake.failNext('GET', /\/copilot\/conversations$/, 500, 'down');
  await tab.release();
  await page.waitForSelector('[data-copilot-unchecked]');
  await idle(page, askButton);
  assert.equal(await page.inputValue(question), 'And the oil?');
  assert.deepEqual(fake.copilotQuestions, []);
});

test('Signals: Suggest clicked while the site loads waits, then suggests once (#614)', async (t) => {
  const tab = await open(t, 'signals');
  const { page } = tab;
  await page.click('[data-suggest]');
  await busy(page, '[data-suggest]');
  await redraw(page);
  await busy(page, '[data-suggest]');
  assert.equal(tab.sent('GET', /suggestions/), 0);
  await tab.release();
  await page.waitForSelector('[data-mapping-results] > *');
  await idle(page, '[data-suggest]');
  assert.equal(tab.sent('GET', /suggestions/), 1);
});

test('Signals: Suggest shows it is at work until its answer comes, also on a page drawn again (#614)', async (t) => {
  const tab = await open(t, 'signals', { held: false });
  const { page } = tab;
  await page.waitForSelector('[data-signal-results] tr:has-text("oven.pressure")');
  tab.holdReads();
  await page.click('[data-suggest]');
  await busy(page, '[data-suggest]');
  await redraw(page);
  await busy(page, '[data-suggest]');
  await tab.release();
  await page.waitForSelector('[data-mapping-results] > *');
  await idle(page, '[data-suggest]');
});

test('Signals: Check quality clicked while the site loads gets an answer in words (#614)', async (t) => {
  const tab = await open(t, 'signals');
  const { page } = tab;
  await page.click('[data-check-quality]');
  await busy(page, '[data-check-quality]');
  await tab.release();
  await page.waitForSelector('.toast-item');
  await idle(page, '[data-check-quality]');
});

test('what waits goes with its page: left while the site loads, nothing is sent later (#617)', async (t) => {
  const tab = await open(t, 'signals');
  const { page } = tab;
  await page.click('[data-suggest]');
  await busy(page, '[data-suggest]');
  await page.evaluate(() => (location.hash = '#/glossary'));
  await page.waitForSelector('#view h1:has-text("Glossary")');
  await tab.release();
  await page.waitForFunction(() => document.querySelector('#inbox-open')?.checkVisibility());
  await page.evaluate(() => (location.hash = '#/signals'));
  await page.waitForSelector('[data-signal-results] tr:has-text("oven.pressure")');
  await idle(page, '[data-suggest]');
  assert.equal(tab.sent('GET', /suggestions/), 0);
});

test('Settings: the sign-in forms keep what is typed when drawn again, and work before the API answers again (#606, #617)', async (t) => {
  const tab = await open(t, 'settings', { held: false });
  const { page } = tab;
  const provider = (name) => `#org-provider-form [name=${name}]`;
  await page.waitForSelector('#scim-token-form');
  await page.fill(provider('issuer'), 'https://idp.example.com/v2.0');
  await page.fill(provider('clientId'), 'spa-client');
  await page.fill(provider('audience'), 'api-app');
  await page.fill(provider('groupRoles'), 'g1 = engineer');
  await page.check(provider('enforced'));
  await page.fill('#scim-token-form [name=name]', 'Entra ID');
  const typed = () =>
    page.evaluate(() =>
      [...document.querySelectorAll('#org-provider-form [name], #scim-token-form [name]')].map((el) =>
        el.type === 'checkbox' ? el.checked : el.value,
      ),
    );
  const was = await typed();
  assert.deepEqual(was.slice(-3), ['g1 = engineer', true, 'Entra ID']);
  tab.holdReads();
  await redraw(page);
  await redraw(page); // twice: a skeleton in the page's HTML would differ between the two
  assert.deepEqual(await typed(), was, 'at once');
  // The one being typed in keeps the focus.
  assert.equal(await page.evaluate(() => document.activeElement?.closest('form')?.id), 'scim-token-form');
  await tab.release();
  await page.waitForLoadState('networkidle');
  assert.deepEqual(await typed(), was, 'once the API has answered');

  // Sent while the page asks the API again.
  tab.holdReads();
  await redraw(page);
  await page.click('#scim-token-form [type=submit]');
  await page.click('#org-provider-form [type=submit]');
  await page.waitForSelector('.toast-item:has-text("Organisation sign-in saved")');
  await tab.release();
  await page.waitForSelector('[data-scim-token]');
  await page.waitForSelector('[data-org-provider-remove]');
  assert.equal(tab.sent('PUT', /\/org\/identity-provider/), 1);
  assert.equal(tab.sent('POST', /\/org\/scim-tokens/), 1);
  assert.equal(await page.inputValue(provider('issuer')), 'https://idp.example.com/v2.0');
  assert.equal(await page.inputValue('#scim-token-form [name=name]'), '', 'made: ready for another');

  // So are its buttons, once each.
  await page.waitForLoadState('networkidle');
  tab.holdReads();
  await redraw(page);
  await page.click('[data-org-provider-remove]');
  await page.click('dialog[open] [data-confirm]');
  await page.waitForSelector('dialog', { state: 'detached' });
  await page.click('[data-revoke-scim]');
  await page.click('dialog[open] [data-confirm]');
  await page.waitForSelector('dialog', { state: 'detached' });
  await tab.release();
  await page.waitForSelector('[data-org-provider-remove]', { state: 'detached' });
  await page.waitForSelector('[data-revoke-scim]', { state: 'detached' });
  assert.equal(await page.inputValue(provider('issuer')), '');
  assert.equal(tab.sent('DELETE', /\/org\/identity-provider/), 1);
  assert.equal(tab.loads, 1);
});

test('Settings: a sign-in card that could not be read again says so, and keeps what is typed (#606)', async (t) => {
  const tab = await open(t, 'settings', { held: false });
  const { page, fake } = tab;
  await page.waitForSelector('#scim-token-form');
  await page.waitForLoadState('networkidle');
  await page.fill('#org-provider-form [name=issuer]', 'https://idp.example.com/v2.0');
  await page.fill('#scim-token-form [name=name]', 'Entra ID');
  fake.failNext('GET', /\/org\/scim-tokens$/, 500, 'down');
  await redraw(page);
  await page.waitForSelector('[data-scim] [role=alert]');
  assert.equal(await page.inputValue('#scim-token-form [name=name]'), 'Entra ID');
  fake.failNext('GET', /\/org\/identity-provider$/, 500, 'down');
  await redraw(page);
  await page.waitForSelector('[data-org-provider]:has-text("could not")');
  assert.equal(await page.inputValue('#org-provider-form [name=issuer]'), 'https://idp.example.com/v2.0');
  // Read again, the note goes.
  await redraw(page);
  await page.waitForSelector('[data-org-provider]:not(:has-text("could not"))');
  await page.waitForSelector('[data-scim] [role=alert]', { state: 'detached' });
  assert.equal(await page.inputValue('#scim-token-form [name=name]'), 'Entra ID');
});

test('Settings: what is typed for one API’s organisation is not kept for another’s (#606)', async (t) => {
  const other = createFakeApi({ roles: { 'demo@example.com': 'admin' } });
  const otherUrl = await other.listen();
  t.after(() => other.close());
  const { page } = await open(t, 'settings', { held: false });
  await page.waitForSelector('#scim-token-form');
  await page.fill('#org-provider-form [name=issuer]', 'https://idp.example.com/v2.0');
  await page.fill('#scim-token-form [name=name]', 'Entra ID');
  await page.fill('#datasource [name=apiUrl]', otherUrl);
  const read = page.waitForResponse((r) => r.url() === `${otherUrl}/org/scim-tokens`);
  await page.click('#datasource [type=submit]');
  await read;
  await page.waitForSelector('#scim-token-form');
  assert.equal(await page.inputValue('#org-provider-form [name=issuer]'), '');
  assert.equal(await page.inputValue('#scim-token-form [name=name]'), '');
});

test('Signals: an edit in progress stays when the page is drawn again, and is saved before the list answers (#606)', async (t) => {
  // Enough signals that the table draws only the rows in view, with the edited one far down.
  const seed = (fake) => {
    for (let i = 0; i < 300; i++) fake.addSignal(`tag.${String(i).padStart(3, '0')}`, { source: 'edge:shop' });
  };
  const tab = await open(t, 'signals', { held: false, seed });
  const { page } = tab;
  await page.waitForSelector('[data-signal-results] tbody tr [data-edit]');
  await page.waitForLoadState('networkidle');
  await page.waitForFunction(() => {
    const f = document.querySelector('.table-frame');
    f.scrollTop = f.scrollHeight - (f.scrollTop % 2); // moved each time, or it says nothing
    return f.innerText.includes('tag.299');
  });
  const row = page.locator('tr', { hasText: 'tag.299' });
  await row.locator('[data-edit]').click();
  await page.fill('#signal-form [name=description]', 'Zone 3');
  await page.fill('#signal-form [name=unit]', '°C');
  tab.holdReads();
  await redraw(page);
  await redraw(page);
  const check = async (when) => {
    assert.equal(await page.inputValue('#signal-form [name=unit]'), '°C', when);
    assert.equal(await page.inputValue('#signal-form [name=description]'), 'Zone 3', when);
    assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('name')), 'unit', when);
  };
  await check('at once');
  await tab.release();
  await page.waitForLoadState('networkidle');
  await check('once the list has answered');
  tab.holdReads();
  await redraw(page);
  await page.click('#signal-form [type=submit]');
  await page.waitForSelector('.toast-item:has-text("tag.299")');
  await tab.release();
  await page.waitForSelector('#signal-form', { state: 'detached' });
  assert.equal(tab.sent('PATCH', /\/signals\//), 1);
});

for (const [what, start, end, direction] of [
  ['the caret', 2, 2],
  ['what is selected', 1, 6, 'backward'],
])
  test(`Signals: ${what} in an edit stays where it was when the page is drawn again (#606)`, async (t) => {
    const tab = await open(t, 'signals', { held: false });
    const { page } = tab;
    await page.locator('tr', { hasText: 'oven.pressure' }).locator('[data-edit]').click();
    await page.fill('#signal-form [name=description]', 'Zone 3 north');
    await page.waitForLoadState('networkidle');
    await page.evaluate(
      (at) => document.querySelector('#signal-form [name=description]').setSelectionRange(...at),
      [start, end, direction],
    );
    const at = () =>
      page.evaluate(() => {
        const { name, selectionStart, selectionEnd, selectionDirection } = document.activeElement;
        return [name, selectionStart, selectionEnd, selectionDirection === 'backward'];
      });
    const was = ['description', start, end, direction === 'backward'];
    assert.deepEqual(await at(), was);
    tab.holdReads();
    await redraw(page);
    assert.deepEqual(await at(), was, 'at once');
    await tab.release();
    await page.waitForLoadState('networkidle');
    assert.deepEqual(await at(), was, 'once the list has answered');
    await page.keyboard.type('X');
    assert.equal(
      await page.inputValue('#signal-form [name=description]'),
      `${'Zone 3 north'.slice(0, start)}X${'Zone 3 north'.slice(end)}`,
    );
  });

test('a refusal is shown on the record it is about, not on another opened meanwhile (#606)', async (t) => {
  const tab = await open(t, 'signals', { held: false });
  const { page, fake } = tab;
  const edit = (tag) => page.locator('tr', { hasText: tag }).first().locator('[data-edit]').click();
  await edit('press1.temperature');
  await page.fill('#signal-form [name=unit]', 'bad');
  const refused = fake.holdNext('PATCH', /\/signals\//);
  const body = { detail: 'Not a unit', code: 'test.refused', params: {}, field: 'unit' };
  fake.failNext('PATCH', /\/signals\//, 422, body);
  await page.click('#signal-form [type=submit]');
  await refused.arrived;
  await edit('oven.pressure');
  await page.waitForSelector('#signal-form:has([name=unit]:not([disabled]))');
  refused.release();
  await page.waitForSelector('.toast-item:has-text("Not a unit")');
  assert.equal(await page.locator('#signal-form [aria-invalid=true], #signal-form .error-summary').count(), 0);
});

test('Signals: Clear all, a filter taken off and a saved view put what they say in the search box (#620)', async (t) => {
  const tab = await open(t, 'signals', { held: false });
  const { page } = tab;
  const q = '#signal-search [name=q]';
  const linked = '#signal-search [name=linked]';
  const bar = page.locator('[data-filter-bar=signals]');
  const count = (n) => page.waitForSelector(`[data-signal-count]:has-text("${n} signal")`);
  const shown = async () => [await page.inputValue(q), await page.inputValue(linked)];
  await count(2);
  // A view without a search, to open over one that is typed.
  await page.selectOption(linked, 'no');
  await bar.locator('[data-views-menu] summary').click();
  await bar.locator('[data-view-save]').click();
  await page.fill('dialog [name=name]', 'To map');
  await page.click('dialog:has([data-save-view]) button[type=submit]');
  await page.waitForSelector('dialog[open]', { state: 'detached' });

  await page.fill(q, 'oven');
  await count(1);
  await bar.locator('[data-filter-clear]').click();
  assert.deepEqual(await shown(), ['', '']);
  await count(2);
  assert.equal(await page.evaluate(() => location.hash), '#/signals');

  await page.fill(q, 'oven');
  await bar.locator('[data-filter-remove=q]').click();
  assert.deepEqual(await shown(), ['', '']);

  await page.fill(q, 'oven');
  await page.click('#nav [data-nav-view]:has-text("To map")');
  await bar.locator('[data-filter-remove=linked]').waitFor();
  assert.deepEqual(await shown(), ['', 'no']);

  // Drawn again while typing: the words, the focus and the caret stay.
  await page.fill(q, 'ove ');
  await page.evaluate((sel) => document.querySelector(sel).setSelectionRange(2, 2), q);
  await redraw(page);
  assert.deepEqual(await shown(), ['ove ', 'no']);
  assert.deepEqual(await page.evaluate(() => [document.activeElement.name, document.activeElement.selectionStart]), [
    'q',
    2,
  ]);
  assert.deepEqual(tab.errors, []);
});

test('Settings: the feedback list and the usage switch stay as the page is drawn again (#620)', async (t) => {
  const tab = await open(t, 'settings', {
    held: false,
    seed: (fake) =>
      fake.appFeedback.push({
        id: 1,
        created_at: '2026-10-01T08:00:00Z',
        mood: 'happy',
        text: 'The tours helped.',
        page: 'home',
        version: '1.1.0',
        browser: 'x',
        user: null,
        screenshot: null,
      }),
  });
  const { page, fake } = tab;
  const item = page.locator('#feedback [data-feedback]:has-text("The tours helped.")');
  const box = page.locator('[data-ux-enabled]');
  await item.waitFor();
  await box.waitFor();
  await settled(page);
  await box.focus();
  // A skeleton counts down as it is drawn: one drawn a while later differs from one drawn at once.
  for (const wait of [0, 1200]) {
    await page.waitForTimeout(wait);
    tab.holdReads();
    await redraw(page);
    const at = `${wait} ms later`;
    assert.equal(await item.count(), 1, `the feedback list went, drawn again ${at}`);
    assert.equal(await box.evaluate((el) => el === document.activeElement), true, `the switch lost the focus ${at}`);
    await tab.release();
    await settled(page);
    assert.equal(await item.count(), 1, `the feedback list went once the API answered, ${at}`);
    assert.equal(await box.evaluate((el) => el === document.activeElement), true, `the switch was replaced ${at}`);
  }
  // Drawn again, both still work: once each.
  await box.check();
  await page.waitForSelector('#toast:has-text("UX analytics on")');
  assert.equal(tab.sent('PUT', /\/org\/ux-analytics$/), 1);
  await redraw(page);
  await settled(page);
  assert.equal(await box.isChecked(), true);
  await item.locator('[data-feedback-delete]').click();
  await page.waitForSelector('#toast:has-text("Feedback deleted")');
  assert.equal(await item.count(), 0);
  await page.locator('#toast button:has-text("Undo")').click();
  await item.waitFor();
  assert.equal(fake.appFeedback.length, 1);
  assert.deepEqual(tab.errors, []);
});

test('Settings: the usage switch is asked again for another API, and an earlier answer never puts it back (#620)', async (t) => {
  const tab = await open(t, 'settings', { held: false });
  const { page, fake } = tab;
  const box = page.locator('[data-ux-enabled]');
  await box.waitFor();
  await settled(page);
  await page.evaluate(() => (location.hash = '#/glossary'));
  // Read twice (the page drawn again before the first answer): the second answers once it is switched.
  const [first, second] = [0, 0].map(() => fake.holdNext('GET', /\/org\/ux-analytics$/));
  await page.evaluate(() => (location.hash = '#/settings'));
  await first.arrived;
  await redraw(page);
  await second.arrived;
  first.release();
  await box.check();
  second.release(); // "off", as it was (Chrome sends the change once this has answered)
  await page.waitForSelector('#toast:has-text("UX analytics on")');
  await settled(page);
  assert.equal(await box.isChecked(), true);
  // Another API, where it is off.
  const other = createFakeApi({ roles: { 'demo@example.com': 'admin' } });
  const otherUrl = await other.listen();
  t.after(() => other.close());
  await page.fill('#datasource [name=apiUrl]', otherUrl);
  await page.click('#datasource button[type=submit]');
  await page.waitForSelector('[data-ux-enabled]:not(:checked)');
  assert.deepEqual(tab.errors, []);
});

test('Settings: the usage switch follows a change made in another tab, never over a click or a later answer (#620)', async (t) => {
  const tab = await open(t, 'settings', { held: false });
  const { page, fake } = tab;
  const box = page.locator('[data-ux-enabled]');
  await box.waitFor();
  await settled(page);
  await box.focus();
  const elsewhere = (enabled) =>
    fetch(`${tab.apiUrl}/org/ux-analytics`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json', 'x-tiles-user': 'demo@example.com' },
      body: JSON.stringify({ enabled }),
    }).then((r) => assert.equal(r.status, 200));
  const again = async () => {
    await redraw(page);
    await settled(page);
  };
  for (const on of [true, false]) {
    await elsewhere(on);
    await again();
    assert.equal(await box.isChecked(), on, `turned ${on ? 'on' : 'off'} in another tab`);
    assert.equal(await box.evaluate((el) => el === document.activeElement), true, 'the switch was replaced');
  }
  // It can't be read: it stays as it was, still there.
  await elsewhere(true);
  fake.failNext('GET', /\/org\/ux-analytics$/, 500, 'No');
  await again();
  assert.equal(await box.isChecked(), false);
  await again();
  assert.equal(await box.isChecked(), true);

  // Answers held in the browser, which would otherwise queue the change behind the reading.
  const reading = () => holdAnswer(t, page, '/org/ux-analytics');
  // Read ("on") before it is clicked, answered after the change is kept.
  let read = await reading();
  await redraw(page);
  await read.taken();
  await box.uncheck();
  await page.waitForSelector('#toast:has-text("UX analytics off")');
  read.deliver();
  await settled(page);
  assert.equal(await box.isChecked(), false, 'read before the click');
  // Read ("off") while the change is being sent, answered before and after it is kept.
  for (const after of [false, true]) {
    const change = await holdAnswer(t, page, '/org/ux-analytics', 'PUT');
    read = await reading();
    await redraw(page);
    await read.taken();
    await box.click();
    await change.taken();
    const wanted = !after;
    if (!after) read.deliver();
    await settled(page);
    assert.equal(await box.isChecked(), wanted, 'answered while the change is sent');
    change.deliver();
    await page.waitForSelector('[data-ux-enabled]:not(:disabled)');
    if (after) read.deliver();
    await settled(page);
    assert.equal(await box.isChecked(), wanted, 'answered once the change is kept');
  }
  // Read ("off") after the click, before the API has the change; answered before and after it is kept.
  for (const after of [false, true]) {
    await elsewhere(false);
    await redraw(page);
    await page.waitForSelector('[data-ux-enabled]:not(:checked)');
    const change = fake.holdNext('PUT', /\/org\/ux-analytics$/);
    await box.check();
    await change.arrived;
    read = await reading();
    await redraw(page);
    await read.taken();
    if (!after) read.deliver();
    await settled(page);
    assert.equal(await box.isChecked(), true, 'read and answered while the change is sent');
    change.release();
    await page.waitForSelector('[data-ux-enabled]:not(:disabled)');
    if (after) read.deliver();
    await settled(page);
    assert.equal(await box.isChecked(), true, 'read while the change was sent');
  }
  await elsewhere(false);
  // Two readings, the earlier answered last.
  read = await reading();
  await redraw(page);
  await read.taken();
  await elsewhere(true);
  await redraw(page);
  await page.waitForSelector('[data-ux-enabled]:checked');
  read.deliver();
  await settled(page);
  assert.equal(await box.isChecked(), true, 'an earlier answer came last');
  assert.deepEqual(tab.errors, []);
});
