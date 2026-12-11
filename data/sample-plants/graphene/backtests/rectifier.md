# Backtest: Electropolishing rectifier

- **Data:** simulated: the graphene sample plant (Sorrel Carbon, Ashcombe), a made-up year, not a real plant's
- **Model:** `signal-median` 1.0.0, window output `median`, hourly windows
- **Inputs:** `{k}.current_ripple` (joined within 5 min)
- **Events:** the MES's unplanned `DT-EPL` stops on EP-01
- **Warning horizon:** 14.0 d before a stop
- **Setting:** window 120, k 3, persist 2, chosen on October to March from 36
- **Target:** recall at least 70.0%, at most 0.05 false warnings a day per machine, a median warning time of at least 2.0 d
- **Windows:** 8,760
- **Judged on:** at least 5 stops pooled over the machines, like machines (electropolishing lines, one failure mode); a period with fewer is not judged
- **Result:** not judged: 3 stops in the year, fewer than 5, recall 100.0% (3/3, 95% CI 43.8% to 100.0%)

| Period | Recall | Warnings | False per day | Warning time (median, min to max) | Verdict |
|---|--:|--:|--:|---|---|
| October to March (chosen on) | 100.0% (2/2, 95% CI 34.2% to 100.0%) | 7 | 0.000 | 9.0 d (7.6 d to 10.5 d) | not judged (2 of 5 stops) |
| April to September (held out) | 100.0% (1/1, 95% CI 20.6% to 100.0%) | 4 | 0.011 | 8.1 d (8.1 d to 8.1 d) | not judged (1 of 5 stops) |
| The year | 100.0% (3/3, 95% CI 43.8% to 100.0%) | 11 | 0.008 | 8.1 d (7.6 d to 10.5 d) | not judged (3 of 5 stops) |

## Stops in the year

| Machine | Stop | Warned | Warning time |
|---|---|---|--:|
| EP-01 | 2026-01-16T10:43+00:00 | yes | 10.5 d |
| EP-01 | 2026-03-24T14:03+00:00 | yes | 7.6 d |
| EP-01 | 2026-06-03T17:00+01:00 | yes | 8.1 d |
