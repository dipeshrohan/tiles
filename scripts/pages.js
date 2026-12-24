// The pages with a file of their own (js/lib/pages.ts): js/page-<id>.js from js/lib/<id>-page.ts, a
// classic script beside the bundle that the app adds when the page is opened. What the page takes
// from the bundle's modules comes from the KIT the app hands it; only the page's own modules are in
// the file. Written as the bundle is built (pagesPlugin in vite.config.js), which gets each file's
// digest: a file of another build is never run. test/pages.test.js checks they are current.

import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { build } from 'vite';
import { fileOf as recorded, PARTS } from './sample-site.js';

const ROOT = join(import.meta.dirname, '..');
// Each page, and the modules only it uses: they go in its file.
export const PAGES = {
  styleguide: ['styleguide-page.ts', 'styleguide.ts'],
  maintenance: ['maintenance-page.ts', 'maintenance-query.ts'],
  jobs: ['jobs-page.ts', 'maintenance.ts'], // the import form for past maintenance jobs, not a page
  sample: ['sample-site.ts', 'sample-series.ts', 'sample-warnings.ts'], // the sample site (#654), not a page
};

export const fileOf = (id) => `page-${id}.js`;

const read = (file) => readFileSync(join(ROOT, 'js/lib', file), 'utf8');

// The names in the KIT of js/lib/pages.ts.
export const kit = () => /const KIT = \{([^}]*)\}/.exec(read('pages.ts'))[1].match(/\w+/g);

// The names a page's modules take from the bundle's: its imports of values, by their own names.
export const usedBy = (own) =>
  own.flatMap((file) =>
    [...read(file).matchAll(/^import (?!type\b)\{([^}]*)\} from '\.\/([^']+)'/gm)]
      .filter(([, , from]) => !own.includes(from))
      .flatMap(([, names]) => names.split(',').map((n) => n.trim()))
      .filter((n) => n && !n.startsWith('type '))
      .map((n) => n.split(' as ')[0]),
  );

// A page's file, its digest and the sources it is made from.
async function make(id, plugins) {
  const own = PAGES[id];
  const shared = (source) => /\.ts$/.test(source) && !own.includes(basename(source));
  const result = await build({
    root: ROOT,
    configFile: false,
    logLevel: 'silent',
    plugins,
    build: {
      write: false,
      minify: true,
      target: 'es2022',
      lib: { entry: join(ROOT, 'js/lib', own[0]), formats: ['iife'], name: 'page', fileName: () => fileOf(id) },
      rollupOptions: { external: shared, output: { globals: () => 'kit' } },
    },
  });
  const [chunk] = result[0].output;
  const unknown = usedBy(own).filter((n) => !kit().includes(n));
  if (unknown.length) throw new Error(`js/lib/${own[0]} uses ${unknown.join(', ')}: add to KIT in js/lib/pages.ts`);
  const digest = createHash('sha256').update(chunk.code).digest('hex').slice(0, 12);
  const code = `// Generated from js/lib/${own[0]} by scripts/pages.js. Do not edit; run \`npm run build\`.
(window.tilesPages ||= {}).${id} = { build: '${digest}', make(kit) { ${chunk.code.trim()}
return page; } };
`;
  return { digest, code, sources: own.map((f) => join(ROOT, 'js/lib', f)) };
}

// For vite.config.js: `plugins` are the ones the bundle's sources go through too.
export function pagesPlugin(outDir, plugins) {
  const digests = {};
  return {
    name: 'tiles-pages',
    apply: 'build',
    async buildStart() {
      for (const id of Object.keys(PAGES)) {
        const { digest, code, sources } = await make(id, plugins);
        for (const f of sources) this.addWatchFile(f);
        writeFileSync(join(resolve(ROOT, outDir), fileOf(id)), code);
        digests[id] = digest;
      }
      for (const part of PARTS) {
        this.addWatchFile(recorded(part));
        digests[`sample-${part}`] = /build: '(\w+)'/.exec(readFileSync(recorded(part), 'utf8'))[1];
      }
    },
    transform(code, id) {
      if (!/[\\/]page-builds\.ts$/.test(id)) return null;
      return { code: `export const PAGE_BUILDS = ${JSON.stringify(digests)};`, map: null };
    },
  };
}
