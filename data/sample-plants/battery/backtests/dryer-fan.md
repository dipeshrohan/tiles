# Backtest: Dryer fan

- **Data:** simulated: the battery sample plant (Kestrel Energy, Varnhem), a made-up year, not a real plant's
- **Model:** `signal-median` 1.0.0, window output `median`, hourly windows
- **Inputs:** `{k}.dryer_fan_current` (joined within 5 min)
- **Events:** the MES's unplanned `DT-DRY` stops on CT-C1, CT-A1
- **Warning horizon:** 14.0 d before a stop
- **Setting:** window 240, k 5, persist 3, chosen on October to March from 36
- **Target:** recall at least 70.0%, at most 0.05 false warnings a day per machine, a median warning time of at least 2.0 d
- **Windows:** 17,520
- **Judged on:** at least 5 stops pooled over the machines, like machines (coaters, one failure mode); a period with fewer is not judged
- **Result:** not judged: 2 stops in the year, fewer than 5, recall 50.0% (1/2, 95% CI 9.4% to 90.6%)

| Period | Recall | Warnings | False per day | Warning time (median, min to max) | Verdict |
|---|--:|--:|--:|---|---|
| October to March (chosen on) | 100.0% (1/1, 95% CI 20.6% to 100.0%) | 2 | 0.000 | 12.6 d (12.6 d to 12.6 d) | not judged (1 of 5 stops) |
| April to September (held out) | 0.0% (0/1, 95% CI 0.0% to 79.4%) | 2 | 0.005 | - | not judged (1 of 5 stops) |
| The year | 50.0% (1/2, 95% CI 9.4% to 90.6%) | 4 | 0.003 | 12.6 d (12.6 d to 12.6 d) | not judged (2 of 5 stops) |

## Stops in the year

| Machine | Stop | Warned | Warning time |
|---|---|---|--:|
| CT-A1 | 2026-03-03T03:06+01:00 | yes | 12.6 d |
| CT-A1 | 2026-08-24T05:20+02:00 | **no** | - |
