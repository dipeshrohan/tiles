// Zero-dependency static server: `node server.js` then open http://localhost:5173
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { brotliCompress, constants, gzip as gzipCompress } from 'node:zlib';

const root = fileURLToPath(new URL('.', import.meta.url));
const types = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
};

// Security headers (threat model G-B1). Scripts come only from this server (the bundle; no inline
// script), nothing may frame the app, and the sign-in code in a URL is never sent on as a referrer.
// Styles allow inline `style` attributes, which the views use. The API and the sign-in provider are
// wherever a deployment or a user (Settings, `?api=`) puts them, plain http on a plant's network
// included. Documents' PDFs open in the browser's viewer from a blob.
export function securityHeaders() {
  const csp = [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "connect-src 'self' https: http:",
    "object-src 'self' blob:",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join('; ');
  return {
    'content-security-policy': csp,
    'x-content-type-options': 'nosniff',
    'x-frame-options': 'DENY',
    'referrer-policy': 'no-referrer',
    'permissions-policy': 'camera=(), microphone=(), geolocation=()',
  };
}

// Text is sent compressed when the browser takes it (U3.07: the bundle goes from about 600 kB to
// under 150 kB), each file compressed once, off the request path, and again only when it changes.
const COMPRESSIBLE = new Set(['.html', '.js', '.css', '.json', '.svg']);
// The encoding the browser ranks highest (its q values; br first on a tie), or null for none.
export function encodingFor(accept = '') {
  const taken = new Map();
  for (const part of accept.split(',')) {
    const [name = '', ...params] = part.trim().toLowerCase().split(';');
    const q = params.map((p) => /^\s*q=([\d.]+)\s*$/.exec(p)).find(Boolean);
    taken.set(name.trim(), q ? Number(q[1]) : 1);
  }
  const q = (name) => taken.get(name) ?? taken.get('*') ?? 0;
  const best = ['br', 'gzip'].reduce((a, b) => (q(b) > q(a) ? b : a));
  return q(best) > 0 ? best : null;
}
const brotli = promisify(brotliCompress);
const gzip = promisify(gzipCompress);
const known = new Map(); // file → { source, digest, br, gzip }: the last two promises of the compressed bytes
function entryOf(file, body) {
  let entry = known.get(file);
  if (!entry || !entry.source.equals(body)) {
    const digest = createHash('sha256').update(body).digest('hex').slice(0, 24);
    known.set(file, (entry = { source: body, digest }));
  }
  return entry;
}
function compress(entry, encoding) {
  const body = entry.source;
  entry[encoding] ??=
    encoding === 'br' ? brotli(body, { params: { [constants.BROTLI_PARAM_QUALITY]: 9 } }) : gzip(body, { level: 9 });
  return entry[encoding];
}

// Whether the browser or a cache in front of Tiles has this very answer (If-None-Match). A proxy that
// compresses by itself marks the tag weak (W/), which is the same content.
const has = (asked = '', etag) => asked.split(',').some((tag) => tag.trim().replace(/^W\//, '') === etag);

// Whether `file` is of the build its address asks for (?v=, made by scripts/pages.js: a digest of what is
// in it; a page's own file says its build at its start). While an update rolls out, or after going back a
// version, this server can have another one: kept, the wrong file would stay under that address.
const isBuild = ({ digest, source }, build) =>
  digest.slice(0, 12) === build || source.subarray(0, 400).includes(`{ build: '${build}'`);

const attr = (text) => text.replace(/[&"<>]/g, (c) => ({ '&': '&amp;', '"': '&quot;', '<': '&lt;', '>': '&gt;' })[c]);

// `apiUrl` (TILES_API_URL when run directly, T5.09): the API a deployment serves the app with,
// written into index.html's `tiles-api` meta tag; the app uses it until a browser chooses otherwise.
export function createTilesServer({ apiUrl = '' } = {}) {
  // The same test as isHttpUrl in js/lib/api.ts (this file runs without a build, so it can't import it).
  if (apiUrl && !/^https?:\/\/[^\s/]+/i.test(apiUrl)) throw new Error(`Not an http(s) URL: ${apiUrl}`);
  const index = join(root, 'index.html');
  // The page with the address in, made once; a page without the tag fails here, not silently.
  let page = null;
  if (apiUrl) {
    const html = readFileSync(index, 'utf8');
    const tag = /<meta\s+name="tiles-api"\s+content="[^"]*"\s*\/?>/;
    if (!tag.test(html)) throw new Error('index.html has no <meta name="tiles-api"> tag to put the API address in');
    page = Buffer.from(html.replace(tag, `<meta name="tiles-api" content="${attr(apiUrl)}" />`));
  }
  // Kept by browsers and caches, but asked about each time (no-cache; the ETag makes that a 304 without a
  // body), so an update shows at the next load (#640). index.html above all: it names the build of every
  // file it loads, so a cache that keeps those longer than told still can't mix an old one in.
  const headers = { ...securityHeaders(), 'cache-control': 'no-cache' };
  return createServer(async (req, res) => {
    let path;
    let build;
    try {
      const url = new URL(req.url, 'http://x');
      build = url.searchParams.get('v');
      path = normalize(decodeURIComponent(url.pathname)).replace(/^([/\\])+/, '');
    } catch {
      res.writeHead(400, headers).end('Bad request');
      return;
    }
    if (path.startsWith('..')) {
      res.writeHead(403, headers).end();
      return;
    }
    const file = join(root, path || 'index.html');
    try {
      const body = page && file === index ? page : await readFile(file);
      const type = { 'content-type': types[extname(file)] ?? 'application/octet-stream' };
      const encoding = COMPRESSIBLE.has(extname(file)) ? encodingFor(req.headers['accept-encoding']) : null;
      const entry = entryOf(file, body);
      const etag = `"${entry.digest}${encoding ? `-${encoding}` : ''}"`;
      const about = { ...headers, etag, vary: 'accept-encoding' };
      if (build !== null && !isBuild(entry, build)) about['cache-control'] = 'no-store';
      if (has(req.headers['if-none-match'], etag)) {
        res.writeHead(304, about).end();
        return;
      }
      if (!encoding) {
        res.writeHead(200, { ...about, ...type }).end(body);
        return;
      }
      const sent = await compress(entry, encoding);
      res.writeHead(200, { ...about, ...type, 'content-encoding': encoding }).end(sent);
    } catch {
      res.writeHead(404, headers).end('Not found');
    }
  });
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const port = Number(process.env.PORT) || 5173;
  createTilesServer({ apiUrl: process.env.TILES_API_URL ?? '' }).listen(port, () =>
    console.log(`Tiles running at http://localhost:${port}`),
  );
}
