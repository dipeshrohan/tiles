// Layout shift on load (U2.04) of Warnings and Shopfloor with a plant's warnings in them, in English and
// German (#687): the line of controls over the list took a second row as its count came, and the rows were
// drawn once by their tags and again by their machines. Run with `npm run test:perf`.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createFakeApi } from '../fake-api.js';
import { seedPlant } from '../print-seed.js';
import { MAX_CLS, measured, SIZES, shiftOnLoad, startBrowser, stopBrowser } from './shift.js';

before(startBrowser);
after(stopBrowser);

test(
  `Warnings, one of them open, and Shopfloor shift at most ${MAX_CLS} with a plant in them, in English and German (#687)`,
  { timeout: 8 * 60_000 },
  async (t) => {
    const fake = createFakeApi({ roles: { 'demo@example.com': 'engineer' } });
    const url = await fake.listen();
    t.after(() => fake.close());
    seedPlant(fake, { detectors: 6, events: 12 });
    // No review waits for anyone: in German its count gives the menu's row a second line on a first visit, on every
    // page; the menu has tests of its own (layout-shift-late.test.js).
    fake.reviews.length = 0;
    const over = [];
    const jobs = [];
    const sizes = [...SIZES, { width: 1024, height: 768 }, { width: 820, height: 1180 }, { width: 320, height: 640 }];
    for (const lang of ['en', 'de'])
      for (const size of sizes) {
        const at = `in ${lang} at ${size.width}×${size.height}`;
        const open = `warnings?warning=${fake.warnings[0].id}`;
        for (const [name, route, later] of [
          ['warnings', 'warnings', []],
          // The signals' links, which give a warning its machine, after the list they are asked for with.
          ['warnings, links late,', 'warnings', [[/\/signals$/, 600]]],
          ['a warning', open, []],
          ['shopfloor', 'shopfloor', []],
        ])
          jobs.push(async () => measured(over, `${name} ${at}`, await shiftOnLoad(url, route, size, { lang, later })));
      }
    await Promise.all(
      Array.from({ length: 6 }, async () => {
        for (let job = jobs.shift(); job; job = jobs.shift()) await job();
      }),
    );
    assert.deepEqual(over.sort(), []);
  },
);
