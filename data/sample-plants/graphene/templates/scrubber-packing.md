# Detector template: Exhaust scrubber packing

- **Data:** simulated: the graphene sample plant (Sorrel Carbon, Ashcombe), a made-up year, not a real plant's
- **Template:** `scrubber-packing`: machines of kind `scrubber`, the signal measuring `pressure` in mbar, warning of `DT-EXH`, `SCRB`
- **Settings tried:** window 200, k 3, 4, 5, persist 3, above (T7.02's grid), each machine's best on its own history
- **Warning horizon:** 14.0 d before a stop
- **Target (the failure-mode backtest's):** recall at least 70%, at most 0.05 false warnings a day per machine, a median warning time of at least 2.0 d
- **Pooled over the machines:** recall 50.0% (1/2, 95% CI 9.4% to 90.6%), 0.000 false a day, median warning time 27.4 h: not judged: 2 of 5 stops (in-sample: each setting was chosen on the history it is scored on)

| Machine | Tag | Readings | Setting chosen | Recall | False per day | Stops |
|---|---|--:|---|--:|--:|--:|
| SC-01 | `sc01.differential_pressure` | 104,688 | window 200, k 3, persist 3 | 50.0% (1/2, 95% CI 9.4% to 90.6%) | 0.000 | 2 |
