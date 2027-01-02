"""The steel plant's equipment and sensor register (#702): complete, consistent and as its README says."""

import csv
import re
from collections import Counter, defaultdict
from itertools import combinations
from pathlib import Path

import pytest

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
    assert f"**{len(rows('equipment'))} entries, {len(sensors):,} sensors, {total:,} rows a year.**" in readme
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


Pairs = list[tuple[dict[str, str], dict[str, str]]]


def shared_and_close(sensors: list[dict[str, str]]) -> tuple[Pairs, Pairs]:
    """Each reading two machines of a kind share, and those whose ranges differ by less than a tenth of their width."""
    kinds: dict[tuple[str, str], list[dict[str, str]]] = {}
    for s in sensors:
        if s["unit"] not in ("count", "step"):
            kinds.setdefault((re.sub(r"\d+$", "#", s["asset"]), s["measure"]), []).append(s)
    shared = [pair for same in kinds.values() for pair in combinations(same, 2)]
    close = []
    for a, b in shared:
        low, high, low_2, high_2 = (float(x[k]) for x in (a, b) for k in ("normal_low", "normal_high"))
        tenth = 0.1 * max(high - low, high_2 - low_2)
        if abs(low - low_2) < tenth and abs(high - high_2) < tenth:
            close.append((a, b))
    return shared, close


def copies(sensors: list[dict[str, str]]) -> set[tuple[str, str]]:
    """Pairs of machines close to each other in more than a third of the readings they share."""
    shared, close = (Counter((a["asset"], b["asset"]) for a, b in pairs) for pairs in shared_and_close(sensors))
    return {pair for pair, n in close.items() if n * 3 > shared[pair]}


def test_machines_of_one_kind_are_not_copies() -> None:
    assert all(e["built"] and e["condition"] and e["sets_it_apart"] for e in rows("equipment"))
    shared, close = shared_and_close(rows("sensors"))
    assert len(shared) > 2500
    assert len(close) < 0.1 * len(shared)
    assert copies(rows("sensors")) == set()
    listed = {(t["tag_1"], t["tag_2"]) for t in rows("twins") if t["why"]}
    assert {(a["tag"], b["tag"]) for a, b in close} == listed


@pytest.mark.parametrize("original, twin", [("WP-4-1", "WP-4-2"), ("F3", "F4"), ("FCE-1", "FCE-2"), ("DC-1", "DC-3")])
def test_a_machine_copied_with_small_changes_is_noticed(original: str, twin: str) -> None:
    sensors = rows("sensors")
    ranges = {
        s["measure"]: (float(s["normal_low"]), float(s["normal_high"])) for s in sensors if s["asset"] == original
    }
    for n, s in enumerate(s for s in sensors if s["asset"] == twin and s["measure"] in ranges):
        low, high = ranges[s["measure"]]
        nudge = 1 + (0.001 + 0.001 * (n % 6)) * (-1) ** n
        s["normal_low"], s["normal_high"] = str(low * nudge), str(high * nudge)
    assert (original, twin) in copies(sensors)


def test_electricity_follows_from_each_users_own_work() -> None:
    sensors = {s["tag"]: s for s in rows("sensors")}
    assets = {e["asset"] for e in rows("equipment")}
    per_switchgear: defaultdict[str, float] = defaultdict(float)
    for c in rows("consumers"):
        mean, hours, year = float(c["mean_shaft_kw"]), float(c["hours_a_year"]), float(c["mwh_a_year"])
        assert c["asset"] in assets, c
        assert mean <= float(c["rated_kw"]) and hours <= 8_760, c
        assert abs(mean / float(c["efficiency"]) * hours / 1000 - year) <= 0.06 + 0.005 * year, c
        per_switchgear[c["switchgear"]] += year
    for name, year in per_switchgear.items():
        power = sensors[f"{name.lower().replace('-', '')}.power"]
        assert float(power["normal_low"]) < year / 8.76 / 1000 < float(power["normal_high"]), name
        supplied = next(s for s in rows("supplies") if s["flow"] == f"Switchgear {name}")
        assert abs(float(supplied["amount"]) - year) < 1, name
    assert len(per_switchgear) == 6


def unbalanced(flows: list[dict[str, str]], name: str, amount: str, most: float) -> list[str]:
    came, went = defaultdict[str, float](float), defaultdict[str, float](float)
    for f in flows:
        (came if f["way"] == "in" else went)[f[name]] += float(f[amount])
    assert set(came) == set(went)
    return [b for b in came if abs(came[b] - went[b]) > most * came[b]]


def test_steel_in_is_steel_out() -> None:
    flows, sensors = rows("material"), {s["tag"]: s for s in rows("sensors")}
    checked = 0
    for f in flows:
        mean, tag = float(f["mean_each"]), f["measured_by"]
        assert abs(float(f["pieces_a_year"]) * mean - float(f["tonnes"])) <= 0.0001 * float(f["tonnes"]), f
        if reading := number(f["reading_mean"]):
            assert float(sensors[tag]["normal_low"]) < reading < float(sensors[tag]["normal_high"]), f
            checked += 1
    assert checked >= 12
    weighed = next(f for f in flows if f["flow"] == "Coils weighed")
    assert int(weighed["pieces_a_year"]) == int(sensors["wm01.coil_weight"]["rows_a_year"])
    coiled = sum(int(sensors[f"dc{n}.tension"]["rows_a_year"]) for n in (1, 2, 3))
    assert int(weighed["pieces_a_year"]) == coiled
    assert unbalanced(flows, "boundary", "tonnes", 0.003) == []
    weighed["tonnes"] = str(float(weighed["tonnes"]) * 0.99)
    assert unbalanced(flows, "boundary", "tonnes", 0.003) == [weighed["boundary"]]


def test_gas_water_steam_air_and_electricity_add_up_over_the_year() -> None:
    flows, sensors = rows("supplies"), {s["tag"]: s for s in rows("sensors")}
    for f in flows:
        times = 35_040 if f["unit"] == "MWh a quarter" else float(f["hours_a_year"])
        assert abs(float(f["mean"]) * times - float(f["amount"])) <= 5 + 0.01 * float(f["amount"]), f
        sensor = sensors.get(f["measured_by"])
        if sensor and sensor["unit"] in (f["unit"], f["unit"].removesuffix("/h")):
            assert float(sensor["normal_low"]) < float(f["mean"]) < float(sensor["normal_high"]), f
    assert unbalanced(flows, "balance", "amount", 0.006) == []
    meter = next(f for f in flows if f["measured_by"] == "mtg.volume")
    meter["amount"] = str(float(meter["amount"]) * 1.02)
    assert unbalanced(flows, "balance", "amount", 0.006) == [meter["balance"]]


def test_the_plants_computers_and_networks_are_in_the_list() -> None:
    kinds = {e["kind"] for e in rows("equipment")}
    assert {"controller", "historian", "process computer", "server", "edge gateway", "operator stations"} <= kinds
    assert {"network switch", "firewall", "time server", "uninterruptible supply", "room cooler"} <= kinds


def test_every_sensor_has_limits_with_a_margin_or_says_why_not() -> None:
    for s in rows("sensors"):
        low, high = float(s["normal_low"]), float(s["normal_high"])
        alarm_low, alarm_high = number(s["alarm_low"]), number(s["alarm_high"])
        assert (alarm_low is None and alarm_high is None) == bool(s["no_limit_because"]), s["tag"]
        assert alarm_low is None or alarm_low < low, s["tag"]
        assert alarm_high is None or alarm_high > high, s["tag"]


def test_every_sensor_says_how_fast_it_can_change() -> None:
    for s in rows("sensors"):
        assert s["change_because"], s["tag"]
        assert (rate := number(s["most_change_a_minute"])) is None or rate > 0, s["tag"]


def test_supplies_cover_their_users() -> None:
    """Adds up again, from the sensors' normal tops, each balance made only of them."""
    high = {s["tag"]: float(s["normal_high"]) for s in rows("sensors")}

    def total(text: str) -> float | None:
        parts = [re.fullmatch(r"=([\d.]+)|(?:([\d.]+)\*)?([a-z]\w*\.[a-z]\w*)", p) for p in text.split(" + ")]
        if any(p is None for p in parts):
            return None  # a furnace's zones or a heat, worked out beside the table
        return sum(float(p[1]) if p[1] else float(p[2] or 1) * high[p[3]] for p in parts if p)

    checked = 0
    for b in rows("balances"):
        supply, use, ratio = float(b["supply_value"]), float(b["use_value"]), float(b["ratio"])
        assert abs(supply / use - ratio) < 0.01, b["balance"]
        low, top = {"equal": (0.97, 1.06), "covers": (1, 2.2), "near": (0.86, 1.3)}[b["rule"]]
        assert low <= ratio <= top, b["balance"]
        for text, value in ((b["supply"], supply), (b["use"], use)):
            if (again := total(text)) is not None:
                assert abs(again - value) <= 0.06, b["balance"]
                checked += 1
    assert checked >= 35
