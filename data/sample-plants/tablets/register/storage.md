# How many readings to keep

Four ways to record the same 6,584 sensors. Loading was measured on another plant (`load-measurement.md`): 21,200
readings a second, 13 bytes a reading compressed in the database, 4 bytes in the files. The rows of A and C are counted
from `sensors.csv`, B's share is measured on a made-up day of every sensor, D is C plus a count of moments.

| | Rows a year | Files | Database, compressed | Load |
| --- | --- | --- | --- | --- |
| A. Every sensor at its own rate (1 s to 1 day) | 40.7 billion | 163 GB | 529 GB | 22 days |
| B. Own rate, stored when it changes by 0.5 to 1 % | 5.0 to 8.2 billion | 20 to 33 GB | 65 to 107 GB | 66 to 108 hours |
| C. At most one reading a minute | 2.8 billion | 11 GB | 36 GB | 37 hours |
| D. C, and the own rate at the moments where seconds matter | 4.4 billion | 17 GB | 57 GB | 57 hours |

## D, the mix

Every sensor has its minute readings. On top, 1.6 billion quick readings at these moments (`storage_mix.py`,
`storage-mix.csv`):

| Moment | Sensors | Recorded each time | Times a year, each machine | Readings |
| --- | --- | --- | --- | --- |
| A feeder is refilled (flow, weight, level, speed, drive, factor, mode) | 464 | 60 s | 18,577 | 459 M |
| The receiver above it fills and empties (vacuum, level, valve) | 174 | 60 s | 18,577 | 194 M |
| A dryer cell fills (airflow, outlet and cell temperatures) | 54 | 30 s | 82,799 | 134 M |
| A dried key drops into the mill (speed, current, dryer pressure) | 18 | 30 s | 82,799 | 45 M |
| The press's force leaves its limits (all quick sensors of the press) | 189 | 60 s | 1,451 | 14 M |
| A line starts from standing (the whole line) | 1,629 | 20 min | 243 | 341 M |
| A line stops and goes on (the whole line) | 1,629 | 5 min | 730 | 256 M |
| A coating load starts or ends | 105 | 15 min | 1,119 | 11 M |
| A packing line stops and goes on | 270 | 90 s | 8,064 | 20 M |
| Film or foil is changed | 180 | 5 min | 1,872 | 10 M |
| A compressor loads or unloads | 33 | 60 s | 17,520 | 3 M |
| A wash ends | 55 | 5 min | 2,419 | 4 M |
| An alarm limit is passed or a machine trips (any machine) | 2,159 | 30 min before, 10 after | 24 | 71 M |

Refills, cells and keys follow from the balances. How often a line stops, spikes or trips, and how long to record, is
assumed: twice the stops would add 0.3 billion.

**What C loses and D keeps**

- A refill takes 5 to 10 s, so a reading a minute meets one in about nine; the disturbed flow after it is missed.
- A force spike lasts 1 to 5 s: one in 12 to 60 is seen.
- Which machine stopped first. In C the whole line stops between two readings.
- A cell that fills slowly: filling takes about two minutes, so C has two readings of it.
- The last minutes before a trip, second by second.

**What D loses against A:** seconds in quiet running, and anything quick that no limit, valve or stop marks.

**Two rules D needs**

- The quick readings get tags of their own beside the minute ones (`l1fd1.weight` and `l1fd1.weight.fast`). Tiles'
  detectors compare each reading with the last 200 readings, not the last hours (`detection.py`): 15 minutes of seconds
  in the same tag would push the whole baseline out.
- A recording starts only from what the plant itself sees: a valve, a start, a limit, a trip, false alarms included. If it
  started because the simulator knows a fault is coming, the data would give the answer away.

## B, stored on change

B drops a reading within 0.5 or 1 % of the normal range of the last one kept, and keeps one at least every 10 minutes.

- **On this register** (`storage_share.py`, `storage-share.csv`): 12 % is kept at 1 %, 20 % at 0.5 %, 53 % when every
  change is kept. With half the noise it is 9 and 16 %, with twice the noise 17 and 26 %: 3.8 to 10.8 billion rows. The
  shapes and the noise are assumed; only the noise of the quick signals was set from a real press.
- **On a published year of a real tablet press** (547,184 rows of 10 signals every 10 s, stops included): 18 % at 1 %,
  20 % at 0.5 %, 24 % when every change is kept.

## Making, checking and loading the year

- **Making.** Two stages from one seed. First the year's events, lot by lot (runs, stops, wear, scrap, repairs, energy):
  the small files, committed. Then the readings, each month and machine group from its own seed and the events, so any
  piece can be made alone and the pieces run in parallel. Plain Python writes about 470,000 rows a second a core, before
  any process model: at least 1.7 core hours for C, 2.6 for D, 24 for A. The model will take more, not measured yet.
- **CI.** The year's events, every check on them and one full day of every sensor, compared with the manifest's
  SHA-256s, loaded and questioned. A day of C is 7.7 million readings, about 6 minutes to load; of D 12 million, about
  9 to 10. The whole year's SHA-256s are checked by a workflow run by hand. Until that has run, the year isn't called checked.
- **Loading.** The same loader, month by month. Before compression a reading takes 148 bytes, so a month of D is about
  54 GB until it is compressed: it has to be compressed each week. Three loaders at once were no faster on this machine.
- **This container** has about 50 GB free: C fits; D fits only without its files or a part of the year at a time; A and B
  don't.
