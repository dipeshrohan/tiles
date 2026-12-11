# Backtest: Exhaust scrubber packing

- **Data:** simulated: the graphene sample plant (Sorrel Carbon, Ashcombe), a made-up year, not a real plant's
- **Model:** `signal-median` 1.0.0, window output `median`, hourly windows
- **Inputs:** `{k}.differential_pressure` (joined within 5 min)
- **Events:** the MES's unplanned `DT-EXH` stops (and `SCRB`, its older name) on SC-01
- **Warning horizon:** 14.0 d before a stop
- **Setting:** window 120, k 4, persist 3, chosen on October to March from 36
- **Target:** recall at least 70.0%, at most 0.05 false warnings a day per machine, a median warning time of at least 2.0 d
- **Windows:** 8,724
- **Judged on:** at least 5 stops pooled over the machines, like machines (scrubbers, one failure mode); a period with fewer is not judged
- **Result:** not judged: 2 stops in the year, fewer than 5, recall 100.0% (2/2, 95% CI 34.2% to 100.0%)

| Period | Recall | Warnings | False per day | Warning time (median, min to max) | Verdict |
|---|--:|--:|--:|---|---|
| October to March (chosen on) | 100.0% (2/2, 95% CI 34.2% to 100.0%) | 7 | 0.006 | 11.5 d (9.6 d to 13.3 d) | not judged (2 of 5 stops) |
| April to September (held out) | - | 0 | 0.000 | - | not judged (0 of 5 stops) |
| The year | 100.0% (2/2, 95% CI 34.2% to 100.0%) | 7 | 0.003 | 11.5 d (9.6 d to 13.3 d) | not judged (2 of 5 stops) |

## Stops in the year

| Machine | Stop | Warned | Warning time |
|---|---|---|--:|
| SC-01 | 2025-10-28T16:00+00:00 | yes | 13.3 d |
| SC-01 | 2026-03-20T08:10+00:00 | yes | 9.6 d |
