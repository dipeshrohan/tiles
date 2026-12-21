// The software bills of materials (T5.08), checked as scripts/sbom.sh writes them: an SBOM can be
// valid and hold nothing (the source tree's did: the scanner couldn't read uv.lock and left npm's
// development dependencies out). So the source's must name every package of every lockfile in Git,
// and each image's its operating system's packages, its language's and Tiles itself.
//   node scripts/check-sbom.js <folder>

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { pathToFileURL } from 'node:url';

const root = join(import.meta.dirname, '..');

// What each image's SBOM must hold: package types, and Tiles' own package.
export const IMAGES = {
  'tiles-api-image.cdx.json': { types: ['deb', 'pypi'], app: 'pypi/tiles-api' },
  'tiles-edge-image.cdx.json': { types: ['deb', 'pypi'], app: 'pypi/tiles-edge' },
  'tiles-web-image.cdx.json': { types: ['apk', 'npm'], app: 'npm/tiles' },
};
export const SOURCE = 'tiles-source.cdx.json';

// Each lockfile's kind: its package type, and the packages it holds as name@version.
const LOCKS = {
  'package-lock.json': {
    type: 'npm',
    read: (text) =>
      Object.entries(JSON.parse(text).packages)
        .filter(([path, p]) => path && !p.link)
        .map(([path, p]) => `${p.name ?? path.split('node_modules/').pop()}@${p.version}`),
  },
  'uv.lock': {
    type: 'pypi',
    read: (text) =>
      text
        .split(/^\[\[package\]\]$/m)
        .slice(1)
        .map((p) => `${p.match(/^name = "(.+)"$/m)?.[1]}@${p.match(/^version = "(.+)"$/m)?.[1]}`),
  },
};

// A lockfile's packages, as type/name@version.
export function locked(path, text) {
  const { type, read } = LOCKS[basename(path)];
  return read(text).map((p) => `${type}/${p}`);
}

// An SBOM's packages as type/name@version, from their package URLs.
export function packages(sbom) {
  return new Set(
    (sbom.components ?? [])
      .filter((c) => c.purl)
      .map((c) => decodeURIComponent(c.purl.replace(/^pkg:/, '').replace(/[?#].*$/, ''))),
  );
}

export function counts(sbom) {
  const n = {};
  for (const p of packages(sbom)) {
    const type = p.split('/')[0];
    n[type] = (n[type] ?? 0) + 1;
  }
  return n;
}

// What is wrong with the source's SBOM, given the lockfiles in Git ({ path: text }).
export function sourceProblems(sbom, locks) {
  const has = packages(sbom);
  const found = [];
  const types = new Set();
  for (const [path, text] of Object.entries(locks)) {
    types.add(LOCKS[basename(path)].type);
    const want = locked(path, text);
    if (!want.length) found.push(`${path}: no packages read from it`);
    const missing = want.filter((p) => !has.has(p));
    if (missing.length)
      found.push(
        `${path}: ${missing.length} of its ${want.length} packages are missing (${missing.slice(0, 3).join(', ')}…)`,
      );
  }
  for (const { type } of Object.values(LOCKS)) if (!types.has(type)) found.push(`no ${type} lockfile to check against`);
  return found;
}

export function imageProblems(sbom, { types, app }) {
  const has = [...packages(sbom)];
  return [
    ...types.filter((t) => !has.some((p) => p.startsWith(`${t}/`))).map((t) => `no ${t} packages`),
    ...(has.some((p) => p.startsWith(`${app}@`)) ? [] : [`Tiles itself (${app}) is missing: is it the right image?`]),
  ];
}

// Every problem of a folder's SBOMs, all four of which must be there.
export function problems(dir, locks) {
  return [SOURCE, ...Object.keys(IMAGES)].flatMap((file) => {
    const path = join(dir, file);
    if (!existsSync(path)) return [`${file}: not there`];
    const sbom = JSON.parse(readFileSync(path, 'utf8'));
    if (sbom.bomFormat !== 'CycloneDX') return [`${file}: not a CycloneDX SBOM`];
    if (!sbom.components?.length) return [`${file}: 0 components`];
    const found = file === SOURCE ? sourceProblems(sbom, locks) : imageProblems(sbom, IMAGES[file]);
    return found.map((p) => `${file}: ${p}`);
  });
}

export function lockfiles() {
  const patterns = Object.keys(LOCKS).map((name) => `:(glob)**/${name}`);
  const paths = execFileSync('git', ['ls-files', '--', ...patterns], { cwd: root, encoding: 'utf8' });
  return Object.fromEntries(
    paths
      .trim()
      .split('\n')
      .map((p) => [p, readFileSync(join(root, p), 'utf8')]),
  );
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const dir = process.argv[2];
  if (!dir) {
    console.error('Usage: node scripts/check-sbom.js <folder>');
    process.exit(2);
  }
  for (const file of [SOURCE, ...Object.keys(IMAGES)])
    if (existsSync(join(dir, file)))
      console.log(file, JSON.stringify(counts(JSON.parse(readFileSync(join(dir, file), 'utf8')))));
  const found = problems(dir, lockfiles());
  for (const p of found) console.error(p);
  if (found.length) process.exit(1);
}
