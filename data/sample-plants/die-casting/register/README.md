# Die casting: equipment and sensor register

The plan for making the die-casting factory again (#702): every process step, machine and sensor, written before
any simulator code. **Aldermoor Castings is made up, and every reading it will have is simulated.** Nothing here is
built yet: the present factory stays as it is until the new one has passed.

## Totals

|  | Today | Planned |
| --- | --- | --- |
| Lines in the equipment list | 53 | 258, of 85 types |
| – equipment proper | 53 | 214 |
| – dies and ladles | 0 | 25 |
| – meters | 0 | 12 |
| – stores, benches, climate | 0 | 7 |
| Measured values (sensors) | 89 | 3,672 |
| Machines without a sensor | 30 | 0 |
| Event streams (stops, scrap, counts) | 22 | 209 |
| Readings a year | 13.9 million | 923 million |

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
| 13 Energy: grid, transformers, meters, gas, generator, battery supply | 17 | 120 |
| 14 Compressed air | 7 | 70 |
| 15 Town water and cooling water | 7 | 82 |
| 16 Process media: die lubricant, hydraulic fluid, nitrogen | 3 | 22 |
| 17 Effluent, ventilation, heating, weather | 12 | 98 |
| 18 Safety: fire water, gas and smoke alarms | 2 | 15 |

## Files

- `machine-types-1.txt` and `machine-types-2.txt`: written by hand, one block per machine type.
- `machines.txt`: written by hand, one line per machine: a made-up maker, year built, wear, condition, and what sets
  it apart from its twins.
- `sources.csv`: 78 sources, each opened on 2 January 2027. `left-out.csv`: what is left out, why, and its cost.
- `equipment.csv`, `sensors.csv`, `streams.csv`, `balance.csv`, `totals.json`: made from these lists by
  `uv run python -m tiles_api.sample_plant.die_casting.register`, run from `api/`.

## How much of it is sourced

*Sourced*: a page I opened gives that very figure. *Derived*: worked out from figures in a source or from the plant's
own data, or narrowed from a source's wider range. *Assumed*: my judgement. A source beside an assumed value says
that such a sensor or machine exists, not that the value is right.

| Of 3,672 sensors | Sourced | Derived | Assumed | None needed |
| --- | --- | --- | --- | --- |
| Normal range | 7 (0.2%) | 1,041 (28.3%) | 2,624 (71.5%) | – |
| Alarm limits | 115 (3.1%) | 56 (1.5%) | 3,091 (84.2%) | 410 (11.2%) |
| How often it reads | 702 (19.1%) | 18 (0.5%) | 2,952 (80.4%) | – |

**Most values are assumptions.** Makers publish ratings, seldom what a machine reads on a normal day; that is in
plants' own histories, which aren't public. Few ranges stay *sourced* because a machine's age and product move it away
from the source's figure; a maker's rating is never used as an alarm limit. 1,572 sensors (43%) have a source named beside them.

**Twelve types (231 sensors) have no source**, though #702 asks for one each: ingot store, fettling cell, loading robot,
inspection bench, town water intake, hydrogen analyser, packing station, finished goods store, returns conveyor, roof exhaust, building
boiler and heat recovery. I searched for several of these; the pages found gave no usable figure or refused to open.

Some sources are weaker than others: the vibration limits come from an article about ISO 20816 (the standard is
sold, not free), and the gas alarm limits from a portable detector's factory settings.

## No two machines alike

43 types have more than one machine. Each machine's ranges come from its type, then from:

- **what it casts or machines**: shot weight, pace, speed, pressure and die temperature of its products;
- **its wear and its place**: a worn pump vibrates and leaks more; a motor in the warm end of the hall runs warmer;
- **its own history**, in `machines.txt`: DC-02 still has its first pumps, CNC-02 a new spindle, CNC-09 stands at the gate.

Two machines of a type share on average 21% of their measured ranges, at most 67%; alarm limits are mostly the type's. The
same sensor repeated on one machine (a thermocouple, a cooling zone, a robot's axis) differs by where it sits. The
rules are in `own.py` and are assumptions.

**Limits.** 410 sensors have none; `sensors.csv` says why for each (a counter, a setting, a code, a controller's output). A
normal range never reaches its limit.

**Readings can't jump.** For every temperature, level and filter, `largest_step` gives the most one reading may differ from
the one before, and `moved_by` what moves it. A holding furnace's bath moves by at most 4 °C a minute, and only as a
ladle is poured in; the oil units cool at 8 °C a minute, and only with the cooling valve open. The present factory breaks
both. Kept from it: the hydraulic oil's slow warming, and the die warming shot by shot, from colder after a longer stop.

## Does it add up?

Worked out machine by machine in `balance.py`; the loads of single machines and the shot weights are assumed. The supplies are
sized from it, and a test checks that the areas' meters add up to the site's.

| Asked for | Mean | Peak | A year | Supplied by | Can give |
| --- | --- | --- | --- | --- | --- |
| Electricity | 1,480 kW | 1,955 kW | 12.9 GWh | two of three transformers | 3,040 kW |
| Natural gas | 139 m³/h | 425 m³/h | 1.2 million m³ | gas station | 500 m³/h |
| Compressed air | 20 m³/min | 32 m³/min | 10.7 million m³ | three of four compressors | 40 m³/min |
| Cooling | 577 kW | 1,102 kW | 5.1 GWh | two cooling towers | 1,300 kW |
| Town water | 2.4 m³/h | 7.7 m³/h | 21,000 m³ | intake | 15 m³/h |
| Waste water | 0.64 m³/h | 1.2 m³/h | 5,600 m³ | evaporator and its tank | 0.75 m³/h |
| Nitrogen | 3 m³/h | 15 m³/h | 26,500 m³ | tank, filled every three to four weeks | 24 m³/h |

Doing this changed the plan: four compressors instead of five, smaller cooling pumps, no central vacuum station (each cell has
its own pump), and a town water meter, which was missing.

- **Electricity against a source.** 12.9 GWh is 1,530 kWh a tonne of good castings; without the machining hall 1,270. The
  EU's reference document gives 652 to 1,380 for a foundry.
- **Metal.** 1,509,130 shots are about 14,175 t of melt a year for 8,430 t in castings: 59%. The reference document gives
  66.5%. The rest is biscuits and runners, and goes back to the furnaces.
- **Two alloys.** The motor housing needs AlSi10MnMg, the rest AlSi9Cu3(Fe); they can't be mixed. So MF-01 melts one at 83% of
  its rate and MF-02 the other at 38%. Today each furnace feeds a line. DC-04 casts both, so its holding furnace is
  emptied at each changeover.
- **Machining.** 680,000 housings a year can't be done on the present four centres. Twelve are needed, 73% busy: seven for the
  transmission housing, five for the motor housing.
- **Dies.** At 125,000 to 175,000 shots each (150,000 in the source), about ten wear out a year; the plant has 21.

## Volume

Measured on 2 January 2027 in a container with four processors, on readings without meaning, never plant data.

|  | Readings | Files, compressed | Database, compressed | Load as today | Straight into the database |
| --- | --- | --- | --- | --- | --- |
| Every sensor at its own rate | 923 million | 3.4 GB | 5.8 GB | 12 hours | 3.2 hours |
| One of its months | 77 million | 0.3 GB | 0.5 GB | 1 hour | 16 minutes |
| Minute sensors every 5 minutes | 436 million | 1.6 GB | 2.7 GB | 5.7 hours | 1.5 hours |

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
