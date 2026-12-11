# Backtest: Formation rack contacts

- **Data:** simulated: the battery sample plant (Kestrel Energy, Varnhem), a made-up year, not a real plant's
- **Model:** `signal-median` 1.0.0, window output `median`, hourly windows
- **Inputs:** `{k}.contact_resistance` (joined within 5 min)
- **Events:** the MES's unplanned `DT-FRM` stops on FM-01, FM-02, FM-03, FM-04
- **Warning horizon:** 14.0 d before a stop
- **Setting:** window 240, k 4, persist 3, chosen on October to March from 36
- **Target:** recall at least 70.0%, at most 0.05 false warnings a day per machine, a median warning time of at least 12.0 h
- **Windows:** 34,896
- **Judged on:** at least 5 stops pooled over the machines, like machines (formation racks, one failure mode); a period with fewer is not judged
- **Result:** not judged: 3 stops in the year, fewer than 5, recall 33.3% (1/3, 95% CI 6.1% to 79.3%)

| Period | Recall | Warnings | False per day | Warning time (median, min to max) | Verdict |
|---|--:|--:|--:|---|---|
| October to March (chosen on) | 50.0% (1/2, 95% CI 9.4% to 90.6%) | 2 | 0.000 | 10.5 d (10.5 d to 10.5 d) | not judged (2 of 5 stops) |
| April to September (held out) | 0.0% (0/1, 95% CI 0.0% to 79.4%) | 5 | 0.005 | - | not judged (1 of 5 stops) |
| The year | 33.3% (1/3, 95% CI 6.1% to 79.3%) | 7 | 0.003 | 10.5 d (10.5 d to 10.5 d) | not judged (3 of 5 stops) |

## Stops in the year

| Machine | Stop | Warned | Warning time |
|---|---|---|--:|
| FM-01 | 2026-01-26T13:00+01:00 | **no** | - |
| FM-01 | 2026-06-11T14:35+02:00 | **no** | - |
| FM-02 | 2026-02-05T23:38+01:00 | yes | 10.5 d |
