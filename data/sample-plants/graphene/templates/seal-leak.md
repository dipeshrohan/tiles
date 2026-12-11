# Detector template: Tube seal leak

- **Data:** simulated: the graphene sample plant (Sorrel Carbon, Ashcombe), a made-up year, not a real plant's
- **Template:** `seal-leak`: machines of kind `cvd-reactor`, the signal measuring `content` in ppm, warning of `DT-VAC`
- **Settings tried:** window 200, k 3, 4, 5, persist 3, above (T7.02's grid), each machine's best on its own history
- **Warning horizon:** 14.0 d before a stop
- **Target (the failure-mode backtest's):** recall at least 70%, at most 0.05 false warnings a day per machine, a median warning time of at least 12.0 h
- **Pooled over the machines:** recall 100.0% (8/8, 95% CI 67.5% to 100.0%), 0.000 false a day, median warning time 8.7 d: beats its target (in-sample: each setting was chosen on the history it is scored on)

| Machine | Tag | Readings | Setting chosen | Recall | False per day | Stops |
|---|---|--:|---|--:|--:|--:|
| CVD-01 | `cvd01.oxygen` | 105,120 | window 200, k 4, persist 3 | 100.0% (2/2, 95% CI 34.2% to 100.0%) | 0.000 | 2 |
| CVD-02 | `cvd02.oxygen` | 105,120 | window 200, k 4, persist 3 | 100.0% (2/2, 95% CI 34.2% to 100.0%) | 0.000 | 2 |
| CVD-03 | `cvd03.oxygen` | 105,120 | window 200, k 4, persist 3 | 100.0% (2/2, 95% CI 34.2% to 100.0%) | 0.000 | 2 |
| CVD-04 | `cvd04.oxygen` | 105,120 | window 200, k 4, persist 3 | 100.0% (2/2, 95% CI 34.2% to 100.0%) | 0.000 | 2 |
| CVD-05 | - | - | - | no signal of the measure in this unit | - | - |
