# Medicine tablets: the equipment and sensor register

For review before anything is simulated (#702). The factory, its medicines, its machines' histories and every reading
will be invented; nothing here describes a real plant. Every total is in `totals.json`. `python3 build.py` writes the
files, `--check` says whether they are current.

| File | What it is |
| --- | --- |
| `equipment.csv` | Every machine: step, place, why there are this many, year built, last overhaul, wear, condition, what makes it differ from its twins and by how much |
| `sensors.csv` | Every sensor: what, unit, its own normal range and alarm limits, how often it reads, where the range comes from, and whether each number is stated, derived or assumed |
| `setpoints.csv` | The same for each medicine, where a machine makes more than one |
| `rooms.csv` | Every room: class, size, air changes, the neighbour its pressure is measured against, which way its air goes, its own values |
| `line-design.csv` | Each line's powder, water, heat, dryer air, power and force, from its own medicine |
| `capacity.csv` | How many lines, coating pans and packing lines 3 billion tablets need |
| `balances.csv` | How many supporting machines: air, heat, steam, compressed air, water, power, moves, washing, test hours |
| `sources/` | What was read, in the source's words, with its address; `sources-not-rechecked.csv` lists the 24 rows a second check could not find again, and what each supports |
| `left-out.md` | What is not in, and why |
| `storage.md`, `storage-mix.csv`, `storage-share.csv`, `load-measurement.md` | The choice of how many readings to keep, and what it was worked out from |
| `types/`, `machines.txt`, `traits.txt`, `*.py` | What the files above are made from |

**Stated** means the number is in the source. **Derived** means it was converted, scaled, worked out from a product or
set as a band around a published value. **Assumed** means no source was found. Most are assumed: 76 % of the sensors'
normal ranges, 65 % of their alarm limits, 78 % of how often they read. `build.py` refuses a stated number that isn't
in the source row it cites; it can't check a derived one, and a derived number often rests on assumed inputs.

## The count

1,144 tagged things: 690 pieces of equipment, 160 containers, 145 sampling points, 84 rooms, 54 meters and 11
vehicles, with 6,584 sensors.

## The process

Weighbridge and docks; store and cold room; sampling; dispensing; sifting; containers lifted over the lines. Then nine
continuous lines: three press the powder directly (the cholesterol medicine), six granulate it wet, dry and mill it
first (two for diabetes, three for blood pressure, one that changes between them). Every line breaks up lumps before it
blends. Then film coating in five pans, inspection, nine packing lines (blister, carton, weighing, serial number,
bundle, case), pallets with their label and scan, goods out. Around it: incoming power and water with their meters,
steam, cooling, compressed air with its filters and quality points, vacuum, purified and soft water, air handling, dust
extraction, monitoring of germs and particles, washing, effluent, waste, transport, laboratory, weather.

## Where a machine's own range comes from

| Rule | Sensors | How |
| --- | --- | --- |
| design | 2,099 | The product, the room or the load: `duty.py` |
| wear, wear- | 821 | The machine's age and last overhaul: `fleet.py` |
| load, filter, range | 1,113 | How hard it works, when its filter was changed, where its levels switch |
| held, place | 2,049 | A value a controller holds, or that the surroundings set: twins differ only by their instruments and traits |
| cycle | 190 | Goes from rest or cold to a set value and back (washers, ovens, a drum at 25 turns a minute): the set value is always reached |
| same | 312 | On or off, and states: the same on purpose |

Of 119 types with several machines, 4 machines (two containers, two water points) have exactly the ranges of a twin. Of
780 kinds of sensor that several machines have, 38 read the same range on every one: 30 states and counts, and 8 more
(one town water for both purified water units, both laboratory testers taking every medicine, and six held to the same
set value, where the twins differ by less than the range shows).

## Alarm limits

634 sensors, 51 kinds, have none; the reason is in the sensor's `note`. They are states (on, off, a position), counters,
production counts, control outputs, values that follow demand or what the line asks for (the alarm is on the deviation),
a feeder's factor (read as a trend), and the weather. No normal range touches its limit, except where the limit is the
point: a metal detector's hourly check and a leak test.

## Open points

- No source shows a plant making 3 billion tablets a year on continuous lines. The sum is possible; it isn't a copy of
  a real one. No source gives how many hours a continuous wet line really runs: 45 % is assumed.
- The split between the medicines, the calendar, the formulas of two of them and the whole history of the plant (years
  built, overhauls, traits) are invented.
- The counts in `balances.csv` are only as good as their inputs: room sizes, the loads of the machines and the hours of
  a test are mostly assumed. Some counts are assumed outright and say so: store zones, conveyors, fume hoods,
  refrigerators, laboratory rooms.
- The meters add up to the supply by construction: each large user's use is worked out, then summed. No bill was seen.
- No source was found for the alarm limits of a town water main.
- Some sources contradict each other: sealing at 135 to 140 or at 160 to 220 degC, transformer windings tripping at 95
  or 120 degC, dust filters changed at 1.2 or 2.5 kPa, store humidity up to 60 or 65 %.
- Some are weak: vendors' claims, procedures posted by others.
- Three machine types have no source on any of their sensors: the town water meter, the goods lift and the active air
  sampler.
