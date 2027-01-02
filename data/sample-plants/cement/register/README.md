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
| [look-alikes.csv](look-alikes.csv) | Pairs of machines close in more than a third of their readings, and how likely that is by chance |
| [look-alike-parts.csv](look-alike-parts.csv) | The same for parallel parts inside one machine |
| [events.csv](events.csv) | What counts as an event for each kind of machine: what starts it, what ends it, how long, how often |
| [event-counts.csv](event-counts.csv) | The same for each machine, with why it has so many a year |
| [condition.csv](condition.csv) | The condition drawn for each machine: friction, unbalance, load, clogging and so on |
| [records.csv](records.csv) | The tables beside the sensors: lots, deliveries, kiln log and so on |
| [left-out.csv](left-out.csv) | What is proposed to be left out, why, and what including it would cost |

## Totals

**808 entries, 5,478 sensors, 3,937,900,897 rows a year.**

Of the 808 entries 593 are machines, 63 are systems of several parts, 65 only measure or meter and 87 are stores,
bins or rooms. `class` in equipment.csv says which.

| Step | Entries | Sensors | Range from a source | Worked out from sources | Range assumed | Rows a year |
| --- | --: | --: | --: | --: | --: | --: |
| 1 Crushing limestone, marl and clay | 17 | 152 | 0 | 16 | 136 | 147,215,701 |
| 2 Blending beds and raw material stores | 22 | 146 | 0 | 15 | 131 | 94,813,716 |
| 3 Grinding and drying raw meal | 53 | 374 | 0 | 30 | 344 | 255,104,860 |
| 4 Raw meal: blending silos and kiln feed | 25 | 175 | 0 | 14 | 161 | 96,291,180 |
| 5 Kiln 1: heating and calcining the meal | 16 | 101 | 0 | 28 | 73 | 57,359,132 |
| 6 Kiln 2: heating and calcining the meal | 24 | 148 | 0 | 51 | 97 | 90,046,598 |
| 7 Kiln 1: burning and cooling clinker | 25 | 288 | 0 | 68 | 220 | 197,062,767 |
| 8 Kiln 2: burning and cooling clinker | 27 | 330 | 0 | 76 | 254 | 241,152,932 |
| 9 Kiln 1: cleaning the gas | 20 | 156 | 0 | 21 | 135 | 88,455,500 |
| 10 Kiln 2: cleaning the gas | 20 | 177 | 0 | 23 | 154 | 105,254,554 |
| 11 Kilns: shared systems | 4 | 16 | 0 | 0 | 16 | 7,535,220 |
| 12 Clinker: conveying and storing | 19 | 140 | 0 | 12 | 128 | 73,707,106 |
| 13 Coal and petcoke: storing, grinding, dosing | 3 | 20 | 0 | 0 | 20 | 9,266,805 |
| 14 Coal mill 1 | 16 | 129 | 0 | 8 | 121 | 99,439,936 |
| 15 Coal mill 2 | 16 | 132 | 0 | 9 | 123 | 96,772,630 |
| 16 Coal: fire and explosion protection | 2 | 7 | 0 | 0 | 7 | 3,745,575 |
| 17 Waste fuels: receiving, sorting, shredding | 23 | 152 | 0 | 12 | 140 | 142,018,425 |
| 18 Waste fuels: storing, conveying, dosing | 25 | 110 | 0 | 5 | 105 | 56,783,500 |
| 19 Waste fuels: tyres and dried sludge | 9 | 35 | 0 | 2 | 33 | 22,618,230 |
| 20 Electricity from waste heat | 19 | 166 | 0 | 2 | 164 | 94,970,862 |
| 21 Cement mill 1 | 25 | 169 | 0 | 8 | 161 | 115,970,950 |
| 22 Cement mill 2 | 30 | 225 | 0 | 12 | 213 | 170,994,822 |
| 23 Cement mill 3 | 30 | 230 | 0 | 13 | 217 | 178,055,787 |
| 24 Cement mill 4 | 24 | 204 | 0 | 16 | 188 | 152,666,719 |
| 25 Cement mill 5 | 26 | 203 | 0 | 16 | 187 | 146,882,921 |
| 26 Fly ash: silo and dosing | 7 | 30 | 0 | 2 | 28 | 32,721,355 |
| 27 Cement: silos and draw-off | 35 | 163 | 0 | 10 | 153 | 113,372,120 |
| 28 Packing: bags and pallets | 32 | 219 | 0 | 7 | 212 | 234,325,185 |
| 29 Loading: tank lorries, wagons and the gate | 29 | 100 | 0 | 6 | 94 | 251,388,761 |
| 30 Compressed air | 16 | 121 | 0 | 8 | 113 | 174,157,411 |
| 31 Water: cooling, treatment, waste water | 28 | 221 | 0 | 8 | 213 | 119,755,656 |
| 32 Electricity: intake, transformers, switchgear | 39 | 178 | 0 | 0 | 178 | 87,646,136 |
| 33 Natural gas, diesel and oil stores | 3 | 13 | 0 | 0 | 13 | 4,443,350 |
| 34 Meters for water, air and heat | 8 | 16 | 0 | 0 | 16 | 4,296,120 |
| 35 Laboratory: robot and physical tests | 12 | 33 | 0 | 0 | 33 | 8,847,130 |
| 36 Surroundings: air, noise, weather, ground water | 9 | 26 | 0 | 0 | 26 | 3,514,185 |
| 37 Workshop and cranes | 6 | 23 | 0 | 0 | 23 | 15,531,450 |
| 38 Controllers, computers, networks and their power | 64 | 350 | 0 | 1 | 349 | 143,715,610 |
| **All** | **808** | **5,478** | **0** | **499** | **4,979** | **3,937,900,897** |

| Stored | Sensors | Rows a year |
| --- | --: | --: |
| Every minute while quiet, every second in events | 4,756 | 3,922,308,827 |
| Every hour | 521 | 4,563,960 |
| Every 15 minutes | 152 | 5,326,080 |
| Every 5 minutes | 39 | 4,099,680 |
| Each waste fuel sample | 7 | 25,550 |
| Every minute | 3 | 1,576,800 |

The user chose on 2027-01-02: one reading a minute while a machine is quiet, one a second while something
happens. Turned down: one a minute only; on change only; every reading. What an instrument gives all the time
is stored that way, 1,422,555,227 rows of it in events and 2,499,753,600 while quiet. Sums of an hour, counts, laboratory tests and what is
measured at stops keep their own step: there is nothing to read in between.

- An event is a start, a stop, a refill, a lorry tipped or filled, a change of product, or a fault
  (events.csv: 250 rules for 90 kinds of machine). How often and how long are assumptions, from the register's hours and tonnes.
- A limit passed keeps the five minutes before it and the ten after, 3 times a year for each reading with a limit.
- A kiln heats up for 26 hours at a degree or so a minute. Its event is lighting, turning and feed on, 45 minutes, not the whole
  heating; at one a second all through it, a start would have about 35 times the rows.

| | The year, worked out |
| --- | --: |
| Rows | 3,937,900,897 |
| Loading | about 45 hours |
| Files, gzipped | about 26 GB |
| In the database, before compression | about 371 GB |
| In the database, compressed | about 36 GB |

Worked out from what a week of the steel plant's first register measured: 24,292 rows a second on 4 cores, 6.55
bytes a row in the files, 94.1 and 9.16 in the database. Nothing of this plant has been loaded, and values that change each second may
compress differently.

## The process

Each kiln's heat is balanced for its own clinker, exhaust gas, cooler air, shell, bypass and fuels, each
fuel with its moisture, ash and heating value; its fuel, gas, meal and clinker follow. Kiln 1 (built 1976, four cyclone
stages) makes 4,200 t of clinker a day, kiln 2 (five stages, two strings) 5,800 t. The raw mills, fans,
filters, boilers and the turbine are sized from those flows. All inputs of the balances that no source gives
are assumptions.

## Machines of one kind aren't copies

Each entry has the year it was built, its condition and what sets it apart from its twins, all assumptions.
Its ranges follow from what it does:

- A motor: its own load, friction, unbalance, windings' dust and the air where it stands.
- A belt or elevator: its gear and drum, width, length or height, material's warmth, age, when it was last shortened.
- A filter: air for each square metre of cloth, the dust it catches, the age of its bags, the pressure its valve is set to.
- A fan, pump or blower: its flow, its pressure, the wheel it was bought with, its wear. A silo: its product and how it is used.
- The other readings: a place of its own within what its kind shows. Nothing more is known about them.

Friction, tracking, clogging and the like are drawn once for each machine (condition.csv), spread evenly over the
machines of a kind and given out at random. The seed is the plant's name and its year's first day, fixed before the result was seen.
Two earlier drafts were undone: one kept the best of many draws, one had assumed spreads widened after the count was seen.

**The rule, the same for every factory.** A reading of two machines of a type is close when both ends lie within 10% of the wider
range's width. Two machines are copies when so many of their shared readings are close that chance, at 10% each,
would give it less often than 0.05 divided by the number of pairs (2097 here). No copies are allowed, and no more than 10% of readings may be
close. No reading is left out as being the same physical thing.

**No copies. 797 of 12,331 pairs of readings are close (6.5%)**; twins.csv names each with a reason by its kind. 22 pairs of
machines are close in more than a third of their readings; look-alikes.csv names them. Other seeds:

| Seed | Close readings | Share | Pairs over a third | Of fewer than five readings, all close | Copies |
| --- | --: | --: | --: | --: | --: |
| cement/2025-10-01 | 797 | 6.5% | 22 | 0 | 0 |
| alpha | 790 | 6.4% | 10 | 0 | 0 |
| bravo | 827 | 6.7% | 17 | 0 | 0 |
| charlie | 839 | 6.8% | 10 | 0 | 0 |
| delta | 792 | 6.4% | 14 | 0 | 0 |
| echo | 788 | 6.4% | 18 | 0 | 0 |

Counts follow size, flow and duty too: a meal flap its tonnes an hour, air cannons their number, a crane its work. The same
count range on several machines is left only for faults (0 to 1 or 2) and for the oil's ISO grade, a whole number.

**Parts inside a machine are judged the same way, as pairs of their own**: two ends, sides, gears, fields, windings or places along
the kiln. 2765 pairs of parts share 3,436 readings; **229 are close (6.7%), no pair is a copy and no two ranges are
equal**. look-alike-parts.csv names the 216 pairs close in over a third. Most pairs of parts share one reading, and with so few the
rule can't call any pair a copy; the share close, the names and the ban on equal ranges do that work. Other seeds:

| Seed | Close readings | Share | Pairs over a third | Copies | Equal ranges |
| --- | --: | --: | --: | --: | --: |
| cement/2025-10-01 | 229 | 6.7% | 216 | 0 | 0 |
| alpha | 249 | 7.2% | 238 | 0 | 0 |
| bravo | 248 | 7.2% | 236 | 0 | 0 |
| charlie | 232 | 6.8% | 215 | 0 | 0 |
| delta | 239 | 7.0% | 226 | 0 | 0 |
| echo | 244 | 7.1% | 231 | 0 | 0 |

## The year's material, energy and water

| | A year | To compare |
| --- | --: | --- |
| Clinker | 3,203,458 t | |
| Cement | 4,352,100 t | 73.6% of it clinker |
| Electricity used | 385 GWh, **88 kWh a tonne of cement** | 90 to 150 (`CLM-2013`): just below the low end |
| of it made from waste heat | 61 GWh, 19 kWh a tonne of clinker | 10 to 23 (`LBNL-CEMENT`) |
| Natural gas | 6.3 million m³ | Not held against a published range |
| Well water | 0.80 million m³, 0.18 m³ a tonne of cement | Not held against a published range |

How the electricity was worked out, as it was changed twice:

1. The first draft came to 70 kWh a tonne, below the range. Its mills' energy was assumed, and its fans had one efficiency.
2. Assumed values were then raised until it reached 85. That was fitting the answer, so it was undone.
3. Now the mills follow `LBNL-CEMENT`: a ball mill takes 32 to 37 kWh a tonne at a fineness of 3,500 cm²/g,
   slag 50 to 70, and 5% more for each 100 points; the middle of each range. A vertical mill takes 70 to 75% of
   a ball mill (`CLM-2013`), and a press saves 2 to 2.5 times its own work in the ball mill (`HOLDERBANK-2000`).
   Main drives work those kWh times their tonnes, fans the cube of their flow. This was fixed before the total
   was worked out, and the total was left as it came.

The total stays just below the range of `CLM-2013`, and that is left open. Two things may explain part of it: only
74% of the cement is clinker, and the raw mills and two cement mills are vertical. Motors running empty
between jobs aren't counted, which would add to it.

The rule of 5% is used further from 3,500 than the source may mean it, most of all for mills 1 and 5.

Every flow of the material and supplies is worked out from its own hours and its own mean. The means that
aren't from a source are assumptions **chosen to fit one another**, so a
closed balance shows that the register agrees with itself, not that a real plant has these figures.

**The supplies don't add up, and that is left open.** A meter's mean is one reading, the users' sum is another:

| | Comes in | Users' sum | Left open | Likely, not shown |
| --- | --: | --: | --: | --- |
| Electricity | 374,473 MWh | 387,985 MWh | -13,512 MWh, -3.6% | users run less, or at less load, than worked out from their drives; transformers' losses are a guess |
| Natural gas | 6,272,160 m³ | 6,286,040 m³ | -13,880 m³, -0.2% | burners' hours and means are round figures; the meter's own error |
| Water of the wells | 880,380 m³ | 836,804 m³ | 43,576 m³, 4.9% | leaks in buried pipes, meters that read wrong, hoses and taps without a meter, tank overflow |
| Compressed air | 69,023,040 m³ | 68,634,600 m³ | 388,440 m³, 0.6% | leaks beyond those named, meters that read wrong |
| Steam | 427,330 t | 425,442 t | 1,888 t, 0.4% | steam traps and vents, meters that read wrong |

The grid meter is at 35.81 MW, its mean before it was moved to fit the users. That figure was itself set against an earlier
list of users, and the gas, air and steam means were assumed while looking at the same users, so none is an independent reading.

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
