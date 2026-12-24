// Layout shift on load (U2.04): every page, opened in a fresh tab with the API's data on its way
// (the fake API's GETs answered late, as a busy site's are), holds its shape while it loads: what
// arrives takes the place its skeleton kept, so nothing on screen jumps. Cumulative Layout Shift is
// summed over the whole load (every shift without input, not only the worst window) and must stay
// at or below MAX_CLS at three desktop sizes, a tablet and a phone, for a viewer, an engineer and an
// admin (the pages differ by role). The healthy pages measure at most about 0.014; 0.02 catches a
// skeleton that lost its shape (#585's planted bugs: 0.029 to 0.121). The pages are dealt to
// this file and the ones numbered after it (pages.js); sites with little on them are in
// layout-shift-sites.test.js. Run with
// `npm run test:perf` (CI's Performance budget job): layout shift is a web vital.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { guard, PAGES, pagesOf, PARTS } from './pages.js';

test('every page is measured', () => {
  const views = join(import.meta.dirname, '../../js/views');
  const ids = readdirSync(views)
    .flatMap((f) => [...readFileSync(join(views, f), 'utf8').matchAll(/^ {2}id: '([\w-]+)',$/gm)].map((m) => m[1]))
    .map((id) => (id === 'home' ? '' : id));
  assert.deepEqual(
    ids.filter((id) => !PAGES.includes(id)),
    [],
  );
  // Each part has its file, and calls for its own pages.
  const parts = Array.from({ length: PARTS }, (_, i) => i + 1);
  for (const part of parts)
    assert.match(
      readFileSync(join(import.meta.dirname, `layout-shift-${part}.test.js`), 'utf8'),
      new RegExp(`^guard\\(${part}\\);$`, 'm'),
    );
  assert.deepEqual(parts.flatMap(pagesOf).sort(), [...PAGES].sort());
});

guard(1);
