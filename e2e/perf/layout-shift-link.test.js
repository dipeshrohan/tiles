// Layout shift on load (U2.04) of a record opened by its link, its list and the record arriving in either
// order or refused. Run with `npm run test:perf`.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createFakeApi } from '../fake-api.js';
import { seed } from './pages.js';
import { MAX_CLS, said, SIZES, shiftOnLoad, startBrowser, stopBrowser } from './shift.js';

before(startBrowser);
after(stopBrowser);

test(
  `The correlation finder opened at a batch table by its link shifts at most ${MAX_CLS} (#653)`,
  { timeout: 5 * 60_000 },
  async (t) => {
    const fake = createFakeApi({ roles: { 'demo@example.com': 'engineer' } });
    const url = await fake.listen();
    t.after(() => fake.close());
    seed(fake);
    const [first] = fake.datasets;
    for (let i = 2; i < 12; i++)
      fake.datasets.push({ ...first, id: `${first.id.slice(0, -2)}${10 + i}`, name: `${first.name} ${i}` });
    const over = [];
    const list = /\/datasets$/;
    const table = /\/datasets\/[^/]+$/;
    // The list and the table in either order, and each refused, first and last.
    for (const [what, options] of Object.entries({
      'both at once': {},
      'the list last': { later: [[list, 1200]] },
      'the table last': { later: [[table, 1200]] },
      'the list refused last': { fail: list, later: [[list, 1200]] },
      'the list refused first': { fail: list, later: [[table, 1200]] },
      'the table refused first': { fail: table, later: [[list, 1200]] },
      'the table refused last': { fail: table, later: [[table, 1200]] },
    }))
      for (const size of SIZES) {
        const found = await shiftOnLoad(url, `correlate?dataset=${first.id}`, size, options);
        if (found.cls > MAX_CLS) over.push(said(`${what}, ${size.width}×${size.height}`, found));
      }
    assert.deepEqual(over, []);
  },
);
