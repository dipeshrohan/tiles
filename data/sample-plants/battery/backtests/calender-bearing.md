# Backtest: Calender roll bearings

- **Data:** simulated: the battery sample plant (Kestrel Energy, Varnhem), a made-up year, not a real plant's
- **Model:** `signal-median` 1.0.0, window output `median`, hourly windows
- **Inputs:** `{k}.bearing_vibration` (joined within 5 min)
- **Events:** the MES's unplanned `DT-CAL` stops on CL-C1, CL-A1
- **Warning horizon:** 14.0 d before a stop
- **Setting:** window 240, k 5, persist 4, chosen on October to March from 36
- **Target:** recall at least 70.0%, at most 0.05 false warnings a day per machine, a median warning time of at least 2.0 d
- **Windows:** 17,520
- **Judged on:** at least 5 stops pooled over the machines, like machines (calenders, one failure mode); a period with fewer is not judged
- **Result:** not judged: 1 stop in the year, fewer than 5, recall 100.0% (1/1, 95% CI 20.6% to 100.0%)

| Period | Recall | Warnings | False per day | Warning time (median, min to max) | Verdict |
|---|--:|--:|--:|---|---|
| October to March (chosen on) | - | 35 | 0.102 | - | not judged (0 of 5 stops) |
| April to September (held out) | 100.0% (1/1, 95% CI 20.6% to 100.0%) | 32 | 0.077 | 11.5 d (11.5 d to 11.5 d) | not judged (1 of 5 stops) |
| The year | 100.0% (1/1, 95% CI 20.6% to 100.0%) | 67 | 0.089 | 11.5 d (11.5 d to 11.5 d) | not judged (1 of 5 stops) |

## Stops in the year

| Machine | Stop | Warned | Warning time |
|---|---|---|--:|
| CL-A1 | 2026-08-15T00:29+02:00 | yes | 11.5 d |
