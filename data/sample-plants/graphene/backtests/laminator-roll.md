# Backtest: Laminator roll

- **Data:** simulated: the graphene sample plant (Sorrel Carbon, Ashcombe), a made-up year, not a real plant's
- **Model:** `signal-median` 1.0.0, window output `median`, hourly windows
- **Inputs:** `{k}.roll_temp_spread` (joined within 5 min)
- **Events:** the MES's unplanned `DT-LAM` stops on TL-01, TL-02
- **Warning horizon:** 14.0 d before a stop
- **Setting:** window 120, k 4, persist 2, chosen on October to March from 36
- **Target:** recall at least 70.0%, at most 0.05 false warnings a day per machine, a median warning time of at least 2.0 d
- **Windows:** 17,520
- **Judged on:** at least 5 stops pooled over the machines, like machines (transfer lines, one failure mode); a period with fewer is not judged
- **Result:** beats its target on 6 stops in the year, recall 100.0% (6/6, 95% CI 60.9% to 100.0%)

| Period | Recall | Warnings | False per day | Warning time (median, min to max) | Verdict |
|---|--:|--:|--:|---|---|
| October to March (chosen on) | 100.0% (2/2, 95% CI 34.2% to 100.0%) | 7 | 0.000 | 8.3 d (4.7 d to 12.0 d) | not judged (2 of 5 stops) |
| April to September (held out) | 100.0% (4/4, 95% CI 51.0% to 100.0%) | 9 | 0.000 | 8.2 d (4.0 d to 10.2 d) | not judged (4 of 5 stops) |
| The year | 100.0% (6/6, 95% CI 60.9% to 100.0%) | 16 | 0.000 | 8.2 d (4.0 d to 12.0 d) | beats |

## Stops in the year

| Machine | Stop | Warned | Warning time |
|---|---|---|--:|
| TL-01 | 2025-10-29T16:43+00:00 | yes | 12.0 d |
| TL-01 | 2026-09-15T01:00+01:00 | yes | 10.2 d |
| TL-02 | 2025-12-08T06:00+00:00 | yes | 4.7 d |
| TL-02 | 2026-04-17T15:50+01:00 | yes | 4.0 d |
| TL-02 | 2026-06-26T02:00+01:00 | yes | 7.1 d |
| TL-02 | 2026-09-25T16:15+01:00 | yes | 9.2 d |
