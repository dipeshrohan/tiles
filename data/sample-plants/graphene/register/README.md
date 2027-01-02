# Ashcombe film plant, made again: equipment and sensor register

The list of everything the new graphene plant has, written before any of its data is made
([#702](https://github.com/dipeshrohan/tiles/issues/702)). Sorrel Carbon and its Ashcombe plant are
made up, as are all makers and machine models in it. No reading exists yet: every number here is a
plan. The present plant in [the folder above](../README.md) stays as it is until the new one passes
its checks.

**70 machines of 46 kinds, 1,729 sensors, 27 steps** (13 from goods
in to dispatch, the rest supporting systems). The present plant has 17 machines and 86 measurement tags on 13 of them.

Not everything in the list is a machine: 12 production machines, 36 supporting machines, 9 test instruments, 4 measuring stations, 2 transport machines, 3 stores, 2 cleanrooms, 1 set of cabinets, 1 building system. Pipes, tanks and sampling points that belong to
a machine aren't counted; [equipment.csv](equipment.csv) says what each is (`sort`).

## The files

| File | What is in it |
| --- | --- |
| [steps.csv](steps.csv) | Each step from goods in to dispatch, and each supporting system, with its machines |
| [equipment.csv](equipment.csv) | Each machine: made-up maker, rating, hours in use, controller, planned maintenance, faults and the signs they give or don't |
| [sensors.csv](sensors.csv) | Each sensor: unit, normal range, value at rest, warning and alarm limits, read rate, how it is stored, and the basis of range and limits |
| [twins.csv](twins.csv) | 831 ranges that differ between machines or places of one kind, each with the reason: age, wear, place, design |
| [phases.csv](phases.csv) | How 239 readings move from phase to phase of a run, a bath change, a start: from, to, how long, how |
| [balances.csv](balances.csv) | The year's electricity, water, gas, nitrogen and copper, use by use, against the billing meters |
| [sources.csv](sources.csv) | The 80 documents opened, with their addresses and what each gives |
| [derivations.csv](derivations.csv) | The 40 calculations, with their numbers and what they rest on |
| [storage.csv](storage.csv) | When a reading is stored, by class |
| [left-out.csv](left-out.csv) | What is proposed to stay out, why, and what it would add |

## The steps

| Step | Kind | Machines | Sensors |
| --- | --- | --- | --- |
| 1 goods-in | main | 3 | 23 |
| 2 incoming-inspection | main | 1 | 12 |
| 3 polish | main | 1 | 51 |
| 4 foil-hold | main | 1 | 18 |
| 5 growth | main | 8 | 584 |
| 6 check-on-copper | main | 1 | 7 |
| 7 transfer | main | 2 | 160 |
| 8 inspection | main | 1 | 30 |
| 9 slitting | main | 1 | 21 |
| 10 release | main | 5 | 36 |
| 11 packing | main | 2 | 19 |
| 12 finished-store | main | 1 | 9 |
| 13 dispatch | main | 1 | 7 |
| 14 liner-wash | support | 1 | 11 |
| 15 power | support | 5 | 105 |
| 16 compressed-air | support | 3 | 46 |
| 17 gases | support | 6 | 92 |
| 18 exhaust | support | 5 | 90 |
| 19 cooling | support | 5 | 101 |
| 20 air-handling | support | 4 | 110 |
| 21 water | support | 1 | 36 |
| 22 effluent | support | 2 | 50 |
| 23 heating | support | 2 | 34 |
| 24 cleaning | support | 1 | 9 |
| 25 transport | support | 3 | 24 |
| 26 lab | support | 2 | 22 |
| 27 site | support | 2 | 22 |

Of the 1,729 sensors 1,282 measure something, 131 count, 152 are states, 61 are set
points and 103 are worked out by a controller.

## Where the values come from

- **Sourced**: the source gives the value, or a band the range lies in.
- **Derived**: worked out in [derivations.csv](derivations.csv), from sources and, where it says so,
  from assumptions.
- **Assumed**: no opened source gives it; it is the builder's judgement.

A sensor's limits count as sourced when the source gives at least one of its warning and alarm
values, and a range when it lies inside the source's band: the exact figures within are then the
builder's. A scale's capacity, an instrument's span or a maker's adjusting range
isn't taken for a limit or a normal range; such values are marked assumed.

A normal range is for the machine at work on its product; `at_rest` and [phases.csv](phases.csv)
give the rest. Sensors without limits say why (`why_no_limits`).

| | Sourced | Derived | Assumed | Values |
| --- | --- | --- | --- | --- |
| Normal ranges | 90 (6%) | 316 (22%) | 1,040 (72%) | 1,446 |
| Warning and alarm limits | 103 (7%) | 22 (2%) | 1,264 (91%) | 1,389 |
| Machine ratings | 27 (39%) | 17 (24%) | 26 (37%) | 70 |

States and counters have no normal range and aren't counted. **Most values are assumed.** Makers
of roll-to-roll graphene reactors, transfer lines and inspection lines don't publish their
sensors' ranges; what could be sourced is pumps, gases, utilities, water, limits by law or
standard, and the growth recipe. All read rates are assumed.

65 of the 70 machines have a source for their type. These have none: ST-01, ST-02, LW-01, FG-01, BM-01.

Documents that were found but refused to open aren't used and aren't listed.

## No two machines alike

Machines of one kind make the same product by the same recipe, so their set points and most limits
are the same. Their normal ranges aren't: each has a year of build, a condition on 1 October 2025
(`condition_on_1_october`) and, sensor by sensor, what that does to its range (`twins.csv`). CVD-01's
settled lining costs it about 6 % more power than planned, CVD-04's thicker one saves about 8 %;
VP-01 has run 12,400 hours since its exchange and shakes more than VP-02. What stays equal is given by the product or the
weather: coil diameters, purge gases that are set by hand, outdoor air.

## Readings don't jump

`phases.csv` is the plan for what the simulator must show, each phase starting where the last one
ended (a test checks it). Three cases the present plant gets wrong:

- **Heating isn't holding.** Heating draws 30 to 52 kW, growing 30 to 42 kW (D37); power, each
  zone's output and the ramp rate show it.
- **A bath is drained before it is new.** Drain and fill valves, both flows, level, heater and
  temperature show the change; copper stays where it is until the tank is empty, and its gauge
  reads "no flow" meanwhile (D39).
- **Pump-down and gas ramps are there.** Soft, main and vent valves, the wide gauge from 1,013 mbar
  down, the throttle, and controllers that ramp in 1 to 3 minutes (D38, D41).

## What changed against the present plant

- Each reactor has five heated zones of 0.6 m, each with its own controller, over-temperature
  couple, current, voltage and power. The present one has three zones that share one curve.
- Polishing takes 2 µm off the foil (18 A/dm² for 30 s, by Faraday's law), so a run carries 13.8 kg
  of copper into the etchant, not 15.5 kg.
- The present plant's makers are real companies; the new ones are made up.
- Product, site, run length, speeds, shifts, shutdowns, number of reactors and lines, and the
  grades stay the same.

## Supporting machines sized from what they carry

| Machine | Must carry | Can carry | Worked out in |
| --- | --- | --- | --- |
| Transformer HV-01 | 680 kW at 0.97: 701 kVA | 1,000 kVA | D14 |
| Boilers BL-01, BL-02 | 225 kW at −5 °C | 2 × 200 kW | D35 |
| Chillers CH-01 to CH-03 | 443 kW on a hot day | 3 × 149 kW = 447 kW | D36 |
| Cooling circuit CW-01 | 190 kW, 26 m³/h | 300 kW, 30 m³/h | D10 |
| Outdoor air AH-01, AH-02 | 26,500 m³/h | 12,000 + 14,500 m³/h | D20 |
| Pure water DI-01 | 2.1 m³/h at once, 7,036 m³ a year | 2 m³/h and the tank; 17,500 m³ a year | D11 |
| Effluent WT-01 | 1.3 m³/h on average, 3.3 at once | 3 m³/h and the equalising tank | D11 |
| Compressed air CA-01, CA-02 | 156 m³/h on average | 2 × 416 m³/h | D13 |
| Nitrogen GS-04 | 16 m³/h, a delivery every three weeks | 10,810 L of liquid | D08 |

Working this out changed the plan: one boiler and two chillers weren't enough, so BL-02 and CH-03
were added; the steam humidifiers' power and water, the etch baths' water and the boilers' second
meter were missing.

## What must agree at the end of the year

Checked on the finished data, by file against file:

| Balance | In | Out |
| --- | --- | --- |
| Copper | foil bought | etchant (3.4 g/L a run), polishing bath and its cathodes, liners, trim and scrapped runs, sludge, 3 mg/L at most to the sewer |
| Film | PET bought | rolls sold, rejected rolls, trim, samples, threading waste |
| Electricity | billing meter | the 18 feeders (each with its energy meter or its one machine's), transformer losses |
| Natural gas | billing meter | two boilers, two burners, each with its meter |
| Hydrogen, methane, argon, oxygen | packs and cylinders used | the reactors' flow controllers, purges, laboratory |
| Nitrogen | tank deliveries and level | pumps, cabinets, abatement, purges, packing, boil-off |
| Water | billing meter | pure water, reject, abatement, scrubber, cooling circuit, building, each with its meter |
| Persulfate | sacks bought | copper dissolved (3.59 g/g), what is left in spent etchant |
| Heat | electricity and gas used | cooling water, chillers, exhaust air |
| Rolls | runs × 6 | graded A, B, rejected; store; dispatched |
| Money | prices × the amounts above | the cost file |

Electricity and gas are priced from the government's figures for manufacturing: 18.5 p and about
4.1 p a kWh (S64).

## How many readings, how large, how long to load

Plant historians store a reading when it leaves a deadband or a longest interval has passed (S63).
By [storage.csv](storage.csv), with the hours in use of [equipment.csv](equipment.csv):

| Class | Rule | Sensors | Readings a year |
| --- | --- | --- | --- |
| P | on change: process values of a machine that runs: stored when they move by the deadband, at least every 10 min | 638 | 129.3 million |
| E | on change: electrical values read each second: load steps, at least every 15 min | 104 | 48.8 million |
| I | every 5 s while the web moves: inline inspection: one value for each 0.25 m of film | 17 | 28.2 million |
| U | on change: supporting systems that always run | 294 | 28.4 million |
| R | on change: slow values: rooms, stores, tanks, levels | 127 | 6.3 million |
| C | every minute: particle counts, one sample a minute | 12 | 6.3 million |
| G | on change: gas detectors: zero most of the time | 20 | 0.5 million |
| V | every 10 min: vibration velocity from the analyser | 23 | 1.2 million |
| K | every 15 min: counters | 132 | 3.4 million |
| S | on change: states, steps, set points, doors, and an hourly sign of life | 287 | 5.7 million |
| X | one for each event: a test, a weighing, a cycle, a daily check | 75 | 0.1 million |

These are estimates of a plan. They rest on figures measured on 2 January 2027:

- **Loading:** 1.2 million readings of 1,000 sensors through the API into TimescaleDB, on a
  computer with four cores: 29,500 a second with one sender, 31,600 with four.
- **Database:** 154 bytes a reading as stored, 15.1 once compressed.
- **Files:** the present year's 11.2 million readings take 44 MB, 3.95 bytes each, and 100
  seconds to make.

| Choice | Readings a year | Files | Database, compressed | Loading the year |
| --- | --- | --- | --- | --- |
| Every sensor each minute | 909 million | 3.6 GB | 14 GB | 8 hours |
| On change, as above (proposed) | 258 million | 1.0 GB | 3.9 GB | 2.4 hours |
| On change, with a third of the readings | 86 million | 0.3 GB | 1.3 GB | 48 minutes |

Loaded in one go without compressing on the way, the proposed year would need about 40 GB of
disk. It is loaded month by month, each month compressed before the next. The other three plants
have 9 to 16 million readings a year.

## Generating, checking and loading it in CI

CI's Sample plants job may take 30 minutes for all plants. No sensor is left out to fit; the work
is divided:

1. **On every pull request, in the present job:** the register's checks, and the year's events
   (runs, stops, maintenance, laboratory, lots, costs) made again and compared with the
   committed files.
2. **On every pull request that touches the plant, twelve jobs side by side:** one month of
   readings each, every sensor, compared with the manifest's SHA-256. Each month starts from the
   state the event simulation saved for it and has random numbers of its own. At the present
   generator's speed the year is 39 minutes on one core, so about 3 minutes a month.
3. **On every pull request that touches the plant:** one week with every sensor loaded through the
   API, about 5.0 million readings in 3 minutes; balances, questions and pages are checked on it.
4. **By hand and once a week:** the whole year loaded, about 2.4 hours, like the present
   `restore-drill-year.yml`.

Steps 2 to 4 need the shared CI files and `load.py` (a month at a time, compressing), which aren't
this plant's to change.

## Left out

| Left out | Why | What it would add | Proposal |
| --- | --- | --- | --- |
| Foil rolling, PET casting and adhesive coating | made by suppliers; the plant sees their lots at incoming inspection | three more factories' worth of steps | stays out |
| Each fan-filter unit by itself (76 units: speed, current) | read by the cleanroom's controller, seldom kept in a historian; the zones' air speed and pressure drop are in | 152 sensors | open to the user |
| Inner values of each drive and valve (about 190 motor drives and control valves: torque, temperature, position, following error) | kept in the drives, read by maintenance with a laptop; the main motor currents are in | about 600 sensors | open to the user |
| Vibration spectra and waveforms | the analyser keeps them; the plant's historian gets the overall velocity every 10 min | 18 machines' files, about 50 GB a year | stays out |
| Camera pictures, Raman spectra, microscope pictures | kept on the instruments; the results (counts, ratios, grades) are in | several TB a year | stays out |
| Every one-second reading as it is read | historians keep changes, not every reading (S63); what is kept is the question below | about 30 billion readings a year | see storage |
| Hall mobility, X-ray photoelectron and electron microscope tests | sent to an outside laboratory a few times a year; results would come as reports | no sensors, about 12 reports | reports as documents, no instrument |
| Cameras, door badges, time clocks | personal data, never in a sample plant | — | stays out |
| Canteen, lifts, car park, office computers | no link to the product; their electricity is in the building feeder | about 30 sensors | stays out |
| Personal exposure sampling | an outside hygienist's yearly measurement on people | no sensors | stays out |

## What depends on the present plant

To be made again or removed when the new plant replaces it. Nothing of it changes before.

| What | Where | What happens to it |
| --- | --- | --- |
| The plant's files | `data/sample-plants/graphene/`: plant, MES, CMMS, lab, costs, documents, `ground-truth/`, `manifest.json`, README | made again |
| The generator | `api/src/tiles_api/sample_plant/graphene/` | written again |
| Backtests and bound detectors | `backtests/` (seal leak and laminator roll are bound; five modes not judged), `failure_backtest.py` | run again on the new year; a verdict can change |
| Detector templates | `templates/` | made and backtested again |
| The sheet-resistance fit | `process-model/` (fit, report, sweeps), `process_fit.py` | fitted again on the new year |
| The published model | `graphene-sheet-resistance` in `models/process.py` and `models/published.json` | the published version is never rewritten: a new version is added, the old one archived |
| The questions | `copilot/questions.csv` (110) and their plans | written again |
| Tests | `test_sample_graphene.py`, `test_sample_graphene_models.py`, `test_failure_mode_records.py`, `test_maintenance.py`, `test_coverage.py`, `suggestion_score.py`, `test_suggest_plants.py`, `document_questions.py` with its fixture, `test/maintenance.test.js` | changed with the data; the document questions' held-out half isn't tuned on |
| The plant lists | `sample_plant/__init__.py` (plants, backtested, fitted, templated), `load.py` | entries checked; shared files, by agreement |
| Docs | `docs/failure-modes-graphene.md`, `failure-modes.md` and its battery and biologics pages, `process-model.md`, `guides/model-author.md`, `data/sample-plants/README.md`, `CLAUDE.md` | the results in them written again |
| Plans | T15.01 to T15.06 and T16.09 in `docs/ROADMAP-3.md`, which build on this plant | read again against the new plant |
| Battery's link | `battery/process_fit.py` and its report point to graphene's section of `process-model.md` | the heading stays |
| Kept as history | `CHANGELOG.md`'s old entries, `docs/audits/`, `docs/retrospective-2026.md`, `docs/metrics/` | not changed; new entries say what replaced what |
| Made from the docs | `js/help-data.js`, `js/page-sample-floor.js` name the plant | built again if their words change |
