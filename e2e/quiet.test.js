// The wait for a quiet network (quiet.js) itself; that it waits for a page's late requests is in
// perf/layout-shift-sites.test.js.

import { test, before, after, mock } from 'node:test';
import assert from 'node:assert/strict';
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

// A page at SITE: `/never` is not answered, everything else is.
async function open() {
  const page = await browser.newPage();
  await page.route(`${SITE}/**`, async (r) => {
    if (new URL(r.request().url()).pathname !== '/never')
      await r.fulfill({ contentType: 'text/html', body: '<p>Hi</p>' });
  });
  return page;
}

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
