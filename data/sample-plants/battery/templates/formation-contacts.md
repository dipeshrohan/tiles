# Detector template: Formation rack contacts

- **Data:** simulated: the battery sample plant (Kestrel Energy, Varnhem), a made-up year, not a real plant's
- **Template:** `formation-contacts`: machines of kind `formation-rack`, the signal measuring `resistance` in mΩ, warning of `DT-FRM`
- **Settings tried:** window 200, k 3, 4, 5, persist 3, above (T7.02's grid), each machine's best on its own history
- **Warning horizon:** 14.0 d before a stop
- **Target (the failure-mode backtest's):** recall at least 70%, at most 0.05 false warnings a day per machine, a median warning time of at least 12.0 h
- **Pooled over the machines:** recall 0.0% (0/3, 95% CI 0.0% to 56.2%), 0.002 false a day, median warning time 0 s: not judged: 3 of 5 stops (in-sample: each setting was chosen on the history it is scored on)

| Machine | Tag | Readings | Setting chosen | Recall | False per day | Stops |
|---|---|--:|---|--:|--:|--:|
| FM-01 | `fm01.contact_resistance` | 104,688 | window 200, k 4, persist 3 | 0.0% (0/2, 95% CI 0.0% to 65.8%) | 0.000 | 2 |
| FM-02 | `fm02.contact_resistance` | 104,688 | window 200, k 4, persist 3 | 0.0% (0/1, 95% CI 0.0% to 79.4%) | 0.000 | 1 |
| FM-03 | `fm03.contact_resistance` | 104,688 | window 200, k 3, persist 3 | - | 0.003 | 0 |
| FM-04 | `fm04.contact_resistance` | 104,688 | window 200, k 3, persist 3 | - | 0.005 | 0 |
