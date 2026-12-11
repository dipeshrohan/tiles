# Detector template: Calender roll bearings

- **Data:** simulated: the battery sample plant (Kestrel Energy, Varnhem), a made-up year, not a real plant's
- **Template:** `calender-bearing`: machines of kind `calender`, the signal measuring `vibration` in mm/s, warning of `DT-CAL`
- **Settings tried:** window 200, k 3, 4, 5, persist 3, above (T7.02's grid), each machine's best on its own history
- **Warning horizon:** 14.0 d before a stop
- **Target (the failure-mode backtest's):** recall at least 70%, at most 0.05 false warnings a day per machine, a median warning time of at least 2.0 d
- **Pooled over the machines:** recall 100.0% (1/1, 95% CI 20.6% to 100.0%), 6.427 false a day, median warning time 11.6 d: not judged: 1 of 5 stops (in-sample: each setting was chosen on the history it is scored on)

| Machine | Tag | Readings | Setting chosen | Recall | False per day | Stops |
|---|---|--:|---|--:|--:|--:|
| CL-A1 | `cla1.bearing_vibration` | 105,120 | window 200, k 4, persist 3 | 100.0% (1/1, 95% CI 20.6% to 100.0%) | 6.146 | 1 |
| CL-C1 | `clc1.bearing_vibration` | 105,120 | window 200, k 3, persist 3 | - | 6.709 | 0 |
