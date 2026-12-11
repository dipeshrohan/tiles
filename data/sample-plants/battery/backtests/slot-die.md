# Backtest: Slot die lips

- **Data:** simulated: the battery sample plant (Kestrel Energy, Varnhem), a made-up year, not a real plant's
- **Model:** `signal-median` 1.0.0, window output `median`, hourly windows
- **Inputs:** `{k}.coating_weight_cv` (joined within 5 min)
- **Events:** the MES's unplanned `DT-DIE` stops (and `SLOT`, its older name) on CT-C1, CT-A1
- **Warning horizon:** 14.0 d before a stop
- **Setting:** window 120, k 5, persist 4, chosen on October to March from 36
- **Target:** recall at least 70.0%, at most 0.05 false warnings a day per machine, a median warning time of at least 12.0 h
- **Windows:** 13,761
- **Judged on:** at least 5 stops pooled over the machines, like machines (coaters, one failure mode); a period with fewer is not judged
- **Result:** not judged: 4 stops in the year, fewer than 5, recall 100.0% (4/4, 95% CI 51.0% to 100.0%)

| Period | Recall | Warnings | False per day | Warning time (median, min to max) | Verdict |
|---|--:|--:|--:|---|---|
| October to March (chosen on) | 100.0% (3/3, 95% CI 43.8% to 100.0%) | 8 | 0.009 | 2.7 d (2.2 d to 13.8 d) | not judged (3 of 5 stops) |
| April to September (held out) | 100.0% (1/1, 95% CI 20.6% to 100.0%) | 4 | 0.008 | 3.5 d (3.5 d to 3.5 d) | not judged (1 of 5 stops) |
| The year | 100.0% (4/4, 95% CI 51.0% to 100.0%) | 12 | 0.008 | 3.1 d (2.2 d to 13.8 d) | not judged (4 of 5 stops) |

## Stops in the year

| Machine | Stop | Warned | Warning time |
|---|---|---|--:|
| CT-A1 | 2025-10-22T00:28+02:00 | yes | 2.7 d |
| CT-A1 | 2025-12-31T04:39+01:00 | yes | 13.8 d |
| CT-A1 | 2026-02-16T18:16+01:00 | yes | 2.2 d |
| CT-A1 | 2026-06-17T07:02+02:00 | yes | 3.5 d |
