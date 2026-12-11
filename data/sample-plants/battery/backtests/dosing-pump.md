# Backtest: Electrolyte dosing pump

- **Data:** simulated: the battery sample plant (Kestrel Energy, Varnhem), a made-up year, not a real plant's
- **Model:** `signal-median` 1.0.0, window output `median`, hourly windows
- **Inputs:** `{k}.fill_weight` (joined within 5 min)
- **Events:** the MES's unplanned `DT-FIL` stops on EF-01
- **Warning horizon:** 14.0 d before a stop
- **Setting:** window 120, k 3, persist 2, below, chosen on October to March from 36
- **Target:** recall at least 70.0%, at most 0.05 false warnings a day per machine, a median warning time of at least 2.0 d
- **Windows:** 7,915
- **Judged on:** at least 5 stops pooled over the machines, like machines (electrolyte fillers, one failure mode); a period with fewer is not judged
- **Result:** not judged: 1 stop in the year, fewer than 5, recall 100.0% (1/1, 95% CI 20.6% to 100.0%)

| Period | Recall | Warnings | False per day | Warning time (median, min to max) | Verdict |
|---|--:|--:|--:|---|---|
| October to March (chosen on) | - | 0 | 0.000 | - | not judged (0 of 5 stops) |
| April to September (held out) | 100.0% (1/1, 95% CI 20.6% to 100.0%) | 7 | 0.000 | 3.6 d (3.6 d to 3.6 d) | not judged (1 of 5 stops) |
| The year | 100.0% (1/1, 95% CI 20.6% to 100.0%) | 7 | 0.000 | 3.6 d (3.6 d to 3.6 d) | not judged (1 of 5 stops) |

## Stops in the year

| Machine | Stop | Warned | Warning time |
|---|---|---|--:|
| EF-01 | 2026-06-23T03:43+02:00 | yes | 3.6 d |
