# Detector template: Dryer fan

- **Data:** simulated: the battery sample plant (Kestrel Energy, Varnhem), a made-up year, not a real plant's
- **Template:** `dryer-fan`: machines of kind `coater`, the signal measuring `current` in A, warning of `DT-DRY`
- **Settings tried:** window 200, k 3, 4, 5, persist 3, above (T7.02's grid), each machine's best on its own history
- **Warning horizon:** 14.0 d before a stop
- **Target (the failure-mode backtest's):** recall at least 70%, at most 0.05 false warnings a day per machine, a median warning time of at least 2.0 d
- **Pooled over the machines:** recall 0.0% (0/2, 95% CI 0.0% to 65.8%), 0.060 false a day, median warning time 0 s: not judged: 2 of 5 stops (in-sample: each setting was chosen on the history it is scored on)

| Machine | Tag | Readings | Setting chosen | Recall | False per day | Stops |
|---|---|--:|---|--:|--:|--:|
| CT-A1 | `cta1.dryer_fan_current` | 105,120 | window 200, k 5, persist 3 | 0.0% (0/2, 95% CI 0.0% to 65.8%) | 0.058 | 2 |
| CT-C1 | `ctc1.dryer_fan_current` | 105,120 | window 200, k 3, persist 3 | - | 0.063 | 0 |
