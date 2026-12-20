# Failure modes: the graphene plant

Month 13 of [ROADMAP-3](ROADMAP-3.md) re-runs the die-casting plant's failure-mode backtests
([failure modes](failure-modes.md), T8.02 to T8.04's method), its detector templates (T7.02), its
process fit (T11.01) and its recommendations' sweeps (T11.02) on the graphene sample plant's year
(T13.02, [#475](https://github.com/dipeshrohan/tiles/issues/475)), each judged by the
[few-events rule](guides/model-author.md#judging-on-few-events) (T13.01). The battery plant's are in
[failure-modes-battery.md](failure-modes-battery.md).

**Every result here is simulated.** The plant is the graphene sample plant
([data/sample-plants/graphene](../data/sample-plants/graphene/README.md), Sorrel Carbon, Ashcombe), a
made-up year standing in for a partner's; each report says so. Only what a partner hands over was used
to choose, tune and score: the MES's stop log and its run and roll tables, the lab's foil roughness,
the tag list, the plant model, the SOPs and the historian's readings. The ground truth
(`ground-truth/`) and the lessons-learned reports (`documents/LL-*.md`) were not read.

## Contents

- [The modes](#the-modes)
- [Results](#results)
- [Detector templates](#detector-templates)
- [The process model and its sweeps](#the-process-model-and-its-sweeps)
- [Running them again](#running-them-again)

## The modes

As on the battery plant: each mode is a downtime code that names a failing part
(`mes/reason-codes.csv`), with the signal, direction and action its SOP gives; each detector watches
its signal's hourly median (`signal-median` 1.0.0): no physics model of these modes exists yet, and
the user chose on 2026-12-11 to keep the signal as the model in T13.02 ("Keep the signal model").
T15.02 to T15.04 build the seal leak's, the laminator's and the heater element's, and compare them
against these results. The stops are
pooled over the machines of one kind.

| Code | Mode | Machines (kind) | Signal (SOP) | Warning time (SOP action) | Stops | Hours | Cost (GBP) |
| --- | --- | --- | --- | --- | --: | --: | --: |
| DT-VAC | Tube seal leak | CVD-01 to CVD-04 (cvd-reactor) | `oxygen`, wear limit 10 ppm (SOP-CVD-02) | 12 h: leak-test the tube before the next run | 8 | 42.6 | 63,922 |
| DT-LAM | Laminator roll | TL-01, TL-02 (transfer-line) | `roll_temp_spread`, limit 6 °C (SOP-TR-01) | 48 h: a laminator roll | 6 | 29.1 | 26,150 |
| DT-HTR | Heater element | CVD-01 to CVD-04 | `heater_power`, wear limit 27 kW (SOP-CVD-01) | 48 h: an element | 4 | 38.1 | 57,151 |
| DT-EPL | Electropolishing rectifier | EP-01 (electropolishing-line) | `current_ripple`, limit 6 % (SOP-EP-01) | 48 h: the rectifier repaired | 3 | 12.0 | 7,216 |
| DT-PMP | Vacuum pump | CVD-01 to CVD-04 | `pump_current`, limit 13 A (SOP-CVD-02) | 48 h: a pump exchanged | 2 | 9.7 | 14,514 |
| DT-EXH, `SCRB` until 2 February | Exhaust scrubber packing | SC-01 (scrubber) | `differential_pressure`, limit 14 mbar (SOP-EHS-01) | 48 h: the packing cleaned at a planned stop | 2 | 12.3 | 74,067 |
| DT-ETC | Etchant circulation | TL-01, TL-02 | `etch_flow` below 150 L/min (SOP-TR-02) | 12 h: check the circulation pump | 1 | 2.1 | 1,899 |

Stops, hours and cost are the year's from the MES (`mes/stops.csv`, October 2025 to September 2026),
unplanned stops only: each stop's hours from its start to its end, at the downtime rate of its machine
in `plant/costs.csv`, in pounds. A stop logged twice is counted once, and a stop without an end time is
left out. `SCRB` is joined to DT-EXH. The few-events rule's 5 stops
([judging on few events](guides/model-author.md#judging-on-few-events)) are reached by **two of the seven
modes: DT-VAC (8 stops) and DT-LAM (6)**. The other five have 1 to 4 stops each, so a verdict on them
rests on too few stops. Die casting's [table](failure-modes.md#how-they-were-chosen) is the model for
these columns.

- The scrubber's two trips are logged on SC-01 and on each reactor they stopped; like
  [baseline.md](../data/sample-plants/graphene/baseline.md), each is counted once, on SC-01.
- The rectifier's ripple was logged as `ep01.ripple_pct` until 1 December (the README's known gaps);
  its readings are joined under its new name, as a partner mapping the export would.
- DT-MFC (2 stops) has no signal: a drifting methane controller reads its set point (SOP-CVD-03), so
  it is counted, not predicted. DT-FOL, DT-GAS, DT-ELE, DT-OTH, DT-WEB and DT-VIS name no failing part
  with a signal.

The targets are die casting's and the battery plant's: at least 70% of stops warned of, at most 0.05
false warnings a day per machine, and a median warning time chosen per mode by die casting's reasons
([targets and results](failure-modes.md#targets-and-results)), from the SOP's action and before any
backtest ran: 12 hours where it is a check at the next stop, two days where it needs a part and a
planned stop. The table above gives each mode's. A warning counts up to 14 days before a stop; the setting is chosen on October to March
and judged on the year and, apart, on April to September.

## Results

| Mode | The year | April to September (held out) | Verdict | Report |
| --- | --- | --- | --- | --- |
| Tube seal leak | 100% (8/8, 95% CI 67.5% to 100%), 0.008 false a day, 12.6 days | 100% (3/3), not judged | **beats its target** | [seal-leak.md](../data/sample-plants/graphene/backtests/seal-leak.md) |
| Laminator roll | 100% (6/6, 95% CI 60.9% to 100%), 0.000, 8.2 days | 100% (4/4), not judged | **beats its target** | [laminator-roll.md](../data/sample-plants/graphene/backtests/laminator-roll.md) |
| Heater element | 25.0% (1/4, 95% CI 4.5% to 70.0%), 0.027 | 2 stops | not judged: 4 stops | [heater-element.md](../data/sample-plants/graphene/backtests/heater-element.md) |
| Electropolishing rectifier | 100% (3/3, 95% CI 43.8% to 100%) | 1 stop | not judged: 3 stops | [rectifier.md](../data/sample-plants/graphene/backtests/rectifier.md) |
| Vacuum pump | 100% (2/2, 95% CI 34.2% to 100%) | 2 stops | not judged: 2 stops | [vacuum-pump.md](../data/sample-plants/graphene/backtests/vacuum-pump.md) |
| Exhaust scrubber packing | 100% (2/2, 95% CI 34.2% to 100%) | none | not judged: 2 stops | [scrubber-packing.md](../data/sample-plants/graphene/backtests/scrubber-packing.md) |
| Etchant circulation | 100% (1/1, 95% CI 20.6% to 100%) | 1 stop | not judged: 1 stop | [etch-circulation.md](../data/sample-plants/graphene/backtests/etch-circulation.md) |

- **The seal leak and the laminator roll beat their targets**, on 8 and 6 stops: barely over the rule's
  5, so one stop more or less moves the interval by about 10 points, and their held-out halves (3 and 4
  stops) are not judged. Both are bound
  ([bindings.json](../data/sample-plants/graphene/backtests/bindings.json): the four reactors and the two
  lines) and go live when the plant is loaded.
- **Are the seal leak's warnings real, or just inside the horizon?** The first warning counted for each
  leak comes 7.6 to 13.8 days ahead (median 12.6), near the 14-day horizon, and there are 29 warnings for
  8 leaks. Its report answers it ([seal-leak.md](../data/sample-plants/graphene/backtests/seal-leak.md),
  "Each stop's warnings"): every leak also had a warning within the 7 days before it (the last 3.1 hours
  to 6.0 days ahead), and the warnings repeat about weekly as the oxygen stays high. The 12 warnings that
  match no leak each come 15 to 32 days before their reactor's next leak; none falls in a quiet spell.
  Scored with a 7-day horizon, the setting and the target unchanged, it is still 8 of 8 (95% CI 67.5% to
  100%), 0.015 false warnings a day, a median of 3.4 days ahead: it would beat its target there too. The
  laminator's 16 warnings all fall before one of its 6 stops, and on 7 days it is 6 of 6 with 0.014 false
  a day. The verdicts stay those on the 14-day horizon.
- **Five modes are not judged** (1 to 4 stops). The heater element, which ROADMAP-3 also leaves not
  judged on 4 stops (T15.04), warned of 1 of its 4.

## Detector templates

Each mode as a template keyed on kind, measure and unit (the seal leak's: `cvd-reactor`, `content`,
ppm), applied as the API applies one and judged pooled, in-sample
([templates/](../data/sample-plants/graphene/templates/summary.json)):

| Template (kind, measure, unit) | Pooled recall | Verdict |
| --- | --- | --- |
| Seal leak (`cvd-reactor`, `content`, ppm) | 100% (8/8, 95% CI 67.5% to 100%), 8.7 days ahead | beats its target |
| Laminator roll (`transfer-line`, `variation`, °C) | 33.3% (2/6, 95% CI 9.6% to 70.1%) | misses its target |
| The other five | 1 to 4 stops each | not judged |

On each reading, TL-02's laminator detector warned of none of its 4 stops; the hourly median of the
backtest warned of all of them. CVD-05, being commissioned, has no relationships in the plant model (a
known gap), so the templates find no signal on it.

## The process model and its sweeps

The film's sheet resistance, the plant's largest rejection (QC-RS), is fitted on the MES's roll and run
tables and the lab's foil roughness, from the terms the SOPs name: zone 2 cooler than the recipe's
1,035 °C, the base pressure above a level, a rougher foil. The target, set before the fit from
SOP-QA-01's grade B band of 350 to 450 Ω/sq: a mean absolute error of at most 33 and a root mean square
error of at most 50 Ω/sq.

| Rolls | Mean absolute error | Root mean square error | R² |
| --- | --: | --: | --: |
| October to March (fitted on, 4,008) | 12.26 | 16.96 | 0.932 |
| April to September (held out, 4,056) | 11.53 | 16.58 | 0.920 |

It **meets its target**, on every reactor too ([report](../data/sample-plants/graphene/process-model/report.md)).
CVD-02's runs while its thermocouple read 8 °C high are in, as exported; T15.06 fits without them. It
is registered as `graphene-sheet-resistance` 1.0.0 (`api/src/tiles_api/models/process.py`, pinned), a
design model like die casting's `die-porosity`.

Its [sweeps](../data/sample-plants/graphene/process-model/sweeps.md) are what a recommendation would
have proposed on the held-out half: zone 2's temperature is the one term an engineer sets, and
SOP-CVD-01 gives the recipe and no band, so the limit is 1,035 °C itself. At the half's median state
nothing does better; at the runs the model expected the worst from, a leak (the base pressure) is the
cause, and setting zone 2 back to the recipe takes off at most 1.7 Ω/sq. A sweep counts no stops, so it
gives no verdict. Die casting has no sweep report beside it: SOP-DC-01 gives set points but no
limits to sweep within.

## Running them again

```sh
cd api
uv run tiles-sample-plant backtest graphene    # backtests/, about 20 seconds
uv run tiles-sample-plant templates graphene   # templates/, about 20 seconds
uv run tiles-sample-plant fit graphene         # process-model/ with its sweeps, a few seconds
```

`backtest` and `templates` simulate the year again (none of the files under `generated/` are needed);
`fit` reads the committed MES and lab files only. Each gives the same files byte for byte. The plant's
test (`api/tests/test_sample_graphene_models.py`) checks the reports are current, every verdict, that
only the seal leak and the laminator are bound and go live when loaded, and that the registry's model
carries the fit's numbers.
