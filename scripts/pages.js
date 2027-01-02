// The pages with a file of their own (js/lib/pages.ts): js/page-<id>.js from js/lib/<id>-page.ts, a
// classic script beside the bundle that the app adds when the page is opened. What the page takes
// from the bundle's modules comes from the KIT the app hands it; only the page's own modules are in
// the file. Written as the bundle is built (pagesPlugin in vite.config.js), which gets each file's
// digest: a file of another build is never run. test/pages.test.js checks they are current.

import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { build } from 'vite';
import { fileOf as messagesOf, locales } from './messages.js';
import { fileOf as recorded, PARTS } from './sample-site.js';

const ROOT = join(import.meta.dirname, '..');
// Each page, and the modules only it uses: they go in its file.
export const PAGES = {
  styleguide: ['styleguide-page.ts', 'styleguide.ts'],
  maintenance: ['maintenance-page.ts', 'maintenance-query.ts'],
  'work-orders': ['work-orders-page.ts'],
  jobs: ['jobs-page.ts', 'maintenance.ts'], // the import form for past maintenance jobs, not a page
  // Four of the Plant page's cards, not a page.
  cards: [
    'plant-cards.ts',
    'coverage-card.ts',
    'recommendations-card.ts',
    'recommendations.ts',
    'detector-templates-card.ts',
    'detector-templates.ts',
    'timeline-card.ts',
    'timeline.ts',
  ],
  roi: ['roi-page.ts', 'roi.ts'], // the ROI report's form and the report, on Warning performance, not a page
  quality: ['quality-page.ts'],
  physics: ['physics-page.ts'],
  onboarding: ['onboarding-page.ts', 'onboarding.ts'],
  settings: [
    'settings-page.ts',
    'settings-org.ts',
    'settings-ux.ts',
    'settings-feedback.ts',
    'org-sign-in.ts',
    'copilot-usage.ts',
  ],
  sample: [
    'sample-site.ts',
    'sample-series.ts',
    'sample-signals.ts',
    'sample-warnings.ts',
    'sample-pack.ts',
    'sample-wear.ts',
    'sample-floor.ts',
    'sample-maintenance.ts',
    'sample-orders.ts',
    'sample-tables.ts',
    'sample-insights.ts',
    'sample-performance.ts',
    'sample-roi.ts',
    'sample-roi-text.ts',
    'python-text.ts',
    'sha256.ts',
  ], // the sample site (#654), not a page
};

export const fileOf = (id) => `page-${id}.js`;

// What is in a file, in 12 letters and digits: the same for the same content, whenever it is built.
export const digest = (text) => createHash('sha256').update(text).digest('hex').slice(0, 12);

// The other files the app adds beside the bundle, by the name js/lib/page-builds.ts gives each, from
// where the build finds them: the glossary's is made by `npm run glossary`, not by the build.
export const beside = (dir) => ({
  'help-data': join(dir, 'help-data.js'),
  'glossary-data': join(ROOT, 'js/glossary-data.js'),
  ...Object.fromEntries(locales().map((code) => [`messages-${code}`, join(dir, messagesOf(code))])),
});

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

// The names a page's modules take from another module than the KIT does: two modules can each have a
// `field`, and the file would get the KIT's.
const from = (text) =>
  [...text.matchAll(/^import (?!type\b)\{([^}]*)\} from '\.\/([^']+)'/gm)].flatMap(([, names, file]) =>
    names
      .split(',')
      .map((n) => n.trim())
      .filter((n) => n && !n.startsWith('type '))
      .map((n) => [n.split(' as ')[0], file]),
  );
export function mixedUp(own, sources = own.map(read)) {
  const kits = new Map(from(read('pages.ts')));
  return sources
    .flatMap(from)
    .filter(([name, file]) => !own.includes(file) && kits.has(name) && kits.get(name) !== file)
    .map(([name, file]) => `${name} of ${file} (the KIT's is ${kits.get(name)}'s)`);
}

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
  const mixed = mixedUp(own);
  if (mixed.length) throw new Error(`js/lib/${own[0]} uses ${mixed.join(', ')}: give it another name in the KIT`);
  const made = digest(chunk.code);
  const code = `// Generated from js/lib/${own[0]} by scripts/pages.js. Do not edit; run \`npm run build\`.
(window.tilesPages ||= {})${/^\w+$/.test(id) ? `.${id}` : `['${id}']`} = { build: '${made}', make(kit) { ${chunk.code.trim()}
return page; } };
`;
  return { digest: made, code, sources: own.map((f) => join(ROOT, 'js/lib', f)) };
}

// For vite.config.js: `plugins` are the ones the bundle's sources go through too.
export function pagesPlugin(outDir, plugins) {
  const dir = resolve(ROOT, outDir);
  const digests = {};
  return {
    name: 'tiles-pages',
    apply: 'build',
    async buildStart() {
      for (const id of Object.keys(PAGES)) {
        const { digest: made, code, sources } = await make(id, plugins);
        for (const f of sources) this.addWatchFile(f);
        writeFileSync(join(dir, fileOf(id)), code);
        digests[id] = made;
      }
      for (const part of PARTS) {
        this.addWatchFile(recorded(part));
        digests[`sample-${part}`] = /build: '(\w+)'/.exec(readFileSync(recorded(part), 'utf8'))[1];
      }
    },
    transform(code, id) {
      if (!/[\\/]page-builds\.ts$/.test(id)) return null;
      // The other plugins wrote theirs as the build started.
      const files = Object.entries(beside(dir)).map(([name, file]) => [name, digest(readFileSync(file, 'utf8'))]);
      return {
        code: `export const PAGE_BUILDS = ${JSON.stringify(digests)};
export const FILE_BUILDS = ${JSON.stringify(Object.fromEntries(files))};`,
        map: null,
      };
    },
  };
}
