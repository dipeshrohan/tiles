import { test, beforeAll as before, afterAll as after } from 'vitest';
import assert from 'node:assert/strict';
import { request } from 'node:http';
import { readFileSync } from 'node:fs';
import { brotliDecompressSync, gunzipSync } from 'node:zlib';
import { digest } from '../scripts/pages.js';
import { createTilesServer, encodingFor, securityHeaders } from '../server.js';

let server;
let base;

before(async () => {
  server = createTilesServer();
  await new Promise((resolve) => server.listen(0, resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(() => server.close());

test('serves index.html at the root with an html content type', async () => {
  const res = await fetch(`${base}/`);
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /text\/html/);
  assert.match(await res.text(), /<title>Tiles<\/title>/);
});

test('serves the bundle as javascript', async () => {
  const res = await fetch(`${base}/js/tiles.bundle.js`);
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /javascript/);
});

// The raw response, as the browser gets it (fetch would undo the compression).
function raw(path, acceptEncoding, more = {}) {
  return new Promise((resolve, reject) => {
    const headers = { ...(acceptEncoding === undefined ? {} : { 'accept-encoding': acceptEncoding }), ...more };
    request(`${base}${path}`, { headers }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
    })
      .on('error', reject)
      .end();
  });
}

test('sends text compressed when the browser takes it, the same bytes once undone (U3.07)', async () => {
  const bundle = readFileSync(new URL('../js/tiles.bundle.js', import.meta.url));
  const br = await raw('/js/tiles.bundle.js', 'gzip, deflate, br');
  assert.equal(br.headers['content-encoding'], 'br');
  assert.equal(br.headers.vary, 'accept-encoding');
  assert.ok(br.body.length < bundle.length / 3, `${br.body.length} of ${bundle.length} bytes`);
  assert.ok(brotliDecompressSync(br.body).equals(bundle));
  const gz = await raw('/js/tiles.bundle.js', 'gzip');
  assert.equal(gz.headers['content-encoding'], 'gzip');
  assert.ok(gunzipSync(gz.body).equals(bundle));
  const plain = await raw('/js/tiles.bundle.js');
  assert.equal(plain.headers['content-encoding'], undefined);
  assert.ok(plain.body.equals(bundle));
  // Security headers stay on a compressed response.
  assert.equal(br.headers['x-frame-options'], 'DENY');
});

const BUILD = digest(readFileSync(new URL('../js/tiles.bundle.js', import.meta.url), 'utf8'));

test('a file of another build than its address asks for is given, but not to be kept (#640)', async () => {
  const kept = async (path, more) => (await raw(path, 'br', more)).headers['cache-control'];
  const page = readFileSync(new URL('../js/page-styleguide.js', import.meta.url), 'utf8');
  const [, build] = /\{ build: '(\w+)'/.exec(page);
  for (const path of [`/js/tiles.bundle.js?v=${BUILD}`, `/js/page-styleguide.js?v=${build}`, '/js/tiles.bundle.js'])
    assert.equal(await kept(path), 'no-cache', path);
  // An update rolling out, or gone back a version: the page names a build this server doesn't have.
  for (const v of ['0123456789ab', '', BUILD.slice(0, 4)])
    for (const file of ['js/tiles.bundle.js', 'js/page-styleguide.js', 'js/help-data.js']) {
      const answer = await raw(`/${file}?v=${v}`, 'br');
      assert.deepEqual([answer.status, answer.headers['cache-control']], [200, 'no-store'], `${file}?v=${v}`);
      assert.equal(await kept(`/${file}?v=${v}`, { 'if-none-match': answer.headers.etag }), 'no-store');
    }
});

test('caches may keep an answer but ask about it each time; unchanged, it is not sent again (#640)', async () => {
  for (const path of ['/', `/js/tiles.bundle.js?v=${BUILD}`, '/css/styles.css'])
    for (const encoding of [undefined, 'gzip', 'br']) {
      const first = await raw(path, encoding);
      assert.equal(first.headers['cache-control'], 'no-cache', path);
      const { etag } = first.headers;
      assert.match(etag, /^"[0-9a-f]{24}(-gzip|-br)?"$/);
      for (const asked of [etag, `W/${etag}`, `"other", ${etag}`]) {
        const again = await raw(path, encoding, { 'if-none-match': asked });
        assert.equal(again.status, 304, `${path} ${asked}`);
        assert.equal(again.body.length, 0);
        assert.equal(again.headers.etag, etag);
        assert.equal(again.headers['x-frame-options'], 'DENY');
      }
      assert.equal((await raw(path, encoding, { 'if-none-match': '"other"' })).status, 200);
    }
  // Each encoding is an answer of its own; a missing file isn't kept either.
  assert.notEqual((await raw('/', 'gzip')).headers.etag, (await raw('/', 'br')).headers.etag);
  assert.equal((await raw('/nope.js')).headers['cache-control'], 'no-cache');
});

test('reads which encoding a browser takes', () => {
  assert.equal(encodingFor('gzip, deflate, br, zstd'), 'br');
  assert.equal(encodingFor('gzip;q=1.0, br;q=0'), 'gzip');
  assert.equal(encodingFor('br;q=0.1, gzip;q=1.0'), 'gzip'); // the browser's ranking
  assert.equal(encodingFor('gzip;q=0.5, br;q=0.5'), 'br');
  assert.equal(encodingFor('gzip;q=0, br;q=0'), null);
  assert.equal(encodingFor('*'), 'br');
  assert.equal(encodingFor('identity'), null);
  assert.equal(encodingFor(''), null);
  assert.equal(encodingFor(undefined), null);
});

test('returns 404 for missing files', async () => {
  assert.equal((await fetch(`${base}/nope.js`)).status, 404);
});

test('never serves files outside the project folder', async () => {
  for (const path of [
    '/../../../../etc/hostname',
    '/..%2f..%2f..%2f..%2fetc%2fhostname',
    '/%2e%2e/%2e%2e/etc/hostname',
  ]) {
    const res = await fetch(`${base}${path}`);
    assert.notEqual(res.status, 200, path);
  }
});

test('returns 400 for a malformed URL and keeps serving', async () => {
  assert.equal((await fetch(`${base}/%E0`)).status, 400);
  assert.equal((await fetch(`${base}/`)).status, 200);
});

test('the API address of a deployment goes into the page, escaped', async () => {
  const deployed = createTilesServer({ apiUrl: 'https://api.example.com/?a="b"&c' });
  await new Promise((resolve) => deployed.listen(0, resolve));
  try {
    const at = `http://127.0.0.1:${deployed.address().port}`;
    for (const path of ['/', '/index.html']) {
      const html = await (await fetch(at + path)).text();
      assert.match(html, /<meta name="tiles-api" content="https:\/\/api\.example\.com\/\?a=&quot;b&quot;&amp;c" \/>/);
    }
  } finally {
    deployed.close();
  }
  // Without one, the page keeps the empty tag (as from file://), and the app stays local.
  assert.match(await (await fetch(`${base}/`)).text(), /<meta name="tiles-api" content="" \/>/);
  assert.throws(() => createTilesServer({ apiUrl: 'javascript:alert(1)' }), /Not an http\(s\) URL/);
});

test('every answer carries the security headers (threat model G-B1)', async () => {
  for (const path of ['/', '/js/tiles.bundle.js', '/nope.js']) {
    const res = await fetch(`${base}${path}`);
    const csp = res.headers.get('content-security-policy') ?? '';
    assert.match(csp, /script-src 'self'(;|$)/); // no inline scripts, no eval
    assert.match(csp, /frame-ancestors 'none'/);
    assert.match(csp, /object-src 'self' blob:(;|$)/); // a document's PDF, nothing from elsewhere
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(res.headers.get('x-frame-options'), 'DENY');
    assert.equal(res.headers.get('referrer-policy'), 'no-referrer'); // the sign-in code never leaves in a referrer
  }
  // The page has no inline script for the policy to block.
  const html = await (await fetch(`${base}/`)).text();
  assert.doesNotMatch(html, /<script(?![^>]*\bsrc=)[^>]*>/);
  // The API may be plain http on a plant's network (a local cluster, or one a user picks).
  assert.match(securityHeaders()['content-security-policy'], /connect-src 'self' https: http:(;|$)/);
});
