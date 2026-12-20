# Failure modes: the battery plant

Month 13 of [ROADMAP-3](ROADMAP-3.md) re-runs the die-casting plant's failure-mode backtests
([failure modes](failure-modes.md), T8.02 to T8.04's method), its detector templates (T7.02) and its
process fit (T11.01) on the battery sample plant's year (T13.02,
[#475](https://github.com/dipeshrohan/tiles/issues/475)), each judged by the
[few-events rule](guides/model-author.md#judging-on-few-events) (T13.01).

**Every result here is simulated.** The plant is the battery sample plant
([data/sample-plants/battery](../data/sample-plants/battery/README.md), Kestrel Energy, Varnhem), a
made-up year standing in for a partner's; each report says so. Only what a partner hands over was used
to choose, tune and score: the MES's stop log (`mes/stops.csv`, with its errors and the renamed code),
the tag list (`plant/tags.csv`), the plant model (`plant/ontology.json`), the SOPs and the historian's
readings. The ground truth (`ground-truth/`) and the lessons-learned reports (`documents/LL-*.md`) were
not read.

## Contents

- [The modes](#the-modes)
- [Results](#results)
- [Detector templates](#detector-templates)
- [The process model](#the-process-model)
- [Running them again](#running-them-again)

## The modes

Each mode is a downtime code of the MES that names a wearing part (`mes/reason-codes.csv`), with the
signal its SOP names, the direction the SOP gives and the SOP's action. No physics model of these modes
exists yet, and the user chose on 2026-12-11 to keep the signal as the model in T13.02 ("Keep the
signal model"): each detector watches its signal's hourly median: `signal-median` 1.0.0
(`api/src/tiles_api/models/signal.py`), bound as a model so that what goes live is what was backtested.
The stops are pooled over the machines of one kind that the code applies to; the unplanned stops in the
year are the MES's.

| Code | Mode | Machines (kind) | Signal (SOP) | Warning time (SOP action) | Stops | Hours | Cost (EUR) |
| --- | --- | --- | --- | --- | --: | --: | --: |
| DT-STK | Stacker separator tension | ST-01, ST-02 (stacker) | `separator_tension` below 7 N (SOP-AS-01) | 12 h: check the dancer and servo | 10 | 17.2 | 12,059 |
| DT-BLD | Slitter blades | SL-C1, SL-A1 (slitter) | `burr_height`, 12 µm wear limit (SOP-EL-04) | 12 h: change the blades (PL-BLD's spares) | 8 | 12.0 | 7,200 |
| DT-DIE, `SLOT` until 15 January | Slot die lips | CT-C1, CT-A1 (coater) | `coating_weight_cv`, 2.5 % (SOP-EL-01) | 12 h: clean the lips at the next stop | 4 | 13.2 | 23,798 |
| DT-FRM | Formation rack contacts | FM-01 to FM-04 (formation rack) | `contact_resistance`, 6 mΩ (SOP-FA-01) | 12 h: service the probes | 3 | 21.9 | 3,290 |
| DT-DRY | Dryer fan | CT-C1, CT-A1 (coater) | `dryer_fan_current` above 17 A (SOP-EL-02) | 48 h: a fan bearing | 2 | 12.3 | 22,172 |
| DT-WLD | Welding horn | UW-01 (ultrasonic welder) | `weld_energy`, 900 J (SOP-AS-02) | 12 h: change the horn (PL-HRN's spares) | 2 | 6.7 | 9,415 |
| DT-CAL | Calender roll bearings | CL-C1, CL-A1 (calender) | `bearing_vibration`, 7.1 mm/s (SOP-EL-03) | 48 h: a roll bearing | 1 | 5.6 | 5,000 |
| DT-FIL | Electrolyte dosing pump | EF-01 (electrolyte filler) | `fill_weight` below 240 g (SOP-AS-03) | 48 h: rebuild the pump | 1 | 2.0 | 2,742 |
| DT-DRM | Dry room desiccant wheel | DR-01 (dry room) | `dh01.wheel_dp`, 380 Pa (SOP-DR-01) | 12 h: regenerate the wheel | 1 | 3.7 | 10,237 |

Stops, hours and cost are the year's from the MES (`mes/stops.csv`, October 2025 to September 2026),
unplanned stops only: each stop's hours from its start to its end, at the downtime rate of its machine
in `plant/costs.csv`. A stop logged twice is counted once, and a stop without an end time is left out.
`SLOT` is joined to DT-DIE. The few-events rule's 5 stops
([judging on few events](guides/model-author.md#judging-on-few-events)) are reached by **two of the nine
modes: DT-STK (10 stops) and DT-BLD (8)**. The other seven have 1 to 4 stops each, so a verdict on them
rests on too few stops; "three modes chosen" cannot be met from this plant's history. Die casting's
[table](failure-modes.md#how-they-were-chosen) is the model for these columns.

The dry room's one stop is logged on DR-01 and on each assembly machine it stopped; like
[baseline.md](../data/sample-plants/battery/baseline.md), it is counted once, on DR-01. The other codes
with stops (DT-ELE, DT-OTH, DT-ROB, DT-VIS, DT-WEB) name no wearing part and no SOP gives them a signal:
they are counted, not predicted.

The targets are die casting's: at least 70% of stops warned of, at most 0.05 false warnings a day per
machine, and a median warning time chosen per mode by die casting's reasons
([targets and results](failure-modes.md#targets-and-results)), from the SOP's action and before any
backtest ran: 12 hours where it is a check or a change at the next stop with parts on hand (die
casting's accumulator recharge), two days where it needs a part and a planned stop (die casting's
element and die channel). The table above gives each mode's. A warning counts for a stop up to 14 days after it; the setting is chosen on October to
March from the same grid as die casting's (in the direction the SOP gives), then judged on the year and,
apart, on April to September.

## Results

| Mode | The year | April to September (held out) | Verdict | Report |
| --- | --- | --- | --- | --- |
| Stacker separator tension | 100% (10/10, 95% CI 72.2% to 100%), 0.000 false a day, 2.6 days | 100% (5/5, 95% CI 56.5% to 100%) | **beats its target** | [stacker-tension.md](../data/sample-plants/battery/backtests/stacker-tension.md) |
| Slitter blades | 100% (7/7, 95% CI 64.5% to 100%), 0.002, 3.4 hours | 100% (4/4), not judged | **misses its target**: warned too late | [slitter-blade.md](../data/sample-plants/battery/backtests/slitter-blade.md) |
| Slot die lips | 100% (4/4, 95% CI 51.0% to 100%), 0.008, 3.1 days | 1 stop | not judged: 4 stops | [slot-die.md](../data/sample-plants/battery/backtests/slot-die.md) |
| Formation rack contacts | 33.3% (1/3, 95% CI 6.1% to 79.3%) | 1 stop | not judged: 3 stops | [formation-contacts.md](../data/sample-plants/battery/backtests/formation-contacts.md) |
| Dryer fan | 50.0% (1/2, 95% CI 9.4% to 90.6%) | 1 stop | not judged: 2 stops | [dryer-fan.md](../data/sample-plants/battery/backtests/dryer-fan.md) |
| Welding horn | 100% (2/2, 95% CI 34.2% to 100%) | 1 stop | not judged: 2 stops | [welding-horn.md](../data/sample-plants/battery/backtests/welding-horn.md) |
| Calender roll bearings | 100% (1/1, 95% CI 20.6% to 100%), 0.089 false a day | 1 stop | not judged: 1 stop | [calender-bearing.md](../data/sample-plants/battery/backtests/calender-bearing.md) |
| Electrolyte dosing pump | 100% (1/1, 95% CI 20.6% to 100%) | 1 stop | not judged: 1 stop | [dosing-pump.md](../data/sample-plants/battery/backtests/dosing-pump.md) |
| Dry room desiccant wheel | 100% (1/1, 95% CI 20.6% to 100%) | none | not judged: 1 stop | [desiccant-wheel.md](../data/sample-plants/battery/backtests/desiccant-wheel.md) |

- **The stackers' tension beats its target** on 10 stops, and on its held-out half (5). It is the one
  model bound: [bindings.json](../data/sample-plants/battery/backtests/bindings.json) binds it on ST-01
  and ST-02, and loading the plant (`tiles-sample-plant load battery`) makes the bindings and detectors.
- **The slitter blades miss it.** Every stop was warned of, but a median of 3.4 hours ahead, against the
  12 hours the target asks: the burr crosses its level only shortly before the blades chip through it.
  12 hours is the more lenient of the two warning times; with two days it misses all the same.
  The MES has 8 DT-BLD stops; the first, SL-C1's on 19 October, comes before the detector's baseline is
  full and isn't scored, so the year counts 7. Not bound.
- **Seven modes are not judged:** 1 to 4 stops each, however many were warned of. The calender's one
  stop is warned of, but with 0.089 false warnings a day, beyond the target's 0.05; not judged all the
  same. None is bound until a year with 5 stops or more says it beats its target.

The settings chosen and every verdict are in
[summary.json](../data/sample-plants/battery/backtests/summary.json).

## Detector templates

Each mode is also a detector template keyed on the machines' kind and the signal's measure and unit
(the stackers': `stacker`, `tension`, N), applied as the API applies one: every machine of the kind, its
own signal's latest readings (each reading, not hourly medians), T7.02's grid, the best setting on its
own stops. Here the machines' detectors are also pooled and judged against the same target; the
settings are chosen on the history they are scored on, so the verdict is in-sample. The reports are in
[templates/](../data/sample-plants/battery/templates/summary.json).

| Template (kind, measure, unit) | Pooled recall | Verdict |
| --- | --- | --- |
| Stacker tension (`stacker`, `tension`, N) | 16.6% (1/6, 95% CI 3.0% to 56.4%) | misses its target |
| Slitter blades (`slitter`, `burr`, µm) | 87.5% (7/8, 95% CI 52.9% to 97.8%), a median of 6.6 hours ahead | misses its target |
| Six of the other seven | 1 to 3 stops each | not judged |
| Dry room desiccant wheel (`dry-room`, `pressure`, Pa) | none: the dry room has no pressure signal | not judged |

On each reading of a unit, a baseline of 200 readings is a few hours of cells or rolls, and the
stackers' slow loss of tension stays inside it: the hourly medians of the backtests above beat the
target where T7.02's grid on readings misses it. Re-running them found a fault in T7.02's templates: a
PLC that controls several machines (the assembly PLC controls both stackers) emits all their signals,
and the template watched ST-01's tension on ST-02. A template now watches, of several, the signal whose
name contains the machine's asset. Since #540 a machine on a shared PLC has no signal whose name
contains only another machine's asset, so the dry room DR-01 no longer borrows the dehumidifier DH-01's
wheel pressure (`dh01.wheel_dp`) from the dry-room PLC: its template finds no signal, though the
backtest above, which names its tag, still watches it.

## The process model

[process-model.md](process-model.md#battery-and-graphene) has the battery fit: the cells'
self-discharge, the plant's largest scrap (EOL-K), misses its error target, so nothing is registered and
there is no recommendation to sweep.

## Running them again

```sh
cd api
uv run tiles-sample-plant backtest battery    # backtests/, about 40 seconds
uv run tiles-sample-plant templates battery   # templates/, about 40 seconds
uv run tiles-sample-plant fit battery         # process-model/, about 45 seconds
```

Each simulates the year again (it needs none of the files under `generated/`) and gives the same files
byte for byte. `backtest` and `fit` exit with 1 on a miss, as die casting's do: today the slitter blades
and the process model miss. The plant's test (`api/tests/test_sample_battery_models.py`, CI's Sample
plants job) checks the reports are current, every verdict, that only the stackers' tension is bound,
and that it goes live when loaded.
