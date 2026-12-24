import { test } from 'vitest';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { committedBundle, staleFiles } from '../scripts/check-bundle.js';
import { stamp } from '../scripts/index-html.js';
import { beside, digest, fileOf, PAGES } from '../scripts/pages.js';

const read = (file) => readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');

test('the committed bundle and index.html match a fresh build of the sources', async () => {
  assert.deepEqual(await staleFiles(), [], 'stale: run `npm run build`');
}, 30_000);

test('a stale index.html is found, as a stale bundle is', async () => {
  const edited = (stale) => (file) => read(file) + (file === stale ? ' ' : '');
  assert.deepEqual(await staleFiles(edited('index.html')), ['index.html']);
  assert.deepEqual(await staleFiles(edited('js/tiles.bundle.js')), ['js/tiles.bundle.js']);
}, 60_000);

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
  // Each beside its own file's name: `"help-data":"<digest>"`, in whichever quotes the build writes.
  const named = (name) =>
    [...committedBundle().matchAll(new RegExp(`[{,]["'\`]?${name}["'\`]?:["'\`]([0-9a-f]{12})["'\`]`, 'g'))].map(
      (m) => m[1],
    );
  for (const [name, file] of Object.entries(beside('js')))
    assert.deepEqual(named(name), [digest(readFileSync(file, 'utf8'))], `${name}: run \`npm run build\``);
  for (const id of Object.keys(PAGES)) {
    const [, build] = /\{ build: '([0-9a-f]{12})'/.exec(read(`js/${fileOf(id)}`));
    assert.deepEqual(named(id), [build], `${fileOf(id)}: run \`npm run build\``);
  }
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
