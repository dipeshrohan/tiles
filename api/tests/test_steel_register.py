"""The steel plant's equipment and sensor register (#702): complete, consistent and as its README says."""

import csv
import re
from collections import Counter
from pathlib import Path

REGISTER = Path(__file__).resolve().parents[2] / "data" / "sample-plants" / "steel-hot-rolling" / "register"


def rows(name: str) -> list[dict[str, str]]:
    with (REGISTER / f"{name}.csv").open(encoding="utf-8", newline="") as f:
        return list(csv.DictReader(f))


def number(text: str) -> float | None:
    return float(text) if text else None


def test_every_machine_has_sensors_and_every_sensor_a_machine() -> None:
    assets = [e["asset"] for e in rows("equipment")]
    tags = [s["tag"] for s in rows("sensors")]
    assert len(set(assets)) == len(assets)
    assert len(set(tags)) == len(tags)
    assert {s["asset"] for s in rows("sensors")} == set(assets)


def test_ranges_lie_within_their_alarm_limits() -> None:
    for s in rows("sensors"):
        low, high = float(s["normal_low"]), float(s["normal_high"])
        alarm_low, alarm_high = number(s["alarm_low"]), number(s["alarm_high"])
        assert low < high, s["tag"]
        assert alarm_low is None or alarm_low <= low, s["tag"]
        assert alarm_high is None or alarm_high >= high, s["tag"]


def test_what_is_not_an_assumption_names_a_source_that_is_listed() -> None:
    known = {s["id"] for s in rows("sources")}
    used: set[str] = set()
    for r in rows("equipment") + rows("sensors"):
        named = {x for x in r["source"].split("; ") if x}
        basis = r.get("range_basis") or r["basis"]
        assert basis in ("source", "derived", "assumption"), r
        assert named or basis == "assumption", r
        used |= named
        if (alarm := r.get("alarm_basis", "")).startswith("source: "):
            used.add(alarm.removeprefix("source: "))
    assert used == known


def test_the_readme_gives_the_registers_totals() -> None:
    sensors, readme = rows("sensors"), (REGISTER / "README.md").read_text(encoding="utf-8")
    total = sum(int(s["rows_a_year"]) for s in sensors)
    assert f"**{len(rows('equipment'))} machines, {len(sensors):,} sensors, {total:,} rows a year.**" in readme
    step = {e["asset"]: e["step"] for e in rows("equipment")}
    machines = Counter(step.values())
    for name, count in machines.items():
        mine = [s for s in sensors if step[s["asset"]] == name]
        basis = Counter(s["range_basis"] for s in mine)
        cells = [count, len(mine), basis["source"], basis["derived"], basis["assumption"]]
        line = " | ".join([name, *map(str, cells), f"{sum(int(s['rows_a_year']) for s in mine):,}"])
        assert f"| {line} |" in readme
    limits = [s for s in sensors if s["alarm_low"] or s["alarm_high"]]
    assumed = sum(s["alarm_basis"] == "assumption" for s in limits)
    assert re.search(rf"{assumed:,} of the {len(limits):,} sensors with alarm limits have\s+assumed ones", readme)
