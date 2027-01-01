// Putting the scroll back while the site is awaited (#626, js/lib/url-state.ts), in a real browser:
// url-state.ts is loaded on its own (with store.ts, which it uses), with a clock the test moves. The app itself is in scroll-back.test.js.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { chromium } from 'playwright';
import { createTilesServer } from '../server.js';

// Both modules as one script: store.ts, which url-state.ts keeps positions with, first.
const source = ['store', 'url-state']
  .map((name) =>
    stripTypeScriptTypes(readFileSync(new URL(`../js/lib/${name}.ts`, import.meta.url), 'utf8'))
      .replace(/^import .*$/gm, '')
      .replace(/^export /gm, ''),
  )
  .join('\n');

let browser;
let server;
let base;
before(async () => {
  server = createTilesServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${server.address().port}/`;
  browser = await chromium.launch();
});
after(async () => {
  await browser?.close();
  server?.close();
});

// A real frame has passed, the page's own observers told of it: sizes are watched on frames, which the
// test's clock doesn't move.
const framed = (page) =>
  page.evaluate(
    () =>
      new Promise((done) => {
        const seen = new ResizeObserver(() => {
          seen.disconnect();
          done();
        });
        seen.observe(document.body);
      }),
  );

// A page 5,000 px long, reloaded where it was scrolled to 700, its site not there yet: `site(ok)`
// answers it.
async function reloaded(t) {
  const page = await browser.newPage({ viewport: { width: 800, height: 600 } });
  t.after(() => page.close());
  // An address of ours (session storage needs one), its page ours too.
  await page.route(base, (r) =>
    r.fulfill({
      contentType: 'text/html',
      body: '<!doctype html><main id="view"><p id="late"></p><div style="height: 5000px"></div></main>',
    }),
  );
  await page.clock.install();
  await page.goto(base);
  await page.evaluate(() => {
    history.replaceState({ key: 'here' }, '');
    sessionStorage.setItem('tiles:scroll', JSON.stringify({ here: { y: 700 } }));
  });
  await page.reload();
  await page.clock.pauseAt(new Date(Date.now() + 3_600_000));
  await page.addScriptTag({
    content: `${source}
      watchScroll();
      scrollToSaved(new Promise((yes, no) => (window.site = (ok) => (ok ? yes() : no(new Error('refused'))))));`,
  });
  await framed(page);
  const at = () => page.evaluate(() => scrollY);
  const holding = () => page.evaluate(() => document.documentElement.hasAttribute('data-restoring'));
  assert.deepEqual([await at(), await holding()], [700, true]);
  // What comes above, as the site's data does.
  const grow = async () => {
    await page.evaluate(() => {
      document.getElementById('late').style.height = '300px';
      scrollTo(0, 400); // moved by it, as a browser may
      document.getElementById('late').append('data');
    });
    await framed(page);
  };
  const answer = (ok) => page.evaluate((ok) => window.site(ok), ok);
  return { page, at, holding, grow, answer };
}

test('the page is held until its site is there, however long that takes (#626)', async (t) => {
  const { page, at, holding, grow, answer } = await reloaded(t);
  await page.clock.runFor(20_000);
  assert.equal(await holding(), true, 'let go before the site was there');
  await grow();
  assert.equal(await at(), 700, 'moved by what came late');
  await answer(true);
  await page.clock.runFor(500);
  assert.equal(await holding(), true, 'let go as the site came: its data is drawn after');
  await page.clock.runFor(200);
  assert.equal(await holding(), false, 'held once nothing changes');
});

test('a site that fails to load ends the hold as well (#626)', async (t) => {
  const { page, at, holding, answer } = await reloaded(t);
  await answer(false);
  await page.clock.runFor(3100);
  assert.equal(await holding(), false, 'held for ever');
  assert.equal(await at(), 700);
});

test('taken over by the person, the site coming neither holds the page again nor ends a later hold (#626)', async (t) => {
  const { page, at, holding, grow, answer } = await reloaded(t);
  await page.keyboard.press('Shift');
  assert.equal(await holding(), false);
  await grow();
  await answer(true);
  await page.clock.runFor(100);
  assert.deepEqual([await at(), await holding()], [400, false]);
  // Another place reached meanwhile, still loading: held for its own 3 seconds, not the first one's.
  await page.clock.runFor(2000);
  await page.evaluate(() => {
    document.getElementById('late').className = 'loading';
    window.scrollToSaved();
  });
  await page.clock.runFor(1500);
  assert.equal(await holding(), true, 'ended by the count of the place before');
  await page.clock.runFor(1600);
  assert.equal(await holding(), false);
});

test('a site that comes while a later place is held starts no count of its own (#626)', async (t) => {
  const { page, holding, answer } = await reloaded(t);
  const go = () => page.evaluate(() => window.scrollToSaved());
  await page.evaluate(() => (document.getElementById('late').className = 'loading'));
  await page.keyboard.press('Shift');
  await go(); // held before the site has answered
  await answer(true);
  await page.clock.runFor(2000);
  assert.equal(await holding(), true);
  // A count started by the answer would end 3 seconds after it: in the middle of this one's.
  await go();
  await page.clock.runFor(1500);
  assert.equal(await holding(), true, 'ended by a count the site started for a place left');
  await page.clock.runFor(1600);
  assert.equal(await holding(), false);
});
