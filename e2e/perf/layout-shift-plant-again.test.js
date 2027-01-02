// Layout shift on load (U2.04) of Plant and Shopfloor come back to, or with an answer late or refused
// (#654), and of the sample site's pages. Opened for the first time: layout-shift-plant.test.js. Run with
// `npm run test:perf`.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createFakeApi } from '../fake-api.js';
import { seedPlant } from '../print-seed.js';
import { MAX_CLS, measured, SIZES, shiftOnLoad, startBrowser, stopBrowser } from './shift.js';

before(startBrowser);
after(stopBrowser);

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
