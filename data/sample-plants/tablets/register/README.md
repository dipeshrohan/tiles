# Medicine tablets: the equipment and sensor register

For review before anything is simulated (#702). The factory, its medicines and every reading will be invented;
nothing here describes a real plant. Totals are in `totals.json`, written by `python3 build.py` (`--check` says
whether the files are current).

| File                                                                     | What it is                                                                                                                                                      |
| ------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `equipment.csv`                                                          | Every machine: tag, type, process step, place, why there are this many                                                                                          |
| `sensors.csv`                                                            | Every sensor: what, unit, normal range, limits, how often it reads, and for each of these whether it is stated by a source, derived or assumed                  |
| `capacity.csv`                                                           | How many lines, coating pans and packing lines 3 billion tablets need                                                                                           |
| `balances.csv`                                                           | How many supporting machines, from air, heat, steam, compressed air, water, power and test hours                                                                |
| `sources/`                                                               | What was read, in the source's words, with its address; `sources-not-rechecked.csv` lists the 24 rows not found again by a second check, and what each supports |
| `left-out.md`                                                            | What is not in, and why                                                                                                                                         |
| `load-measurement.md`, `storage.md`                                      | Measured loading, and the choice of how many readings to keep                                                                                                   |
| `types/`, `machines.txt`, `design.py`, `balances.py`, `storage_share.py` | What the files above are made from                                                                                                                              |

**Stated** means the number is in the source. **Derived** means it was converted, scaled, or set as a band around a
published value. **Assumed** means no source was found. `build.py` refuses a "stated" number that isn't in the
source row it cites; it can't check a derived one.

## The process

Weighbridge and docks; store and cold room; sampling; dispensing; sifting; containers lifted over the lines. Then six
continuous lines: two press the powder directly (the cholesterol medicine), four granulate it wet, dry and mill it
first (diabetes, blood pressure). Then film coating in pans, inspection, six packing lines (blister, carton, weighing,
serial number, bundle, case), pallets, goods out. Around it: power, steam, cooling, compressed air, vacuum, purified
and soft water, air handling, dust extraction, washing, effluent, waste, transport, laboratory, weather.

## Open points

- No source shows a plant making 3 billion tablets a year on continuous lines. The sum is possible; it isn't a copy of
  a real one.
- The split between the three medicines, the calendar and the formulas of two of them are assumed.
- The counts of air handling units, dehumidifiers, chillers, towers, pumps, boilers, compressors, transformers and ten
  kinds of laboratory instrument are worked out in `balances.csv`. The sums are only as good as their inputs: room
  sizes, the loads of the machines and the hours of a test are mostly assumed.
- Still assumed: dust collectors, roof fans, washers, tanks, standby power, vehicles, docks, scales, vacuum pumps, and
  the other laboratory equipment (balances, chambers, incubators, fume hoods).
- One purified water generator makes the day's water in about 3.5 hours. The size is a real unit's; a smaller one would do.
- Some sources contradict each other: sealing at 135 to 140 or at 160 to 220 degC, transformer windings tripping at 95
  or 120 degC, dust filters changed at 1.2 or 2.5 kPa, store humidity up to 60 or 65 %.
- Some are weak: vendors' claims, procedures posted by others.
- Three machine types have no source of use: the goods lift, the tool cabinet's climate and the drying oven's limits.
