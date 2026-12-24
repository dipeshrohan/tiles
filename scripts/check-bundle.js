// Checks that the committed js/tiles.bundle.js and index.html match a fresh Vite
// build of the sources. Used by `npm test` (via test/bundle.test.js) and runnable
// directly: `node scripts/check-bundle.js`.

import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';

const root = fileURLToPath(new URL('..', import.meta.url));

// What a fresh build writes for these files of js/.
export async function freshBuild(names) {
  const outDir = mkdtempSync(join(tmpdir(), 'tiles-bundle-'));
  try {
    process.env.TILES_OUT_DIR = outDir;
    await build({ root, logLevel: 'silent', configFile: join(root, 'vite.config.js') });
    return names.map((name) => readFileSync(join(outDir, name), 'utf8'));
  } finally {
    delete process.env.TILES_OUT_DIR;
    rmSync(outDir, { recursive: true, force: true });
  }
}

export function committedBundle() {
  return readFileSync(join(root, 'js/tiles.bundle.js'), 'utf8');
}

// Which of the committed files a fresh build writes otherwise.
export async function staleFiles(fileOf = (file) => readFileSync(join(root, file), 'utf8')) {
  const files = ['js/tiles.bundle.js', 'index.html'];
  const fresh = await freshBuild(files.map((file) => basename(file)));
  return files.filter((file, i) => fileOf(file) !== fresh[i]);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const stale = await staleFiles();
  if (stale.length) {
    console.error(`Out of date: ${stale.join(', ')}. Run: npm run build`);
    process.exit(1);
  }
  console.log('The bundle and index.html are up to date.');
}
