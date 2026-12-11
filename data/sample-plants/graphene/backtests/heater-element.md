# Backtest: Heater element

- **Data:** simulated: the graphene sample plant (Sorrel Carbon, Ashcombe), a made-up year, not a real plant's
- **Model:** `signal-median` 1.0.0, window output `median`, hourly windows
- **Inputs:** `{k}.heater_power` (joined within 5 min)
- **Events:** the MES's unplanned `DT-HTR` stops on CVD-01, CVD-02, CVD-03, CVD-04
- **Warning horizon:** 14.0 d before a stop
- **Setting:** window 120, k 3, persist 4, cooldown 24, chosen on October to March from 36
- **Target:** recall at least 70.0%, at most 0.05 false warnings a day per machine, a median warning time of at least 2.0 d
- **Windows:** 35,040
- **Judged on:** at least 5 stops pooled over the machines, like machines (CVD reactors, one failure mode); a period with fewer is not judged
- **Result:** not judged: 4 stops in the year, fewer than 5, recall 25.0% (1/4, 95% CI 4.5% to 70.0%)

| Period | Recall | Warnings | False per day | Warning time (median, min to max) | Verdict |
|---|--:|--:|--:|---|---|
| October to March (chosen on) | 0.0% (0/2, 95% CI 0.0% to 65.8%) | 8 | 0.011 | - | not judged (2 of 5 stops) |
| April to September (held out) | 50.0% (1/2, 95% CI 9.4% to 90.6%) | 32 | 0.042 | 13.9 d (13.9 d to 13.9 d) | not judged (2 of 5 stops) |
| The year | 25.0% (1/4, 95% CI 4.5% to 70.0%) | 40 | 0.027 | 13.9 d (13.9 d to 13.9 d) | not judged (4 of 5 stops) |

## Stops in the year

| Machine | Stop | Warned | Warning time |
|---|---|---|--:|
| CVD-01 | 2026-03-27T11:20+00:00 | **no** | - |
| CVD-02 | 2026-06-09T07:00+01:00 | yes | 13.9 d |
| CVD-03 | 2026-07-10T15:00+01:00 | **no** | - |
| CVD-04 | 2026-03-03T20:28+00:00 | **no** | - |
