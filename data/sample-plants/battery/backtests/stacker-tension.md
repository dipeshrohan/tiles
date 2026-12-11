# Backtest: Stacker separator tension

- **Data:** simulated: the battery sample plant (Kestrel Energy, Varnhem), a made-up year, not a real plant's
- **Model:** `signal-median` 1.0.0, window output `median`, hourly windows
- **Inputs:** `{k}.separator_tension` (joined within 5 min)
- **Events:** the MES's unplanned `DT-STK` stops on ST-01, ST-02
- **Warning horizon:** 14.0 d before a stop
- **Setting:** window 240, k 3, persist 2, below, chosen on October to March from 36
- **Target:** recall at least 70.0%, at most 0.05 false warnings a day per machine, a median warning time of at least 12.0 h
- **Windows:** 15,836
- **Judged on:** at least 5 stops pooled over the machines, like machines (stackers, one failure mode); a period with fewer is not judged
- **Result:** beats its target on 10 stops in the year, recall 100.0% (10/10, 95% CI 72.2% to 100.0%)

| Period | Recall | Warnings | False per day | Warning time (median, min to max) | Verdict |
|---|--:|--:|--:|---|---|
| October to March (chosen on) | 100.0% (5/5, 95% CI 56.5% to 100.0%) | 5 | 0.000 | 2.5 d (33.0 h to 8.3 d) | beats |
| April to September (held out) | 100.0% (5/5, 95% CI 56.5% to 100.0%) | 7 | 0.000 | 4.2 d (42.5 h to 4.3 d) | beats |
| The year | 100.0% (10/10, 95% CI 72.2% to 100.0%) | 12 | 0.000 | 2.6 d (33.0 h to 8.3 d) | beats |

## Stops in the year

| Machine | Stop | Warned | Warning time |
|---|---|---|--:|
| ST-01 | 2025-11-29T10:57+01:00 | yes | 33.0 h |
| ST-01 | 2026-03-11T14:50+01:00 | yes | 35.9 h |
| ST-01 | 2026-05-21T18:08+02:00 | yes | 4.3 d |
| ST-01 | 2026-06-25T12:30+02:00 | yes | 42.5 h |
| ST-02 | 2025-11-09T21:58+01:00 | yes | 2.8 d |
| ST-02 | 2025-11-15T08:49+01:00 | yes | 8.3 d |
| ST-02 | 2025-12-15T15:10+01:00 | yes | 2.5 d |
| ST-02 | 2026-05-14T07:08+02:00 | yes | 4.2 d |
| ST-02 | 2026-06-01T05:28+02:00 | yes | 43.5 h |
| ST-02 | 2026-07-05T18:45+02:00 | yes | 4.2 d |
