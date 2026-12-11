# Detector template: Heater element

- **Data:** simulated: the graphene sample plant (Sorrel Carbon, Ashcombe), a made-up year, not a real plant's
- **Template:** `heater-element`: machines of kind `cvd-reactor`, the signal measuring `power` in kW, warning of `DT-HTR`
- **Settings tried:** window 200, k 3, 4, 5, persist 3, above (T7.02's grid), each machine's best on its own history
- **Warning horizon:** 14.0 d before a stop
- **Target (the failure-mode backtest's):** recall at least 70%, at most 0.05 false warnings a day per machine, a median warning time of at least 2.0 d
- **Pooled over the machines:** recall 100.0% (4/4, 95% CI 51.0% to 100.0%), 0.176 false a day, median warning time 9.9 d: not judged: 4 of 5 stops (in-sample: each setting was chosen on the history it is scored on)

| Machine | Tag | Readings | Setting chosen | Recall | False per day | Stops |
|---|---|--:|---|--:|--:|--:|
| CVD-01 | `cvd01.heater_power` | 105,120 | window 200, k 3, persist 3 | 100.0% (1/1, 95% CI 20.6% to 100.0%) | 0.170 | 1 |
| CVD-02 | `cvd02.heater_power` | 105,120 | window 200, k 3, persist 3 | 100.0% (1/1, 95% CI 20.6% to 100.0%) | 0.187 | 1 |
| CVD-03 | `cvd03.heater_power` | 105,120 | window 200, k 3, persist 3 | 100.0% (1/1, 95% CI 20.6% to 100.0%) | 0.176 | 1 |
| CVD-04 | `cvd04.heater_power` | 105,120 | window 200, k 3, persist 3 | 100.0% (1/1, 95% CI 20.6% to 100.0%) | 0.170 | 1 |
| CVD-05 | - | - | - | no signal of the measure in this unit | - | - |
