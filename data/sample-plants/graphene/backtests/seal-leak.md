# Backtest: Tube seal leak

- **Data:** simulated: the graphene sample plant (Sorrel Carbon, Ashcombe), a made-up year, not a real plant's
- **Model:** `signal-median` 1.0.0, window output `median`, hourly windows
- **Inputs:** `{k}.oxygen` (joined within 5 min)
- **Events:** the MES's unplanned `DT-VAC` stops on CVD-01, CVD-02, CVD-03, CVD-04
- **Warning horizon:** 14.0 d before a stop
- **Setting:** window 120, k 4, persist 4, cooldown 24, chosen on October to March from 36
- **Target:** recall at least 70.0%, at most 0.05 false warnings a day per machine, a median warning time of at least 12.0 h
- **Windows:** 35,040
- **Judged on:** at least 5 stops pooled over the machines, like machines (CVD reactors, one failure mode); a period with fewer is not judged
- **Result:** beats its target on 8 stops in the year, recall 100.0% (8/8, 95% CI 67.5% to 100.0%)

| Period | Recall | Warnings | False per day | Warning time (median, min to max) | Verdict |
|---|--:|--:|--:|---|---|
| October to March (chosen on) | 100.0% (5/5, 95% CI 56.5% to 100.0%) | 19 | 0.008 | 12.8 d (8.0 d to 13.8 d) | beats |
| April to September (held out) | 100.0% (3/3, 95% CI 43.8% to 100.0%) | 10 | 0.005 | 12.6 d (7.6 d to 12.7 d) | not judged (3 of 5 stops) |
| The year | 100.0% (8/8, 95% CI 67.5% to 100.0%) | 29 | 0.008 | 12.6 d (7.6 d to 13.8 d) | beats |

## Stops in the year

| Machine | Stop | Warned | Warning time |
|---|---|---|--:|
| CVD-01 | 2025-12-17T17:00+00:00 | yes | 8.0 d |
| CVD-01 | 2026-04-27T09:00+01:00 | yes | 12.6 d |
| CVD-02 | 2026-03-26T00:35+00:00 | yes | 8.2 d |
| CVD-02 | 2026-07-29T06:59+01:00 | yes | 7.6 d |
| CVD-03 | 2025-11-03T13:00+00:00 | yes | 13.3 d |
| CVD-03 | 2026-03-23T09:00+00:00 | yes | 12.8 d |
| CVD-04 | 2025-12-16T21:00+00:00 | yes | 13.8 d |
| CVD-04 | 2026-09-21T09:00+01:00 | yes | 12.7 d |

## Each stop's warnings

Every warning started in the 14.0 d before the stop: the first is the one counted, the last is the nearest to the stop.

| Machine | Stop | Warnings | First (ahead) | Last (ahead) |
|---|---|--:|---|---|
| CVD-01 | 2025-12-17T17:00+00:00 | 2 | 2025-12-09T17:55+00:00 (8.0 d) | 2025-12-16T18:55+00:00 (22.1 h) |
| CVD-01 | 2026-04-27T09:00+01:00 | 2 | 2026-04-14T18:55+01:00 (12.6 d) | 2026-04-21T19:55+01:00 (5.5 d) |
| CVD-02 | 2026-03-26T00:35+00:00 | 2 | 2026-03-17T18:55+00:00 (8.2 d) | 2026-03-24T18:55+00:00 (29.7 h) |
| CVD-02 | 2026-07-29T06:59+01:00 | 2 | 2026-07-21T15:55+01:00 (7.6 d) | 2026-07-28T18:55+01:00 (12.1 h) |
| CVD-03 | 2025-11-03T13:00+00:00 | 2 | 2025-10-21T07:55+01:00 (13.3 d) | 2025-10-28T13:55+00:00 (6.0 d) |
| CVD-03 | 2026-03-23T09:00+00:00 | 2 | 2026-03-10T13:55+00:00 (12.8 d) | 2026-03-17T16:55+00:00 (5.7 d) |
| CVD-04 | 2025-12-16T21:00+00:00 | 3 | 2025-12-03T01:55+00:00 (13.8 d) | 2025-12-16T17:55+00:00 (3.1 h) |
| CVD-04 | 2026-09-21T09:00+01:00 | 2 | 2026-09-08T16:55+01:00 (12.7 d) | 2026-09-15T17:55+01:00 (5.6 d) |

## Warnings that match no stop

12 of the year's 29 warnings have no stop in the 14.0 d after them.

| Machine | Warning | The machine's next stop |
|---|---|---|
| CVD-01 | 2025-11-26T10:55+00:00 | 2025-12-17T17:00+00:00, 21.3 d later |
| CVD-01 | 2025-12-02T16:55+00:00 | 2025-12-17T17:00+00:00, 15.0 d later |
| CVD-01 | 2026-03-25T22:55+00:00 | 2026-04-27T09:00+01:00, 32.4 d later |
| CVD-01 | 2026-03-31T22:55+01:00 | 2026-04-27T09:00+01:00, 26.4 d later |
| CVD-01 | 2026-04-07T11:55+01:00 | 2026-04-27T09:00+01:00, 19.9 d later |
| CVD-02 | 2026-03-03T11:55+00:00 | 2026-03-26T00:35+00:00, 22.5 d later |
| CVD-02 | 2026-03-10T16:55+00:00 | 2026-03-26T00:35+00:00, 15.3 d later |
| CVD-02 | 2026-07-14T02:55+01:00 | 2026-07-29T06:59+01:00, 15.2 d later |
| CVD-03 | 2025-10-18T05:55+01:00 | 2025-11-03T13:00+00:00, 16.3 d later |
| CVD-03 | 2026-03-05T14:55+00:00 | 2026-03-23T09:00+00:00, 17.8 d later |
| CVD-04 | 2026-08-27T09:55+01:00 | 2026-09-21T09:00+01:00, 25.0 d later |
| CVD-04 | 2026-09-01T17:55+01:00 | 2026-09-21T09:00+01:00, 19.6 d later |

## The same warnings with a 7-day horizon

The setting and the target unchanged; a warning counts for a stop only in the 7.0 d before it, instead of 14.0 d. The verdict stays the year's, on 14.0 d.

| Horizon | Recall | False per day | Warning time (median) | Against the target |
|---|--:|--:|---|---|
| 14.0 d | 100.0% (8/8, 95% CI 67.5% to 100.0%) | 0.008 | 12.6 d | beats its target |
| 7.0 d | 100.0% (8/8, 95% CI 67.5% to 100.0%) | 0.015 | 3.4 d | beats its target |
