# Versions and releases (T6.04)

## One version

Tiles has one version, shared by the browser app, the API, the edge agent and the Helm chart. `scripts/version.js` keeps it the same everywhere:

- `package.json` and `package-lock.json`;
- `api/pyproject.toml` and `api/uv.lock`;
- `edge/pyproject.toml`, `edge/uv.lock` and `tiles_edge.__version__`;
- the chart's `version` and `appVersion`.

```sh
npm run version:check                 # every file agrees, and CHANGELOG.md has the version's section
node scripts/version.js set 1.2.0     # writes 1.2.0 everywhere
node scripts/version.js notes 1.2.0   # that version's changelog section: the release notes
```

CI runs the check on every pull request.

## What a version number promises

Versions are [semantic](https://semver.org/spec/v2.0.0.html): `MAJOR.MINOR.PATCH`.

- **Patch** (1.2.**3**): fixes only. Same API, same settings, no migration that changes data.
- **Minor** (1.**3**.0): additions that need nothing from anyone who upgrades:
  - new endpoints, or new optional fields;
  - new settings with defaults;
  - new tables and columns;
  - migrations that keep data and can be rolled back.
- **Major** (**2**.0.0): anything an operator, an integration or an edge agent has to act on:
  - an endpoint or field removed or changed;
  - a setting removed or renamed;
  - a migration that can't be rolled back, or that drops data;
  - a new minimum version of PostgreSQL, TimescaleDB or Kubernetes;
  - the edge agent's protocol changing incompatibly.

Before 1.0.0, minor versions may break things. Their changelog says so under **Changed** or **Removed**.

**Edge agents** upgrade on site and later than the API, so the API must keep accepting agents of the current and the previous minor version. Dropping an older one is a major change.

**Migrations** must apply to a running system and roll back:

- add before removing (expand, then contract in a later release);
- never rewrite a released migration;
- give every migration a `downgrade`.

The upgrade test checks this on every pull request.

## The changelog

`CHANGELOG.md` follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

- **The top section is the next version.** It is headed `## [X.Y.Z] - Unreleased`, which is also the version the files state.
- **Each pull request** with a change people will notice adds a line to that section, in the right group:
  - Added, Changed, Deprecated or Removed;
  - Fixed;
  - Security.
- **Write for the person upgrading:** what changed for them, and what they must do. The task ID helps, for example (T5.15).
- **When the changes outgrow the planned version** (a breaking change in a minor version), raise it with `node scripts/version.js set` and rename the section.

## The upgrade test

`scripts/upgrade-test.sh <older ref> <database URL>` proves that an older version's database, with its data, works with this version and can roll back:

1. The older version migrates a new database and makes the demo site.
2. Through its own API, it commits an ontology node, imports 600 readings and uploads a dataset (`scripts/upgrade_check.py write`).
3. This version migrates to head and reads all of that back through its API.
4. This version migrates back down to the older version's revision.
5. The older version reads the data again.

CI's API job runs it from `main` on every pull request, and from the latest release tag once there is one.

## Making a release

1. **Prepare** in a pull request:
   1. Check the version against what the top section of the changelog holds (see above). If it has to change, run `node scripts/version.js set X.Y.Z`.
   2. Replace **Unreleased** in its heading with the date: `## [X.Y.Z] - YYYY-MM-DD`.
   3. Merge it once CI is green.
2. **Tag** that merge commit on `main`, then push the tag:
   ```sh
   git tag -a vX.Y.Z -m "Tiles X.Y.Z"
   git push origin vX.Y.Z
   ```
   Or, where tags can't be pushed (an agent's session), run the **Release** workflow by hand with the version (`X.Y.Z`) and that commit's full SHA: it makes the tag itself once its checks pass.
3. **Automation.** Pushing the tag, or running it by hand, starts the **Release** workflow.
   1. It checks four things:
      - the tagged commit is on `main`;
      - CI passed on it;
      - every file states `X.Y.Z`;
      - the changelog section for it has a date.
   2. It publishes the images `tiles-api`, `tiles-web` and `tiles-edge`, tagged `X.Y.Z` and `X.Y`.
   3. It publishes a GitHub release with the changelog section as its notes and these files:
      - the Helm chart (`tiles-X.Y.Z.tgz`, its images pinned to `X.Y.Z`);
      - the edge agent as one file (`tiles-edge-X.Y.Z.pyz`);
      - the software bills of materials (CycloneDX) of the source (`tiles-source-X.Y.Z.cdx.json`) and of each published image (`tiles-api-image-X.Y.Z.cdx.json`, and the same for `edge` and `web`), written and checked by `scripts/sbom.sh`;
      - their `SHA256SUMS`.

   If the last job fails (an SBOM couldn't be written, say), the tag and the images are already out, and a new run by hand stops at "already exists". Open the failed run and choose **Re-run failed jobs**: it makes the files again and publishes the release. If the released commit itself is at fault, fix it on `main` and release the next patch version.
4. **Start the next version** in the next pull request: run `node scripts/version.js set` with the planned version (usually the next minor), and add its `## [X.Y.Z] - Unreleased` section above. Until that section has entries, What's new shows the release's.
5. **Deploy** the released chart, or the repository's chart with the image tags pinned (`images.api.tag=X.Y.Z`, `images.web.tag=X.Y.Z`), with `helm upgrade`. The API migrates as it starts. Take a backup first ([backups](runbooks/backups.md)).

**Pre-releases** (`X.Y.Z-rc.1`) follow the same steps and are marked as pre-releases on GitHub.

## Testing a release without publishing it

Run the **Release** workflow by hand with **dry_run** ticked, from the branch to test: Actions, Release, Run workflow, or

```sh
gh workflow run release.yml --ref <branch> -f version=X.Y.Z -f commit=<full SHA> -f dry_run=true
```

`X.Y.Z` is the version the files state on that commit. The run makes and checks the same files a release has and keeps them, with the notes, as its `release-dry-run` artifact. It makes no tag, no images and no release. What differs from a release:

- the commit needn't be on `main` or have passed CI, and its changelog section may still say Unreleased;
- the images' SBOMs are read from the latest `main` images, as this commit's are not published.

So a dry run doesn't test pushing the tag, publishing the images or creating the release.

## Rolling back

If a release has to be undone, do it in this order. The older version can't start on a newer schema: its pods' `tiles-migrate upgrade` doesn't know the newer revision. The newer version mustn't keep running on an older one.

1. **Stop the writers.** Scale the API to zero (`kubectl scale deploy/<release>-api --replicas=0`) and suspend the CronJobs. Edge agents buffer meanwhile.
2. **Migrate down with the newer version.** Run its image once: `kubectl run tiles-downgrade --rm -it --restart=Never --image=…/tiles-api:X.Y.Z -- tiles-migrate downgrade <the older version's revision>`. Give it the same secrets as the API. `tiles-migrate current` shows a version's revision, and each release's notes name its new migrations. The upgrade test proves this path for every change.
3. **Go back to the older images:** `helm rollback`, or pin the older image tags. The API's pods start, and the jobs resume.
4. **Data a migration down can't keep:** if a migration was not reversible (a major release says so), restore the backup taken before the upgrade instead of steps 2 and 3.
