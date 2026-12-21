import { afterEach, beforeEach, test } from 'vitest';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { IMAGES, SOURCE, counts, lockfiles, locked, problems } from '../scripts/check-sbom.js';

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

// The commands themselves, on the repository's own lockfiles.
const run = (command, args, env = {}) =>
  spawnSync(command, args, { encoding: 'utf8', env: { ...process.env, ...env } }).status;
const writeGood = () =>
  write(
    SOURCE,
    Object.entries(lockfiles()).flatMap(([path, text]) => locked(path, text).map((p) => `pkg:${p}`)),
  );

test('check-sbom.js exits 0 on good SBOMs, 1 on an empty one and 2 without a folder', () => {
  writeGood();
  assert.equal(run('node', ['scripts/check-sbom.js', dir]), 0);
  write(SOURCE, []);
  assert.equal(run('node', ['scripts/check-sbom.js', dir]), 1);
  assert.equal(run('node', ['scripts/check-sbom.js']), 2);
});

test("sbom.sh fails when the scanner does, when an SBOM is empty, and never passes an earlier run's", () => {
  writeGood();
  const bin = join(dir, 'bin');
  const good = join(dir, 'good');
  const out = join(dir, 'out');
  for (const d of [bin, good, out]) mkdirSync(d);
  const files = [SOURCE, ...Object.keys(IMAGES)];
  const fill = (to) => files.forEach((f) => copyFileSync(join(dir, f), join(to, f)));
  fill(good);
  // A stand-in for Docker: `body` is what the scanner does, with $file the SBOM it was asked for.
  const sbom = (body) => {
    fill(out); // left by an earlier run
    const find = 'for a in "$@"; do case "$a" in /out/*) file=${a#/out/} ;; esac; done';
    writeFileSync(join(bin, 'docker'), `#!/usr/bin/env bash\n${find}\n${body}\n`, { mode: 0o755 });
    return run('bash', ['scripts/sbom.sh', out, 'api', 'edge', 'web'], { PATH: `${bin}:${process.env.PATH}` });
  };
  const copy = `cp "${good}/$file" "${out}/$file"`;
  assert.equal(sbom(copy), 0);
  assert.notEqual(sbom('exit 1'), 0, 'the scanner fails');
  assert.notEqual(sbom(`${copy}; exit 1`), 0, 'the scanner fails after writing');
  assert.notEqual(sbom('exit 0'), 0, 'the scanner writes nothing');
  assert.notEqual(sbom(`echo '{"bomFormat":"CycloneDX"}' > "${out}/$file"`), 0, 'the scanner writes empty SBOMs');
});

// The workflows, step by step: a step starts at "      - ".
const read = (file) => readFileSync(file, 'utf8');
const steps = (text) => text.split(/^(?= {6}- )/m).slice(1);
const step = (text, pattern) => {
  const found = steps(text).filter((s) => pattern.test(s));
  assert.equal(found.length, 1, `one step matches ${pattern}`);
  return found[0];
};
const release = read('.github/workflows/release.yml');
const job = (name) => release.split(/^(?= {2}[a-z]+:$)/m).find((j) => j.startsWith(`  ${name}:\n`));
const condition = (text, indent) => text.match(new RegExp(`^ {${indent}}if: (.*)$`, 'm'))?.[1];

test("CI writes the SBOMs with the script that checks them, and a failure is the job's", () => {
  assert.match(read('scripts/sbom.sh'), /^TRIVY=\S+:\d+\.\d+\.\d+@sha256:[0-9a-f]{64}$/m, 'the scanner is pinned');
  assert.equal(
    step(read('.github/workflows/ci.yml'), /scripts\/sbom\.sh/)
      .trimEnd()
      .split('\n')
      .slice(1)
      .join('\n'),
    [
      "        if: ${{ !cancelled() && steps.build.outcome == 'success' }}",
      '        run: scripts/sbom.sh "$RUNNER_TEMP/sbom" tiles-api:scan tiles-edge:scan tiles-web:scan',
    ].join('\n'),
  );
});

test('a release attaches the four SBOMs of its own images, with their checksums', () => {
  const sbom = step(release, /scripts\/sbom\.sh/);
  assert.equal(condition(sbom, 8), undefined, 'the step always runs');
  assert.doesNotMatch(release, /continue-on-error/);
  assert.match(sbom, /^ {10}IMAGE_TAG: \$\{\{ inputs\.dry_run && 'main' \|\| needs\.check\.outputs\.version \}\}$/m);
  assert.equal(
    sbom.slice(sbom.indexOf('        run: |')).trimEnd(),
    `        run: |
          npm ci --ignore-scripts # the npm packages' licences are read from node_modules
          scripts/sbom.sh "$RUNNER_TEMP/sbom" \\
            "$IMAGES/tiles-api:$IMAGE_TAG" "$IMAGES/tiles-edge:$IMAGE_TAG" "$IMAGES/tiles-web:$IMAGE_TAG"
          for sbom in tiles-source tiles-api-image tiles-edge-image tiles-web-image; do
            cp "$RUNNER_TEMP/sbom/$sbom.cdx.json" "$RUNNER_TEMP/out/$sbom-$VERSION.cdx.json"
          done`,
  );
  const sums = step(release, /sha256sum \*/);
  const publish = step(release, /gh release create/);
  assert.ok(release.indexOf(sbom) < release.indexOf(sums) && release.indexOf(sums) < release.indexOf(publish));
  assert.match(publish, /"\$RUNNER_TEMP"\/out\/\*/);
});

test('what a release needs, and that a dry run publishes nothing', () => {
  // Word for word: a looser condition would release without its images, or publish in a dry run.
  assert.equal(condition(job('check'), 4), undefined);
  assert.equal(condition(job('images'), 4), '${{ !inputs.dry_run }}');
  assert.equal(
    condition(job('release'), 4),
    "${{ !cancelled() && needs.check.result == 'success' && (needs.images.result == 'success' || inputs.dry_run) }}",
  );
  assert.match(job('images'), /^ {4}needs: check$/m);
  assert.match(job('release'), /^ {4}needs: \[check, images\]$/m);
  assert.equal(condition(step(release, /gh release create/), 8), '${{ !inputs.dry_run }}');
  assert.equal(condition(step(release, /CI hasn't passed/), 8), '${{ !inputs.dry_run }}');
  assert.equal(
    condition(step(release, /git push/), 8),
    "${{ github.event_name == 'workflow_dispatch' && !inputs.dry_run }}",
  );
  // The changelog's section must be dated, but in a dry run: where it is checked, and for the notes.
  for (const name of ['check', 'release']) {
    assert.match(job(name), /^ {6}DRY_RUN: \$\{\{ inputs\.dry_run \}\}$/m);
    const notes = step(job(name), /version\.js notes/);
    assert.match(
      notes,
      /^ {10}released=--released\n {10}if \[ "\$DRY_RUN" = true \]; then released=; fi( #.*)?\n {10}node scripts\/version\.js notes "\$(version|VERSION)" \$released > \S+$/m,
    );
    assert.equal(notes.match(/released=/g).length, 2);
  }
});
