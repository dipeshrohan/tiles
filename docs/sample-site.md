# The sample site

Opened without a Tiles server, the pages that need one show a **sample site** instead of an empty page (#654): Aldermoor Castings, the made-up die-casting plant of [data/sample-plants/die-casting](../data/sample-plants/die-casting/README.md), in its three busiest months (March to May 2026). It comes page by page; **Warnings** and **Signals** so far (`SAMPLED` in `js/lib/sample.ts`). The other pages still say they need the server, or show the older small demo plant.

## Where its answers come from

Nothing it shows is made up in the browser. An answer is one of three things:

- **recorded**: what the real API answered for the demo site (`docker compose --profile demo up`), written by `scripts/sample-site.js` into `js/page-sample-plant.js` and `js/page-sample-warnings.js`;
- **worked out as the API does**: filters and searches, the steps people take on a warning, and readings cut into buckets for a chart. `test/fixtures/sample-warnings.json` and `sample-signals.json` hold both sides to the same results (`test/sample-site.test.js`, `api/tests/test_sample_site.py`);
- **refused**: anything else says that it needs a Tiles server. A button that always would says so before it is used (`needsServer` in `js/lib/sample.ts`: a tooltip, and a message when it is pressed), such as **Edit** on Signals.

The recorder changes only what differs from one load of the demo to the next: times are put back to the plant's own, ids are made from what they name, and numbers are kept to 9 significant digits. What happened as the demo was loaded is dated at the end of the readings, except a warning being raised: the demo's detectors ran over three months at once, so that is dated at the warning's start, the reading at which the detector decides. On a running site it is a few minutes later, once the detector job has run.

## How it works

`sampleContext` (`js/lib/sample.ts`) gives a sampled page a context whose `api` is the ordinary typed client (`js/lib/api.ts`) with `fetch` answered by `js/lib/sample-site.ts`. The page's code is the same as with a server. The sample site and its data are files of their own (`js/page-sample*.js`), loaded when a sampled page is first opened, from the web or from `file://`, and never with a server connected.

- **Dates** are moved on by whole weeks on the plant's clock (Europe/Berlin), so the readings end within the last week and weekdays and shifts stay as they were, also across a clock change. The page shows that clock, as a connected site's does, unless you chose this browser's in Your preferences. The number of weeks is kept in the browser, so nothing moves from visit to visit, until the data is four weeks behind.
- **Batch tables** are named by a month of the plant's own year (`X-ray results DC-01 2026-03`), which the moved dates no longer show; the sample counts its months instead (`X-ray results DC-01, month 1`).
- **A page's own state** (its filters, the record open) is kept apart from a real site's, so nothing narrowed on the sample carries over when a server is connected.
- **What people do** (steps on warnings, saved views) is kept in the browser under `sample`, as they wrote it and when they did it. When the data moves on, their steps are dated anew once, in the same order, so they still follow the warnings they are on. **Settings → Reset workspace** clears it.

## Recording it again

After a change to the demo's plant, its models or detectors, or to what the API answers:

```sh
docker compose --profile demo up --build --wait
node scripts/sample-site.js   # TILES_API and TILES_TOKEN name another API, and a sign-in
npm run build
```

CI's Demo stack job runs `node scripts/sample-site.js --check` against the demo it has loaded, and fails when the recording isn't what the API answers.
