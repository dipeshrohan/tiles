# Steel hot rolling: equipment and sensor register

The user chose on 2027-01-02 what this factory does and its size: it buys slabs and rolls them to coils,
some of them slit or cut to sheets, about 2.4 million tonnes a year. **What is left out isn't agreed yet**
([left-out.csv](left-out.csv)), and no data is made before this register is checked.

What the made-up hot strip mill **Vennmark Steel, Ostermeer** (Belgium, Europe/Brussels) has, written
before its year is simulated. The simulator will read these files, so what is listed here is what the
plant's data holds. The company, the place and the equipment makers are invented; nothing here comes
from a real plant's own records. The data made from it is simulated, and says so.

| File | What |
| --- | --- |
| [equipment.csv](equipment.csv) | Every machine: its step, what it does, its age and condition, its source |
| [sensors.csv](sensors.csv) | Every sensor: unit, normal range, alarm limits, how often it is stored, rows a year, sources |
| [sources.csv](sources.csv) | Every source opened, with its address and what was taken from it |
| [material.csv](material.csv) | A year's tonnes: slabs, coils, scale, crops, trim and scrap, five balances that close |
| [consumers.csv](consumers.csv) | Every user of electricity: its mean power, its hours and its year |
| [supplies.csv](supplies.csv) | A year's gas, water, steam, compressed air and electricity: what comes in and where it goes |
| [balances.csv](balances.csv) | The same supplies at the top of their ranges: whether the support machines are big enough |
| [consumables.csv](consumables.csv) | A year's oils and greases, roll steel, oxygen and nitrogen: delivered, used, left over |
| [waste.csv](waste.csv) | Every waste booked out: where it comes from, its loads, its weight, where it goes |
| [calibration.csv](calibration.csv) | Every instrument that is calibrated: interval, last result, error found and left, next due date |
| [twins.csv](twins.csv) | Readings of two machines of a kind whose ranges are still close, and why |
| [look-alikes.csv](look-alikes.csv) | Pairs of machines close in more than a third of their readings: none now |
| [look-alike-parts.csv](look-alike-parts.csv) | The same for parallel parts inside one machine |
| [counts.csv](counts.csv) | The whole-number counts left out of the copy rule, by name |
| [events.csv](events.csv) | What counts as an event for each kind of machine: what starts it, what ends it, how long, how often |
| [event-counts.csv](event-counts.csv) | The same for each machine, with why it has so many a year |
| [condition.csv](condition.csv) | The friction and unbalance drawn for each bearing |
| [rollers.csv](rollers.csv) | Each of the 578 table rollers: place, age, friction and load |
| [records.csv](records.csv) | The tables beside the sensors with their columns: coil tracking, tests, stops, costs, work orders and so on |
| [left-out.csv](left-out.csv) | What is proposed to be left out, why, and what including it would cost |

## The plant

Bought slabs of 235 mm, two walking beam furnaces of 300 and 350 t/h, one reversing roughing stand, a
coil box, seven finishing stands, laminar cooling, three coilers, a slitting line and a cut-to-length line:
the semi-continuous layout of the mills in `SWANSEA-2001` and `SWANSEA-SCALE`. Strip of 1.5 to 12.7 mm,
0.68 to 1.88 m wide.

About 118,000 slabs and 2.4 million tonnes a year, an assumption worked out like this: 8,760 hours less
26 days of 12 hours for roll changes and maintenance and a ten-day shutdown, less about 10% of unplanned
stops, leaves some 7,400 hours; at 330 t/h and 20.7 t a slab.

## Totals

**342 entries, 2,996 sensors, 3,585,248,306 rows a year.**

Of the 342 entries 243 are machines, 66 are systems of several parts (a hydraulic station, a controller
with its inputs), 27 only measure or meter and 6 are rooms or stores. `class` in equipment.csv says which.

| Step | Entries | Sensors | Range from a source | Worked out from sources | Range assumed | Rows a year |
| --- | --: | --: | --: | --: | --: | --: |
| 1 Slabs in: rail, inspection, storage, weighing | 11 | 99 | 2 | 4 | 93 | 147,533,380 |
| 2 Heating slabs to rolling temperature | 23 | 216 | 0 | 104 | 112 | 268,699,888 |
| 3 Descaling, edging and roughing to the transfer bar | 11 | 271 | 7 | 16 | 248 | 273,378,680 |
| 4 Cropping, descaling and finish rolling | 25 | 438 | 7 | 148 | 283 | 1,322,351,225 |
| 5 Cooling on the run-out table | 5 | 485 | 3 | 104 | 378 | 430,832,435 |
| 6 Coiling, strapping, weighing and marking | 9 | 93 | 0 | 10 | 83 | 78,536,241 |
| 7 Cooling down, inspection, slitting, cutting to length | 48 | 245 | 2 | 24 | 219 | 361,182,227 |
| 8 Roll grinding and testing | 34 | 142 | 0 | 6 | 136 | 38,906,615 |
| 9 High-pressure water, hydraulics and lubrication | 14 | 167 | 1 | 40 | 126 | 168,858,508 |
| 10 Cooling and process water, effluent | 66 | 348 | 7 | 84 | 257 | 264,505,358 |
| 11 Electricity, compressed air, gas, steam, ventilation | 37 | 168 | 2 | 37 | 129 | 99,464,684 |
| 12 Controllers, computers, networks and their power | 59 | 324 | 1 | 0 | 323 | 130,999,065 |
| **All** | **342** | **2,996** | **32** | **577** | **2,387** | **3,585,248,306** |

| Stored | Sensors | Rows a year |
| --- | --: | --: |
| Every minute, and every second in an event | 2,139 | 2,301,603,901 |
| Every second while a strip is finish rolled | 121 | 1,112,256,200 |
| Every second while a coiler winds | 18 | 55,153,206 |
| Every second of a roughing pass | 9 | 50,976,000 |
| Each coil, slab or lift | 312 | 31,398,620 |
| Every second of an edging pass | 4 | 14,160,000 |
| Every second of the last roughing pass | 3 | 6,372,000 |
| Each roll, test, heat, slit coil, strip, sheet or pack | 176 | 5,958,699 |
| Every second a slab is under the first descaler | 3 | 2,832,000 |
| Every 15 minutes | 73 | 2,557,920 |
| Every hour | 130 | 1,138,800 |
| Every 5 minutes | 8 | 840,960 |

**A reading is stored once a minute while a machine runs steadily, and every second while something happens to it**: a
start, a stop, a change of pumps or rolls, a refill, a fault. The user chose this on 2027-01-02. events.csv has the rule for each kind of
machine and event-counts.csv the seconds a year it gives each machine. How often each event comes and how long it lasts
is worked out from the pieces where the register counts them (lifts, rolls, strips) and assumed elsewhere.

What belongs to a piece is stored once a piece, and what shapes the strip every second while it is there. A mean strip of 584 m takes
78 s in the finishing mill and 48 s in the roughing passes; the rows of every second follow from that.

## Size and load time

Measured on 2027-01-02 with a week of placeholder values in the shape of this register's first
draft (1,287 sensors, 2,220,738 rows,
slow random walks within each range, made only for this and not kept), on 4 cores, through the API:

| | The week, measured | The year, worked out from it |
| --- | --: | --: |
| Files, gzipped | 14.5 MB | about 23.5 GB |
| Loading the readings | 91 s (24,292 a second) | about 41.0 hours |
| In the database, before compression | 209 MB | about 337 GB |
| In the database, compressed | 20.3 MB | about 32.8 GB |

Real values of a process compress differently from random walks, and a fuller database can load more
slowly, so the year's figures are estimates. How long the simulator takes isn't known until it exists.

## Machines of one kind aren't copies

Each entry has the year it was built, its condition and what sets it apart from its twins (`built`,
`condition`, `sets_it_apart`), all assumptions. Its ranges follow from its own work:

- A pump, a fan or a main motor: its lightest and heaviest load give its current and its winding's warmth; its
  speed, its bearings' friction and the air where it stands give its bearings' warmth; the unbalance left and
  its hours since overhaul give its vibration. Friction and unbalance are drawn for each (condition.csv).
- A finishing stand: its own rolling force, arm and speed. A furnace: its tonnes, its slabs' warmth and its gas a
  tonne. A crane: what it lifts, how often and how high. A tower fan: its hours and the season it runs in.
- A table roller: its age, friction and share of the load (rollers.csv).

**The rule, the same for every factory.** A reading of two machines of a type is close when both ends lie within 10% of the wider
range's width. Two machines are copies when so many of their shared readings are close that chance, at 10% each, would give it less
often than 0.05 divided by the number of pairs. No copies are allowed, and no more than 10% of readings may be close. Whole-number
counts are left out of the share, named one by one in counts.csv: each has its own range, and no two machines have the same one above a fault or two.

**Machines: no copies, no equal ranges.** 246 pairs share 2,764 readings. twins.csv names each close one. Seed `702/steel` is the
register's, fixed before the result was seen; the others show what another draw would give.

| Seed | Close readings | Share | Pairs over a third | Copies | Equal ranges |
| --- | --: | --: | --: | --: | --: |
| 702/steel | 125 | 4.5% | 0 | 0 | 0 |
| alpha | 113 | 4.1% | 0 | 0 | 0 |
| bravo | 131 | 4.7% | 0 | 0 | 0 |
| charlie | 130 | 4.7% | 0 | 0 | 0 |
| delta | 130 | 4.7% | 0 | 0 | 0 |
| echo | 129 | 4.7% | 0 | 0 | 0 |

**Parts inside a machine are judged as pairs of their own**: two sides, ends, zones, valves or rollers. 35,538 pairs share 35,837
readings, nearly all of them two rollers of one table. Most pairs share one reading, and with so few the rule can't call a pair a copy; the
share close, the names in look-alike-parts.csv and the ban on equal ranges do that work.

| Seed | Close readings | Share | Pairs over a third | Copies | Equal ranges |
| --- | --: | --: | --: | --: | --: |
| 702/steel | 3,077 | 8.6% | 3,043 | 0 | 0 |
| alpha | 3,078 | 8.6% | 3,039 | 0 | 2 |
| bravo | 3,103 | 8.7% | 3,071 | 0 | 1 |
| charlie | 3,058 | 8.5% | 3,027 | 0 | 0 |
| delta | 2,989 | 8.3% | 2,952 | 0 | 1 |
| echo | 3,058 | 8.5% | 3,022 | 0 | 1 |

The register's own seed has no equal ranges; four of the other five draws would have one or two, and the test would refuse them.

This is the second way the parts were worked out. The first gave 10.9% close and five equal ranges, over the limit. Then
each roller's load and friction were made to follow its place on the table (near the stand, under the descaler's water, at the
coilers' end), the top cooling valves were made to wait for the strip's head, and each grid line got its own voltage. No random
spread was widened, but the change was made after the count was seen, and the sizes of these effects are assumptions.

## The year's material, energy and water

Every flow is worked out from its own pieces or hours and its own mean; none is set to what is left over. A meter's mean is one reading,
its users' sum is another, and the difference is named, not spread. The means that aren't from a source are assumptions and
were **chosen to fit one another**, so a small difference shows that the register agrees with itself, not that a real mill has these figures.

| Balance | Comes in | Goes out | Left open | Share | Likely, not shown |
| --- | --: | --: | --: | --: | --- |
| 1 Slab yard | 2,446,078 t | 2,445,853 t | +225 t | +0.01% | slabs' thickness differs from the order's |
| 2 Slabs to coils | 2,440,700 t | 2,434,731 t | +5,969 t | +0.24% | scale formed while rolling is an estimate; the coil scale's and slab scale's own errors |
| 3 Coil yard and finishing | 2,358,473 t | 2,358,929 t | -456 t | -0.02% | samples and trim are weighed only as scrap |
| 4 Scrap bay | 47,340 t | 47,280 t | +60 t | +0.13% | the crane scale's error |
| 5 Scale | 36,093 t | 35,988 t | +105 t | +0.29% | scale washed past the pits, and moisture misjudged |
| Gas | 90,911,280 m³ | 90,730,317 m³ | +180,963 m³ | +0.20% | the burners' mean flows are worked out from tonnes, and the meter's own error |
| Water, tower CT-1 | 345,040 m³ | 343,558 m³ | +1,482 m³ | +0.43% | evaporation is worked out from heat, leaks in buried pipes |
| Water, tower CT-2 | 294,750 m³ | 295,252 m³ | -502 m³ | -0.17% | evaporation is worked out from heat, leaks in buried pipes; a real supply can't be less than its use, so an error of the estimates or the meter, whose own is 0.5% |
| Water, tower CT-3 | 85,850 m³ | 85,412 m³ | +438 m³ | +0.51% | evaporation is worked out from heat, leaks in buried pipes |
| Steam | 267,881 t | 266,681 t | +1,200 t | +0.45% | traps and vents |
| Water, canal | 1,137,924 m³ | 1,133,908 m³ | +4,016 m³ | +0.35% | evaporation is worked out from heat, leaks in buried pipes |
| Compressed air | 43,979,100 m³ | 44,020,600 m³ | -41,500 m³ | -0.09% | the compressors' own air is worked out from their power; a real supply can't be less than its use, so an error of the estimates or the meter, whose own is 0.5% |
| Water, discharged | 436,014 m³ | 437,124 m³ | -1,110 m³ | -0.25% | evaporation is worked out from heat, leaks in buried pipes; a real supply can't be less than its use, so an error of the estimates or the meter, whose own is 0.5% |
| Electricity, feeder 1 | 93,592 MWh | 93,892 MWh | -300 MWh | -0.32% | users run more or less than worked out from their drives; a real supply can't be less than its use, so an error of the estimates or the meter, whose own is 0.5% |
| Electricity, feeder 2 | 109,991 MWh | 109,315 MWh | +676 MWh | +0.61% | users run more or less than worked out from their drives |
| Oils and greases | 568 t | 488 t | +79 t | +13.99% | burnt off on hot rolls and strip, and left on the coils, where BREF-2001 (figure A.3-3) puts 7% and 6% of a works' oils; nobody measures it |
| Roll steel | 562 t | 564 t | -2 t | -0.41% | weights of new and scrapped rolls are rounded, chips of spalled rolls |
| Oxygen | 275,520 m³ | 275,095 m³ | +425 m³ | +0.15% | leaks, torches left open |
| Nitrogen | 247,950 m³ | 239,951 m³ | +7,999 m³ | +3.23% | leaks, valves left open |

| | A year | A tonne | The published range it is held against |
| --- | --: | --: | --- |
| Coils | 2,358,473 t | 96.6% of the slabs | |
| Electricity | 202 GWh | 86 kWh, 308 MJ | 100 to 400 MJ of product for hot rolling (`BAT-2022`): inside |
| Natural gas | 91 million m³ | 1,338 MJ of slab | 1,200 to 1,500 MJ of product for reheating (`BAT-2022`): inside |
| Canal water | 1.14 million m³ | 0.48 m³ | 0.5 to 5 m³ (`BAT-2022`): just below the low end, as nearly all water goes round |

The tonne under electricity and water is a tonne of coils, under gas a tonne of slabs charged.

Grid, gas, canal and drinking water, oxygen and steam given away have meters of their own (MT-E, MT-G,
MT-W, OX-01, SN-01), and each meter's mean lies within its sensor's range. Support machines are sized from
balances.csv: the towers by the heat of the steel and the motors, feed pumps by the steam, oil pumps by the
bearings.

## Calibration, waste and the laboratory

202 instruments have an interval, a permissible error, the result of their last calibration and a due date on 1 October 2025, the year's first day:
197 passed, 5 failed and were adjusted, 4 are overdue. An interval is shortened after a failure, as `ILAC-G24` describes; by half is an assumption. The tensile
tester's year and its five points from 20 to 100% of its range come from `ZWICK-CAL`, the Charpy pendulum's reference bars from
`NIST-CHARPY`. The other intervals, all permissible errors and all results are assumptions.

17 wastes are booked out, 4,344 t of them hazardous. Scale is the largest and is sold. Refractories and filter dust are held against `BREF-2001`'s
averages (0.5 and 0.23 kg a tonne); the other amounts are assumptions. Where the oils go is compared with `BREF-2001`'s figure A.3-3.

The laboratory has one entry for each instrument. No source opened gives ranges for its chemistry, water and oil instruments: they are assumptions.

## The finishing stands' force

F1 to F7 show 2.4 to 9.6 MN a side and at most 18.7 MN a stand. The mill described in `SWANSEA-2001` measured 680 to 1,870 t a stand
(6.7 to 18.3 MN) while rolling. More than 3,000 t is what such a stand is built for, not what it rolls with.

## How to read the sensors

- **Ranges are for running.** A stopped mill reads zero current, flow and force, which lies outside the
  normal range on purpose.
- `range_basis` is `source` when the values are in the source named, `derived` when they are worked out
  from it (the note says how), and `assumption` when no source opened gives them. A source beside an
  assumption shows that the sensor exists, not its values.
- `alarm_basis` says the same of the alarm limits. **2,700 of the 2,808 sensors with alarm limits have
  assumed ones**: suppliers and plants rarely publish them. 188 sensors have none.
- A source's rating, stroke or measuring range is never used as an alarm limit; a limit from a source is a
  limit there. Each limit lies outside the normal range by at least 3% of its span, and `no_limit_because`
  says why a sensor has none.
- `most_change_a_minute` is how far a continuous reading can move in a minute and `change_because` why: the
  mass to be heated, the tank to be filled, the drive's ramp. Empty for what follows at once or is measured
  once a piece. Most of these are assumptions.
- Bearing vibration has the zone limits of DIN ISO 10816-3 as `DIN-10816` gives them. The same limits on
  rolls and gears are an assumption.

## What the sources don't give

No source opened gives values for: oil, bearing and winding temperatures and their limits; furnace zone
set points; the roughing stand's forces; cranes and strapping; the finishing lines' currents, forces and gaps (`SLIT-HG`, `CTL-HD` and `US5574890` give their machines, sizes and speeds); the
roll grinders' currents; most of the chemistry of the water; the laboratory's ranges; how loaded controllers, servers and networks
are. These are assumptions in the files. `NIST-800-82` says which computers and networks a plant's control
system has, not their readings. The European reference document of 2022 couldn't be opened (the EU's
document server was down until 4 January 2027), so the one of 2001 is used, with the legal conclusions of
2022. Two addresses used in the first draft, a bearing maker's brochure and a transformer's thermometer
settings, couldn't be opened again on 2027-01-02, so nothing rests on them any more.
