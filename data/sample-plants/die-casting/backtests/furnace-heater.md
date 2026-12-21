# Backtest: Holding furnace heater

- **Model:** `furnace-heater` 1.0.0, window output `heater_excess`, hourly windows
- **Inputs:** `hf{n}.heater_power`, `hf{n}.bath_temp`, `{k}.cycle_time` (joined within 5 min)
- **Events:** the MES's unplanned `DT-FUR` stops on DC-01, DC-02, DC-03, DC-04
- **Warning horizon:** 14.0 d before a stop
- **Setting:** window 240, k 3, persist 2, chosen on October to March from 36
- **Target:** recall at least 70.0%, at most 0.05 false warnings a day per cell, a median warning time of at least 2.0 d
- **Windows:** 49,308
- **Judged on:** at least 5 stops pooled over the cells, like machines (die casters, one failure mode); a period with fewer is not judged
- **Result:** beats its target on 7 stops in the two years, recall 100.0% (7/7, 95% CI 64.5% to 100.0%)

| Period | Recall | Warnings | False per day | Warning time (median, min to max) | Verdict |
|---|--:|--:|--:|---|---|
| October to March (chosen on) | 100.0% (3/3, 95% CI 43.8% to 100.0%) | 14 | 0.000 | 9.1 d (5.6 d to 10.5 d) | not judged (3 of 5 stops) |
| April to September (held out) | 100.0% (1/1, 95% CI 20.6% to 100.0%) | 2 | 0.000 | 5.9 d (5.9 d to 5.9 d) | not judged (1 of 5 stops) |
| The year | 100.0% (4/4, 95% CI 51.0% to 100.0%) | 16 | 0.000 | 7.5 d (5.6 d to 10.5 d) | not judged (4 of 5 stops) |
| October 2024 to September 2025: the earlier year (held out) | 100.0% (3/3, 95% CI 43.8% to 100.0%) | 17 | 0.008 | 7.3 d (5.5 d to 10.4 d) | not judged (3 of 5 stops) |
| Both years | 100.0% (7/7, 95% CI 64.5% to 100.0%) | 33 | 0.004 | 7.3 d (5.5 d to 10.5 d) | beats |

## Stops in the earlier year

| Cell | Stop | Warned | Warning time |
|---|---|---|--:|
| DC-02 | 2025-01-16T17:22+01:00 | yes | 10.4 d |
| DC-04 | 2025-01-28T12:15+01:00 | yes | 7.3 d |
| DC-04 | 2025-07-01T23:33+02:00 | yes | 5.5 d |

## Stops in the year

| Cell | Stop | Warned | Warning time |
|---|---|---|--:|
| DC-01 | 2026-03-09T12:49+01:00 | yes | 5.6 d |
| DC-02 | 2026-04-24T00:18+02:00 | yes | 5.9 d |
| DC-03 | 2026-03-04T18:45+01:00 | yes | 9.1 d |
| DC-04 | 2026-01-17T00:36+01:00 | yes | 10.5 d |
