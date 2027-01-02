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
| [twins.csv](twins.csv) | Readings of two machines of a kind whose ranges are still close, and why |
| [condition.csv](condition.csv) | The friction and unbalance drawn for each bearing |
| [rollers.csv](rollers.csv) | Each of the 578 table rollers: place, age, friction and load |
| [records.csv](records.csv) | The tables beside the sensors: coil tracking, tests, roll changes and so on |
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

**271 entries, 2,658 sensors, 441,411,774 rows a year.**

Of the 271 entries 189 are machines, 57 are systems of several parts (a hydraulic station, a controller
with its inputs), 19 only measure or meter and 6 are rooms or stores. `class` in equipment.csv says which.

| Step | Entries | Sensors | Range from a source | Worked out from sources | Range assumed | Rows a year |
| --- | --: | --: | --: | --: | --: | --: |
| 1 Slabs in: rail, inspection, storage, weighing | 7 | 77 | 2 | 2 | 73 | 7,487,200 |
| 2 Heating slabs to rolling temperature | 23 | 216 | 0 | 104 | 112 | 20,022,240 |
| 3 Descaling, edging and roughing to the transfer bar | 11 | 271 | 7 | 16 | 248 | 42,110,480 |
| 4 Cropping, descaling and finish rolling | 25 | 438 | 9 | 146 | 283 | 218,776,934 |
| 5 Cooling on the run-out table | 5 | 485 | 3 | 104 | 378 | 60,629,640 |
| 6 Coiling, strapping, weighing and marking | 9 | 93 | 0 | 10 | 83 | 6,010,800 |
| 7 Cooling down, inspection, slitting, cutting to length | 11 | 67 | 1 | 3 | 63 | 4,295,400 |
| 8 Roll grinding and testing | 12 | 53 | 0 | 6 | 47 | 1,593,520 |
| 9 High-pressure water, hydraulics and lubrication | 14 | 167 | 1 | 40 | 126 | 15,610,320 |
| 10 Cooling and process water, effluent | 66 | 348 | 7 | 84 | 257 | 31,639,800 |
| 11 Electricity, compressed air, gas, steam, ventilation | 30 | 126 | 2 | 37 | 87 | 7,498,560 |
| 12 Controllers, computers, networks and their power | 58 | 317 | 1 | 0 | 316 | 25,736,880 |
| **All** | **271** | **2,658** | **33** | **552** | **2,073** | **441,411,774** |

| Stored | Sensors | Rows a year |
| --- | --: | --: |
| Every 5 minutes | 1,806 | 189,846,720 |
| Every second while a strip is finish rolled | 20 | 183,844,000 |
| Each coil, slab or lift | 429 | 43,786,160 |
| Every second of a roughing pass | 2 | 11,328,000 |
| Every 15 minutes | 232 | 8,129,280 |
| Each roughing pass | 5 | 2,950,000 |
| Every hour | 110 | 963,600 |
| Each roll, test, slit coil or pack of sheets | 54 | 564,014 |

How often a historian stores a value is an assumption. A mean strip of 584 m takes
78 s in the finishing mill and 48 s in the roughing passes; the rows of every second follow from that. With
the 5-minute ones stored every minute the year would have 1,200,798,654 rows.

## Size and load time

Measured on 2027-01-02 with a week of placeholder values in the shape of this register's first
draft (1,287 sensors, 2,220,738 rows,
slow random walks within each range, made only for this and not kept), on 4 cores, through the API:

| | The week, measured | The year, worked out from it |
| --- | --: | --: |
| Files, gzipped | 14.5 MB | about 2.9 GB |
| Loading the readings | 91 s (24,292 a second) | about 5.0 hours |
| In the database, before compression | 209 MB | about 42 GB |
| In the database, compressed | 20.3 MB | about 4.0 GB |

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

Two machines' ranges count as close when both ends lie within 10% of the range's width. 154 pairs of readings
still are, out of some 2,700; twins.csv names each and says why. No two machines are close in more than a
third of their readings. Two sides of one roll or one zone are close on purpose: they do the same work.

## The year's material, energy and water

Every flow is worked out from its own pieces or hours and its own mean; none is set to what is left over.
What doesn't add up stays visible: at most 0.5% of any balance. The means that aren't from a source are
assumptions and were chosen to fit one another, so a closed balance shows that the register agrees with
itself, not that a real mill has these figures.

| | A year | A tonne | To compare |
| --- | --: | --: | --- |
| Coils | 2,358,473 t | 96.6% of the slabs | |
| Electricity | 202 GWh | 86 kWh, 308 MJ | 100 to 400 MJ for rolling (`BAT-2022`) |
| Natural gas | 91 million m³ | 1,338 MJ of slab | 1,200 to 1,500 MJ for reheating (`BAT-2022`) |
| Canal water | 1.14 million m³ | 0.48 m³ | 0.5 to 5 m³ (`BAT-2022`): just below the low end, as nearly all water goes round |

Grid, gas, canal and drinking water, oxygen and steam given away have meters of their own (MT-E, MT-G,
MT-W, OX-01, SN-01), and each meter's mean lies within its sensor's range. Support machines are sized from
balances.csv: the towers by the heat of the steel and the motors, feed pumps by the steam, oil pumps by the
bearings.

## How to read the sensors

- **Ranges are for running.** A stopped mill reads zero current, flow and force, which lies outside the
  normal range on purpose.
- `range_basis` is `source` when the values are in the source named, `derived` when they are worked out
  from it (the note says how), and `assumption` when no source opened gives them. A source beside an
  assumption shows that the sensor exists, not its values.
- `alarm_basis` says the same of the alarm limits. **2,419 of the 2,518 sensors with alarm limits have
  assumed ones**: suppliers and plants rarely publish them. 140 sensors have none.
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
set points; the roughing stand's forces; crane, strapping, slitting and cut-to-length machines; the
roll grinders' currents; most of the chemistry of the water; how loaded controllers, servers and networks
are. These are assumptions in the files. `NIST-800-82` says which computers and networks a plant's control
system has, not their readings. The European reference document of 2022 couldn't be opened (the EU's
document server was down until 4 January 2027), so the one of 2001 is used, with the legal conclusions of
2022. Two addresses used in the first draft, a bearing maker's brochure and a transformer's thermometer
settings, couldn't be opened again on 2027-01-02, so nothing rests on them any more.
