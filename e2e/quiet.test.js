// The wait for a quiet network (quiet.js) itself; that it waits for a page's late requests is in
// perf/layout-shift-sites.test.js.

import { test, before, after, mock } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { chromium } from 'playwright';
import { quiet, quietOf, track } from './quiet.js';

let browser;
before(async () => {
  browser = await chromium.launch();
});
after(async () => {
  await browser?.close();
});

const SITE = 'http://quiet.example.com';

// What is answered in a way of its own; `/never` is not answered, everything else is.
const ANSWERS = {
  '/none': { status: 204 },
  '/file': { headers: { 'content-disposition': 'attachment; filename=a.txt' }, body: 'a' },
};

// A page at SITE.
async function open() {
  const page = await browser.newPage();
  await page.route(`${SITE}/**`, async (r) => {
    const { pathname } = new URL(r.request().url());
    if (pathname === '/broken') await r.abort();
    else if (pathname !== '/never')
      await r.fulfill(ANSWERS[pathname] ?? { contentType: 'text/html', body: '<p>Hi</p>' });
  });
  return page;
}

// Asks for `/never`, and comes back once the browser has.
async function askNever(page) {
  const asked = page.waitForRequest(`${SITE}/never`);
  await page.evaluate(() => void fetch('/never').catch(() => {}));
  await asked;
}

const STILL_WAITING = /not quiet in \d+ ms, 1 requests without[^]*\/never asked/;

test('a request left behind by a reload or another address is not waited for', async () => {
  const page = await open();
  const wait = quietOf(page, 'the page', 5000);
  await page.goto(SITE);
  for (const leave of [() => page.reload(), () => page.goto(`${SITE}/other`)]) {
    const asked = page.waitForRequest(`${SITE}/never`);
    await page.evaluate(() => void fetch('/never').catch(() => {}));
    await asked;
    await leave();
    await wait();
  }
  await page.close();
});

test('it waits though the test holds Node’s Date still, and needs a tracked page', async (t) => {
  mock.timers.enable({ apis: ['Date'], now: 0 });
  t.after(() => mock.timers.reset());
  const page = await open();
  assert.throws(() => quiet(page), /needs a page given to track/);
  track(page, 1000);
  await page.goto(SITE);
  await quiet(page);
  await page.evaluate(() => void fetch('/never').catch(() => {}));
  await assert.rejects(quiet(page), /not quiet in 1000 ms, 1 requests without[^]*\/never asked/);
  await page.close();
});

test('half a second passes from the call, also on a page that has long been quiet', async () => {
  const page = await open();
  track(page);
  await page.goto(SITE);
  await quiet(page);
  await new Promise((resolve) => setTimeout(resolve, 700));
  // Something the test did not see coming, 300 ms after it asks for quiet.
  await page.evaluate(() => void setTimeout(() => void fetch('/late'), 300));
  let late;
  page.on('requestfinished', (q) => {
    if (q.url().endsWith('/late')) late = performance.now();
  });
  const began = performance.now();
  await quiet(page);
  assert.ok(late, 'the late request was waited for');
  // Less a little for the timers: half a second from the call alone would leave about 200 ms here.
  assert.ok(performance.now() - late >= 450, 'half a second passes after the late request too');
  assert.ok(performance.now() - began >= 500);
  const again = performance.now();
  await quiet(page);
  assert.ok(performance.now() - again >= 500, 'asked a second time, it waits again');
  await page.close();
});

test('the time limit counts from the call, not from when the page was made', async () => {
  const page = await open();
  track(page, 1500);
  await page.goto(SITE);
  await new Promise((resolve) => setTimeout(resolve, 1600));
  await quiet(page);
  await page.close();
});

// The order a browser sends them in once in a while: the page being left asks for more after the new one
// is answered, before the new one takes its place. Played by hand, as no browser can be told to.
test('what a page asks for while it is being replaced is not waited for; what comes after is', async () => {
  const main = {};
  const request = (path, navigation = false) => ({
    method: () => 'GET',
    url: () => `${SITE}${path}`,
    isNavigationRequest: () => navigation,
    frame: () => main,
  });
  const play = (most) => {
    const page = Object.assign(new EventEmitter(), { mainFrame: () => main, evaluate: async () => true });
    const wait = quietOf(page, 'the page', most);
    const next = request('/next', true);
    page.emit('request', next);
    page.emit('response', { request: () => next, status: () => 200, headers: () => ({}) });
    return { page, next, wait };
  };
  const left = play(5000);
  left.page.emit('request', request('/late'));
  left.page.emit('framenavigated', main);
  left.page.emit('requestfinished', left.next);
  await left.wait();

  // The new page's own request is waited for, also when its address changes after the #.
  const arrived = play(1500);
  arrived.page.emit('framenavigated', main);
  arrived.page.emit('requestfinished', arrived.next);
  arrived.page.emit('request', request('/never'));
  arrived.page.emit('framenavigated', main);
  await assert.rejects(arrived.wait(), STILL_WAITING);

  // A download the browser guessed by its type: the page stays, and so does what it asks for.
  const download = play(1500);
  download.page.emit('requestfailed', download.next);
  download.page.emit('request', request('/never'));
  download.page.emit('framenavigated', main);
  await assert.rejects(download.wait(), STILL_WAITING);
});

test('a request that fails is not waited for', async () => {
  const page = await open();
  track(page, 5000);
  await page.goto(SITE);
  await page.evaluate(() => fetch('/broken').catch(() => {}));
  await quiet(page);
  await page.close();
});

test('another answer, or a frame gone to another address, drops no request', async () => {
  const page = await open();
  track(page, 1500);
  await page.goto(SITE);
  await askNever(page);
  await page.evaluate(() => fetch('/other'));
  await page.evaluate(
    () =>
      new Promise((resolve) => {
        const frame = document.createElement('iframe');
        frame.onload = resolve;
        frame.src = '/frame';
        document.body.append(frame);
      }),
  );
  await assert.rejects(quiet(page), STILL_WAITING);
  await page.close();
});

test('an answer that leaves the page where it is drops no request', async () => {
  for (const path of ['/none', '/file']) {
    const page = await open();
    track(page, 1500);
    await page.goto(SITE);
    await askNever(page);
    const answered = page.waitForResponse(`${SITE}${path}`);
    await page.evaluate((to) => void (location.href = to), path);
    await answered;
    await assert.rejects(quiet(page), STILL_WAITING, path);
    await page.close();
  }
});
