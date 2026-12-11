# Detector template: Laminator roll

- **Data:** simulated: the graphene sample plant (Sorrel Carbon, Ashcombe), a made-up year, not a real plant's
- **Template:** `laminator-roll`: machines of kind `transfer-line`, the signal measuring `variation` in °C, warning of `DT-LAM`
- **Settings tried:** window 200, k 3, 4, 5, persist 3, above (T7.02's grid), each machine's best on its own history
- **Warning horizon:** 14.0 d before a stop
- **Target (the failure-mode backtest's):** recall at least 70%, at most 0.05 false warnings a day per machine, a median warning time of at least 2.0 d
- **Pooled over the machines:** recall 33.3% (2/6, 95% CI 9.6% to 70.1%), 0.001 false a day, median warning time 33.9 h: misses its target (in-sample: each setting was chosen on the history it is scored on)

| Machine | Tag | Readings | Setting chosen | Recall | False per day | Stops |
|---|---|--:|---|--:|--:|--:|
| TL-01 | `tl01.roll_temp_spread` | 105,120 | window 200, k 3, persist 3 | 100.0% (2/2, 95% CI 34.2% to 100.0%) | 0.003 | 2 |
| TL-02 | `tl02.roll_temp_spread` | 105,120 | window 200, k 3, persist 3 | 0.0% (0/4, 95% CI 0.0% to 49.0%) | 0.000 | 4 |
