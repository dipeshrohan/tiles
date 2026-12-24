// The pages with a file of their own (js/lib/pages.ts, made by scripts/pages.js).
import { test } from 'vitest';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { freshBuild } from '../scripts/check-bundle.js';
import { fileOf, kit, mixedUp, PAGES, usedBy } from '../scripts/pages.js';

const read = (file) => readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
const files = Object.keys(PAGES).map(fileOf);

test("each page's file is what a fresh build makes, and is of the committed bundle's build", async () => {
  const fresh = await freshBuild(files);
  files.forEach((file, i) => assert.ok(read(`js/${file}`) === fresh[i], `js/${file} is stale: run \`npm run build\``));
  for (const file of files) {
    const build = /build: '([0-9a-f]{12})'/.exec(read(`js/${file}`))?.[1];
    assert.ok(build && read('js/tiles.bundle.js').includes(build), `js/${file} isn't the bundle's`);
  }
}, 30_000);

test("the kit has what the pages' files use, and nothing else", () => {
  const used = new Set(Object.values(PAGES).flatMap(usedBy));
  assert.deepEqual([...used].sort(), [...kit()].sort());
});

test('a name of another module than the kit has it from is refused', () => {
  for (const own of Object.values(PAGES)) assert.deepEqual(mixedUp(own), []);
  assert.deepEqual(mixedUp([], ["import { esc, field } from './dom.ts';"]), ["field of dom.ts (the KIT's is ui.ts's)"]);
});

test('a page file runs nothing of its page until it is asked for', () => {
  for (const id of Object.keys(PAGES)) {
    const window = {};
    new Function('window', read(`js/${fileOf(id)}`))(window); // no DOM and no kit here: it would throw
    assert.deepEqual(Object.keys(window.tilesPages), [id]);
    assert.equal(typeof window.tilesPages[id].make, 'function');
  }
});

test("the web image and its build context have the pages' files", () => {
  assert.match(read('Dockerfile'), /^COPY .*\bjs\/page-\*\.js .*\.\/js\/$/m);
  assert.match(read('.dockerignore'), /^!js\/page-\*\.js$/m);
});
