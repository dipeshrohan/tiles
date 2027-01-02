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
| [equipment.csv](equipment.csv) | Every machine: its step, what it does, its source |
| [sensors.csv](sensors.csv) | Every sensor: unit, normal range, alarm limits, how often it is stored, rows a year, sources |
| [sources.csv](sources.csv) | Every source opened, with its address and what was taken from it |
| [records.csv](records.csv) | The tables beside the sensors: coil tracking, tests, roll changes and so on |
| [left-out.csv](left-out.csv) | What is proposed to be left out, why, and what including it would cost |

## The plant

Bought slabs of 235 mm, two walking beam furnaces of 350 t/h, one reversing roughing stand, a coil
box, seven finishing stands, laminar cooling, three coilers, a slitting line and a cut-to-length line:
the semi-continuous layout of the mills in `SWANSEA-2001` and `SWANSEA-SCALE`. Strip of 1.5 to 12.7 mm,
0.68 to 1.88 m wide.

About 118,000 coils and 2.4 million tonnes a year, an assumption worked out like this: 8,760 hours less
26 days of 12 hours for roll changes and maintenance and a ten-day shutdown, less about 10% of unplanned
stops, leaves some 7,400 hours; at 330 t/h and 20.7 t a coil.

## Totals

**197 machines, 2,254 sensors, 409,982,995 rows a year.**

| Step | Machines | Sensors | Range from a source | Worked out from sources | Range assumed | Rows a year |
| --- | --: | --: | --: | --: | --: | --: |
| 1 Slabs in: rail, inspection, storage, weighing | 6 | 74 | 3 | 3 | 68 | 7,491,320 |
| 2 Heating slabs to rolling temperature | 22 | 206 | 28 | 74 | 104 | 19,233,840 |
| 3 Descaling, edging and roughing to the transfer bar | 9 | 262 | 12 | 11 | 239 | 41,292,720 |
| 4 Cropping, descaling and finish rolling | 23 | 431 | 37 | 118 | 276 | 218,373,974 |
| 5 Cooling on the run-out table | 4 | 482 | 3 | 104 | 375 | 60,410,640 |
| 6 Coiling, strapping, weighing and marking | 9 | 93 | 6 | 4 | 83 | 6,020,621 |
| 7 Cooling down, inspection, slitting, cutting to length | 10 | 64 | 4 | 0 | 60 | 4,216,560 |
| 8 Roll grinding and testing | 12 | 53 | 6 | 1 | 46 | 1,593,520 |
| 9 High-pressure water, hydraulics and lubrication | 14 | 163 | 29 | 10 | 124 | 15,189,840 |
| 10 Cooling and process water, effluent | 62 | 322 | 63 | 28 | 231 | 29,239,560 |
| 11 Electricity, compressed air, gas, steam, ventilation | 26 | 104 | 13 | 17 | 74 | 6,920,400 |
| **All** | **197** | **2,254** | **204** | **370** | **1,680** | **409,982,995** |

| Stored | Sensors | Rows a year |
| --- | --: | --: |
| Every second while a strip is finish rolled | 20 | 183,844,000 |
| Every 5 minutes | 1,538 | 161,674,560 |
| Each coil | 423 | 43,323,981 |
| Every second of a roughing pass | 2 | 11,328,000 |
| Every 15 minutes | 169 | 5,921,760 |
| Each roughing pass | 5 | 2,950,000 |
| Each roll, test, slit coil or pack of sheets | 54 | 564,014 |
| Every hour | 43 | 376,680 |

How often a historian stores a value is an assumption. A mean strip of 584 m takes
78 s in the finishing mill and 48 s in the roughing passes; the rows of every second follow from that. With
the 5-minute ones stored every minute the year would have 1,056,681,235 rows.

## Size and load time

Measured on 2027-01-02 with a week of placeholder values in the shape of this register's first
draft (1,287 sensors, 2,220,738 rows,
slow random walks within each range, made only for this and not kept), on 4 cores, through the API:

| | The week, measured | The year, worked out from it |
| --- | --: | --: |
| Files, gzipped | 14.5 MB | about 2.7 GB |
| Loading the readings | 91 s (24,292 a second) | about 4.7 hours |
| In the database, before compression | 209 MB | about 39 GB |
| In the database, compressed | 20.3 MB | about 3.8 GB |

Real values of a process compress differently from random walks, and a fuller database can load more
slowly, so the year's figures are estimates. How long the simulator takes isn't known until it exists.

## What was left out at first, and isn't now

The first draft left these out for their size alone: six measurements along each strip, the current of each
of the 578 table rollers, each of the cooling valves and the main motors second by second. They are in.
What is still proposed to be left out, with what each would cost, is in [left-out.csv](left-out.csv).

## How to read the sensors

- **Ranges are for running.** A stopped mill reads zero current, flow and force, which lies outside the
  normal range on purpose.
- `range_basis` is `source` when the values are in the source named, `derived` when they are worked out
  from it (the note says how), and `assumption` when no source opened gives them. A source beside an
  assumption shows that the sensor exists, not its values.
- `alarm_basis` says the same of the alarm limits. **1,999 of the 2,108 sensors with alarm limits have
  assumed ones**: suppliers and plants rarely publish them. 146 sensors have none.
- Bearing vibration has the zone limits of DIN ISO 10816-3 as `DIN-10816` gives them. The same limits on
  rolls and gears are an assumption.
- Motor currents are worked out from each motor's rating, mostly an assumption itself.

## What the sources don't give

No source opened gives values for: oil, bearing and winding temperatures and their limits; furnace zone
set points; the roughing stand's forces; crane, strapping, slitting and cut-to-length machines; the
roll grinders' currents; most of the chemistry of the water. These are assumptions in the files. The
European reference document of 2022 couldn't be opened (the EU's document server was down until
4 January 2027), so the one of 2001 is used, with the legal conclusions of 2022.
