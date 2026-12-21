import { afterEach, beforeEach, test } from 'vitest';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { IMAGES, SOURCE, counts, lockfiles, problems } from '../scripts/check-sbom.js';

// The SBOMs a scanner writes for the repository's own lockfiles and images, small.
const locks = {
  'package-lock.json': JSON.stringify({
    packages: {
      '': { name: 'tiles', version: '1.0.0' },
      'node_modules/vite': { version: '8.0.0' },
      'node_modules/@eslint/js': { version: '10.0.1' },
      'node_modules/a/node_modules/vite': { version: '7.0.0' },
      'node_modules/alias': { name: 'real', version: '1.0.0' },
      'node_modules/linked': { link: true },
    },
  }),
  'api/uv.lock': 'version = 1\n\n[[package]]\nname = "fastapi"\nversion = "0.162.0"\nsource = { registry = "x" }\n',
  'edge/uv.lock': 'version = 1\n\n[[package]]\nname = "asyncua"\nversion = "1.1.8"\nsource = { registry = "x" }\n',
};
const SOURCE_PURLS = [
  'pkg:npm/vite@8.0.0',
  'pkg:npm/%40eslint/js@10.0.1',
  'pkg:npm/vite@7.0.0',
  'pkg:npm/real@1.0.0',
  'pkg:pypi/fastapi@0.162.0',
  'pkg:pypi/asyncua@1.1.8',
];
const IMAGE_PURLS = {
  'tiles-api-image.cdx.json': ['pkg:deb/debian/libc6@2.41?arch=amd64', 'pkg:pypi/tiles-api@1.0.0'],
  'tiles-edge-image.cdx.json': ['pkg:deb/debian/libc6@2.41?arch=amd64', 'pkg:pypi/tiles-edge@1.0.0'],
  'tiles-web-image.cdx.json': ['pkg:apk/alpine/musl@1.2.5?arch=x86_64', 'pkg:npm/tiles@1.0.0'],
};

let dir;
const write = (file, purls) =>
  writeFileSync(
    join(dir, file),
    JSON.stringify({ bomFormat: 'CycloneDX', components: purls.map((purl) => ({ type: 'library', purl })) }),
  );
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'sbom-'));
  write(SOURCE, SOURCE_PURLS);
  for (const [file, purls] of Object.entries(IMAGE_PURLS)) write(file, purls);
});
afterEach(() => rmSync(dir, { recursive: true }));

test('full SBOMs pass, and are counted by package type', () => {
  assert.deepEqual(problems(dir, locks), []);
  assert.deepEqual(counts({ components: SOURCE_PURLS.map((purl) => ({ purl })) }), { npm: 4, pypi: 2 });
});

test('an SBOM with 0 components fails, whichever it is, and so does one not there', () => {
  for (const file of [SOURCE, ...Object.keys(IMAGES)]) {
    const text = readFileSync(join(dir, file), 'utf8');
    write(file, []);
    assert.deepEqual(problems(dir, locks), [`${file}: 0 components`]);
    writeFileSync(join(dir, file), '{"bomFormat":"CycloneDX"}'); // what the empty one was in CI
    assert.deepEqual(problems(dir, locks), [`${file}: 0 components`]);
    rmSync(join(dir, file));
    assert.deepEqual(problems(dir, locks), [`${file}: not there`]);
    writeFileSync(join(dir, file), text);
  }
});

test("the source's SBOM must name every lockfile's packages", () => {
  const without = (...gone) =>
    write(
      SOURCE,
      SOURCE_PURLS.filter((p) => !gone.some((g) => p.includes(g))),
    );
  without('pkg:npm');
  assert.match(problems(dir, locks).join('\n'), /^tiles-source\.cdx\.json: package-lock\.json: 4 of its 4 packages/);
  without('pkg:pypi');
  assert.equal(problems(dir, locks).length, 2); // api's and edge's
  without('asyncua'); // one Python project of the two left out
  assert.match(problems(dir, locks).join('\n'), /^tiles-source\.cdx\.json: edge\/uv\.lock: 1 of its 1 packages/);
  without('vite@7.0.0'); // one version of a package held twice
  assert.match(problems(dir, locks).join('\n'), /npm\/vite@7\.0\.0/);
});

test("an image's SBOM must hold its system's packages, its language's and Tiles itself", () => {
  for (const [file, purls] of Object.entries(IMAGE_PURLS)) {
    write(file, purls.slice(1));
    assert.match(problems(dir, locks).join('\n'), new RegExp(`^${file}: no (deb|apk) packages$`));
    write(file, [purls[0], purls[1].replace(/tiles.*@/, 'other@')]);
    assert.match(problems(dir, locks).join('\n'), /Tiles itself .* is missing/);
    write(file, purls);
  }
});

test("the repository's lockfiles are found and read, both kinds needed", () => {
  const own = lockfiles();
  for (const path of ['package-lock.json', 'api/uv.lock', 'edge/uv.lock']) assert.ok(own[path], path);
  // Against an SBOM that names other packages, every package of each is missing: all were read.
  write(SOURCE, ['pkg:npm/none@0.0.0']);
  const found = problems(dir, own).join('\n');
  for (const path of Object.keys(own)) {
    const text = own[path];
    const n = path.endsWith('uv.lock')
      ? text.match(/^\[\[package\]\]$/gm).length
      : Object.keys(JSON.parse(text).packages).length - 1;
    assert.ok(found.includes(`${path}: ${n} of its ${n} packages`), `${path} (${n}): ${found}`);
  }
  assert.doesNotMatch(found, /undefined/);
  assert.match(problems(dir, { 'package-lock.json': locks['package-lock.json'] }).join(), /no pypi lockfile/);
});

// The workflows, step by step: a step starts at "      - ".
const steps = (file) =>
  readFileSync(file, 'utf8')
    .split(/^(?= {6}- )/m)
    .slice(1);

test('CI and the release write the SBOMs with the script that checks them', () => {
  const script = readFileSync('scripts/sbom.sh', 'utf8');
  assert.match(script, /^TRIVY=\S+:\d+\.\d+\.\d+@sha256:[0-9a-f]{64}$/m, 'the scanner is pinned');
  assert.match(script.trimEnd().split('\n').pop(), /check-sbom\.js/);
  assert.ok(steps('.github/workflows/ci.yml').some((s) => /run: scripts\/sbom\.sh/.test(s)));
});

test('a release attaches the four SBOMs, with their checksums', () => {
  const all = steps('.github/workflows/release.yml');
  const at = (pattern) => {
    const i = all.findIndex((s) => pattern.test(s));
    assert.notEqual(i, -1, `no step matches ${pattern}`);
    return i;
  };
  const sbom = at(/scripts\/sbom\.sh/);
  assert.doesNotMatch(
    all[sbom],
    /^ {8}(if|continue-on-error):/m,
    'the step always runs, and its failure stops the job',
  );
  for (const file of [SOURCE, ...Object.keys(IMAGES)])
    assert.match(all[sbom], new RegExp(`for sbom in[^;]*\\b${file.replace('.cdx.json', '')}\\b[^;]*;`));
  assert.match(all[sbom], /cp "\$RUNNER_TEMP\/sbom\/\$sbom\.cdx\.json" "\$RUNNER_TEMP\/out\//);
  for (const image of ['api', 'edge', 'web']) assert.ok(all[sbom].includes(`tiles-${image}:$IMAGE_TAG`));
  assert.match(all[sbom], /IMAGE_TAG: \$\{\{ inputs\.dry_run && 'main' \|\| needs\.check\.outputs\.version \}\}/);
  const sums = at(/sha256sum \*/);
  const publish = at(/gh release create/);
  assert.ok(sbom < sums && sums < publish);
  assert.match(all[publish], /"\$RUNNER_TEMP"\/out\/\*/);
});

test('a dry run of the release publishes nothing: no tag, no images, no release', () => {
  const text = readFileSync('.github/workflows/release.yml', 'utf8');
  const publishing = steps('.github/workflows/release.yml').filter((s) => /git push|gh release create/.test(s));
  assert.equal(publishing.length, 2);
  for (const s of publishing) assert.match(s, /^ {8}if: \$\{\{ (.* && )?!inputs\.dry_run \}\}$/m);
  assert.match(text, /^ {2}images:\n {4}needs: check\n {4}if: \$\{\{ !inputs\.dry_run \}\}$/m);
});
