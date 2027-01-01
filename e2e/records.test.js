// Records opened by their address (#612, #610): one made since the page's list was read opens, one that
// is gone is said to be gone only by an answer asked for after its link was followed, a failed read says
// neither, and another site's records aren't looked for on this one.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { createTilesServer } from '../server.js';
import { createFakeApi } from './fake-api.js';
import { holdAnswer, settled } from './held.js';

const SITE = '11111111-1111-1111-1111-111111111111';
const OTHER = '22222222-2222-2222-2222-222222222222';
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

async function plant(t, options) {
  const fake = createFakeApi(options);
  const url = await fake.listen();
  t.after(() => fake.close());
  const post = async (path, body, type = 'application/json') => {
    const answer = await fetch(`${url}/sites/${SITE}${path}`, {
      method: 'POST',
      headers: { 'x-tiles-user': 'demo@example.com', 'content-type': type },
      body: type === 'application/json' ? JSON.stringify(body) : body,
    });
    assert.ok(answer.ok, `${path}: ${answer.status}`);
    return answer.json();
  };
  return { fake, url, post };
}

async function openAt(t, url, hash) {
  const page = await browser.newPage({ reducedMotion: 'reduce' });
  t.after(() => page.close());
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(`${httpBase}?api=${encodeURIComponent(url)}${hash}`);
  return { page, errors, go: (h) => page.evaluate((x) => (location.hash = x), h) };
}

const hashOf = (page) => page.evaluate(() => location.hash);
const has = (page, text) => page.locator(`#view:has-text("${text}")`).count();
const shows = (page, text) => page.waitForSelector(`#view:has-text("${text}")`, { timeout: 5000 });
const crumb = (page, text) => page.waitForSelector(`#crumbs:has-text("${text}")`, { timeout: 5000 });

// The pages that judge a link by what they read earlier: how a record is made, its link, what reads
// it, and what each says.
const PAGES = {
  documents: {
    make: ({ post }, n) => post(`/documents?title=Record+${n}&filename=r.txt`, 'words', 'text/plain'),
    link: (n) => `#/documents/${n}`,
    reads: '/documents',
    gone: (n) => `Document ${n} isn’t here`,
    failed: 'The document could not be loaded',
    retry: '.split-record [data-retry-docs]',
    known: '[data-doc="1"]',
  },
  apps: {
    make: ({ fake, post }, n) =>
      post('/apps', { name: `Record ${n}`, template: 'spc-limits', config: { signal: fake.signals[0].id } }),
    link: (n) => `#/apps/${n}`,
    reads: '/apps',
    gone: (n) => `There is no app #${n} on this site`,
    failed: 'could not be loaded',
    retry: '.split > :last-child [data-retry-apps]',
    known: '[data-app="1"]',
  },
  plant: {
    make: ({ fake }, n) =>
      fake.commitAs(
        'maria',
        [{ kind: 'addNode', node: { id: `line-${n}`, type: 'Line', label: `Record ${n}`, props: {} } }],
        `add line ${n}`,
      ),
    link: (n) => `#/plant/line-${n}`,
    reads: '/ontology/graph',
    gone: () => 'This place isn’t in the ontology any more',
    failed: 'This place couldn’t be loaded',
    retry: '[data-place-retry]',
    known: 'h1:has-text("Plant")',
  },
};

for (const [name, p] of Object.entries(PAGES))
  test(`${name}: a link is judged only by what is read after it: made since, gone, or not read (#612)`, async (t) => {
    const api = await plant(t);
    api.fake.addSignal('oven.temp');
    await p.make(api, 1);
    await p.make(api, 2);
    const { page, errors, go } = await openAt(t, api.url, `#/${name}`);
    await page.waitForSelector(p.known);
    await settled(page);
    const asked = () => api.fake.requests.filter((r) => r.startsWith('GET ') && r.endsWith(p.reads)).length;
    const open = async (n) => {
      await crumb(page, name === 'apps' ? `#${n}` : `Record ${n}`);
      await shows(page, `Record ${n}`);
      assert.equal(await hashOf(page), p.link(n));
      assert.equal(await has(page, p.gone(n)), 0);
    };
    const neither = async (n) => {
      await settled(page);
      assert.equal(await has(page, p.gone(n)), 0, `${n} was called gone`);
      assert.equal(await has(page, p.failed), 0, `${n} was said not to load`);
      assert.equal(await hashOf(page), p.link(n));
    };

    // One known opens without asking again.
    let before = asked();
    await go(p.link(2));
    await open(2);
    await settled(page);
    assert.equal(asked(), before);

    // Made since: looked for, once however often the page is drawn, with what is known still shown.
    await p.make(api, 3);
    const third = await holdAnswer(t, page, p.reads);
    before = asked();
    await go(p.link(3));
    await third.taken();
    await page.click('#theme');
    await page.click('#theme');
    await neither(3);
    if (name !== 'plant') assert.equal(await page.locator(p.known).count(), 1);
    assert.equal(asked(), before + 1);
    third.deliver();
    await open(3);

    // Two links, the second to one made after the first's answer was given: that one, arriving first,
    // lacks it, which says nothing of it.
    await p.make(api, 4);
    const fourth = await holdAnswer(t, page, p.reads);
    await go(p.link(4));
    await fourth.taken();
    await p.make(api, 5);
    const fifth = await holdAnswer(t, page, p.reads);
    await go(p.link(5));
    await fifth.taken();
    fourth.deliver();
    await neither(5);
    fifth.deliver();
    await open(5);

    // The other way round: the older answer, late, doesn't take the newer one's record away.
    await p.make(api, 6);
    const sixth = await holdAnswer(t, page, p.reads);
    await go(p.link(6));
    await sixth.taken();
    await p.make(api, 7);
    await go(p.link(7));
    await open(7);
    sixth.deliver();
    await settled(page);
    await open(7);

    // Not read: said so, neither gone nor let go; Try again looks again.
    await p.make(api, 8);
    const path = new RegExp(`${p.reads}$`);
    api.fake.failNext('GET', path, 500, 'It broke');
    await go(p.link(8));
    await shows(page, p.failed);
    before = asked();
    await page.click('#theme');
    await settled(page);
    assert.equal(asked(), before, 'a failed read was asked for again by itself');
    assert.equal(await has(page, p.gone(8)), 0);
    assert.equal(await hashOf(page), p.link(8));
    if (name !== 'plant') assert.equal(await page.locator(p.known).count(), 1, 'what was known went');
    await page.click(p.retry);
    await open(8);

    // Gone: said once it was looked for, and looked for again when the link is followed again.
    const none = await holdAnswer(t, page, p.reads);
    await go(p.link(99));
    await none.taken();
    await neither(99);
    none.deliver();
    await shows(page, p.gone(99));
    before = asked();
    await page.click('#theme');
    await settled(page);
    assert.equal(asked(), before);
    await go(p.link(2));
    await open(2);
    await go(p.link(99));
    await shows(page, p.gone(99));
    assert.equal(asked(), before + 1);

    // Followed offline: not read; looked for by itself once the network is back.
    await page.context().setOffline(true);
    await go(p.link(98));
    await shows(page, p.failed);
    assert.equal(await has(page, p.gone(98)), 0);
    await page.context().setOffline(false);
    await shows(page, p.gone(98));

    // From another page, with nothing read: made, or gone.
    await go('#/help');
    await page.waitForSelector('#view h1:has-text("Help")');
    await go(p.link(8));
    await open(8);
    await page.goto('about:blank');
    const gone = await openAt(t, api.url, p.link(99));
    await shows(gone.page, p.gone(99));
    assert.deepEqual([...errors, ...gone.errors], []);
  });

test('documents: a list asked for before an upload doesn’t show after it (#612)', async (t) => {
  const api = await plant(t);
  await PAGES.documents.make(api, 1);
  const { page, errors, go } = await openAt(t, api.url, '#/documents');
  await page.waitForSelector('[data-doc="1"]');
  await go('#/help');
  await page.waitForSelector('#view h1:has-text("Help")');
  const old = await holdAnswer(t, page, '/documents');
  await go('#/documents');
  await old.taken();
  const fresh = await holdAnswer(t, page, '/documents');
  await page.setInputFiles('#doc-upload [name=file]', {
    name: 'press.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from('words'),
  });
  await page.click('#doc-upload button[type=submit]');
  await fresh.taken();
  old.deliver();
  await settled(page);
  assert.equal(await page.locator('[data-doc]').count(), 0, 'the list from before the upload was shown');
  fresh.deliver();
  await page.waitForSelector('[data-doc="2"]');
  // Nor does one asked for on the visit before.
  await go('#/help');
  await page.waitForSelector('#view h1:has-text("Help")');
  const visit = await holdAnswer(t, page, '/documents');
  await go('#/documents');
  await visit.taken();
  await go('#/help');
  await page.waitForSelector('#view h1:has-text("Help")');
  await PAGES.documents.make(api, 3);
  const next = await holdAnswer(t, page, '/documents');
  await go('#/documents/3');
  await next.taken();
  visit.deliver();
  await settled(page);
  assert.equal(await page.locator('[data-doc]').count(), 0, 'the visit before’s list was shown');
  assert.equal(await has(page, 'Document 3 isn’t here'), 0);
  next.deliver();
  await page.waitForSelector('[data-doc-record="3"]');
  assert.deepEqual(errors, []);
});

const insight = ({ fake, post }, title) =>
  post('/insights', {
    title,
    summary: '',
    actions: [],
    source: {
      kind: 'series',
      signals: [fake.signals[0].id],
      start: '2026-12-01T00:00:00Z',
      end: '2026-12-01T01:00:00Z',
    },
  });

test('insights: loading, gone and not read are told apart, and an older answer never replaces a newer one (#612)', async (t) => {
  const api = await plant(t);
  api.fake.addSignal('oven.temp');
  await insight(api, 'First');
  const { page, errors, go } = await openAt(t, api.url, '#/insights');
  await page.waitForSelector('[data-insight="1"]');
  const FAILED = 'could not be loaded';
  const GONE = 'There is no insight #2 on this site';

  // On its way, the page drawn meanwhile: it isn't said to have failed.
  const slow = await holdAnswer(t, page, '/insights/1');
  await go('#/insights/1');
  await slow.taken();
  await page.click('#theme');
  await settled(page);
  assert.equal(await has(page, FAILED), 0);
  slow.deliver();
  await page.waitForSelector('[data-insight-detail]:has-text("First")');

  // Gone, then made and its link followed again: the first answer, late, changes nothing.
  const old = await holdAnswer(t, page, '/insights/2');
  await go('#/insights/2');
  await old.taken();
  await go('#/insights');
  await page.waitForSelector('[data-insight="1"]');
  await insight(api, 'Second');
  await go('#/insights/2');
  await page.waitForSelector('[data-insight-detail]:has-text("Second")');
  old.deliver();
  await settled(page);
  assert.equal(await page.locator('[data-insight-detail]:has-text("Second")').count(), 1);

  // Nor does an older list replace a newer one.
  await go('#/insights');
  await page.waitForSelector('[data-insight="2"]');
  await go('#/help');
  await page.waitForSelector('#view h1:has-text("Help")');
  const list = await holdAnswer(t, page, '/insights');
  await go('#/insights');
  await list.taken();
  await go('#/help');
  await page.waitForSelector('#view h1:has-text("Help")');
  await insight(api, 'Third');
  await go('#/insights');
  await page.waitForSelector('[data-insight="3"]');
  list.deliver();
  await settled(page);
  assert.equal(await page.locator('[data-insight="3"]').count(), 1);

  // Not read: said so, with Try again; gone: said so.
  api.fake.failNext('GET', /\/insights\/2$/, 500, 'It broke');
  await go('#/insights/2');
  await shows(page, `Insight #2 ${FAILED}`);
  await settled(page);
  assert.equal(await has(page, GONE), 0);
  assert.equal(await hashOf(page), '#/insights/2');
  await page.click('[data-insight-retry]');
  await page.waitForSelector('[data-insight-detail]:has-text("Second")');
  await go('#/insights/1');
  await page.waitForSelector('[data-insight-detail]:has-text("First")');
  api.fake.failNext('GET', /\/insights\/2$/, 404, 'Insight #2 not found');
  await go('#/insights/2');
  await shows(page, GONE);
  assert.equal(await has(page, FAILED), 0);
  assert.equal(await page.locator('[data-insight-retry]').count(), 0);
  assert.deepEqual(errors, []);
});

const warned = (api, tag) => api.fake.raiseWarning(tag, [], { started_at: '2026-12-01T00:00:00Z', readings: 3 });

test('a warning’s link that is no id is let go, as one that is gone; one not read is kept (#612)', async (t) => {
  const api = await plant(t);
  const id = warned(api, 'press.force');
  const { page, go } = await openAt(t, api.url, '#/warnings');
  await page.waitForSelector(`[data-warning="${id}"]`);
  for (const status of [404, 422]) {
    api.fake.failNext('GET', /\/warnings\/nonsense$/, status, 'No such warning');
    await go('#/warnings?warning=nonsense');
    await page.waitForFunction(() => location.hash === '#/warnings', null, { timeout: 5000 });
    await page.waitForSelector('.split:not(.has-record)');
  }
  // Raised since the list was read: it is asked for itself, so it opens.
  const later = warned(api, 'press.speed');
  await go(`#/warnings?warning=${later}`);
  // No machine: what is wrong, in the record's heading and the browser's tab.
  await page.waitForSelector('.record-head h2:has-text("Press speed detector: higher than usual")', { timeout: 5000 });
  assert.match(await page.title(), /^Press speed detector: higher than usual · Warnings · /);
  api.fake.failNext('GET', new RegExp(`/warnings/${id}$`), 500, 'It broke');
  await go(`#/warnings?warning=${id}`);
  await shows(page, 'This warning could not be loaded');
  assert.equal(await hashOf(page), `#/warnings?warning=${id}`);
});

// ---- another site (#610) ----

// The app on the first of two sites, each with its own records; `other` serves the second.
async function twoSites(t, hash) {
  const page = await browser.newPage({ reducedMotion: 'reduce' });
  // Before the sites close: an answer still on its way to the page is nobody's by then.
  t.after(async () => {
    await page.unrouteAll({ behavior: 'ignoreErrors' });
    await page.close();
  });
  const [here, other] = [await plant(t, { copilot: true }), await plant(t, { copilot: true })];
  for (const [s, name] of [
    [here, 'Here'],
    [other, 'There'],
  ]) {
    s.fake.addSignal('oven.temp');
    s.fake.commitAs(
      'maria',
      [{ kind: 'addNode', node: { id: 'line-1', type: 'Line', label: `Line ${name}`, props: {} } }],
      'add a line',
    );
  }
  await page.route(
    (u) => u.href.startsWith(here.url),
    async (route) => {
      const url = route.request().url();
      if (url === `${here.url}/sites`) {
        const response = await route.fetch();
        const [site] = await response.json();
        return route.fulfill({ response, json: [site, { ...site, id: OTHER, slug: 'plant-2', name: 'Plant 2' }] });
      }
      if (!url.includes(OTHER)) return route.fallback();
      return route.fulfill({
        response: await route.fetch({ url: url.replace(here.url, other.url).replace(OTHER, SITE) }),
      });
    },
  );
  const go = (h) => page.evaluate((x) => (location.hash = x), h);
  await page.goto(`${httpBase}?api=${encodeURIComponent(here.url)}#/${hash}`);
  // Resolves once the other site has opened (its name is no longer one to switch to).
  const palette = page.locator('dialog.palette[open]');
  const switchTo = async (site) => {
    await page.click('#palette-open');
    await palette.locator('input[role=combobox]').fill(site);
    const id = site === 'Plant 2' ? OTHER : SITE;
    const opened = page.waitForResponse((r) => r.url().endsWith(`/sites/${id}/ontology/review-policy`));
    await palette.locator(`[role=option]:has-text("Switch to ${site}")`).click();
    await opened;
    await palette.waitFor({ state: 'detached' });
    await page.waitForFunction(() => document.querySelector('#view [aria-busy=true]') === null);
  };
  return { page, here, other, go, switchTo };
}

test('switching site lets the record open go: neither looked for nor its namesake shown (#610)', async (t) => {
  const { page, here, other, go, switchTo } = await twoSites(t, 'help');
  for (const [s, name] of [
    [here, 'Here'],
    [other, 'There'],
  ]) {
    await s.post(`/documents?title=Doc+${name}&filename=r.txt`, 'words', 'text/plain');
    await s.post('/apps', { name: `App ${name}`, template: 'spc-limits', config: { signal: s.fake.signals[0].id } });
    await insight(s, `Insight ${name}`);
    const node = { kind: 'addNode', node: { id: 'l9', type: 'Line', label: 'L9', props: {} } };
    s.fake.addCopilotProposal({ message: `Review ${name}`, ops: [node], author: 'ana@example.com' });
  }
  const conversation = await here.post('/copilot/conversations', {});
  const table = await here.post('/datasets', { name: 'Cutter', columns: [{ name: 'ng', kind: 'bool' }] });
  // Each record on the first site, what shows it, and the page as it is on the second.
  for (const [route, record, shown, ready] of [
    ['chat', `?conversation=${conversation.id}`, '#crumbs:has-text("New conversation")', '[data-conversations]'],
    ['correlate', `?dataset=${table.id}`, '[data-analysis]', '#view:has-text("Choose a batch table")'],
    ['insights', '/1', '[data-insight-detail]:has-text("Insight Here")', '[data-insight]:has-text("Insight There")'],
    ['reviews', '/1', '[data-review-detail]:has-text("Review Here")', '[data-review]:has-text("Review There")'],
    ['documents', '/1', '[data-doc-record]:has-text("Doc Here")', '[data-doc]:has-text("Doc There")'],
    ['apps', '/1', '[data-app-detail]:has-text("App Here")', '[data-app]:has-text("App There")'],
    ['plant', '/line-1', '#crumbs:has-text("Line Here")', '#view:has-text("Line There")'],
  ]) {
    await go(`#/${route}${record}`);
    await page.waitForSelector(shown, { timeout: 5000 });
    await switchTo('Plant 2');
    await page.waitForSelector(ready, { timeout: 5000 });
    await settled(page);
    assert.equal(await hashOf(page), `#/${route}`, route);
    assert.equal(await page.locator('.toast-item').count(), 0, `${route}: a message`);
    assert.equal(await page.locator(shown).count(), 0, `${route}: the other site’s record`);
    assert.equal(await page.locator('#view [role=alert]').count(), 0, `${route}: an alert`);
    await switchTo('Plant 1');
    await go('#/help');
    await page.waitForSelector('#view h1:has-text("Help")');
  }
});

test("switching site lets go of the maintenance history's choices and of a file read as jobs", async (t) => {
  const { page, here, other, go, switchTo } = await twoSites(t, 'help');
  const job = { type: 'Corrective', component: 'Pump', code: 'DT', reported_at: '2026-03-01T08:00:00Z' };
  const all = { ...job, labour_hours: null, parts: null, parts_cost: null, currency: null, description: null };
  for (const [s, asset] of [
    [here, 'DC-HERE'],
    [other, 'DC-THERE'],
  ])
    s.fake.maintenance.set('WO-1', { ...all, work_order: 'WO-1', asset });
  await go('#/maintenance?asset=DC-HERE&type=Corrective&component=Pump&code=DT&from=2026-01-01&page=1');
  await page.waitForSelector('#view td:has-text("DC-HERE")');
  await switchTo('Plant 2');
  await page.waitForSelector('#view td:has-text("DC-THERE")', { timeout: 5000 });
  assert.equal(await hashOf(page), '#/maintenance?from=2026-01-01&page=1'); // a span of days is any site's
  await go('#/import');
  await page.waitForSelector('[data-import-file]:not([disabled])');
  const text = 'work_order,type,asset,reported\nWO-9,Corrective,DC-9,2026-03-01 08:00\n';
  const file = { name: 'cmms.csv', mimeType: 'text/csv', buffer: Buffer.from(text) };
  // Still being read when the site changes: not this one's.
  let release;
  let asked;
  const [held, wanted] = [new Promise((r) => (release = r)), new Promise((r) => (asked = r))];
  await page.route('**/page-jobs.js*', async (r) => {
    asked();
    await held;
    await r.continue();
  });
  await page.setInputFiles('[data-import-file]', file);
  await wanted;
  await switchTo('Plant 1');
  release();
  await settled(page);
  assert.equal(await page.locator('#import-mapping').count(), 0);
  // Read, and imported: neither the file nor its result with its link stays.
  await page.setInputFiles('[data-import-file]', { ...file, name: 'cmms-1.csv' });
  await page.waitForSelector('[name=work_order]');
  await page.click('[data-import-run]');
  await page.waitForSelector('[data-import-progress] a[href="#/maintenance"]');
  await switchTo('Plant 2');
  await page.waitForSelector('[data-import-file]:not([disabled])');
  assert.equal(await page.locator('#import-mapping').count(), 0);
  await page.waitForSelector('[data-import-progress]:has-text("Plant 1: Done. 1 new job")'); // whose it was
  assert.equal(await page.locator('[data-import-progress] a').count(), 0);
  // Switched while it runs: it can be stopped, and what it says is the other site's.
  let send;
  let sending;
  const [sent, batch] = [new Promise((r) => (send = r)), new Promise((r) => (sending = r))];
  await page.route('**/maintenance-jobs', async (r) => {
    if (r.request().method() === 'POST') {
      sending();
      await sent;
    }
    await r.fallback();
  });
  await page.setInputFiles('[data-import-file]', file);
  await page.waitForSelector('[name=work_order]');
  await page.click('[data-import-run]');
  await batch;
  await switchTo('Plant 1');
  await page.waitForSelector('[data-import-progress]:has-text("Plant 2: Sent 0 of 1 jobs")');
  assert.equal(await page.locator('[data-import-cancel]').count(), 1);
  send();
  await page.waitForSelector('[data-import-progress]:has-text("Plant 2: Done. 1 new job")');
  assert.equal(await page.locator('[data-import-progress] a').count(), 0);
  assert.equal(await page.locator('#import-mapping').count(), 0);
  // Back there, its jobs are a click away.
  await switchTo('Plant 2');
  await page.waitForSelector('[data-import-progress] a[href="#/maintenance"]');
  assert.doesNotMatch(await page.locator('[data-import-progress]').innerText(), /Plant/);
  // A file said to be past jobs while its readings go in: read for that site too, so it goes with it.
  let sendReadings;
  const readingsSent = new Promise((r) => (sendReadings = r));
  await page.route('**/imports/*/samples', async (r) => {
    await readingsSent;
    await r.fallback();
  });
  const readings = 'time,temp\n2026-03-01T08:00:00Z,21\n';
  await page.setInputFiles('[data-import-file]', { ...file, name: 'temp.csv', buffer: Buffer.from(readings) });
  await page.waitForSelector('#import-card:has-text("temp.csv")');
  await page.click('[data-import-run]');
  await page.waitForSelector('[data-import-cancel]');
  await page.check('[name=kind][value=maintenance]');
  await page.waitForSelector('[name=work_order]');
  await switchTo('Plant 1');
  await page.waitForSelector('[data-import-progress]:has-text("Plant 2: Sent 0 of 1")');
  sendReadings();
  await page.waitForSelector('[data-import-progress]:has-text("Plant 2: Done.")');
  assert.equal(await page.locator('#import-mapping').count(), 0);
});

test('a link followed after switching site opens its record there, also where one was open before (#610)', async (t) => {
  const { page, here, other, go, switchTo } = await twoSites(t, 'help');
  const node = { kind: 'addNode', node: { id: 'l2', type: 'Line', label: 'L2', props: {} } };
  for (const s of [here, other])
    s.fake.addCopilotProposal({ message: 'A line', ops: [node], author: 'ana@example.com' });
  const talks = [];
  for (const s of [here, other]) talks.push(await s.post('/copilot/conversations', {}));
  await go('#/reviews/1');
  await page.waitForSelector('#crumbs:has-text("#1")');
  await go(`#/chat?conversation=${talks[0].id}`);
  await page.waitForSelector('#crumbs:has-text("New conversation")');
  await go('#/help');
  await page.waitForSelector('#view h1:has-text("Help")');
  await switchTo('Plant 2');
  await go('#/reviews/1');
  await page.waitForSelector('#crumbs:has-text("#1")', { timeout: 5000 });
  await settled(page);
  assert.equal(await hashOf(page), '#/reviews/1');
  // The Copilot, opened from the menu, doesn't look for the conversation of the other site; a link opens.
  await go('#/chat');
  await page.waitForSelector('[data-conversations]');
  await settled(page);
  assert.equal(await hashOf(page), '#/chat');
  assert.equal(await page.locator('.toast-item').count(), 0);
  await go(`#/chat?conversation=${talks[1].id}`);
  await page.waitForSelector('#crumbs:has-text("New conversation")', { timeout: 5000 });
});

test('switching site with an App Studio form open: a new app’s stays, a change to the other site’s app goes (#610)', async (t) => {
  const { page, here, other, go, switchTo } = await twoSites(t, 'help');
  for (const [s, name] of [
    [here, 'Here'],
    [other, 'There'],
  ])
    await s.post('/apps', { name: `App ${name}`, template: 'spc-limits', config: { signal: s.fake.signals[0].id } });
  await go('#/apps/1/edit');
  await page.fill('#app-form [name=__name]', 'Half typed');
  await switchTo('Plant 2');
  await page.waitForSelector('[data-app]:has-text("App There")');
  assert.equal(await hashOf(page), '#/apps');
  await go('#/apps/1/edit');
  await page.waitForSelector('#app-form');
  assert.equal(await page.inputValue('#app-form [name=__name]'), 'App There');
  await go('#/apps/new');
  await page.click('[data-template="spc-limits"]');
  await page.fill('#app-form [name=__name]', 'Mine');
  await switchTo('Plant 1');
  await page.waitForSelector('#app-form');
  assert.equal(await hashOf(page), '#/apps/new');
  assert.equal(await page.inputValue('#app-form [name=__name]'), 'Mine');
});

test('the batch tables of the site left go at once, while the other site’s are on their way (#653)', async (t) => {
  const { page, here, other, switchTo } = await twoSites(t, 'correlate');
  const columns = [{ name: 'speed', kind: 'number' }];
  await here.post('/datasets', { name: 'Only here', columns });
  await other.post('/datasets', { name: 'Only there', columns });
  await page.reload();
  await page.waitForSelector('[data-dataset]:has-text("Only here")');
  const list = other.fake.holdNext('GET', /\/datasets$/);
  const switched = switchTo('Plant 2');
  await list.arrived;
  assert.equal(await page.locator('[data-dataset], #dataset-form').count(), 0);
  await page.waitForSelector('[data-dataset-list] [aria-busy=true]');
  list.release();
  await switched;
  await page.waitForSelector('[data-dataset]:has-text("Only there")');
  assert.equal(await page.locator('[data-dataset]').count(), 1);
});

test('without the API, a place that isn’t in the plant is said to be gone at once (#612)', async (t) => {
  const page = await browser.newPage({ reducedMotion: 'reduce' });
  t.after(() => page.close());
  await page.goto(`${httpBase}#/plant/nowhere`);
  await shows(page, PAGES.plant.gone());
});

test('saving the data source keeps the records open while the site stays the same, and lets them go when it doesn’t (#610)', async (t) => {
  const { page, here, other, go, switchTo } = await twoSites(t, 'help');
  const talk = await here.post('/copilot/conversations', {});
  const columns = [
    { name: 'ng', kind: 'bool' },
    { name: 'speed', kind: 'number' },
  ];
  const table = await here.post('/datasets', { name: 'Cutter', columns });
  const outcome = '#dataset-form [name=outcome], [data-analysis] [name=outcome]';
  const open = async () => {
    await go(`#/chat?conversation=${talk.id}`);
    await page.waitForSelector('#crumbs:has-text("New conversation")', { timeout: 5000 });
    await go(`#/correlate?dataset=${table.id}`);
    await page.waitForSelector('[data-analysis]', { timeout: 5000 });
    await page.locator(outcome).first().selectOption('speed');
  };
  const save = async (mode) => {
    await go('#/settings');
    await page.check(`#datasource [name=mode][value=${mode}]`);
    const site = page.waitForResponse((r) => r.url().endsWith('/ontology/review-policy'));
    await page.click('#datasource button[type=submit]');
    if (mode === 'api') await site;
    else site.catch(() => undefined);
    await settled(page);
  };
  const kept = async () => {
    await go('#/correlate');
    await page.waitForSelector('[data-analysis]', { timeout: 5000 });
    assert.equal(await page.locator(outcome).first().inputValue(), 'speed');
    await go('#/chat');
    await page.waitForSelector('#crumbs:has-text("New conversation")', { timeout: 5000 });
  };
  await open();
  await save('api'); // nothing changed
  await kept();
  await save('local'); // this browser's own data, and back
  await save('api');
  await kept();
  // On the second site too: it stays the one open (#627).
  await go('#/help');
  await switchTo('Plant 2');
  const there = await page.evaluate(
    ([url, id]) =>
      fetch(`${url}/sites/${id}/copilot/conversations`, {
        method: 'POST',
        body: '{}',
        headers: { 'content-type': 'application/json' },
      }).then((r) => r.json()),
    [here.url, OTHER],
  );
  await go(`#/chat?conversation=${there.id}`);
  await page.waitForSelector('#crumbs:has-text("New conversation")', { timeout: 5000 });
  const letGo = async () => {
    const asked = [];
    const note = (q) => /\/conversations\/./.test(q.url()) && asked.push(q.url());
    page.on('request', note);
    await go('#/chat');
    await page.waitForSelector('[data-conversations]');
    await settled(page);
    page.off('request', note);
    assert.equal(await hashOf(page), '#/chat');
    assert.deepEqual(asked, [], 'the other site’s conversation is asked for');
  };
  const source = () => page.evaluate(() => JSON.parse(localStorage.getItem('tiles:datasource')));
  for (const modes of [['api'], ['local', 'api']]) {
    for (const mode of modes) await save(mode);
    assert.equal((await source()).siteId, OTHER, `saved as ${modes}`);
    await go('#/chat');
    await page.waitForSelector('#crumbs:has-text("New conversation")', { timeout: 5000 });
    assert.equal(await hashOf(page), `#/chat?conversation=${there.id}`);
  }
  // Another API, whose first site has the same id.
  await go('#/help');
  await switchTo('Plant 1');
  await open();
  await go('#/settings');
  await page.fill('#datasource [name=apiUrl]', other.url);
  await save('api');
  assert.equal((await source()).siteId, undefined, 'its own site, not the last API’s');
  await letGo();
});

test('Save in Settings keeps the site that is open, changed or not; another API opens its own first (#627)', async (t) => {
  const { page, here, other, switchTo } = await twoSites(t, 'settings');
  await page.waitForSelector('#notifications');
  await switchTo('Plant 2');
  // What the site's own request and the palette's offers say is open.
  const save = async (url, site) => {
    const opened = page.waitForRequest((r) => r.url().endsWith('/ontology/review-policy'));
    await page.click('#datasource button[type=submit]');
    assert.equal((await opened).url(), `${url}/sites/${site}/ontology/review-policy`);
    await settled(page);
  };
  await save(here.url, OTHER);
  await page.click('#palette-open');
  const palette = page.locator('dialog.palette[open]');
  await palette.locator('input[role=combobox]').fill('Switch to Plant');
  await palette.locator('[role=option]:has-text("Switch to Plant 1")').waitFor();
  assert.equal(await palette.locator('[role=option]:has-text("Switch to Plant 2")').count(), 0);
  await page.keyboard.press('Escape');
  await palette.waitFor({ state: 'detached' });
  // The same address written another way is the same API.
  await page.fill('#datasource [name=apiUrl]', `${here.url}/`);
  await save(here.url, OTHER);
  await page.fill('#datasource [name=apiUrl]', other.url);
  await save(other.url, SITE);
});

test('a node looked for as the site is switched is looked for on the new one, not judged by the old (#612)', async (t) => {
  const { page, go, switchTo } = await twoSites(t, 'ontology');
  await page.waitForSelector('[data-node="line-1"]');
  const reading = await holdAnswer(t, page, '/ontology/graph');
  await go('#/ontology?node=nowhere');
  await reading.taken();
  await switchTo('Plant 2');
  reading.deliver();
  await page.waitForSelector('.toast-item:has-text("isn’t in this ontology")', { timeout: 5000 });
  assert.equal(await hashOf(page), '#/ontology');
});

test('a question whose new conversation is being made as the site is switched goes back to the box, unsent (#610)', async (t) => {
  const { page, here, other, switchTo } = await twoSites(t, 'chat');
  const box = '#composer [name=q]';
  const question = 'How hot is the oven?';
  await page.waitForSelector('[data-conversations]');
  const making = await holdAnswer(t, page, '/copilot/conversations', 'POST');
  await page.fill(box, question);
  await page.press(box, 'Enter');
  await making.taken();
  await switchTo('Plant 2');
  await page.waitForSelector('[data-conversations]');
  const asked = other.fake.requests.length;
  making.deliver();
  await page.waitForFunction((b) => document.querySelector(b)?.disabled === false, box, { timeout: 5000 });
  await settled(page);
  assert.equal(await page.inputValue(box), question);
  assert.equal(await page.locator('.toast-item').count(), 0);
  assert.equal(await hashOf(page), '#/chat');
  const since = other.fake.requests.slice(asked).filter((r) => /conversations\//.test(r));
  assert.deepEqual(since, [], 'the new site is asked for the other’s conversation');
  assert.equal(here.fake.requests.filter((r) => /messages/.test(r)).length, 0, 'asked of the site left');
  // Sent again, it is the new site's.
  await page.press(box, 'Enter');
  await page.waitForSelector('#crumbs :has-text("oven"), .msg.user:has-text("oven")', { timeout: 5000 });
  assert.equal(other.fake.requests.filter((r) => /POST .*messages/.test(r)).length, 1);
});

test('a question waiting for a linked conversation goes back to the box, unsent, as the site is switched (#610, #617)', async (t) => {
  const { page, here, other, go, switchTo } = await twoSites(t, 'help');
  const box = '#composer [name=q]';
  const talk = await here.post('/copilot/conversations', {});
  const list = await holdAnswer(t, page, '/copilot/conversations');
  await go(`#/chat?conversation=${talk.id}`);
  await list.taken();
  await page.fill(box, 'And the oil?');
  await page.press(box, 'Enter');
  await page.waitForSelector(`${box}:disabled, ${box}[readonly]`);
  await switchTo('Plant 2');
  await page.waitForSelector('[data-conversations]');
  list.deliver();
  await settled(page);
  assert.equal(await page.inputValue(box), 'And the oil?');
  assert.equal(await page.isEnabled(box), true);
  assert.equal(await page.locator('.toast-item').count(), 0);
  assert.equal(await hashOf(page), '#/chat');
  for (const s of [here, other])
    assert.equal(s.fake.requests.filter((r) => /POST .*messages/.test(r)).length, 0, 'asked');
});
