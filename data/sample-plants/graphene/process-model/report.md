# Process model: sheet resistance of the film

Made by `tiles-sample-plant fit graphene` (`sample_plant/graphene/process_fit.py`) from the MES's
roll and run tables and the lab's foil roughness: fitted on the runs grown from October to March,
judged on those from April to September.

- **Data:** simulated: the graphene sample plant (Sorrel Carbon, Ashcombe), a made-up year, not a real plant's; CVD-02's runs while its thermocouple read high (12 January to 6 February) are in, as exported
- **Target (held out):** a mean absolute error of at most 33 and a root mean square error of at most 50 Ω/sq per roll
- **Result:** meets its target
- **Levels chosen on the fitting half:** base pressure above 0.002 mbar, roughness above 65 nm
- **Residual spread (fitting half):** 16.96 Ω/sq

## The model

sheet resistance (Ω/sq) =

| Term | Coefficient |
|---|--:|
| constant | 264.388 |
| zone 2 below the recipe's 1035 °C (per K) | 2.868 |
| base pressure above 0.002 mbar (per mbar) | 61936.931 |
| foil roughness above 65 nm (per nm) | 0.766 |

## Errors

| Rolls | Count | Mean absolute error | Root mean square error | R² | Bias | Meets target |
|---|--:|--:|--:|--:|--:|---|
| October to March (fitted on) | 4,008 | 12.26 | 16.96 | 0.932 | -0.00 | yes |
| April to September (held out) | 4,056 | 11.53 | 16.58 | 0.920 | -0.67 | yes |
| CVD-01, held out | 1,056 | 11.12 | 15.33 | 0.951 | -1.80 | yes |
| CVD-02, held out | 1,020 | 12.57 | 19.43 | 0.895 | +0.78 | yes |
| CVD-03, held out | 996 | 10.00 | 13.33 | 0.683 | -1.55 | yes |
| CVD-04, held out | 984 | 12.42 | 17.60 | 0.932 | -0.09 | yes |
