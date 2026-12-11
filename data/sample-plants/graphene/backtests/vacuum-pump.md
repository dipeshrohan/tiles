# Backtest: Vacuum pump

- **Data:** simulated: the graphene sample plant (Sorrel Carbon, Ashcombe), a made-up year, not a real plant's
- **Model:** `signal-median` 1.0.0, window output `median`, hourly windows
- **Inputs:** `{k}.pump_current` (joined within 5 min)
- **Events:** the MES's unplanned `DT-PMP` stops on CVD-01, CVD-02, CVD-03, CVD-04
- **Warning horizon:** 14.0 d before a stop
- **Setting:** window 120, k 3, persist 4, chosen on October to March from 36
- **Target:** recall at least 70.0%, at most 0.05 false warnings a day per machine, a median warning time of at least 2.0 d
- **Windows:** 35,040
- **Judged on:** at least 5 stops pooled over the machines, like machines (CVD reactors, one failure mode); a period with fewer is not judged
- **Result:** not judged: 2 stops in the year, fewer than 5, recall 100.0% (2/2, 95% CI 34.2% to 100.0%)

| Period | Recall | Warnings | False per day | Warning time (median, min to max) | Verdict |
|---|--:|--:|--:|---|---|
| October to March (chosen on) | - | 5 | 0.000 | - | not judged (0 of 5 stops) |
| April to September (held out) | 100.0% (2/2, 95% CI 34.2% to 100.0%) | 4 | 0.000 | 7.2 d (7.2 d to 7.3 d) | not judged (2 of 5 stops) |
| The year | 100.0% (2/2, 95% CI 34.2% to 100.0%) | 9 | 0.003 | 7.2 d (7.2 d to 7.3 d) | not judged (2 of 5 stops) |

## Stops in the year

| Machine | Stop | Warned | Warning time |
|---|---|---|--:|
| CVD-02 | 2026-04-07T15:00+01:00 | yes | 7.2 d |
| CVD-02 | 2026-07-07T15:00+01:00 | yes | 7.3 d |
