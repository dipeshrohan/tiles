// The browser tests wait for a quiet network with e2e/quiet.js: Playwright's network-idle wait can hang on
// a slow machine, and returns at once when asked a second time on a page (#686).

import { test, expect } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const IDLE = /(['"`])networkidle[02]?\1/;
const E2E = join(import.meta.dirname, '../e2e');

test('no browser test or script waits with Playwright’s network-idle', () => {
  expect(IDLE.test("await page.waitForLoadState('networkidle');")).toBe(true);
  expect(IDLE.test('await page.goto(url, { waitUntil: "networkidle" });')).toBe(true);
  expect(IDLE.test("await page.goto(url, { waitUntil: 'networkidle0' });")).toBe(true);
  expect(IDLE.test('await page.waitForNavigation({ waitUntil: `networkidle2` });')).toBe(true);
  const files = [E2E, join(import.meta.dirname, '../scripts')].flatMap((dir) =>
    readdirSync(dir, { recursive: true })
      .filter((f) => /\.[cm]?[jt]s$/.test(f))
      .map((f) => join(dir, f)),
  );
  expect(files).toContain(join(E2E, 'perf/shift.js'));
  expect(files.filter((f) => IDLE.test(readFileSync(f, 'utf8')))).toEqual([]);
});
