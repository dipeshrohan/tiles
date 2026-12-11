# Detector template: Slot die lips

- **Data:** simulated: the battery sample plant (Kestrel Energy, Varnhem), a made-up year, not a real plant's
- **Template:** `slot-die`: machines of kind `coater`, the signal measuring `variation` in %, warning of `DT-DIE`, `SLOT`
- **Settings tried:** window 200, k 3, 4, 5, persist 3, above (T7.02's grid), each machine's best on its own history
- **Warning horizon:** 14.0 d before a stop
- **Target (the failure-mode backtest's):** recall at least 70%, at most 0.05 false warnings a day per machine, a median warning time of at least 12.0 h
- **Pooled over the machines:** recall 66.6% (2/3, 95% CI 20.7% to 93.9%), 0.060 false a day, median warning time 4.2 d: not judged: 3 of 5 stops (in-sample: each setting was chosen on the history it is scored on)

| Machine | Tag | Readings | Setting chosen | Recall | False per day | Stops |
|---|---|--:|---|--:|--:|--:|
| CT-A1 | `cta1.coating_weight_cv` | 200,000 | window 200, k 3, persist 3 | 66.6% (2/3, 95% CI 20.7% to 93.9%) | 0.073 | 3 |
| CT-C1 | `ctc1.coating_weight_cv` | 200,000 | window 200, k 3, persist 3 | - | 0.047 | 0 |
