# Backtest: Welding horn

- **Data:** simulated: the battery sample plant (Kestrel Energy, Varnhem), a made-up year, not a real plant's
- **Model:** `signal-median` 1.0.0, window output `median`, hourly windows
- **Inputs:** `{k}.weld_energy` (joined within 5 min)
- **Events:** the MES's unplanned `DT-WLD` stops on UW-01
- **Warning horizon:** 14.0 d before a stop
- **Setting:** window 120, k 3, persist 3, chosen on October to March from 36
- **Target:** recall at least 70.0%, at most 0.05 false warnings a day per machine, a median warning time of at least 12.0 h
- **Windows:** 7,912
- **Judged on:** at least 5 stops pooled over the machines, like machines (ultrasonic welders, one failure mode); a period with fewer is not judged
- **Result:** not judged: 2 stops in the year, fewer than 5, recall 100.0% (2/2, 95% CI 34.2% to 100.0%)

| Period | Recall | Warnings | False per day | Warning time (median, min to max) | Verdict |
|---|--:|--:|--:|---|---|
| October to March (chosen on) | 100.0% (1/1, 95% CI 20.6% to 100.0%) | 1 | 0.000 | 3.9 d (3.9 d to 3.9 d) | not judged (1 of 5 stops) |
| April to September (held out) | 100.0% (1/1, 95% CI 20.6% to 100.0%) | 3 | 0.011 | 42.6 h (42.6 h to 42.6 h) | not judged (1 of 5 stops) |
| The year | 100.0% (2/2, 95% CI 34.2% to 100.0%) | 4 | 0.006 | 2.8 d (42.6 h to 3.9 d) | not judged (2 of 5 stops) |

## Stops in the year

| Machine | Stop | Warned | Warning time |
|---|---|---|--:|
| UW-01 | 2026-01-25T01:09+01:00 | yes | 3.9 d |
| UW-01 | 2026-06-17T12:36+02:00 | yes | 42.6 h |
