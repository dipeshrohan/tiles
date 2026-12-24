// The addresses in index.html of the bundle, the stylesheet and the English messages name each file's
// build, a digest of what is in it: `js/tiles.bundle.js?v=<digest>` (#640). A cache in front of Tiles, or
// the browser's own, that kept a file from before an update has it under another address, so the page
// after an update never loads the old one. The files the app adds later are named the same way in the
// bundle (js/lib/page-builds.ts). Written by the build; test/bundle.test.js checks it is current.

import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { digest } from './pages.js';

const ROOT = join(import.meta.dirname, '..');
const OWN = /(<(?:script|link)\b[^>]*\b(?:src|href)=")((?:js|css)\/[^"?]+)(?:\?[^"]*)?(?=")/g;

// `html` with the build of each of its own files, which `read` gives by the path in the address.
export const stamp = (html, read) => html.replace(OWN, (_, before, file) => `${before}${file}?v=${digest(read(file))}`);

export function indexPlugin(outDir) {
  const out = resolve(ROOT, outDir);
  const own = out === join(ROOT, 'js');
  return {
    name: 'tiles-index-html',
    apply: 'build',
    buildStart() {
      this.addWatchFile(join(ROOT, 'css/styles.css'));
    },
    // The bundle is there now; a build made elsewhere (test/bundle.test.js) leaves its page beside it.
    writeBundle() {
      const at = (file) => (file.startsWith('js/') ? join(out, file.slice(3)) : join(ROOT, file));
      const before = readFileSync(join(ROOT, 'index.html'), 'utf8');
      const html = stamp(before, (file) => readFileSync(at(file), 'utf8'));
      if (!own) writeFileSync(join(out, 'index.html'), html);
      else if (html !== before) writeFileSync(join(ROOT, 'index.html'), html);
    },
  };
}
