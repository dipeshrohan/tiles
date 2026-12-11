# Backtest: Tube seal leak

- **Data:** simulated: the graphene sample plant (Sorrel Carbon, Ashcombe), a made-up year, not a real plant's
- **Model:** `signal-median` 1.0.0, window output `median`, hourly windows
- **Inputs:** `{k}.oxygen` (joined within 5 min)
- **Events:** the MES's unplanned `DT-VAC` stops on CVD-01, CVD-02, CVD-03, CVD-04
- **Warning horizon:** 14.0 d before a stop
- **Setting:** window 120, k 4, persist 4, cooldown 24, chosen on October to March from 36
- **Target:** recall at least 70.0%, at most 0.05 false warnings a day per machine, a median warning time of at least 12.0 h
- **Windows:** 35,040
- **Judged on:** at least 5 stops pooled over the machines, like machines (CVD reactors, one failure mode); a period with fewer is not judged
- **Result:** beats its target on 8 stops in the year, recall 100.0% (8/8, 95% CI 67.5% to 100.0%)

| Period | Recall | Warnings | False per day | Warning time (median, min to max) | Verdict |
|---|--:|--:|--:|---|---|
| October to March (chosen on) | 100.0% (5/5, 95% CI 56.5% to 100.0%) | 19 | 0.008 | 12.8 d (8.0 d to 13.8 d) | beats |
| April to September (held out) | 100.0% (3/3, 95% CI 43.8% to 100.0%) | 10 | 0.005 | 12.6 d (7.6 d to 12.7 d) | not judged (3 of 5 stops) |
| The year | 100.0% (8/8, 95% CI 67.5% to 100.0%) | 29 | 0.008 | 12.6 d (7.6 d to 13.8 d) | beats |

## Stops in the year

| Machine | Stop | Warned | Warning time |
|---|---|---|--:|
| CVD-01 | 2025-12-17T17:00+00:00 | yes | 8.0 d |
| CVD-01 | 2026-04-27T09:00+01:00 | yes | 12.6 d |
| CVD-02 | 2026-03-26T00:35+00:00 | yes | 8.2 d |
| CVD-02 | 2026-07-29T06:59+01:00 | yes | 7.6 d |
| CVD-03 | 2025-11-03T13:00+00:00 | yes | 13.3 d |
| CVD-03 | 2026-03-23T09:00+00:00 | yes | 12.8 d |
| CVD-04 | 2025-12-16T21:00+00:00 | yes | 13.8 d |
| CVD-04 | 2026-09-21T09:00+01:00 | yes | 12.7 d |
