# Process model: self-discharge of the cells

Made by `tiles-sample-plant fit battery` (`sample_plant/battery/process_fit.py`) from the cell
tables: fitted on the cells stacked from October to March, judged on those from April to September.

- **Data:** simulated: the battery sample plant (Kestrel Energy, Varnhem), a made-up year, not a real plant's
- **Target (held out):** a mean absolute error of at most 0.016 and a root mean square error of at most 0.025 mV a day per cell
- **Result:** misses its target
- **Levels chosen on the fitting half:** burrs above 10 µm, overhang above 0.3 mm
- **Residual spread (fitting half):** 0.1715 mV a day

## The model

K-value (mV a day) =

| Term | Coefficient |
|---|--:|
| constant | 0.048059 |
| cathode burr above 10 µm (per µm) | 0.073911 |
| anode burr above 10 µm (per µm) | 0.065792 |
| overhang above 0.3 mm (per mm) | 0.028314 |
| cathode moisture (per ppm) | 0.000112 |
| anode moisture (per ppm) | 0.000111 |

## Errors

| Cells | Count | Mean absolute error | Root mean square error | R² | Bias | Meets target |
|---|--:|--:|--:|--:|--:|---|
| October to March (fitted on) | 344,382 | 0.0334 | 0.1715 | 0.025 | +0.0000 | **no** |
| April to September (held out) | 322,276 | 0.0319 | 0.1634 | 0.017 | -0.0021 | **no** |
| ST-01, held out | 161,242 | 0.0323 | 0.1649 | 0.013 | -0.0017 | **no** |
| ST-02, held out | 161,034 | 0.0316 | 0.1618 | 0.020 | -0.0025 | **no** |

## What it means

The model misses its target, so it is not registered and no recommendation sweeps it
(docs/process-model.md#battery-and-graphene).
