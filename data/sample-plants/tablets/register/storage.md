# How many readings to keep

Three ways to record the same sensors. Rates are measured (`load-measurement.md`): 21,200 readings loaded a second,
13 bytes a reading compressed in the database, 4 bytes in the files. The rows of A and C are counted from
`sensors.csv`; B is an estimate.

| | Rows a year | Files | Database, compressed | Load |
| --- | --- | --- | --- | --- |
| A. Every sensor at its own rate (1 s to 1 h) | 27.6 billion | 110 GB | 359 GB | 15 days |
| B. Own rate, stored when it changes | 5.0 to 6.6 billion | 20 to 27 GB | 65 to 86 GB | 65 to 87 hours |
| C. At most one reading a minute | 2.4 billion | 10 GB | 31 GB | 31 hours |

B drops a reading that repeats the last one. Its share, 18 to 24 %, was measured on a published year of a real tablet
press (seven of its products, 547,184 rows of 10 signals every 10 s): 24 % with every change kept, 18 % when changes
under 1 % of the range are dropped, one reading at least every 10 minutes. It is one machine type at 10 s, stops
included; other machines and 1 s readings were not measured, so B may be well off.

C loses what happens within a minute: a feeder's refill (6 to 10 s), a dryer cell's filling (60 to 180 s), a
press's force spikes.

## Making, checking and loading the year

- **Making.** Two stages from one seed. First the year's events, lot by lot (runs, stops, wear, scrap, repairs, energy):
  the small files, committed. Then the readings, each month and machine group from its own seed and the events, so any
  piece can be made alone and the pieces run in parallel. Plain Python writes about 470,000 rows a second a core, before
  any process model, so C takes at least 1.4 core hours and A at least 16; the model will take more, not measured yet.
- **CI.** The year's events, every check on them and one full day of every sensor, compared with the manifest's
  SHA-256s, loaded and questioned. A day of C is 6.6 million readings, about 5 minutes to load. The whole year's
  SHA-256s are checked by a workflow run by hand. Until that has run, the year isn't called checked.
- **Loading.** The same loader, month by month. Three loaders at once were no faster on this machine.
- **This container** has about 50 GB free: C fits, B may not, A doesn't.
