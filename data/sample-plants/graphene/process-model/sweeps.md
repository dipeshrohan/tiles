# Recommendation sweeps: sheet resistance of the film

- **Data:** simulated: the graphene sample plant (Sorrel Carbon, Ashcombe), a made-up year, not a real plant's
- **Model:** `graphene-sheet-resistance` 1.0.0, lowering `sheet_resistance` (Ω/sq)
- **Settable:** `zone2_temp` from 1035.0 to 1035.0 (SOP-CVD-01's recipe; it gives no band)
- **States:** from April to September, the half the model was judged on

| State | `zone2_temp` | `base_pressure` | `roughness` | Now (Ω/sq) | Proposal | Expected (Ω/sq) |
|---|--:|--:|--:|--:|---|--:|
| the half's median | 1035.0 | 0.0020 | 64.2 | 264.4 | no better inside the limits | - |
| CVD-04 run grown 2026-09-18T07:44+01:00 | 1034.9 | 0.0094 | 56.7 | 723.0 | `zone2_temp` 1035.0 | 722.7 |
| CVD-01 run grown 2026-04-24T14:12+01:00 | 1035.2 | 0.0092 | 61.2 | 710.3 | no better inside the limits | - |
| CVD-02 run grown 2026-07-28T18:26+01:00 | 1034.4 | 0.0087 | 51.9 | 681.1 | `zone2_temp` 1035.0 | 679.4 |
| CVD-01 run grown 2026-04-24T00:12+01:00 | 1034.7 | 0.0086 | 61.2 | 674.0 | `zone2_temp` 1035.0 | 673.2 |
| CVD-04 run grown 2026-09-17T17:30+01:00 | 1035.2 | 0.0085 | 56.7 | 667.0 | no better inside the limits | - |
