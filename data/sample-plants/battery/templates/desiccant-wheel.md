# Detector template: Dry room desiccant wheel

- **Data:** simulated: the battery sample plant (Kestrel Energy, Varnhem), a made-up year, not a real plant's
- **Template:** `desiccant-wheel`: machines of kind `dry-room`, the signal measuring `pressure` in Pa, warning of `DT-DRM`
- **Settings tried:** window 200, k 3, 4, 5, persist 3, above (T7.02's grid), each machine's best on its own history
- **Warning horizon:** 14.0 d before a stop
- **Target (the failure-mode backtest's):** recall at least 70%, at most 0.05 false warnings a day per machine, a median warning time of at least 12.0 h
- **Pooled over the machines:** recall 0.0% (0/1, 95% CI 0.0% to 79.4%), 0.000 false a day, median warning time 0 s: not judged: 1 of 5 stops (in-sample: each setting was chosen on the history it is scored on)

| Machine | Tag | Readings | Setting chosen | Recall | False per day | Stops |
|---|---|--:|---|--:|--:|--:|
| DR-01 | `dh01.wheel_dp` | 105,120 | window 200, k 3, persist 3 | 0.0% (0/1, 95% CI 0.0% to 79.4%) | 0.000 | 1 |
