# Process model: porosity

Month 11 of [ROADMAP-2](ROADMAP-2.md) suggests settings that avoid scrap. Its recommendations
(T11.02) sweep a process model over the line's live state, so the model comes first (T11.01,
[#349](https://github.com/dipeshrohan/tiles/issues/349)): it must predict the line's main quality
driver within its stated error on history it never saw.

The plant is the die-casting sample plant's Line 2
([data/sample-plants/die-casting](../data/sample-plants/die-casting/README.md)), standing in for the
partner's until its year of data arrives. Its main quality driver is porosity: X-ray grades 3 and 4
(POR) are its largest scrap after warm-up shots (3,953 of the 13,696 other parts scrapped in the
year, against 2,540 soldering, the next), and porosity is what the X-ray measures for every shot.

## Contents

- [The data](#the-data)
- [The model](#the-model)
- [Target and result](#target-and-result)
- [In the registry](#in-the-registry)
- [Fitting it again](#fitting-it-again)
- [Battery and graphene](#battery-and-graphene)

## The data

The X-ray table (`generated/quality/`, one row per shot of DC-01 to DC-04): the shot's process values,
the hydrogen of the last lab test, the porosity in per cent and its grade; 845,525 shots in the year.
It is used as the partner hands it over, with its stuck thermocouple (dc02's fixed half in January)
and warm-up shots. The ground truth (`ground-truth/process-model.json`) is not used to fit or judge.

The set points come from SOP-DC-01 (each product's die temperature, second-phase speed and
intensification pressure).

## The model

A shot's porosity is a sum of terms process engineering names, each with a coefficient fitted by
least squares:

- the vacuum above a level (a filter clogging);
- the intensification pressure below its set point (the accumulator sagging);
- the hydrogen in the melt (gas porosity);
- the die's temperature off its set point, either side;
- the second-phase speed below its set point;
- the pressure build-up time above a level.

The two levels are chosen with the coefficients: each pair from a grid (vacuum 30 to 80 mbar,
build-up 20 to 30 ms), the one with the least squared error on the fitting half. The fit uses
October 2025 to March 2026 (431,089 shots); April to September 2026 (414,436 shots) judges it.

| Term | Coefficient |
| --- | --: |
| constant | 0.19302 |
| vacuum above 50 mbar (per mbar) | 0.00200 |
| intensification below its set point (per bar) | 0.00426 |
| hydrogen in the melt (per ml/100 g) | 2.49836 |
| die temperature off its set point (per K) | 0.00401 |
| second-phase speed below its set point (per m/s) | 0.10856 |
| build-up time above 25 ms (per ms) | 0.00398 |

## Target and result

The target was set before the fit ran: on the held-out half, a mean absolute error of at most 0.08
and a root mean square error of at most 0.12 porosity percentage points per shot. That is less than
a third of a grade's width (0.25 points), so the model can tell a shot heading for grade 3 from one
that isn't.

| Shots | Mean absolute error | Root mean square error | R² |
| --- | --: | --: | --: |
| October to March (fitted on) | 0.0605 | 0.0903 | 0.517 |
| April to September (held out) | 0.0604 | 0.0899 | 0.477 |

It meets its target, on every cell too; the full report, with each cell's errors, is
[process-model/report.md](../data/sample-plants/die-casting/process-model/report.md). Half the
spread is shot-to-shot noise no process value explains (and the odd shot with air entrapped), which
is why R² stays near 0.5 while the error is small: the model is for the expected porosity of a
setting, not for one shot's.

## In the registry

`die-porosity` 1.0.0 (`api/src/tiles_api/models/process.py`, pinned in `models/published.json`) is
a design model: its parameters are a shot's state (vacuum, intensification and its set point,
hydrogen, die temperature and its set point, speed and its set point, build-up time), within bounds,
and it gives the porosity expected, the grade that is (SOP-QA-05) and the chance the part is scrap
(porosity of 1.1 % or more), from the fit's residual spread (0.09032). It runs through the registry
like the Design Studio's models (`POST /sites/{id}/models/die-porosity/evaluate`), and sweeps over it
are what T11.02's recommendations will be. Its coefficients are this version's for good: a new fit
is a new version.

## Fitting it again

```sh
cd api
uv run tiles-sample-plant fit die-casting
```

This simulates Line 2's year again (about a minute; it needs none of the large files under
`generated/`), fits and judges the model (`sample_plant/die_casting/process_fit.py`) and writes
[process-model/](../data/sample-plants/die-casting/process-model/) (the report and `fit.json`). It
exits with 1 if the model misses its target. The plant's test (`tests/test_sample_die_casting.py`,
CI's Sample plants job) checks the files are current and the target met, and
`tests/test_process_model.py` that the registry's model carries `fit.json`'s numbers and that the fit
recovers a known model.

## Battery and graphene

T13.02 ([#475](https://github.com/dipeshrohan/tiles/issues/475)) fits each plant's main quality driver
the same way (`api/src/tiles_api/sample_plant/process_fit.py`, shared with the porosity fit above):
terms the plant's SOPs name, levels chosen from a grid on the fitting half, October to March, judged on
April to September against a target set before the fit. The target follows the porosity's: a mean
absolute error of at most a third of the width of the next grade's band, a root mean square error of
at most half of it. Every result is simulated, on the sample plants, and says so.

**Battery: the cells' self-discharge** (`tiles-sample-plant fit battery`,
[report](../data/sample-plants/battery/process-model/report.md)). Self-discharge fails (EOL-K) are the
plant's largest scrap ([baseline.md](../data/sample-plants/battery/baseline.md)). The K-value of each
cell tested at the end of the line (the cell tables' genealogy) is fitted on the burrs of its cathode and
anode rolls above a level (SOP-EL-04), its overhang above a level (SOP-AS-01) and its electrodes'
moisture (SOP-DR-01). The target, from SOP-QA-01's grade B band of 0.20 to 0.25 mV a day: a mean absolute
error of at most 0.016 and a root mean square error of at most 0.025 mV a day.

| Cells | Mean absolute error | Root mean square error | R² |
| --- | --: | --: | --: |
| October to March (fitted on, 344,382) | 0.0334 | 0.1715 | 0.025 |
| April to September (held out, 322,276) | 0.0319 | 0.1634 | 0.017 |

It **misses its target**. The burr and overhang terms are there (0.074 and 0.066 mV a day per µm above
10 µm), but most cells' K-values sit close together while a few cells with a micro-short read up to
3 mV a day: those few make the error, and a sum of terms predicts the mean, not which cell shorts. So
`cell-self-discharge` is not registered, and no recommendation sweeps it: a sweep over a model that
misses its error would recommend settings on noise. A model of the chance of a short, rather than of
the K-value, is the next step; it is not part of T13.02.

**Graphene: the film's sheet resistance** (`tiles-sample-plant fit graphene`,
[report](../data/sample-plants/graphene/process-model/report.md)). Sheet resistance rejections (QC-RS)
are the plant's largest ([baseline.md](../data/sample-plants/graphene/baseline.md)). Each roll's sheet
resistance is fitted on its run's zone 2 below the recipe's 1,035 °C (SOP-CVD-01), its base pressure
above a level (SOP-CVD-02) and its foil lot's roughness above a level (SOP-EP-01), from the committed
`mes/rolls.csv`, `mes/runs.csv` and `lab/foil-roughness.csv`. The target, from SOP-QA-01's grade B band
of 350 to 450 Ω/sq: a mean absolute error of at most 33 and a root mean square error of at most 50 Ω/sq.

| Rolls | Mean absolute error | Root mean square error | R² |
| --- | --: | --: | --: |
| October to March (fitted on, 4,008) | 12.26 | 16.96 | 0.932 |
| April to September (held out, 4,056) | 11.53 | 16.58 | 0.920 |

It **meets its target**, on every reactor too, and is registered as `graphene-sheet-resistance` 1.0.0
(`api/src/tiles_api/models/process.py`, pinned in `models/published.json`; the plant's test checks it
carries `fit.json`'s numbers). CVD-02's runs while its thermocouple read 8 °C high are in, as exported;
T15.06 fits without them. Its [sweeps](../data/sample-plants/graphene/process-model/sweeps.md), written
by the same command, are what a recommendation (T11.02) would have proposed on the held-out half, with
zone 2's temperature settable within SOP-CVD-01's recipe
([failure-modes-graphene.md](failure-modes-graphene.md#the-process-model-and-its-sweeps)).
