# Backtest: Slitter blades

- **Data:** simulated: the battery sample plant (Kestrel Energy, Varnhem), a made-up year, not a real plant's
- **Model:** `signal-median` 1.0.0, window output `median`, hourly windows
- **Inputs:** `{k}.burr_height` (joined within 5 min)
- **Events:** the MES's unplanned `DT-BLD` stops on SL-C1, SL-A1
- **Warning horizon:** 14.0 d before a stop
- **Setting:** window 240, k 3, persist 2, chosen on October to March from 36
- **Target:** recall at least 70.0%, at most 0.05 false warnings a day per machine, a median warning time of at least 12.0 h
- **Windows:** 5,217
- **Judged on:** at least 5 stops pooled over the machines, like machines (slitters, one failure mode); a period with fewer is not judged
- **Result:** misses its target on 7 stops in the year, recall 100.0% (7/7, 95% CI 64.5% to 100.0%)

| Period | Recall | Warnings | False per day | Warning time (median, min to max) | Verdict |
|---|--:|--:|--:|---|---|
| October to March (chosen on) | 100.0% (3/3, 95% CI 43.8% to 100.0%) | 4 | 0.000 | 3.4 h (3.2 h to 6.3 h) | not judged (3 of 5 stops) |
| April to September (held out) | 100.0% (4/4, 95% CI 51.0% to 100.0%) | 4 | 0.000 | 3.5 h (2.7 h to 6.4 h) | not judged (4 of 5 stops) |
| The year | 100.0% (7/7, 95% CI 64.5% to 100.0%) | 8 | 0.002 | 3.4 h (2.7 h to 6.4 h) | **misses** |

## Stops in the year

| Machine | Stop | Warned | Warning time |
|---|---|---|--:|
| SL-C1 | 2026-09-12T06:03+02:00 | yes | 3.2 h |
| SL-A1 | 2025-11-11T16:23+01:00 | yes | 3.2 h |
| SL-A1 | 2026-02-14T23:48+01:00 | yes | 3.4 h |
| SL-A1 | 2026-03-29T03:01+02:00 | yes | 6.3 h |
| SL-A1 | 2026-05-07T19:03+02:00 | yes | 2.7 h |
| SL-A1 | 2026-08-10T04:54+02:00 | yes | 3.7 h |
| SL-A1 | 2026-09-19T05:44+02:00 | yes | 6.4 h |
