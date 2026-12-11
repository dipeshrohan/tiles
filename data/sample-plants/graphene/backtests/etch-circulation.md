# Backtest: Etchant circulation

- **Data:** simulated: the graphene sample plant (Sorrel Carbon, Ashcombe), a made-up year, not a real plant's
- **Model:** `signal-median` 1.0.0, window output `median`, hourly windows
- **Inputs:** `{k}.etch_flow` (joined within 5 min)
- **Events:** the MES's unplanned `DT-ETC` stops on TL-01, TL-02
- **Warning horizon:** 14.0 d before a stop
- **Setting:** window 120, k 3, persist 3, below, chosen on October to March from 36
- **Target:** recall at least 70.0%, at most 0.05 false warnings a day per machine, a median warning time of at least 12.0 h
- **Windows:** 17,520
- **Judged on:** at least 5 stops pooled over the machines, like machines (transfer lines, one failure mode); a period with fewer is not judged
- **Result:** not judged: 1 stop in the year, fewer than 5, recall 100.0% (1/1, 95% CI 20.6% to 100.0%)

| Period | Recall | Warnings | False per day | Warning time (median, min to max) | Verdict |
|---|--:|--:|--:|---|---|
| October to March (chosen on) | - | 0 | 0.000 | - | not judged (0 of 5 stops) |
| April to September (held out) | 100.0% (1/1, 95% CI 20.6% to 100.0%) | 3 | 0.000 | 10.8 d (10.8 d to 10.8 d) | not judged (1 of 5 stops) |
| The year | 100.0% (1/1, 95% CI 20.6% to 100.0%) | 3 | 0.000 | 10.8 d (10.8 d to 10.8 d) | not judged (1 of 5 stops) |

## Stops in the year

| Machine | Stop | Warned | Warning time |
|---|---|---|--:|
| TL-02 | 2026-09-01T22:16+01:00 | yes | 10.8 d |
