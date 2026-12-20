"""The failure-mode records of the battery, graphene and biologics plants (T8.01, #546): the stops,
hours and cost per mode in docs/failure-modes-{battery,graphene,biologics}.md are what
mes/stops.csv and plant/costs.csv give, by the method the pages state:

- unplanned stops with an end time, each stop's hours from its start to its end;
- renamed codes joined (SLOT, SCRB, LYO);
- a row logged twice (the same machine, start, end and code) counted once;
- a stop logged on several machines counted once, as one event (one code, one end time), its hours
  once from its earliest start to its end: costed at its owner's rate where the mode has one (DR-01,
  SC-01, WFI-01), else, for DT-HVAC, which belongs to no machine of the plant model, the rows' hours
  at each machine's rate (a machine without a rate is 0).
"""

import csv
import re
from collections import defaultdict
from datetime import datetime
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]

# plant: (page, renamed codes, the owner of each mode logged on several machines)
PLANTS = {
    "battery": ("failure-modes-battery.md", {"SLOT": "DT-DIE"}, {"DT-DRM": "DR-01"}, 9),
    "graphene": ("failure-modes-graphene.md", {"SCRB": "DT-EXH"}, {"DT-EXH": "SC-01"}, 7),
    "biologics": ("failure-modes-biologics.md", {"LYO": "DT-LYO"}, {"DT-WFI": "WFI-01"}, 8),
}


def _hours(row: dict[str, str]) -> float:
    return (datetime.fromisoformat(row["end"]) - datetime.fromisoformat(row["start"])).total_seconds() / 3600


def figures(plant: str) -> dict[str, tuple[int, int, float, float]]:
    """Code -> (rows, stops, hours, cost) from the plant's MES and costs, by the method above."""
    _, renames, owners, _ = PLANTS[plant]
    base = ROOT / "data" / "sample-plants" / plant
    with open(base / "plant" / "costs.csv", newline="") as f:
        rate = {r["of"]: float(r["value"]) for r in csv.DictReader(f) if r["item"] == "downtime"}
    with open(base / "mes" / "stops.csv", newline="") as f:
        rows = [r for r in csv.DictReader(f) if r["planned"] == "no" and r["end"]]
    seen: set[tuple[str, str, str, str]] = set()
    events: dict[tuple[str, str], list[dict[str, str]]] = defaultdict(list)
    for r in rows:
        code = renames.get(r["code"], r["code"])
        key = (r["asset"], r["start"], r["end"], code)
        if key in seen:
            continue
        seen.add(key)
        events[(code, r["end"])].append(r)
    out: dict[str, tuple[int, int, float, float]] = {}
    for (code, _end), rs in events.items():
        owner = owners.get(code)
        end = datetime.fromisoformat(rs[0]["end"])
        # an event's hours are counted once, from its earliest start to its end
        hours = (end - min(datetime.fromisoformat(r["start"]) for r in rs)).total_seconds() / 3600
        if owner:
            assert any(r["asset"] == owner for r in rs), f"{code} has no row on {owner}"
            cost = hours * rate.get(owner, 0.0)
        else:
            cost = sum(_hours(r) * rate.get(r["asset"], 0.0) for r in rs)
        n_rows, n_stops, h, c = out.get(code, (0, 0, 0.0, 0.0))
        out[code] = (n_rows + len(rs), n_stops + 1, h + hours, c + cost)
    return out


def page_table(plant: str) -> list[dict[str, str]]:
    """The page's table of modes: the rows under the header that starts with Code."""
    lines = (ROOT / "docs" / PLANTS[plant][0]).read_text().splitlines()
    start = next(i for i, ln in enumerate(lines) if ln.startswith("| Code |"))
    header = [c.strip() for c in lines[start].strip().strip("|").split("|")]
    table = []
    for ln in lines[start + 2 :]:
        if not ln.startswith("|"):
            break
        cells = [c.strip() for c in ln.strip().strip("|").split("|")]
        table.append(dict(zip(header, cells, strict=True)))
    return table


@pytest.mark.parametrize("plant", PLANTS)
def test_the_pages_stops_hours_and_cost_are_the_mes(plant: str) -> None:
    computed = figures(plant)
    table = page_table(plant)
    assert len(table) == PLANTS[plant][3]
    cost_col = next(k for k in table[0] if k.startswith("Cost ("))
    for row in table:
        match = re.match(r"DT-[A-Z]+", row["Code"])
        assert match, row["Code"]
        code = match.group(0)
        rows, stops, hours, cost = computed[code]
        assert int(row["Stops"]) == stops, f"{plant} {code} stops"
        assert row["Hours"] == f"{hours:.1f}", f"{plant} {code} hours"
        assert row[cost_col] == f"{cost:,.0f}", f"{plant} {code} cost"
        if "Rows" in row:
            assert int(row["Rows"]) == rows, f"{plant} {code} rows"


def test_no_biologics_code_has_five_stops() -> None:
    """The record says none can be judged (the few-events rule's 5 stops): so it must stay true."""
    stops = {code: v[1] for code, v in figures("biologics").items() if code in PAGE_CODES}
    assert max(stops.values()) < 5
    assert stops["DT-WFI"] == 2


PAGE_CODES = {"DT-COL", "DT-FIL", "DT-SEAL", "DT-LYO", "DT-WFI", "DT-HVAC", "DT-CEN", "DT-UF"}


@pytest.mark.parametrize("plant,code", [("battery", "DT-STK"), ("graphene", "DT-VAC")])
def test_the_rule_reaching_modes_have_five_stops(plant: str, code: str) -> None:
    assert figures(plant)[code][1] >= 5
