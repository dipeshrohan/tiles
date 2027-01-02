# How many readings to keep

Three ways to record the same sensors. Rates are measured (`load-measurement.md`): 21,200 readings loaded a second,
13 bytes a reading compressed in the database, 4 bytes in the files. The rows of A and C are counted from
`sensors.csv`; B's share is measured on a made-up day of every sensor.

|                                                   | Rows a year        | Files       | Database, compressed | Load           |
| ------------------------------------------------- | ------------------ | ----------- | -------------------- | -------------- |
| A. Every sensor at its own rate (1 s to 1 h)      | 27.4 billion       | 110 GB      | 356 GB               | 15 days        |
| B. Own rate, stored when it changes by 0.5 to 1 % | 4.2 to 6.7 billion | 17 to 27 GB | 55 to 87 GB          | 56 to 88 hours |
| C. At most one reading a minute                   | 2.2 billion        | 9 GB        | 29 GB                | 29 hours       |

B drops a reading that is within 0.5 or 1 % of the normal range of the last one kept, and keeps one at least every
10 minutes. Its share was measured twice:

- **On this register** (`storage_share.py`, `storage-share.csv`): one day of each sensor at its own rate, from the
  shape it is planned to have. 16 % is kept at 1 %, 24 % at 0.5 %, and 56 % when every change is kept. With half the
  noise it is 12 and 21 %, with twice the noise 20 and 30 %: 3.3 to 8.3 billion rows. The shapes and the noise are
  assumed; only the noise of the quick signals (forces, currents, flows) was set from a real press.
- **On a published year of a real tablet press** (547,184 rows of 10 signals every 10 s, stops included): 18 % at 1 %,
  20 % at 0.5 %, 24 % when every change is kept.

The quick signals make most of B's rows: 39 % of their 1 s readings are kept at 1 %, and 9 % of the temperatures'.

C loses what happens within a minute: a feeder's refill (6 to 10 s), a dryer cell's filling (60 to 180 s), a
press's force spikes.

## Making, checking and loading the year

- **Making.** Two stages from one seed. First the year's events, lot by lot (runs, stops, wear, scrap, repairs, energy):
  the small files, committed. Then the readings, each month and machine group from its own seed and the events, so any
  piece can be made alone and the pieces run in parallel. Plain Python writes about 470,000 rows a second a core, before
  any process model, so C takes at least 1.3 core hours and A at least 16; the model will take more, not measured yet.
- **CI.** The year's events, every check on them and one full day of every sensor, compared with the manifest's
  SHA-256s, loaded and questioned. A day of C is 6.1 million readings, about 5 minutes to load. The whole year's
  SHA-256s are checked by a workflow run by hand. Until that has run, the year isn't called checked.
- **Loading.** The same loader, month by month. Three loaders at once were no faster on this machine.
- **This container** has about 50 GB free: C fits, B may not, A doesn't.
