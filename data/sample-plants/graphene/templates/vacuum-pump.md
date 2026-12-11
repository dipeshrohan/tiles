# Detector template: Vacuum pump

- **Data:** simulated: the graphene sample plant (Sorrel Carbon, Ashcombe), a made-up year, not a real plant's
- **Template:** `vacuum-pump`: machines of kind `cvd-reactor`, the signal measuring `current` in A, warning of `DT-PMP`
- **Settings tried:** window 200, k 3, 4, 5, persist 3, above (T7.02's grid), each machine's best on its own history
- **Warning horizon:** 14.0 d before a stop
- **Target (the failure-mode backtest's):** recall at least 70%, at most 0.05 false warnings a day per machine, a median warning time of at least 2.0 d
- **Pooled over the machines:** recall 0.0% (0/2, 95% CI 0.0% to 65.8%), 0.000 false a day, median warning time 0 s: not judged: 2 of 5 stops (in-sample: each setting was chosen on the history it is scored on)

| Machine | Tag | Readings | Setting chosen | Recall | False per day | Stops |
|---|---|--:|---|--:|--:|--:|
| CVD-01 | `cvd01.pump_current` | 105,120 | window 200, k 3, persist 3 | - | 0.000 | 0 |
| CVD-02 | `cvd02.pump_current` | 105,120 | window 200, k 3, persist 3 | 0.0% (0/2, 95% CI 0.0% to 65.8%) | 0.000 | 2 |
| CVD-03 | `cvd03.pump_current` | 105,120 | window 200, k 3, persist 3 | - | 0.000 | 0 |
| CVD-04 | `cvd04.pump_current` | 105,120 | window 200, k 3, persist 3 | - | 0.000 | 0 |
| CVD-05 | - | - | - | no signal of the measure in this unit | - | - |
