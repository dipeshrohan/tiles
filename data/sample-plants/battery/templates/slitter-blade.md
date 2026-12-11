# Detector template: Slitter blades

- **Data:** simulated: the battery sample plant (Kestrel Energy, Varnhem), a made-up year, not a real plant's
- **Template:** `slitter-blade`: machines of kind `slitter`, the signal measuring `burr` in µm, warning of `DT-BLD`
- **Settings tried:** window 200, k 3, 4, 5, persist 3, above (T7.02's grid), each machine's best on its own history
- **Warning horizon:** 14.0 d before a stop
- **Target (the failure-mode backtest's):** recall at least 70%, at most 0.05 false warnings a day per machine, a median warning time of at least 12.0 h
- **Pooled over the machines:** recall 87.5% (7/8, 95% CI 52.9% to 97.8%), 0.003 false a day, median warning time 6.6 h: misses its target (in-sample: each setting was chosen on the history it is scored on)

| Machine | Tag | Readings | Setting chosen | Recall | False per day | Stops |
|---|---|--:|---|--:|--:|--:|
| SL-A1 | `sla1.burr_height` | 10,232 | window 200, k 3, persist 3 | 83.3% (5/6, 95% CI 43.6% to 97.0%) | 0.003 | 6 |
| SL-C1 | `slc1.burr_height` | 10,632 | window 200, k 3, persist 3 | 100.0% (2/2, 95% CI 34.2% to 100.0%) | 0.003 | 2 |
