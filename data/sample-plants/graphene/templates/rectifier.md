# Detector template: Electropolishing rectifier

- **Data:** simulated: the graphene sample plant (Sorrel Carbon, Ashcombe), a made-up year, not a real plant's
- **Template:** `rectifier`: machines of kind `electropolishing-line`, the signal measuring `ripple` in %, warning of `DT-EPL`
- **Settings tried:** window 200, k 3, 4, 5, persist 3, above (T7.02's grid), each machine's best on its own history
- **Warning horizon:** 14.0 d before a stop
- **Target (the failure-mode backtest's):** recall at least 70%, at most 0.05 false warnings a day per machine, a median warning time of at least 2.0 d
- **Pooled over the machines:** recall 66.6% (2/3, 95% CI 20.7% to 93.9%), 0.005 false a day, median warning time 41.7 h: not judged: 3 of 5 stops (in-sample: each setting was chosen on the history it is scored on)

| Machine | Tag | Readings | Setting chosen | Recall | False per day | Stops |
|---|---|--:|---|--:|--:|--:|
| EP-01 | `ep01.current_ripple` | 105,120 | window 200, k 3, persist 3 | 66.6% (2/3, 95% CI 20.7% to 93.9%) | 0.005 | 3 |
