import { test } from 'vitest';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { committedBundle, freshBuild } from '../scripts/check-bundle.js';
import { stamp } from '../scripts/index-html.js';
import { beside, digest } from '../scripts/pages.js';

const read = (file) => readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');

test('the committed bundle and index.html match a fresh build of the sources', async () => {
  const [bundle, index] = await freshBuild(['tiles.bundle.js', 'index.html']);
  assert.ok(committedBundle() === bundle, 'js/tiles.bundle.js is stale: run `npm run build`');
  assert.equal(read('index.html'), index, 'index.html is stale: run `npm run build`');
}, 30_000);

test('bundle is a classic script, safe to load from file://', () => {
  const code = committedBundle();
  assert.doesNotMatch(code, /^\s*(import|export)\s/m);
});

test('index.html loads the classic bundle, not a module script', () => {
  const html = read('index.html');
  assert.match(html, /<script src="js\/tiles\.bundle\.js\?v=[0-9a-f]{12}" defer><\/script>/);
  assert.doesNotMatch(html, /type="module"/);
});

test('every file index.html and the bundle load is named with its build (#640)', () => {
  const html = read('index.html');
  const own = [...html.matchAll(/(?:src|href)="((?:js|css)\/[^"]*)"/g)].map((m) => m[1]);
  assert.deepEqual(
    own,
    ['css/styles.css', 'js/messages-en.js', 'js/tiles.bundle.js'].map((file) => `${file}?v=${digest(read(file))}`),
  );
  for (const [name, file] of Object.entries(beside('js')))
    assert.ok(committedBundle().includes(digest(readFileSync(file, 'utf8'))), `${name}: run \`npm run build\``);
  // Files the app adds are asked for by fileUrl (js/lib/help.ts), which adds the build.
  for (const file of ['js/lib/help.ts', 'js/lib/glossary.ts', 'js/lib/language.ts'])
    assert.doesNotMatch(read(file).replace(/^\s*\/\/.*$/gm, ''), /js\/[\w-]+\.js['"`]/, file);
});

test('a build is of what is in the file: the same again, another once it changes', () => {
  const page = '<link rel="stylesheet" href="css/styles.css" /><script src="js/a.js?v=0"></script><a href="#/">';
  const files = { 'css/styles.css': 'a{}', 'js/a.js': '1' };
  const made = stamp(page, (file) => files[file]);
  assert.equal(
    made,
    `<link rel="stylesheet" href="css/styles.css?v=${digest('a{}')}" /><script src="js/a.js?v=${digest('1')}"></script><a href="#/">`,
  );
  assert.equal(
    stamp(made, (file) => files[file]),
    made,
  );
  files['js/a.js'] = '2';
  assert.notEqual(
    stamp(made, (file) => files[file]),
    made,
  );
});
