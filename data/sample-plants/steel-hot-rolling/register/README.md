# Steel hot rolling: equipment and sensor register

**Draft: the scope isn't agreed.** What the factory does, its size and what is left out are the user's
choice and were put to them on 2027-01-02. No data is made from this register before they answer.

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
| [left-out.csv](left-out.csv) | What is proposed to be left out, why, and what that costs |

## The plant

Bought slabs of 235 mm, two walking beam furnaces of 350 t/h, one reversing roughing stand, a coil
box, seven finishing stands, laminar cooling, three coilers, a slitting line and a cut-to-length line:
the semi-continuous layout of the mills in `SWANSEA-2001` and `SWANSEA-SCALE`. Strip of 1.5 to 12.7 mm,
0.68 to 1.88 m wide.

About 118,000 coils and 2.4 million tonnes a year, an assumption worked out like this: 8,760 hours less
26 days of 12 hours for roll changes and maintenance and a ten-day shutdown, less about 10% of unplanned
stops, leaves some 7,400 hours; at 330 t/h and 20.7 t a coil.

## Totals

**179 machines, 1,287 sensors, 119,188,242 rows a year.**

| Step | Machines | Sensors | Range from a source | Worked out from sources | Range assumed | Rows a year |
| --- | --: | --: | --: | --: | --: | --: |
| 1 Slabs in: rail, inspection, storage, weighing | 6 | 20 | 3 | 3 | 14 | 2,007,560 |
| 2 Heating slabs to rolling temperature | 18 | 176 | 26 | 74 | 76 | 16,597,600 |
| 3 Descaling, edging and roughing to the transfer bar | 9 | 63 | 12 | 9 | 42 | 9,114,400 |
| 4 Cropping, descaling and finish rolling | 21 | 314 | 37 | 101 | 176 | 33,889,454 |
| 5 Cooling on the run-out table | 4 | 21 | 3 | 3 | 15 | 1,575,240 |
| 6 Coiling, strapping, weighing and marking | 9 | 60 | 3 | 4 | 53 | 3,933,188 |
| 7 Cooling down, inspection, slitting, cutting to length | 7 | 38 | 3 | 0 | 35 | 2,530,440 |
| 8 Roll grinding and testing | 8 | 37 | 6 | 1 | 30 | 1,062,520 |
| 9 High-pressure water, hydraulics and lubrication | 14 | 163 | 29 | 10 | 124 | 15,189,840 |
| 10 Cooling and process water, effluent | 57 | 291 | 60 | 28 | 203 | 26,367,600 |
| 11 Electricity, compressed air, gas, steam, ventilation | 26 | 104 | 13 | 17 | 74 | 6,920,400 |
| **All** | **179** | **1,287** | **195** | **250** | **842** | **119,188,242** |

| Stored | Sensors | Rows a year |
| --- | --: | --: |
| Every 5 minutes | 779 | 81,888,480 |
| Each coil | 272 | 28,175,988 |
| Every 15 minutes | 162 | 5,676,480 |
| Each roughing pass | 5 | 2,950,000 |
| Every hour | 28 | 245,280 |
| Each roll, slit coil or pack of sheets | 41 | 252,014 |

How often a historian stores a value is an assumption. With the 5-minute ones stored every minute the
year would have 446,742,162 rows.

## Size and load time

Measured on 2027-01-02 with a week of placeholder values in this register's shape (2,220,738 rows,
slow random walks within each range, made only for this and not kept), on 4 cores, through the API:

| | The week, measured | The year, worked out from it |
| --- | --: | --: |
| Files, gzipped | 14.5 MB | about 780 MB |
| Loading the readings | 91 s (24,292 a second) | about 82 minutes |
| In the database, before compression | 209 MB | about 11.2 GB |
| In the database, compressed | 20.3 MB | about 1.1 GB |

Real values of a process compress differently from random walks, and a fuller database can load more
slowly, so the year's figures are estimates. How long the simulator takes isn't known until it exists.

## What the left-out measurements would add

Four things in [left-out.csv](left-out.csv) were left out for size only. Worked out with the rates above:

| Measurement | Rows a year | Load | Files |
| --- | --: | --: | --: |
| Six strip measurements along each coil, every second | 55 million | 38 min | 361 MB |
| The same, every metre | 414 million | 4.7 h | 2.7 GB |
| The current of each of 578 table rollers, every 5 minutes | 61 million | 42 min | 398 MB |
| About 100 cooling valves, each coil | 12 million | 8 min | 77 MB |
| 16 main drive signals, every second | 147 million | 1.7 h | 964 MB |
| The same, 50 times a second | 7,356 million | 3.5 days | 48 GB |

## How to read the sensors

- **Ranges are for running.** A stopped mill reads zero current, flow and force, which lies outside the
  normal range on purpose.
- `range_basis` is `source` when the values are in the source named, `derived` when they are worked out
  from it (the note says how), and `assumption` when no source opened gives them. A source beside an
  assumption shows that the sensor exists, not its values.
- `alarm_basis` says the same of the alarm limits. **1,154 of the 1,254 sensors with alarm limits have
  assumed ones**: suppliers and plants rarely publish them. 33 sensors have none.
- Bearing vibration has the zone limits of DIN ISO 10816-3 as `DIN-10816` gives them. The same limits on
  rolls and gears are an assumption.
- Motor currents are worked out from each motor's rating, mostly an assumption itself.

## What the sources don't give

No source opened gives values for: oil, bearing and winding temperatures and their limits; furnace zone
set points; the roughing stand's forces; crane, strapping, slitting and cut-to-length machines; the
roll grinders' currents; most of the chemistry of the water. These are assumptions in the files. The
European reference document of 2022 couldn't be opened (the EU's document server was down until
4 January 2027), so the one of 2001 is used, with the legal conclusions of 2022.
