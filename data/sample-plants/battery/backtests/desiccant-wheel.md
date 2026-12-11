# Backtest: Dry room desiccant wheel

- **Data:** simulated: the battery sample plant (Kestrel Energy, Varnhem), a made-up year, not a real plant's
- **Model:** `signal-median` 1.0.0, window output `median`, hourly windows
- **Inputs:** `{k}.wheel_dp` (joined within 5 min)
- **Events:** the MES's unplanned `DT-DRM` stops on DR-01
- **Warning horizon:** 14.0 d before a stop
- **Setting:** window 120, k 3, persist 2, chosen on October to March from 36
- **Target:** recall at least 70.0%, at most 0.05 false warnings a day per machine, a median warning time of at least 12.0 h
- **Windows:** 8,760
- **Judged on:** at least 5 stops pooled over the machines, like machines (dry rooms, one failure mode); a period with fewer is not judged
- **Result:** not judged: 1 stop in the year, fewer than 5, recall 100.0% (1/1, 95% CI 20.6% to 100.0%)

| Period | Recall | Warnings | False per day | Warning time (median, min to max) | Verdict |
|---|--:|--:|--:|---|---|
| October to March (chosen on) | 100.0% (1/1, 95% CI 20.6% to 100.0%) | 6 | 0.000 | 9.7 d (9.7 d to 9.7 d) | not judged (1 of 5 stops) |
| April to September (held out) | - | 1 | 0.005 | - | not judged (0 of 5 stops) |
| The year | 100.0% (1/1, 95% CI 20.6% to 100.0%) | 7 | 0.003 | 9.7 d (9.7 d to 9.7 d) | not judged (1 of 5 stops) |

## Stops in the year

| Machine | Stop | Warned | Warning time |
|---|---|---|--:|
| DR-01 | 2026-01-13T08:30+01:00 | yes | 9.7 d |
