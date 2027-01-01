// Layout shift on load (U2.04) of Plant and Shopfloor with a plant in them (#654): a line of machines, a
// machine with its signals, warnings and timeline, from the API and as the sample site. The other pages'
// site (pages.js) has no plant model, where these two are almost empty. Run with `npm run test:perf`.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createFakeApi } from '../fake-api.js';
import { seedPlant } from '../print-seed.js';
import { browser, httpBase, MAX_CLS, ROLES, SIZES, shiftOnLoad, startBrowser, stopBrowser, useFont } from './shift.js';

before(startBrowser);
after(stopBrowser);

const measured = (over, where, { cls, shifts }, limit = MAX_CLS) => {
  if (process.env.TILES_CLS_REPORT) console.log(`${where}: ${cls.toFixed(3)}`);
  if (cls > limit)
    over.push(
      `${where}: ${cls.toFixed(3)} (${shifts
        .filter((s) => s.value >= 0.002)
        .map((s) => `${s.value.toFixed(3)}: ${s.moved.join(', ')}`)
        .join('; ')})`,
    );
};

test(
  `a filled Plant and Shopfloor shift at most ${MAX_CLS} from a slow API, in any role (#654)`,
  { timeout: 8 * 60_000 },
  async (t) => {
    const over = [];
    await Promise.all(
      ROLES.map(async (role) => {
        const fake = createFakeApi({ roles: { 'demo@example.com': role } });
        const apiUrl = await fake.listen();
        t.after(() => fake.close());
        seedPlant(fake);
        for (const size of SIZES) {
          for (const route of ['plant', 'plant/line-hpdc', 'plant/cell-dc01', 'shopfloor'])
            measured(
              over,
              `${route} as ${role} at ${size.width}×${size.height}`,
              await shiftOnLoad(apiUrl, route, size),
            );
          // The parts' answers one after another, the first card's last.
          for (const route of ['plant/line-hpdc', 'plant/cell-dc01'])
            measured(
              over,
              `${route} as ${role} at ${size.width}×${size.height}, one after another`,
              await shiftOnLoad(apiUrl, route, size, {
                later: [
                  [/\/timeline$/, 200],
                  [/\/remaining-life$/, 500],
                  [/\/coverage$/, 800],
                  [/\/detectors$/, 1100],
                ],
              }),
            );
        }
      }),
    );
    assert.deepEqual(over.sort(), []);
  },
);

const LONG_WORD = 'Warmkammerdruckgussmaschinenschließeinheitsüberwachungssteuerung';
test('a name of one long word breaks, and leaves the search and the buttons on the screen (#654)', async (t) => {
  const fake = createFakeApi();
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  seedPlant(fake, { name: LONG_WORD });
  for (const width of [320, 390, 768, 1279, 1280, 1440]) {
    const page = await browser.newPage({ viewport: { width, height: 720 }, bypassCSP: true });
    await useFont(page);
    await page.goto(`${httpBase}?api=${encodeURIComponent(apiUrl)}#/plant/cell-dc01`);
    await page.waitForSelector('.plant-sheet');
    const { x, width: w } = await page.locator('.page-head a:text-is("Past jobs")').boundingBox();
    assert.ok(x + w <= width, `${x + w} at ${width} px`);
    // Where it is read: in the top bar, or on the page when the bar hasn't the room.
    const title = await page
      .locator('body.name-on-page #view h1, body:not(.name-on-page) #crumbs li:last-child b')
      .evaluate((h) => [h.scrollWidth, h.clientWidth]);
    assert.ok(title[0] <= title[1], `the name at ${width} px: ${title}`);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, `${width} px`);
    await page.close();
  }
});

test('a long name is whole in the top bar, on a phone too, and never pushes the page down (#654, #687)', async (t) => {
  const fake = createFakeApi();
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  seedPlant(fake);
  for (const width of [320, 390, 768, 900, 1280, 1600])
    for (const lang of ['en', 'de']) {
      const page = await browser.newPage({ viewport: { width, height: 720 }, bypassCSP: true });
      await useFont(page);
      await page.goto(`${httpBase}?api=${encodeURIComponent(apiUrl)}&lang=${lang}#/plant/cell-dc01`);
      await page.waitForSelector('.plant-sheet');
      await page.waitForTimeout(100);
      const at = `${width} px in ${lang}`;
      const name = await page.locator('#crumbs li:last-child b').evaluate((b) => {
        const text = document.createRange();
        text.selectNodeContents(b);
        const [words, box] = [text.getBoundingClientRect(), b.getBoundingClientRect()];
        const bar = document.querySelector('.topbar').getBoundingClientRect();
        return {
          says: b.textContent,
          whole: words.width <= box.width + 0.1 && b.scrollHeight <= b.clientHeight + 1,
          inBar: box.top >= bar.top && box.bottom <= bar.bottom,
        };
      });
      const phone = width <= 640; // the bar has the page's title, its heading the name
      const bar = lang === 'de' ? 'Werk' : 'Plant';
      assert.deepEqual(
        name,
        { says: phone ? bar : 'Cold-chamber die-casting machine DC-01', whole: true, inBar: true },
        at,
      );
      // Its heading is there to read and to focus, and takes no room beside one in the bar; the search keeps its width.
      const heading = await page.locator('#view h1').boundingBox();
      assert.ok(phone ? heading.height > 20 && heading.width > 200 : heading.height <= 1, at);
      if (width >= 1280) assert.equal((await page.locator('.plant-search').boundingBox()).width, 280, at);
      // One control of the bar is as large as with a short name.
      for (const id of ['#inbox-open', '#help-open'])
        assert.ok((await page.locator(id).boundingBox()).width >= 34, `${id} at ${at}`);
      await page.close();
    }
});

// The head's search and buttons stay beside the name, or move the page as it arrives: one that only just fits, one
// of two lines, a German word that can't break, at the widths around the one where they go under it.
test(
  `a machine’s page shifts at most ${MAX_CLS} whatever its name and the width, in English and German (#654)`,
  { timeout: 8 * 60_000 },
  async (t) => {
    const over = [];
    const names = [
      'Cold-chamber die-casting machine DC-01',
      'Cold-chamber die-casting machine DC-01 with vacuum',
      'Cold-chamber die-casting machine DC-01 with vacuum and trim press, hall 2 north',
      'Warmkammerdruckgussmaschinenschließeinheit DC-01',
      LONG_WORD,
    ];
    await Promise.all(
      names.map(async (name) => {
        const fake = createFakeApi();
        const apiUrl = await fake.listen();
        t.after(() => fake.close());
        seedPlant(fake, { name });
        for (const width of [1279, 1280, 1281, 1366, 1920])
          for (const lang of ['en', 'de'])
            measured(
              over,
              `“${name}” in ${lang} at ${width}`,
              await shiftOnLoad(apiUrl, 'plant/cell-dc01', { width, height: 720 }, { lang }),
            );
      }),
    );
    assert.deepEqual(over.sort(), []);
  },
);

test(
  `the sample’s Plant, Shopfloor, jobs, work orders, batch tables, Insights and Warning performance shift at most ${MAX_CLS}, in English and German (#654)`,
  { timeout: 8 * 60_000 },
  async () => {
    const over = [];
    await Promise.all(
      [
        ...['plant', 'plant/line-2', 'plant/dc-03', 'plant/tp-01', 'shopfloor', 'maintenance', 'work-orders'],
        ...['correlate', 'correlate?dataset=cedf9f5436c0', 'insights', 'performance'], // DC-01's shots
      ].map(async (route) => {
        for (const size of SIZES)
          for (const lang of ['en', 'de'])
            measured(
              over,
              `${route} in ${lang} at ${size.width}×${size.height}`,
              await shiftOnLoad('', route, size, { lang }),
            );
      }),
    );
    assert.deepEqual(over.sort(), []);
  },
);

// What was known stands until this visit's answers come, without saying that all is well: the words that come and
// go do so in place.
test(
  `Plant and Shopfloor come back to shift at most ${MAX_CLS}, with warnings open and with none (#654)`,
  { timeout: 8 * 60_000 },
  async (t) => {
    const over = [];
    await Promise.all(
      [false, true].map(async (clear) => {
        const fake = createFakeApi();
        const apiUrl = await fake.listen();
        t.after(() => fake.close());
        seedPlant(fake);
        if (clear) {
          const [site] = await (await fetch(`${apiUrl}/sites`)).json();
          const at = `${apiUrl}/sites/${site.id}/warnings`;
          for (const w of await (await fetch(`${at}?status=unresolved&limit=100`)).json())
            await fetch(`${at}/${w.id}/resolve`, {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ outcome: 'unknown' }),
            });
          assert.deepEqual(await (await fetch(`${at}?status=unresolved`)).json(), []);
        }
        fake.setDetectors(
          [1, 2, 3].map((i) => ({ name: `d${i}`, signal_tag: 'x', on_asset: `DC-0${i}`, enabled: true })),
        );
        await Promise.all(
          SIZES.map(async (size) => {
            for (const lang of ['en', 'de'])
              for (const route of ['shopfloor', 'plant', 'plant/line-hpdc', 'plant/cell-dc02'])
                for (const last of [/\/warnings$/, /\/(signals|detectors)$/])
                  measured(
                    over,
                    `${route} in ${lang} at ${size.width}×${size.height}, ${clear ? 'all clear' : 'warnings open'}, ${last} last`,
                    await shiftOnLoad(apiUrl, route, size, { lang, from: 'help', again: true, later: [[last, 500]] }),
                  );
          }),
        );
      }),
    );
    assert.deepEqual(over.sort(), []);
  },
);

// The first time in a tab, how many warnings a place has isn't known until they come, 700 ms after the rest or
// 600 ms after a page nothing announced: one row is held, up to three and a button come (before #654's
// "Show all", every one: 0.43). Held here where that leaves it; everything else is under MAX_CLS.
const FIRST_ROWS = 0.15;
const FIRST_VISIT = 0.25; // as is what wears
const REFUSED = 0.11; // the card of open warnings says so in a line or two, on its own after the rest

test(
  'Plant holds still when one answer is late or refused, and when come to from another page (#654)',
  { timeout: 9 * 60_000 },
  async (t) => {
    const over = [];
    await Promise.all(
      SIZES.map(async (size) => {
        const fake = createFakeApi();
        const apiUrl = await fake.listen();
        t.after(() => fake.close());
        seedPlant(fake);
        const at = async (route, how, options, limit) =>
          measured(
            over,
            `${route} at ${size.width}×${size.height}, ${how}`,
            await shiftOnLoad(apiUrl, route, size, options),
            limit,
          );
        // A line, and a machine with one part that wears, as most have.
        for (const route of ['plant/line-hpdc', 'plant/cell-dc02']) {
          await at(route, 'its warnings last', { later: [[/\/warnings$/, 700]] }, FIRST_ROWS);
          for (const path of ['signals', 'detectors', 'warnings']) {
            const its = new RegExp(`/${path}$`);
            await at(route, `${path} refused last`, { fail: its, later: [[its, 700]] }, REFUSED);
          }
          await at(route, 'from Signals, its link pointed at', { from: 'signals', point: true });
          await at(route, 'from Signals, a second time', { from: 'signals', again: true });
        }
        await at('plant/cell-dc02', 'its signals last', { later: [[/\/signals$/, 1500]] });
        // One with four: how many isn't known before the signals are.
        await at('plant/cell-dc01', 'its signals last', { later: [[/\/signals$/, 1500]] }, FIRST_ROWS);
        await at('plant/cell-dc01', 'from Signals, unannounced', { from: 'signals' }, FIRST_VISIT);
        // The room of the title, on a phone (refused with the others, not after them).
        if (size.width < 640) await at('plant/cell-dc01', 'signals refused', { fail: /\/signals$/ });
      }),
    );
    assert.deepEqual(over.sort(), []);
  },
);

// Its timeline held the room of a full one, then said in a line that there is nothing: 0.1 on a tablet (#687).
test(`a machine nothing is connected to shifts at most ${MAX_CLS} (#687)`, async (t) => {
  const fake = createFakeApi({ roles: { 'demo@example.com': 'admin' } });
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  const long = 'Cold-chamber die-casting machine DC-07 with its furnace, spray robot and press';
  fake.commitAs(
    'maria',
    [
      { kind: 'addNode', node: { id: 'dc7', type: 'Machine', label: long, props: {} } },
      { kind: 'addNode', node: { id: 'dc9', type: 'Machine', label: 'DC-09', props: {} } },
    ],
    'Two machines',
  );
  const over = [];
  for (const route of ['plant/dc7', 'plant/dc9'])
    for (const width of [1280, 820, 390])
      measured(over, `${route} at ${width}`, await shiftOnLoad(apiUrl, route, { width, height: 720 }, { lang: 'en' }));
  assert.deepEqual(over, []);
});

test('warnings and names wait for none of the other cards (#654)', async (t) => {
  const fake = createFakeApi();
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  seedPlant(fake);
  const page = await browser.newPage();
  t.after(() => page.close());
  const held = ['coverage', 'remaining-life', 'detectors'].map((p) => fake.holdNext('GET', new RegExp(`/${p}$`)));
  await page.goto(`${httpBase}?api=${encodeURIComponent(apiUrl)}#/plant/line-hpdc`);
  await page.waitForSelector('[data-warnings] .plant-warning');
  assert.equal(await page.locator('.place-card b').first().isVisible(), true);
  assert.equal(await page.locator('[data-coverage] tbody tr').count(), 0); // still on their way
  await page.locator('[data-coverage] [aria-busy=true]').waitFor(); // after its 300 ms
  for (const h of held) h.release();
  await page.waitForSelector('[data-coverage] tbody tr');
});

test('the timeline’s loading shape waits until it is known how many parts wear above it (#654)', async (t) => {
  const fake = createFakeApi();
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  seedPlant(fake);
  const page = await browser.newPage({ viewport: SIZES[1] });
  t.after(() => page.close());
  const hold = async (path) => {
    let release;
    const gate = new Promise((resolve) => (release = resolve));
    await page.route(new RegExp(`/${path}(\\?|$)`), (r) => gate.then(() => r.continue()).catch(() => {}));
    return release;
  };
  const signals = await hold('signals');
  const timeline = await hold('timeline');
  await hold('remaining-life');
  await page.goto(`${httpBase}?api=${encodeURIComponent(apiUrl)}#/plant/cell-dc01`);
  await page.waitForSelector('[data-life] [data-key="unknown"]');
  const card = page.locator('[data-timeline]');
  await card.waitFor({ state: 'attached' });
  assert.equal(await card.isVisible(), false);
  await page.waitForTimeout(500); // the shape shows after 300 ms
  assert.equal(await card.locator('.loading-shapes').isVisible(), false);
  signals();
  await card.waitFor(); // still loading, in its place
  assert.equal(await card.locator('[aria-busy="true"]').count(), 1);
  timeline();
  await card.locator('[aria-busy="true"]').waitFor({ state: 'detached' });
});

test('Coverage holds about the room it takes, and on coming back the room it took (#654)', async (t) => {
  const fake = createFakeApi();
  const apiUrl = await fake.listen();
  t.after(() => fake.close());
  seedPlant(fake);
  for (const size of [SIZES[2], SIZES[4]]) {
    const page = await browser.newPage({ viewport: size, bypassCSP: true, locale: 'de-DE' });
    await useFont(page);
    let open;
    const hold = () => new Promise((resolve) => (open = resolve));
    let gate = hold();
    await page.route(/\/coverage\?/, (r) => gate.then(() => r.continue()).catch(() => {}));
    const height = async (sel) => {
      const card = page.locator(`[data-coverage]:has(${sel})`);
      await card.waitFor();
      return (await card.boundingBox()).height;
    };
    await page.goto(`${httpBase}?api=${encodeURIComponent(apiUrl)}#/plant/line-hpdc`);
    const first = await height('.loading-table');
    open();
    const real = await height('table');
    assert.ok(first > real * 0.8 && first < real * 1.2, `${size.width}: ${first} held for ${real}`);
    gate = hold();
    await page.evaluate(() => (location.hash = '#/help'));
    await page.locator('[data-coverage]').waitFor({ state: 'detached' });
    await page.evaluate(() => (location.hash = '#/plant/line-hpdc'));
    assert.equal(Math.round(await height('.loading-table')), Math.round(real));
    open();
    await page.close();
  }
});
