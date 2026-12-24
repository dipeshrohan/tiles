// After an update, one Reload shows the new version, also behind a cache that has browsers keep scripts
// and styles for an hour whatever Tiles' server says (#640); and what the browser asks for again when
// nothing changed. Run with `npm run test:e2e`.

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { chromium } from 'playwright';
import { stamp } from '../scripts/index-html.js';
import { beside, digest } from '../scripts/pages.js';
import { createTilesServer } from '../server.js';

let browser;
before(async () => (browser = await chromium.launch()));
after(() => browser?.close());

const read = (file) => readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');

// Tiles as it was before the update: every file another than now, each marked in what it does, and
// index.html and the bundle naming them as the build of that version would have.
function beforeUpdate() {
  const files = {
    'css/styles.css': `${read('css/styles.css')}\n:root { --version: old; }\n`,
    'js/messages-en.js': `${read('js/messages-en.js')}\nwindow.oldFiles = ['messages-en'];\n`,
  };
  let bundle = `${read('js/tiles.bundle.js')}\nwindow.oldFiles.push('bundle');\n`;
  for (const name of Object.keys(beside('js'))) {
    const file = `js/${name}.js`;
    files[file] ??= `${read(file)}\nwindow.oldFiles.push('${name}');\n`;
    bundle = bundle.replaceAll(digest(read(file)), digest(files[file]));
  }
  // A page's own file says its build, which the bundle compares.
  const styleguide = 'js/page-styleguide.js';
  const [, build] = /\{ build: '(\w+)'/.exec(read(styleguide));
  const oldBuild = digest('old');
  files[styleguide] = `${read(styleguide).replace(build, oldBuild)}\nwindow.oldFiles.push('page-styleguide');\n`;
  files['js/tiles.bundle.js'] = bundle.replaceAll(build, oldBuild);
  files['index.html'] = stamp(read('index.html'), (file) => files[file]);
  return files;
}

// Tiles behind a cache: `state.old` has it serve the version before the update. The page itself is
// passed on as Tiles sends it; scripts and styles are kept for an hour.
async function behindCache(t) {
  const old = beforeUpdate();
  const state = { old: true, asked: [] };
  const tiles = createTilesServer();
  const cache = createServer((req, res) => {
    const file = new URL(req.url, 'http://x').pathname.slice(1) || 'index.html';
    if (/\.(js|css)$/.test(file)) {
      state.asked.push(file);
      const writeHead = res.writeHead.bind(res);
      res.writeHead = (status, headers) => writeHead(status, { ...headers, 'cache-control': 'max-age=3600' });
    }
    if (!state.old || !old[file]) return tiles.emit('request', req, res);
    const type = { js: 'text/javascript', css: 'text/css', html: 'text/html' }[file.split('.').pop()];
    res.writeHead(200, {
      'content-type': `${type}; charset=utf-8`,
      ...(file === 'index.html' ? { 'cache-control': 'no-cache' } : {}),
    });
    return res.end(old[file]);
  });
  await new Promise((done) => cache.listen(0, '127.0.0.1', done));
  t.after(() => (cache.closeAllConnections(), cache.close()));
  return { state, base: `http://127.0.0.1:${cache.address().port}/` };
}

async function openPage(t) {
  const page = await browser.newPage({ reducedMotion: 'reduce' });
  t.after(() => page.close());
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  return { page, errors };
}

// What Tiles loads: the page in German, a page with a file of its own, the help and the glossary's definitions.
async function loadAll(page) {
  await page.waitForSelector('#view h1:has-text("Glossar")');
  await page.waitForFunction(() => window.tilesGlossary);
  await page.evaluate(() => (location.hash = '#/styleguide'));
  await page.waitForSelector('#view h1:has-text("Styleguide")');
  await page.waitForFunction(
    () =>
      window.tilesPages?.styleguide &&
      !document.querySelector('#view > [data-page-loading], #view [role=main] [data-page-loading]'),
  );
  await page.evaluate(() => (location.hash = '#/glossary'));
  await page.waitForSelector('#view h1:has-text("Glossar")');
  await page.click('#help-open');
  await page.waitForFunction(() => window.tilesHelp && window.TILES_MESSAGES.de);
}
const version = (page) =>
  page.evaluate(() => ({
    css: getComputedStyle(document.documentElement).getPropertyValue('--version'),
    js: [...(window.oldFiles ?? [])].sort(),
  }));

test('after an update behind a cache that keeps scripts and styles for an hour, one Reload shows the new version (#640)', async (t) => {
  const { state, base } = await behindCache(t);
  const { page, errors } = await openPage(t);
  await page.goto(`${base}?lang=de#/glossary`);
  await loadAll(page);
  assert.deepEqual(await version(page), {
    css: 'old',
    js: ['bundle', 'glossary-data', 'help-data', 'messages-de', 'messages-en', 'page-styleguide'],
  });
  // The cache works: with no update, a Reload asks for none of them.
  state.asked = [];
  await page.reload();
  await loadAll(page);
  assert.deepEqual(state.asked, []);
  // Updated: one Reload, and nothing of the old version is left.
  state.old = false;
  await page.reload();
  await loadAll(page);
  assert.deepEqual(await version(page), { css: '', js: [] });
  assert.deepEqual(errors, []);
});

test('Tiles’ own server: nothing changed is sent again, and an update shows at the next visit (#640)', async (t) => {
  const tiles = createTilesServer();
  await new Promise((done) => tiles.listen(0, '127.0.0.1', done));
  t.after(() => (tiles.closeAllConnections(), tiles.close()));
  const base = `http://127.0.0.1:${tiles.address().port}/`;
  const answers = [];
  tiles.on('request', (req, res) =>
    res.on('finish', () => answers.push(`${res.statusCode} ${new URL(req.url, base).pathname}`)),
  );
  const { page, errors } = await openPage(t);
  await page.goto(`${base}?lang=en#/glossary`);
  await page.waitForFunction(() => window.tilesGlossary);
  assert.ok(answers.includes('200 /') && answers.includes('200 /js/tiles.bundle.js'), answers.join(', '));
  answers.length = 0;
  await page.goto('about:blank');
  await page.goto(`${base}?lang=en#/glossary`); // visited again, not reloaded
  await page.waitForFunction(() => window.tilesGlossary);
  assert.deepEqual(
    answers.filter((a) => !a.startsWith('304 ')),
    [],
  );
  assert.ok(answers.includes('304 /'), answers.join(', '));
  assert.deepEqual(errors, []);
});
