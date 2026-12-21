# Backtest: Die cooling, moving half

- **Model:** `die-cooling` 1.0.0, window output `over_limit`, hourly windows
- **Inputs:** `{k}.die_temp_moving`, `{k}.die_temp_fixed`, `{k}.cooling_flow_moving` (joined within 5 min)
- **Events:** the MES's unplanned `DT-DIE` stops on DC-01, DC-02, DC-03, DC-04
- **Warning horizon:** 14.0 d before a stop
- **Setting:** window 120, k 1, persist 4, flat spread 0.01, chosen on October to March from 18
- **Target:** recall at least 70.0%, at most 0.05 false warnings a day per cell, a median warning time of at least 2.0 d
- **Windows:** 49,316
- **Judged on:** at least 5 stops pooled over the cells, like machines (die casters, one failure mode); a period with fewer is not judged
- **Result:** beats its target on 16 stops in the two years, recall 93.7% (15/16, 95% CI 71.6% to 98.9%)

| Period | Recall | Warnings | False per day | Warning time (median, min to max) | Verdict |
|---|--:|--:|--:|---|---|
| October to March (chosen on) | 100.0% (4/4, 95% CI 51.0% to 100.0%) | 5 | 0.001 | 5.4 d (4.3 d to 6.3 d) | not judged (4 of 5 stops) |
| April to September (held out) | 100.0% (2/2, 95% CI 34.2% to 100.0%) | 2 | 0.001 | 7.6 d (6.1 d to 9.0 d) | not judged (2 of 5 stops) |
| The year | 100.0% (6/6, 95% CI 60.9% to 100.0%) | 7 | 0.001 | 5.9 d (4.3 d to 9.0 d) | beats |
| October 2024 to September 2025: the earlier year (held out) | 90.0% (9/10, 95% CI 59.5% to 98.3%) | 14 | 0.002 | 6.3 d (4.4 d to 9.4 d) | beats |
| Both years | 93.7% (15/16, 95% CI 71.6% to 98.9%) | 21 | 0.002 | 6.1 d (4.3 d to 9.4 d) | beats |

## Stops in the earlier year

| Cell | Stop | Warned | Warning time |
|---|---|---|--:|
| DC-01 | 2025-02-18T06:40+01:00 | yes | 5.6 d |
| DC-01 | 2025-04-25T00:53+02:00 | yes | 7.8 d |
| DC-01 | 2025-05-16T14:28+02:00 | yes | 6.3 d |
| DC-01 | 2025-06-13T00:02+02:00 | yes | 9.4 d |
| DC-03 | 2024-11-20T11:43+01:00 | yes | 8.5 d |
| DC-03 | 2025-01-08T01:26+01:00 | **no** | - |
| DC-03 | 2025-03-03T20:03+01:00 | yes | 4.4 d |
| DC-03 | 2025-05-12T04:52+02:00 | yes | 4.5 d |
| DC-03 | 2025-07-03T02:11+02:00 | yes | 6.9 d |
| DC-04 | 2025-07-02T08:54+02:00 | yes | 4.5 d |

## Stops in the year

| Cell | Stop | Warned | Warning time |
|---|---|---|--:|
| DC-01 | 2025-10-28T19:30+01:00 | yes | 6.3 d |
| DC-01 | 2025-12-08T01:00+01:00 | yes | 5.0 d |
| DC-01 | 2026-04-08T20:57+02:00 | yes | 9.0 d |
| DC-03 | 2026-03-14T11:51+01:00 | yes | 4.3 d |
| DC-03 | 2026-03-15T22:00+01:00 | yes | 5.7 d |
| DC-03 | 2026-05-29T14:44+02:00 | yes | 6.1 d |
