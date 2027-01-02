# The sample site

Opened without a Tiles server, the pages that need one show a **sample site** instead of an empty page (#654): Aldermoor Castings, the made-up die-casting plant of [data/sample-plants/die-casting](../data/sample-plants/die-casting/README.md), in its three busiest months (March to May 2026). It comes page by page; **Warnings**, **Signals**, the **Data explorer**, **Plant**, the **Shopfloor**, **Maintenance history**, **Work orders**, the **Correlation finder**, **Insights** and **Warning performance** so far (`SAMPLED` in `js/lib/sample.ts`). The other pages still say they need the server, or show the older small demo plant.

## Where its answers come from

Nothing it shows is made up in the browser. An answer is one of three things:

- **recorded**: what the real API answered for the demo site (`docker compose --profile demo up`), written by `scripts/sample-site.js` into `js/page-sample-*.js` ([which files](#its-readings));
- **worked out as the API does**: filters and searches, the steps people take on a warning, and readings cut into buckets for a chart, and wear checks. `test/fixtures/sample-warnings.json`, `sample-signals.json` and `sample-readings.json` hold both sides to the same results (`test/sample-site.test.js`, `test/sample-readings.test.js`, `api/tests/test_sample_site.py`);
  A place's coverage, remaining life with the next planned stop, and a machine's timeline are worked out too, in `js/lib/sample-floor.ts` from `js/page-sample-floor.js` (each machine's coverage, the components, planned stops and design models) and the recorded readings, events and warnings; CI compares 182 of these answers with the API's own (`scripts/sample-answers.js`) and `test/sample-floor.test.js` tries the rules the plant's data doesn't;
  **Maintenance history** searches, filters and pages the plant's past jobs as the API does (`js/lib/sample-maintenance.ts`), from every job the demo's API lists, in `js/page-sample-maintenance.js`; `test/fixtures/sample-maintenance.json` holds both sides to it, and CI asks the API the same questions;
  **Work orders** follow the API's rules (`js/lib/sample-orders.ts`; `test/fixtures/sample-orders.json` holds both sides to each step and refusal, and to the exported file). The first is Tiles' own draft, worked out from the recorded remaining life as `tiles-draft-work-orders` does it, 60 days ahead of a wear limit. That setting is the sample's alone, as the page says: the demo's site has Tiles draft none. One component is that near its limit, DC-03's plunger. The draft is worked out at each request, as the job's latest run (every 15 minutes) left it, until someone first changes a work order; from then on all are kept. One closed or cancelled is drafted again at the next run, as the recorded readings still ask for it;
  **The Correlation finder** runs over four of the plant's twelve batch tables, the last month of each casting machine: every shot with its process values and X-ray result, in `js/page-sample-table-<machine>.js`, loaded when that table is opened (at most 310 KB compressed; the list needs none). All twelve would be about 3 MB, so the page says which are here. The effects, intervals, sentences, hints and refusals are worked out as `api_datasets.py` does (`js/lib/sample-tables.ts`), held to it by `test/fixtures/sample-tables.json` and, over the recorded tables, by CI asking the API the same 32 questions. A warning links only the tables that are here;
  **Insights** start empty: none is invented. They follow the API's rules (`js/lib/sample-insights.ts`, in the same fixture), so nobody accepts their own. Only the question is kept in the browser, not its evidence: asking again reads the same readings and shots, at the dates they have moved to (across a clock change, averages over several hours start an hour earlier or later). One whose table, column or signal a later recording no longer has says so in place of its evidence, and can still be edited and deleted. A tab left open while another moves the dates on has its changes refused, and loads again once another page or record is opened;
  **Warning performance** is scored as `performance.py` does (`js/lib/sample-performance.ts`; `test/fixtures/sample-performance.json` holds both sides to six reports on a small site), from the recorded warnings, events, planned stops and what each detector has judged, in `js/page-sample-floor.js`. It opens with the three failures the detectors watch and 14 days ahead, in the form for anyone to change, and the page says so: a real site opens with every code and 8 hours, which here counts some 2,500 single scrapped parts that no detector watches for. CI asks the API for the same days: 4 of 4 such stops warned of in the last 30 days, 7 of 11 in 90. Days are 24 hours, as the API counts them: once the sample’s dates lie across a clock change, its last 90 days begin an hour later or earlier on the plant’s clock, and a few events fewer or more are in them. A warning you resolve as a true alarm counts as its stop's cause. Changing the planned stops or a detector's asset needs a server;
  **The ROI report** is made as `roi.py` makes it (`js/lib/sample-roi.ts`; `test/fixtures/sample-roi.json` holds both sides to the same reports and refusals, the Markdown and the digest to the letter), and CI asks the API for the plant's own last 30 days against the 90 before. Its form opens with those days, as the plant ran no pilot, which the page says; the stop length, costs and parts are left for you to enter. The Markdown carries one line the API's has not: that the plant is made up. The digest doesn't cover it;
- **refused**: anything else says that it needs a Tiles server. A button that always would says so before it is used (`needsServer` in `js/lib/sample.ts`: a tooltip, and a message when it is pressed), such as **Edit** on Signals.

The recorder changes only what differs from one load of the demo to the next: times are put back to the plant's own, ids are made from what they name, and numbers are kept to 9 significant digits, except readings (below). What happened as the demo was loaded is dated at the end of the readings, except a warning being raised: the demo's detectors ran over three months at once, so that is dated at the warning's start, the reading at which the detector decides. On a running site it is a few minutes later, once the detector job has run.

## How it works

`sampleContext` (`js/lib/sample.ts`) gives a sampled page a context whose `api` is the ordinary typed client (`js/lib/api.ts`) with `fetch` answered by `js/lib/sample-site.ts`. The page's code is the same as with a server. The sample site and its data are files of their own (`js/page-sample*.js`), loaded when a sampled page is first opened, from the web or from `file://`, and never with a server connected.

- **Dates** are moved on by whole weeks on the plant's clock (Europe/Berlin), so the readings end within the last week and weekdays and shifts stay as they were, also across a clock change. The page shows that clock, as a connected site's does, unless you chose this browser's in Your preferences. In the night the clocks go back, 02:00 to 03:00 comes twice while the plant’s own night had it once: the first of the two shows no readings, which a real site’s would. The number of weeks is kept in the browser, so nothing moves from visit to visit, until the data is four weeks behind.
- **Order numbers** of maintenance jobs stay as in the plant's file while their dates move on, so a number that names a year is not the year shown; the page says so. The days in a filter move on with a link, as an explorer's range does (`sample=<weeks>`).
- **Batch tables** are named by a month of the plant's own year (`X-ray results DC-01 2026-03`), which the moved dates no longer show; the sample counts its months instead (`X-ray results DC-01, month 1`).
- **Batch tables' times** move on with the readings. The demo leaves them as the plant's own file has them.
- **A page's own state** (its filters, the record open) is kept apart from a real site's, so nothing narrowed on the sample carries over when a server is connected.
- **What people do** (steps on warnings, work orders, insights, saved views) is kept in the browser under `sample`, as they wrote it and when they did it. When the data moves on, their steps are dated anew once, in the same order, so they still follow the warnings they are on; the day a work order is due moves on with the plant's planned stops, and the range an insight asks about with the readings. **Settings → Reset workspace** clears it.

## Two plants

Without a server, the Ontology builder and the site wizard work on a plant of this browser's own, which starts as a small demo. **Plant** and **Shopfloor** show the sample's, and the browser's own beside it once someone has changed it (commits or staged changes beyond the demo's: `hasOwn` in `js/lib/which-plant.ts`), so no work becomes unreachable. The two can hold the same node ids (`line-1`), so an address names the plant: `?plant=own`, or `?plant=sample` where there are two. An address that names none and a place is the sample's, unless only the browser's own plant has that place; one with no place opens the plant shown last. A named plant that isn't in this browser is said to be missing, with a way to the sample.

## Its readings

Three months of every signal are too much to load in a browser, so they are kept in two layers, in files by machine (`dc01` to `dc04`, and `other` for the rest of the plant). A page asks for the ones it needs:

| File | What it holds |
|---|---|
| `js/page-sample-week-<group>.js` | every reading of the last seven days, and the curves of each machine's latest 20 shots whole; at most 98 KB compressed, so a first chart stays under 100 KiB |
| `js/page-sample-hours-<group>.js` | all three months by the hour: each hour's number of readings, average, minimum and maximum; of a signal read once an hour, each reading at its own time |
| `js/page-sample-events.js` | the MES's stops and scrap and the other event streams, whole |

The plant's own tags are exact in both. What a model worked out is exact in the last week too (a wear check on rounded readings can come out differently), and kept to 9 digits by the hour. All of them together are 2.9 MiB; nobody loads them at once.

A chart longer than the last week is drawn from the hours, in averages of whole hours, as the API gives when it is asked for that range on the hour; the page names their length, and which hours they are when the range isn't on the hour (a comparison takes the same whole hours of both). A signal read once an hour is given as the API gives it. What isn't kept is refused (`sample_range`), with a range that works:

- **a stretch further back than the last week with no whole hour in it**, and shots before the latest 20;
- **a wear check** over more than two days or not near the end of the readings: it looks back over three times its range, reading by reading, and only a week is kept so. Keeping the last 21 days whole would allow a week's check, at about three times the size of the week files; the two days are the smaller choice, and never an answer that differs from the server's.

**Links** to the explorer name a range. On the sample they also say how many weeks its dates had been moved on (`sample=29`), so one opened weeks later is moved on by the rest and shows the same readings. **Last 24 h** and the like count from the end of the readings, not from now, and the page gives that date beside the range.

## Recording it again

After a change to the demo's plant, its models or detectors, or to what the API answers:

```sh
docker compose --profile demo up --build --wait
node scripts/sample-site.js   # TILES_API and TILES_TOKEN name another API, and a sign-in
                              # TILES_PSQL runs psql on its database, for the batch tables' rows
npm run build
```

CI's Demo stack job runs `node scripts/sample-site.js --check` against the demo it has loaded, and fails when the recording isn't what the API answers, or when what the sample works out for the Plant page isn't. Only a model's outputs may differ, in their last digits, which depend on the machine that worked them out.
