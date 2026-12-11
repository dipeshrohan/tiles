# Detector template: Stacker separator tension

- **Data:** simulated: the battery sample plant (Kestrel Energy, Varnhem), a made-up year, not a real plant's
- **Template:** `stacker-tension`: machines of kind `stacker`, the signal measuring `tension` in N, warning of `DT-STK`
- **Settings tried:** window 200, k 3, 4, 5, persist 3, below (T7.02's grid), each machine's best on its own history
- **Warning horizon:** 14.0 d before a stop
- **Target (the failure-mode backtest's):** recall at least 70%, at most 0.05 false warnings a day per machine, a median warning time of at least 12.0 h
- **Pooled over the machines:** recall 16.6% (1/6, 95% CI 3.0% to 56.4%), 0.000 false a day, median warning time 23.6 h: misses its target (in-sample: each setting was chosen on the history it is scored on)

| Machine | Tag | Readings | Setting chosen | Recall | False per day | Stops |
|---|---|--:|---|--:|--:|--:|
| ST-01 | `st01.separator_tension` | 200,000 | window 200, k 3, persist 3, below | 33.3% (1/3, 95% CI 6.1% to 79.3%) | 0.000 | 3 |
| ST-02 | `st02.separator_tension` | 200,000 | window 200, k 3, persist 3, below | 0.0% (0/3, 95% CI 0.0% to 56.2%) | 0.000 | 3 |
