# Medicine tablets: the equipment and sensor register

For review before anything is simulated (#702). The factory, its medicines, its machines' histories and every reading
will be invented; nothing here describes a real plant. Every total is in `totals.json`. `python3 build.py` writes the
files, `--check` says whether they are current, and `python3 checks.py` checks what is in them
(`api/tests/test_tablets_register.py` runs both).

| File | What it is |
| --- | --- |
| `equipment.csv` | Every machine: step, place, why there are this many, year built, last overhaul, wear, condition, what makes it differ from its twins and by how much |
| `sensors.csv` | Every sensor: what, unit, its own normal range and alarm limits, how often it reads, where the range comes from, and whether each number is stated, derived or assumed |
| `setpoints.csv` | The same for each medicine, where a machine makes more than one |
| `rooms.csv` | Every room: class, size, air changes, the neighbour its pressure is measured against, which way its air goes, its own values |
| `line-design.csv` | Each line's powder, water, heat, dryer air, power and force, from its own medicine |
| `capacity.csv` | How many lines, coating pans and packing lines 3 billion tablets need |
| `balances.csv` | How many supporting machines: air, heat, steam, compressed air, water, power, moves, washing, test hours |
| `machine-work.csv` | What every machine draws working and waiting, its hours, its year and the meter it is on |
| `material-balance.csv` | The year's counters on both sides of every hand-over, from the floor scale to the pallets, and how far apart they are |
| `sources/` | What was read, in the source's words, with its address; `sources-not-rechecked.csv` lists the 30 rows a second check could not find again, and what each supports |
| `left-out.md` | What is not in, and why |
| `alike.csv` | Every pair of machines of a type whose ranges are mostly alike |
| `events.csv` | For every type of machine, what counts as an event, what starts the recording, and which sensors are in it |
| `storage.md`, `storage-mix.csv`, `storage-share.csv`, `load-measurement.md` | How many readings are kept, the choices there were, and what they were worked out from |
| `types/`, `machines.txt`, `traits.txt`, `*.py` | What the files above are made from |

**Stated** means the number is in the source. **Derived** means it was converted, scaled, worked out from a product or
set as a band around a published value. **Assumed** means no source was found. Most are assumed: 81 % of the sensors'
normal ranges, 61 % of their alarm limits, 81 % of how often they read. `build.py` refuses a stated number that isn't
in the source row it cites; it can't check a derived one, and a derived number often rests on assumed inputs.

Every row of `sources/` was looked up again on its page by a program: the words are there but for the 30 rows named,
6 of them on pages that refuse programs. Whether a number means what the sensor measures was judged by reading.

## The count

1,564 tagged things with 9,354 sensors. Equipment proper is counted apart:

| | Number | Sensors |
| --- | --- | --- |
| Equipment | 690 | 5,665 |
| Controllers, panels, network, servers | 364 | 2,284 |
| Virtual servers | 53 | 265 |
| Containers | 160 | 160 |
| Sampling and monitoring points | 145 | 423 |
| Rooms | 86 | 327 |
| Meters | 55 | 134 |
| Vehicles | 11 | 96 |

## The process

Weighbridge and docks; store and cold room; sampling; dispensing; sifting; containers lifted over the lines. Then nine
continuous lines: three press the powder directly (the cholesterol medicine), six granulate it wet, dry and mill it
first (two for diabetes, three for blood pressure, one that changes between them). Every line breaks up lumps before it
blends. Then film coating in five pans, inspection, nine packing lines (blister, carton, weighing, serial number,
bundle, case), pallets with their label and scan, goods out. Around it: incoming power and water with their meters,
steam, cooling, compressed air with its filters and quality points, vacuum, purified and soft water, air handling, dust
extraction, monitoring of germs and particles, washing, effluent, waste, transport, laboratory, weather. And the
plant's computers and networks: a controller for each machine, panels, edge gateways, production and office networks
with a firewall between them, two server rooms with their cooling and power, and the servers of the historian,
production, laboratory and maintenance systems.

## Where a machine's own range comes from

| Rule | Sensors | How |
| --- | --- | --- |
| design | 3,061 | The product, the room or the load, or what the machine on the other end of a pipe or busbar shows: `duty.py`, `controls.py` |
| work | 199 | A motor's current, from the power its own machine needs: `work.py` |
| load | 858 | How busy the machine is |
| wear, wear- | 1,062 | The machine's age and last overhaul: `fleet.py` |
| filter | 254 | When its filter was changed |
| held | 2,029 | A value a controller holds: twins differ by how well each holds it, and by their instruments |
| place | 560 | What surrounds the machine |
| setting, range | 631 | What its people set, and where its levels switch |
| cycle | 81 | Goes from rest or cold to a set value and back (washers, ovens): the set value is always reached |
| same | 619 | On or off, and states: the same on purpose |

Each machine also has a year of build, an overhaul, a condition, and what makes it differ (`traits.txt`), which moves
its ranges and its power.

**Twins.** Two ranges count as alike when their ends are within 10 % of the range's width or 0.7 % of its value, and two
machines when three quarters or more of their ranges are. 1,988 of the 36,888 pairs are, and `alike.csv` names every
one, with what is alike and what isn't. 1,908 of them are pairs of the 160 containers, which have one range each
(their weight), and 24 are electricity sub-meters. The other 56 are in 23 types, most of them with two to four ranges:
five of the ten pairs of tablet hoists, five of the 21 of dissolution testers, eight of the 903 of microbiology points,
eight of the 903 of particle counters. None was drawn again, left out or compared more loosely to shorten the list, and
none of these pairs reads the same physical thing, so none is explained away.

50 kinds of sensor read the same range on every machine: 44 states and counts, and six more (both sifters' current, the
dryers' second tower, two testers' speeds, a stroke and the autoclaves' temperature), each held to one set value.

## Energy, gas and water

Each machine's year comes from its own work, hours and waiting, never from its rating; a sub-meter is the sum of its
machines, and the main meter the sum of the sub-meters and the transformers' losses.

| | Here | Published |
| --- | --- | --- |
| Electricity | 10,376 MWh: 11.6 kWh a kg of tablets | 2.3 to 18.3 |
| Electricity a m2 | 694 kWh | 218 to 1,860 |
| Gas a m2 | 448 kWh | 359 to 2,243 |
| Chilled water plant, cooling for each kWh | 4.1 | 3.7 to 5.5 |
| Air handling and its cooling, of the electricity | 55 % | about 65 % |

## Material

947,776 kg come in (powder, and the solids of what is sprayed) and 947,463 kg go out as packed tablets and burned
waste: 0.03 % apart. Between them every hand-over is two different instruments (feeders against the press's count, the
diverter and the dust drum; blisters against cartons), each with an error of its own, so none agrees exactly.

## What the checks find, and what they can't

`checks.py` has no findings. Each check has faults planted to prove it: twins nudged by 0.1, 0.3 and 0.6 %, 3 % missing
from a large counter, a machine 2.5 times too strong, a yearly counter 20 times too high, one
side of a pipe or busbar half as much again. The last is a check of 335 pairs: a pump and its chiller, a tower and the
condenser, a board and its transformer, a room and its air unit, a dryer and its air, which show the same value there.

It doesn't see:

- 3 % missing from 129 of the 193 material counters, and 57 that stand still: small ones (rejects, dust drums, minor
  feeders), within the errors of the large ones they are added to.
- a machine 1.6 times too strong or weak in 43 of the 83 comparisons of power with flow, pressure or heat. Half of
  them agree within 1.16, the worst is 1.39 apart.
- one side 10 % wrong in 42 of the 335 pairs.
- whether an assumed value is right.

## Alarm limits

1,055 sensors, 85 kinds, have none; the reason is in the sensor's `note`. They are states (on, off, a position), counters,
production counts, control outputs, values that follow demand or what the line asks for (the alarm is on the deviation),
a feeder's factor (read as a trend), a link that comes and goes with its desk, and the weather. No normal range touches its limit, except where the limit is the
point: a metal detector's hourly check and a leak test.

Some stated limits are the most a machine can do (a press's speed, a balance's load), not an alarm someone set. The
limits of the servers and switches are mostly the defaults of a monitoring program's templates, not their makers'. No
source was found for a controller's memory, the historian's delay and stale tags, a firewall's sessions, a server room's
leak and door, or its coolers' airflow: those are assumed.

## Open points

- No source shows a plant making 3 billion tablets a year on continuous lines. The sum is possible; it isn't a copy of
  a real one. No source gives how many hours a continuous wet line really runs: 45 % is assumed.
- The split between the medicines, the calendar, the formulas of two of them and the whole history of the plant (years
  built, overhauls, traits) are invented.
- The counts in `balances.csv` are only as good as their inputs: room sizes, the loads of the machines and the hours of
  a test are mostly assumed. Some counts are assumed outright and say so: store zones, conveyors, fume hoods,
  refrigerators, laboratory rooms.
- The meters add up to the supply by construction. No bill was seen.
- How many computers, switches and controllers such a plant has is assumed from its machines; no list was found.
- No source was found for the alarm limits of a town water main.
- Some sources contradict each other: sealing at 135 to 140 or at 160 to 220 degC, transformer windings tripping at 95
  or 120 degC, dust filters changed at 1.2 or 2.5 kPa, store humidity up to 60 or 65 %.
- Some are weak: vendors' claims, procedures posted by others.
- Three machine types have no source on any of their sensors: the town water meter, the goods lift and the active air
  sampler.
