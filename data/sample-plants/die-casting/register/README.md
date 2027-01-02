# Die casting: equipment and sensor register

The plan for making the die-casting factory again (#702): every process step, machine and sensor, written before
any simulator code. **Aldermoor Castings is made up, and every reading it will have is simulated.** Nothing here is
built yet: the present factory stays as it is until the new one has passed.

## Totals

|  | Today | Planned |
| --- | --- | --- |
| Machines | 53 | 259, of 85 types |
| Measured values (sensors) | 89 | 3,677 |
| Machines without a sensor | 30 | 0 |
| Event streams (stops, scrap, counts) | 22 | 211 |
| Readings a year | 13.9 million | 928 million |

No existing name is lost: each of the present plant's tags is in `sensors.csv` or `streams.csv`, and a test checks it.

| Process step | Machines | Sensors |
| --- | --- | --- |
| 1 Receiving: weighbridge, ingot and returns store | 2 | 10 |
| 2 Melting: charging lifts, furnaces, exhaust filters, dross press | 7 | 109 |
| 3 Melt treatment: degassing | 2 | 26 |
| 4 Melt transport: ladles, preheating | 6 | 38 |
| 5 Casting: six cells with furnace, cooling, oil and water units, robots, vacuum, trim press, camera, extraction | 98 | 1,822 |
| 6 Die shop: 21 dies, preheating, spotting, erosion, cleaning, tempering, cranes | 30 | 235 |
| 7 Heat treatment: ageing oven | 1 | 21 |
| 8 Finishing: shot blasting, dust, fettling, impregnation | 7 | 128 |
| 9 Machining: 12 centres, 6 robots, coolant, chips, mist, washing, leak test | 27 | 615 |
| 10 Quality: X-ray, inspection benches, measuring room, laboratory | 14 | 135 |
| 11 Packing and dispatch | 5 | 36 |
| 12 Transport: forklifts, charging room, returns conveyors | 11 | 90 |
| 13 Energy: grid, transformers, meters, gas, generator, battery supply | 17 | 106 |
| 14 Compressed air | 8 | 82 |
| 15 Cooling water | 6 | 76 |
| 16 Process media: die lubricant, hydraulic fluid, vacuum, nitrogen | 4 | 35 |
| 17 Effluent, ventilation, heating, weather | 12 | 98 |
| 18 Safety: fire water, gas and smoke alarms | 2 | 15 |

## Files

- `machine-types-1.txt` and `machine-types-2.txt`: written by hand, one block per machine type.
- `sources.csv`: 78 sources, each opened on 2 January 2027. `left-out.csv`: what is left out, why, and its cost.
- `equipment.csv`, `sensors.csv`, `streams.csv`, `totals.json`: made from the two lists by
  `uv run python -m tiles_api.sample_plant.die_casting.register`, run from `api/`.

## How much of it is sourced

*Sourced*: a page I opened gives that very figure. *Derived*: worked out from figures in a source or from the plant's
own data, or narrowed from a source's wider range. *Assumed*: my judgement. A source beside an assumed value says
that such a sensor or machine exists, not that the value is right.

| Of 3,677 sensors | Sourced | Derived | Assumed | None needed |
| --- | --- | --- | --- | --- |
| Normal range | 64 (1.7%) | 1,070 (29.1%) | 2,543 (69.2%) | – |
| Alarm limits | 149 (4.1%) | 28 (0.8%) | 3,091 (84.1%) | 409 (11.1%) |
| How often it reads | 702 (19.1%) | 18 (0.5%) | 2,957 (80.4%) | – |

**Most values are assumptions.** Makers publish ratings, seldom what a machine reads on a normal day; that is in
plants' own histories, which aren't public. 1,580 sensors (43%) have a source named beside them.

**Eleven types (225 sensors) have no source**, though #702 asks for one each: ingot store, fettling cell, loading robot,
inspection bench, hydrogen analyser, packing station, finished goods store, returns conveyor, roof exhaust, building
boiler and heat recovery. I searched for several of these; the pages found gave no usable figure or refused to open.

Some sources are weaker than others: the vibration limits come from an article about ISO 20816 (the standard is
sold, not free), and the gas alarm limits from a portable detector's factory settings.

## Does it add up?

Worked out from the present year's counts; the shot weights are assumed.

- **Metal.** 1,509,130 shots at 16.0, 10.5, 9.0 and 4.2 kg (gearbox housing, motor housing, cover, bracket) are 14,150 t
  of melt a year for 8,430 t in castings: 60%. The EU's reference document gives 66.5%. The rest is biscuits
  and runners, and goes back to the furnaces.
- **Two alloys.** The motor housing needs AlSi10MnMg, the rest AlSi9Cu3(Fe); they can't be mixed. So MF-01 melts 10,560 t of
  one (1.7 t an hour, 83% of its 2.0) and MF-02 3,590 t of the other (0.6 t an hour, 38% of its 1.5). Today each furnace
  feeds a line. DC-04 casts both alloys, so its holding furnace is emptied at each changeover.
- **Machining.** About 680,000 housings a year at about 295 s each can't be done on the present four centres. Twelve are
  needed, 75% busy.
- **Pace.** Each cell has its own, from its shots and running time: about 100 s a shot on DC-01, 53 s on DC-05. Its closing,
  pouring, cooling and spraying times follow it.
- **Dies.** At 150,000 shots each, about ten wear out a year; the plant has 21.
- **Electricity.** 5.4 to 11.4 GWh a year for the good castings, from the reference document's 652 to 1,380 kWh a tonne. The
  meters must add up to it.

## Volume

Measured on 2 January 2027 in a container with four processors, on readings without meaning, never plant data.

|  | Readings | Files, compressed | Database, compressed | Load as today | Straight into the database |
| --- | --- | --- | --- | --- | --- |
| Every sensor at its own rate | 928 million | 3.4 GB | 5.8 GB | 12 hours | 3.2 hours |
| One of its months | 77 million | 0.3 GB | 0.5 GB | 1 hour | 16 minutes |
| Minute sensors every 5 minutes | 437 million | 1.6 GB | 2.7 GB | 5.7 hours | 1.5 hours |

- Loading through the API with four imports at once: 21,300 readings a second (one alone: 18,100). Straight into
  the database with four: 79,500.
- Uncompressed, the year takes 138 GB, so each month must be compressed before the next is loaded.
- Writing alone takes at least 9 minutes; the simulation comes on top and isn't measured. Real readings may compress
  differently from the test's.
- Shot curves (position, speed, pressures) come on top: 30 million readings for one hour a week of each machine.

## Checking it in CI without leaving sensors out

The Sample plants job has 30 minutes for 14 factories, so the full year can't be loaded there. Proposed:

1. **On every pull request, the whole year for everything but the fast sensors**: shifts, stops, scrap, production,
   orders, maintenance, laboratory, costs and meters, with the totals compared between files.
2. **On every pull request, every sensor for one week**, the week chosen from the commit so that it moves. Checked
   for copies, plain noise, and readings that ignore their machine. One day of it (about 2.5 million readings) is
   loaded for real, about 2 minutes.
3. **Once a week and by hand, the full year**: twelve jobs side by side, one month each, about an hour each through
   the API. No sensor is left out.

The workflow files belong to the groundwork (Plants 1), so this is a proposal to them. A loader that writes straight
into the database would also be theirs.

## Left out

Twelve things, each with its reason and cost, are in [left-out.csv](left-out.csv). The largest are the curves of every
shot, pictures (X-ray, thermal), steam (no process here uses it), making new dies, painting, and assembly.

Also simplified: cycle steps are timed where a source or the plant's faults need them, not all 50 to 75 that one
study counts; and a robot has each joint's current and temperature, not its position.

## To be built with the data

- Made-up names for every equipment maker. The present plant names real ones; the new one won't.
- Readings that follow each machine: heating up, running, changeover, idle, cleaning, wear, and links between them.
- Failures with and without signs, and signs without a failure, by formulas other than those of the models tested.
- The gaps a real export has, listed: missing readings, wrong codes, clocks that are off.

## What depends on the present factory

Each must be redone or checked once the new one has passed.

| What | Where |
| --- | --- |
| Failure-mode backtests, their bindings, windows and reports | `backtests/` here, `failure_backtest.py`, `models/failure_modes.py` |
| The earlier year used only for the backtests | `backtests/earlier-stops.csv`, `plant.EARLIER` |
| The fitted porosity model | `process-model/`, `process_fit.py`, `models/process.py`: a **new version**, as a published one is never rewritten |
| Limits and recommendations that use it | `docs/recommendations.md`, `test_recommendations.py` |
| The demo and its three months | `demo.py`, `docker-compose.yml`, `scripts/demo-check.sh`, `test_sample_demo.py` |
| The question set | `copilot/questions.csv`, `questions.py` |
| Tag suggestions' score | `tests/fixtures/suggestions.json`, `suggestion_score.py`, `test_suggest_plants.py` |
| Document search's questions | `tests/fixtures/document-questions.json` and `documents/` here |
| The app's recorded sample | `js/page-sample-*.js`, `scripts/sample-site.js`, `test/fixtures/sample-*.json`: recorded again by Sample 1 |
| Browser, print, layout and picture tests that show it | `e2e/` |
| The restore drill's year | `deploy/backup/`, `restore-drill-year.yml` |
| Guides and results | `docs/failure-modes.md`, `process-model.md`, `sample-site.md`, `load-test.md`, `runbooks/backups.md`, `guides/`, `pilot/`, this plant's READMEs, CHANGELOG |
| Code written for its names | `suggest.py`, `evaluation/`, `js/lib/data.ts`: to check, may need no change |

The evaluation's own small plant also uses names such as DC-01, but has its own data.
