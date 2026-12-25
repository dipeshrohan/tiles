// Layout shift on load (U2.04) of Plant and Shopfloor with a plant in them (#654): a line of machines, a
// machine with its signals, warnings and timeline, from the API and as the sample site. The other pages'
// site (pages.js) has no plant model, where these two are almost empty. Run with `npm run test:perf`.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createFakeApi } from '../fake-api.js';
import { seedPlant } from '../print-seed.js';
import { browser, httpBase, MAX_CLS, ROLES, SIZES, shiftOnLoad, startBrowser, stopBrowser } from './shift.js';

before(startBrowser);
after(stopBrowser);

const measured = (over, where, { cls, shifts }) => {
  if (process.env.TILES_CLS_REPORT) console.log(`${where}: ${cls.toFixed(3)}`);
  if (cls > MAX_CLS)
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
          // The signals last: what wears isn't known until the prediction names it.
          measured(
            over,
            `plant/cell-dc01 as ${role} at ${size.width}×${size.height}, its signals last`,
            await shiftOnLoad(apiUrl, 'plant/cell-dc01', size, { later: [[/\/signals$/, 1500]] }),
          );
        }
      }),
    );
    assert.deepEqual(over.sort(), []);
  },
);

test(
  `the sample’s Plant and Shopfloor shift at most ${MAX_CLS}, in English and German (#654)`,
  { timeout: 8 * 60_000 },
  async () => {
    const over = [];
    await Promise.all(
      ['plant', 'plant/line-2', 'plant/dc-03', 'plant/tp-01', 'shopfloor'].map(async (route) => {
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
