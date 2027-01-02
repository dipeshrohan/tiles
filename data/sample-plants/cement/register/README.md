# Cement: equipment and sensor register

The user chose on 2027-01-02 what this factory does and its size: from the quarry's stone crusher to bags
and tank trucks, with waste burned as fuel and electricity made from waste heat; two kilns and five cement
mills, about 4.3 million tonnes a year. **What is left out isn't agreed yet** ([left-out.csv](left-out.csv)),
and no data is made before this register is checked.

The plant, its place, its people and the equipment makers are invented; nothing here comes from a real
plant's own records. The simulator will read these files. The data made from it is simulated, and says so.

| File | What |
| --- | --- |
| [equipment.csv](equipment.csv) | Every machine: its step, what it does, its age and condition, its source |
| [sensors.csv](sensors.csv) | Every sensor: unit, normal range, alarm limits, how often it is stored, rows a year, sources |
| [sources.csv](sources.csv) | Every source opened, with its address and what was taken from it |
| [material.csv](material.csv) | A year's tonnes from the quarry to the gate, fuels too: 14 balances that close |
| [consumers.csv](consumers.csv) | Every user of electricity: its mean power, its hours and its year |
| [supplies.csv](supplies.csv) | A year's electricity, gas, water, compressed air and steam: what comes in and where it goes |
| [balances.csv](balances.csv) | Whether the main and support machines are big enough |
| [twins.csv](twins.csv) | Readings of two machines of a kind whose ranges are still close, and why |
| [condition.csv](condition.csv) | The condition drawn for each machine: friction, unbalance, load, clogging and so on |
| [records.csv](records.csv) | The tables beside the sensors: lots, deliveries, kiln log and so on |
| [left-out.csv](left-out.csv) | What is proposed to be left out, why, and what including it would cost |

## Totals

**808 entries, 5,478 sensors, 824,315,270 rows a year.**

Of the 808 entries 593 are machines, 63 are systems of several parts, 65 only measure or meter and 87 are stores,
bins or rooms. `class` in equipment.csv says which.

| Step | Entries | Sensors | Range from a source | Worked out from sources | Range assumed | Rows a year |
| --- | --: | --: | --: | --: | --: | --: |
| 1 Crushing limestone, marl and clay | 17 | 152 | 0 | 16 | 136 | 34,128,960 |
| 2 Blending beds and raw material stores | 22 | 146 | 0 | 15 | 131 | 14,445,240 |
| 3 Grinding and drying raw meal | 53 | 374 | 0 | 30 | 344 | 51,237,240 |
| 4 Raw meal: blending silos and kiln feed | 25 | 175 | 0 | 14 | 161 | 18,220,800 |
| 5 Kiln 1: heating and calcining the meal | 16 | 101 | 0 | 28 | 73 | 22,320,480 |
| 6 Kiln 2: heating and calcining the meal | 24 | 148 | 0 | 51 | 97 | 37,282,560 |
| 7 Kiln 1: burning and cooling clinker | 25 | 288 | 0 | 68 | 220 | 39,665,280 |
| 8 Kiln 2: burning and cooling clinker | 27 | 330 | 0 | 76 | 254 | 48,188,760 |
| 9 Kiln 1: cleaning the gas | 20 | 156 | 0 | 21 | 135 | 27,646,560 |
| 10 Kiln 2: cleaning the gas | 20 | 177 | 0 | 23 | 154 | 27,059,640 |
| 11 Kilns: shared systems | 4 | 16 | 0 | 0 | 16 | 2,190,000 |
| 12 Clinker: conveying and storing | 19 | 140 | 0 | 12 | 128 | 14,839,440 |
| 13 Coal and petcoke: storing, grinding, dosing | 3 | 20 | 0 | 0 | 20 | 2,601,720 |
| 14 Coal mill 1 | 16 | 129 | 0 | 8 | 121 | 29,766,480 |
| 15 Coal mill 2 | 16 | 132 | 0 | 9 | 123 | 30,502,320 |
| 16 Coal: fire and explosion protection | 2 | 7 | 0 | 0 | 7 | 1,506,720 |
| 17 Waste fuels: receiving, sorting, shredding | 23 | 152 | 0 | 12 | 140 | 33,077,030 |
| 18 Waste fuels: storing, conveying, dosing | 25 | 110 | 0 | 5 | 105 | 17,756,520 |
| 19 Waste fuels: tyres and dried sludge | 9 | 35 | 0 | 2 | 33 | 6,324,720 |
| 20 Electricity from waste heat | 19 | 166 | 0 | 2 | 164 | 36,266,400 |
| 21 Cement mill 1 | 25 | 169 | 0 | 8 | 161 | 26,069,760 |
| 22 Cement mill 2 | 30 | 225 | 0 | 12 | 213 | 40,515,000 |
| 23 Cement mill 3 | 30 | 230 | 0 | 13 | 217 | 41,461,080 |
| 24 Cement mill 4 | 24 | 204 | 0 | 16 | 188 | 27,734,160 |
| 25 Cement mill 5 | 26 | 203 | 0 | 16 | 187 | 27,602,760 |
| 26 Fly ash: silo and dosing | 7 | 30 | 0 | 2 | 28 | 3,565,320 |
| 27 Cement: silos and draw-off | 35 | 163 | 0 | 10 | 153 | 14,769,360 |
| 28 Packing: bags and pallets | 32 | 219 | 0 | 7 | 212 | 22,136,520 |
| 29 Loading: tank lorries, wagons and the gate | 29 | 100 | 0 | 6 | 94 | 17,432,400 |
| 30 Compressed air | 16 | 121 | 0 | 8 | 113 | 18,886,560 |
| 31 Water: cooling, treatment, waste water | 28 | 221 | 0 | 8 | 213 | 21,234,240 |
| 32 Electricity: intake, transformers, switchgear | 39 | 178 | 0 | 0 | 178 | 25,474,080 |
| 33 Natural gas, diesel and oil stores | 3 | 13 | 0 | 0 | 13 | 1,988,520 |
| 34 Meters for water, air and heat | 8 | 16 | 0 | 0 | 16 | 3,854,400 |
| 35 Laboratory: robot and physical tests | 12 | 33 | 0 | 0 | 33 | 1,935,960 |
| 36 Surroundings: air, noise, weather, ground water | 9 | 26 | 0 | 0 | 26 | 1,681,920 |
| 37 Workshop and cranes | 6 | 23 | 0 | 0 | 23 | 4,038,360 |
| 38 Controllers, computers, networks and their power | 64 | 350 | 0 | 1 | 349 | 28,908,000 |
| **All** | **808** | **5,478** | **0** | **499** | **4,979** | **824,315,270** |

| Stored | Sensors | Rows a year |
| --- | --: | --: |
| Every 5 minutes | 3,650 | 383,688,000 |
| Every minute | 796 | 418,377,600 |
| Every hour | 521 | 4,563,960 |
| Every 15 minutes | 504 | 17,660,160 |
| Each waste fuel sample | 7 | 25,550 |

How often a historian stores a value is an assumption. At the 24,292 rows a second measured for the steel
plant's register on 4 cores, loading the year would take about 9.4 hours: an estimate, as nothing of this
plant has been loaded.

## The process

Each kiln's heat is balanced for its own clinker, exhaust gas, cooler air, shell, bypass and fuels, each
fuel with its moisture, ash and heating value; its fuel, gas, meal and clinker follow. Kiln 1 (built 1976, four cyclone
stages) makes 4,200 t of clinker a day, kiln 2 (five stages, two strings) 5,800 t. The raw mills, fans,
filters, boilers and the turbine are sized from those flows. All inputs of the balances that no source gives
are assumptions.

## Machines of one kind aren't copies

Each entry has the year it was built, its condition and what sets it apart from its twins, all assumptions.
A motor's current, warmth and vibration follow from its own load, friction, unbalance and the air where it
stands. The other readings start from the range of their kind, and each machine's condition (condition.csv)
says where in that range it runs.

Two machines' ranges count as close when both ends lie within 10% of the range's width, or within 0.65% of the
value where a range is narrow. 473 pairs of readings still are, of 11,918; twins.csv names each and gives a
reason by the kind of reading. No two machines are close in more than a third of their readings; one close
reading alone isn't counted, as that is chance.

**That last result is by choice, not a finding.** Conditions are drawn at random. For the readings other than
motors', the arrangement with the fewest close pairs of 150 was kept, and of nine seeds one of the two without a
pair over a third. The other seven left one or two such pairs.

## The year's material, energy and water

| | A year | To compare |
| --- | --: | --- |
| Clinker | 3,203,458 t | |
| Cement | 4,352,100 t | 73.6% of it clinker |
| Electricity used | 385 GWh, **89 kWh a tonne of cement** | 90 to 150 (`CLM-2013`): just below the low end |
| of it made from waste heat | 61 GWh, 19 kWh a tonne of clinker | 10 to 23 (`LBNL-CEMENT`) |
| Natural gas | 6.3 million m³ | |
| Well water | 0.78 million m³, 0.18 m³ a tonne of cement | |

How the electricity was worked out, as it was changed twice:

1. The first draft came to 70 kWh a tonne, below the range. Its mills' energy was assumed, and its fans had one efficiency.
2. Assumed values were then raised until it reached 85. That was fitting the answer, so it was undone.
3. Now the mills follow `LBNL-CEMENT`: a ball mill takes 32 to 37 kWh a tonne at a fineness of 3,500 cm²/g,
   slag 50 to 70, and 5% more for each 100 points; the middle of each range. A vertical mill takes 70 to 75% of
   a ball mill (`CLM-2013`), and a press saves 2 to 2.5 times its own work in the ball mill (`HOLDERBANK-2000`).
   Main drives work those kWh times their tonnes, fans the cube of their flow. This was fixed before the total
   was worked out, and the total was left as it came.

The rule of 5% is used further from 3,500 than the source may mean it, most of all for mills 1 and 5.

Every flow of the material and supplies is worked out from its own hours and its own mean. The means that
aren't from a source are assumptions **chosen to fit one another**, the grid, gas and well meters' too, so a
closed balance shows that the register agrees with itself, not that a real plant has these figures.

## How to read the sensors

- **Ranges are for running.** A stopped machine reads zero current and flow, outside the normal range on purpose.
- `range_basis` is `source` when the values are in the source named, `derived` when they are worked out from it,
  and `assumption` when no source opened gives them. A source beside an assumption shows that the machine or
  sensor exists, not its values.
- **5,264 of the 5,434 sensors with alarm limits have assumed ones.** 44 sensors have none, and
  `no_limit_because` says why.
- `most_change_a_minute` is how far a reading can move in a minute and `change_because` why. Most are assumptions.
- Motors', fans' and the turbine's vibration has the zone limits of DIN ISO 10816-3 as `DIN-10816` gives them; the same
  limits on gears and rolls are an assumption.

## Sources

`HOLDERBANK-2000` is a set of copyrighted seminar papers found at the Internet Archive, with no licence shown. Only facts
are taken from it, with its name; none of its text or pictures is here. `DIN-10816` is a maker's print of the standard's
table, as the standard itself is sold. No source opened gives values for most temperatures, currents, pressures and their
limits, for the packing lines, or for how loaded computers and networks are.
