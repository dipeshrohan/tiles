# Failure modes: the biologics plant

This is the failure-mode record of the biologics sample plant, as [die casting's](failure-modes.md#how-they-were-chosen),
[battery's](failure-modes-battery.md) and [graphene's](failure-modes-graphene.md) are (T13.03,
[#546](https://github.com/dipeshrohan/tiles/issues/546)). T13.02 left this plant out (its process
parameters are under change control, T17.11), so no backtest has run on it and nothing here is bound.

**Every figure here is simulated.** The plant is the biologics sample plant
([data/sample-plants/biologics](../data/sample-plants/biologics/README.md), Brannock Biologics,
Carrowmore), a made-up year standing in for a partner's. The figures come from what a partner hands
over: the MES's stop log (`mes/stops.csv`, with its errors) and controlling's costs
(`plant/costs.csv`). The ground truth (`ground-truth/`) was not read.

## Contents

- [How the figures are made](#how-the-figures-are-made)
- [The modes](#the-modes)
- [Which could be judged](#which-could-be-judged)
- [Where this differs from the audit](#where-this-differs-from-the-audit)
- [Running the count again](#running-the-count-again)

## How the figures are made

The year is October 2025 to September 2026, unplanned stops only (`planned` is `no`), each stop's hours
from its start to its end, at the downtime rate of its machine in `plant/costs.csv`. A stop without an
end time is left out (one, on SB-01, DT-CTL). `LYO` is joined to DT-LYO (renamed on 19 January 2026).

The MES logs a stop on every machine it stopped, at the same end time. Like
[battery's dry room](failure-modes-battery.md#the-modes) and [graphene's scrubber](failure-modes-graphene.md#the-modes),
**such a stop is counted once**, as one event: the rows with one code and one end time. The hours of an
event are counted once, from its earliest start. Its cost is at the rate of the machine the mode belongs
to (WFI-01 for the water system); the filling room's air handling belongs to no machine of the plant model,
so its cost is the rows' sum.

## The modes

Each mode is a downtime code of the MES that names a condition (`mes/reason-codes.csv`). The rows are
what the MES has; the stops are what the rule counts.

| Code | Mode | Machines stopped | Rows | Stops | Hours | Cost (EUR) |
| --- | --- | --- | --: | --: | --: | --: |
| DT-COL | Chromatography column repacked: bed compressed | CS-02 | 3 | 3 | 60.1 | 72,170 |
| DT-FIL | Filler fault: dosing pump | FL-01 | 3 | 3 | 13.8 | 24,851 |
| DT-SEAL | Agitator mechanical seal failed | BR-02, BR-04 | 2 | 2 | 59.3 | 148,349 |
| DT-LYO, `LYO` until 19 January | Lyophiliser leak test failed | LY-01 | 2 | 2 | 42.1 | 134,786 |
| DT-WFI | WFI out of specification | WFI-01, with BP-01, CIP-01, CIP-02 and MP-01 | 10 | 2 | 20.6 | 30,972 |
| DT-HVAC | Room pressure lost: HVAC filters loaded | FL-01, CP-01, FR-01 | 3 | 1 | 8.2 | 19,625 |
| DT-CEN | Centrifuge fault: spindle bearing | CF-01 | 1 | 1 | 16.5 | 19,778 |
| DT-UF | UF/DF cassettes fouled | UF-01 | 1 | 1 | 7.5 | 6,736 |

DT-HVAC's one event stopped the capper CP-01, the filler FL-01 and the filling room FR-01 together;
FR-01 has no downtime rate, so it costs 0. DT-SEAL and DT-LYO are the dearest modes, though neither has more than 2 stops.

The other unplanned codes name no condition a signal could show: DT-CTL (52 stops), DT-OTH (40), DT-JAM
(37), DT-MAT (9) and DT-VIS (9). They are counted, not predicted.

DT-WFI is the one mode whose SOP gives a signal and its levels: `wfi01.conductivity`, an alert at
1.0 µS/cm and a limit at 1.3 µS/cm (SOP-UT-01).

## Which could be judged

The few-events rule ([judging on few events](guides/model-author.md#judging-on-few-events)) says a
verdict needs 5 stops of one mode, pooled across like machines. **No biologics code has them.** The most
is 3 stops (DT-COL, DT-FIL); DT-WFI has 2, so a backtest of any of them would be "not judged", and none
could be bound. Pooling does not help: each code is one machine or one event on several.

## Where this differs from the audit

The audit's [T8.01 table](audits/stand-in-2026-12.md#t801-choose-three-failure-modes) says "a stop logged
on several machines counted once" and applies it to battery's DT-DRM and graphene's DT-EXH, but its biologics
rows are counted by row for the two codes logged on several machines:

| Code | Audit | This page | Why |
| --- | --- | --- | --- |
| DT-WFI | 10 stops, 99.6 h, 62,580 EUR | 2 stops, 20.6 h, 30,972 EUR | 2 events, each logged on 5 machines (24 January and 22 May 2026); the audit counts the 10 rows |
| DT-HVAC | 3 stops, 24.5 h, 19,625 EUR | 1 stop, 8.2 h, 19,625 EUR | 1 event on 3 machines; the cost is the rows' sum either way |

Every other biologics code matches the audit. So the audit's reading that `DT-WFI` reaches the rule's 5 stops
holds only by rows: by events it has 2, as [baseline.md](../data/sample-plants/biologics/baseline.md)'s
WFI-01 row does (2 stops, 21 hours; 30,973 EUR there, a rounding of each stop's cost). The battery and
graphene figures match the audit exactly.

## Running the count again

From the repository's root, with Python 3 (no packages):

```sh
python3 - <<'PY'
import csv
from collections import defaultdict
from datetime import datetime as D
base = "data/sample-plants/biologics"
rate = {r["of"]: float(r["value"]) for r in csv.DictReader(open(f"{base}/plant/costs.csv")) if r["item"] == "downtime"}
rows = [r for r in csv.DictReader(open(f"{base}/mes/stops.csv")) if r["planned"] == "no" and r["end"]]
hours = lambda r: (D.fromisoformat(r["end"]) - D.fromisoformat(r["start"])).total_seconds() / 3600
rows_by = defaultdict(list)
for r in rows:
    rows_by[("DT-LYO" if r["code"] == "LYO" else r["code"], r["end"])].append(r)
total = defaultdict(lambda: [0, 0, 0.0])
for (code, end), rs in rows_by.items():
    t = total[code]
    t[0] += 1
    t[1] += len(rs)
    t[2] += max(hours(r) for r in rs)  # the earliest start gives the longest
for code, (events, n, h) in sorted(total.items(), key=lambda kv: -kv[1][0]):
    print(code, events, "stops from", n, "rows", round(h, 1), "h")
PY
```

Costs are each row's hours at its machine's rate; a code on several machines is costed at its own
machine's rate (WFI-01 for DT-WFI), as above.
