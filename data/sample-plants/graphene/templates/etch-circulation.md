# Detector template: Etchant circulation

- **Data:** simulated: the graphene sample plant (Sorrel Carbon, Ashcombe), a made-up year, not a real plant's
- **Template:** `etch-circulation`: machines of kind `transfer-line`, the signal measuring `flow` in L/min, warning of `DT-ETC`
- **Settings tried:** window 200, k 3, 4, 5, persist 3, below (T7.02's grid), each machine's best on its own history
- **Warning horizon:** 14.0 d before a stop
- **Target (the failure-mode backtest's):** recall at least 70%, at most 0.05 false warnings a day per machine, a median warning time of at least 12.0 h
- **Pooled over the machines:** recall 100.0% (1/1, 95% CI 20.6% to 100.0%), 0.000 false a day, median warning time 12.5 h: not judged: 1 of 5 stops (in-sample: each setting was chosen on the history it is scored on)

| Machine | Tag | Readings | Setting chosen | Recall | False per day | Stops |
|---|---|--:|---|--:|--:|--:|
| TL-01 | `tl01.etch_flow` | 105,120 | window 200, k 3, persist 3, below | - | 0.000 | 0 |
| TL-02 | `tl02.etch_flow` | 105,120 | window 200, k 3, persist 3, below | 100.0% (1/1, 95% CI 20.6% to 100.0%) | 0.000 | 1 |
