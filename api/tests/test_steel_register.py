"""The steel plant's equipment and sensor register (#702): complete, consistent and as its README says."""

import csv
import re
from collections import Counter, defaultdict
from itertools import combinations
from math import comb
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
    used |= {c["basis"].removeprefix("source: ") for c in rows("calibration") if c["basis"] != "assumption"}
    used.add("ILAC-G24")  # how calibration.csv shortens an interval after a failure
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


Count = Counter[tuple[str, str]]


def by_machines(sensors: list[dict[str, str]]) -> tuple[Count, Count]:
    shared, close = (Counter((a["asset"], b["asset"]) for a, b in pairs) for pairs in shared_and_close(sensors))
    return shared, close


def chance(k: int, n: int) -> float:
    """How often k or more of n readings are close when each is at 10%."""
    return sum(comb(n, i) * 0.1**i * 0.9 ** (n - i) for i in range(k, n + 1))


def copies(sensors: list[dict[str, str]]) -> set[tuple[str, str]]:
    """Pairs of machines with so many close readings that chance gives it less often than 0.05 over all pairs."""
    shared, close = by_machines(sensors)
    return {pair for pair, k in close.items() if chance(k, shared[pair]) < 0.05 / len(shared)}


def test_machines_of_one_kind_are_not_copies() -> None:
    assert all(e["built"] and e["condition"] and e["sets_it_apart"] for e in rows("equipment"))
    sensors = rows("sensors")
    shared, close = shared_and_close(sensors)
    assert len(shared) > 2500
    assert len(close) < 0.1 * len(shared)
    assert [a["tag"] for a, b in close if all(a[k] == b[k] for k in ("normal_low", "normal_high"))] == []
    assert copies(sensors) == set()
    listed = {(t["tag_1"], t["tag_2"]) for t in rows("twins") if t["why"]}
    assert {(a["tag"], b["tag"]) for a, b in close} == listed
    pairs, near = by_machines(sensors)
    found = {(*pair, str(pairs[pair]), str(k)) for pair, k in near.items() if k * 3 > pairs[pair]}
    named = {(x["asset_1"], x["asset_2"], x["readings_shared"], x["close"]) for x in rows("look-alikes")}
    assert named == found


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


def same_counts(sensors: list[dict[str, str]]) -> set[str]:
    """Counts with one range on several machines, but for a fault or two."""
    seen: defaultdict[tuple[str, ...], set[str]] = defaultdict(set)
    for s in sensors:
        if s["unit"] in ("count", "step") and float(s["normal_high"]) > 2:
            kind = re.sub(r"\d+$", "#", s["asset"])
            seen[kind, s["measure"], s["normal_low"], s["normal_high"]].add(s["tag"])
    return {tag for tags in seen.values() if len(tags) > 1 for tag in tags}


def test_counts_follow_each_machines_duty() -> None:
    sensors = rows("sensors")
    assert same_counts(sensors) == set()
    counts = [s for s in sensors if s["unit"] == "count" and float(s["normal_high"]) > 2]
    first, second = next(
        (a, b)
        for a, b in combinations(counts, 2)
        if a["measure"] == b["measure"] and re.sub(r"\d+$", "", a["asset"]) == re.sub(r"\d+$", "", b["asset"])
    )
    second["normal_low"], second["normal_high"] = first["normal_low"], first["normal_high"]
    assert same_counts(sensors) == {first["tag"], second["tag"]}


PLACE = (
    r"(?<![a-z0-9])(os|ds|nde|entry|exit|top|bottom|upper|lower|in|out|a|b|early|middle|trim|preheat|heat|soak"
    r"|first|second)(?![a-z])|\d+"
)


def parallel(measure: str) -> str:
    """The measure without what tells one side, end, zone, valve or roller of a machine from another."""
    return re.sub(r"^(#_)+|(_#)+$", "", re.sub(PLACE, "#", measure))


Parts = Counter[tuple[str, str, str]]


def by_parts(sensors: list[dict[str, str]]) -> tuple[Parts, Parts]:
    """For every two parallel parts of one machine: how many readings both have, and how many of those are close."""
    same: defaultdict[tuple[str, str, str], list[dict[str, str]]] = defaultdict(list)
    for s in sensors:
        if s["unit"] not in ("count", "step"):
            same[s["asset"], s["unit"], parallel(s["measure"])].append(s)
    shared: Parts = Counter()
    close: Parts = Counter()
    for group in same.values():
        for a, b in combinations(group, 2):
            part_1, part_2 = ("/".join(m.group() for m in re.finditer(PLACE, s["measure"])) or "first" for s in (a, b))
            shared[a["asset"], part_1, part_2] += 1
            low_1, high_1, low_2, high_2 = (float(s[k]) for s in (a, b) for k in ("normal_low", "normal_high"))
            width = 0.1 * max(high_1 - low_1, high_2 - low_2)
            close[a["asset"], part_1, part_2] += abs(low_1 - low_2) < width and abs(high_1 - high_2) < width
    return shared, close


def equal_parts(sensors: list[dict[str, str]]) -> list[tuple[str, str]]:
    seen: defaultdict[tuple[str, ...], list[str]] = defaultdict(list)
    for s in sensors:
        if s["unit"] not in ("count", "step"):
            seen[s["asset"], s["unit"], parallel(s["measure"]), s["normal_low"], s["normal_high"]].append(s["tag"])
    return [pair for tags in seen.values() for pair in combinations(tags, 2)]


def test_parallel_parts_of_one_machine_are_not_copies() -> None:
    sensors = rows("sensors")
    assert equal_parts(sensors) == []
    shared, close = by_parts(sensors)
    assert sum(shared.values()) > 30_000
    assert sum(close.values()) < 0.1 * sum(shared.values())
    over_a_third = {pair: k for pair, k in close.items() if k * 3 > shared[pair]}
    assert [pair for pair, k in over_a_third.items() if chance(k, shared[pair]) < 0.05 / len(shared)] == []
    found = {(*pair, str(shared[pair]), str(k)) for pair, k in over_a_third.items()}
    named = {(x["asset"], x["part_1"], x["part_2"], x["readings_shared"], x["close"]) for x in rows("look-alike-parts")}
    assert named == found


def test_two_parts_with_the_same_range_are_noticed() -> None:
    sensors = rows("sensors")
    by_tag = {s["tag"]: s for s in sensors}
    first, second = by_tag["f3.gap_os"], by_tag["f3.gap_ds"]
    second["normal_low"], second["normal_high"] = first["normal_low"], first["normal_high"]
    assert equal_parts(sensors) == [(first["tag"], second["tag"])]


def test_counts_left_out_of_the_copy_rule_are_named() -> None:
    counted = {s["tag"]: (s["normal_low"], s["normal_high"]) for s in rows("sensors") if s["unit"] in ("count", "step")}
    assert {c["tag"]: (c["normal_low"], c["normal_high"]) for c in rows("counts")} == counted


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
        if f["way"] != "left open":
            (came if f["way"] == "in" else went)[f[name]] += float(f[amount])
    assert set(came) == set(went)
    return [b for b in came if abs(came[b] - went[b]) > most * came[b]]


def wrongly_open(flows: list[dict[str, str]], name: str, amount: str) -> list[str]:
    """Balances whose named difference isn't what comes in less what goes out, or that name none."""
    gap: defaultdict[str, float] = defaultdict(float)
    for f in flows:
        gap[f[name]] += float(f[amount]) * (1 if f["way"] == "in" else -1)
    named = {f[name] for f in flows if f["way"] == "left open" and "Likely: " in f["how"]}
    return [balance for balance, left in gap.items() if abs(left) > 1 or balance not in named]


def test_steel_in_is_steel_out() -> None:
    flows, sensors = rows("material"), {s["tag"]: s for s in rows("sensors")}
    assert wrongly_open(flows, "boundary", "tonnes") == []
    checked = 0
    for f in flows:
        if f["way"] == "left open":
            continue
        mean, tag = float(f["mean_each"]), f["measured_by"]
        assert abs(float(f["pieces_a_year"]) * mean - float(f["tonnes"])) <= 0.0001 * float(f["tonnes"]), f
        if reading := number(f["reading_mean"]):
            assert float(sensors[tag]["normal_low"]) < reading < float(sensors[tag]["normal_high"]), f
            checked += 1
    assert checked >= 12
    weighed = next(f for f in flows if f["flow"] == "Coils weighed")
    assert int(weighed["pieces_a_year"]) == int(sensors["wm01.coil_weight"]["rows_a_year"])
    coiled = sum(int(sensors[f"dc{n}.expansion_pressure"]["rows_a_year"]) for n in (1, 2, 3))
    assert int(weighed["pieces_a_year"]) == coiled
    assert unbalanced(flows, "boundary", "tonnes", 0.003) == []
    weighed["tonnes"] = str(float(weighed["tonnes"]) * 0.99)
    assert wrongly_open(flows, "boundary", "tonnes") == [weighed["boundary"]]
    assert unbalanced(flows, "boundary", "tonnes", 0.003) == [weighed["boundary"]]


def test_gas_water_steam_air_and_electricity_add_up_over_the_year() -> None:
    flows, sensors = rows("supplies"), {s["tag"]: s for s in rows("sensors")}
    assert wrongly_open(flows, "balance", "amount") == []
    for f in flows:
        if f["way"] == "left open":
            continue
        times = 35_040 if f["unit"] == "MWh a quarter" else float(f["hours_a_year"])
        assert abs(float(f["mean"]) * times - float(f["amount"])) <= 5 + 0.01 * float(f["amount"]), f
        sensor = sensors.get(f["measured_by"])
        if sensor and sensor["unit"] in (f["unit"], f["unit"].removesuffix("/h")):
            assert float(sensor["normal_low"]) < float(f["mean"]) < float(sensor["normal_high"]), f
    assert unbalanced(flows, "balance", "amount", 0.007) == []
    meter = next(f for f in flows if f["measured_by"] == "mtg.volume")
    meter["amount"] = str(float(meter["amount"]) * 1.02)
    assert unbalanced(flows, "balance", "amount", 0.007) == [meter["balance"]]
    assert wrongly_open(flows, "balance", "amount") == [meter["balance"]]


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


def test_readings_are_kept_every_minute_and_every_second_in_events() -> None:
    events: defaultdict[str, int] = defaultdict(int)
    for e in rows("event-counts"):
        assert int(e["seconds_a_year"]) == int(e["seconds_each"]) * int(e["times_a_year"]) > 0, e
        events[e["asset"]] += int(e["seconds_a_year"])
    mixed = [s for s in rows("sensors") if s["read"] == "1 min, 1 s in events"]
    assert len(mixed) > 2_000
    for s in mixed:
        seconds = events[s["asset"]]
        assert int(s["rows_a_year"]) == 365 * 24 * 60 + seconds - seconds // 60, s["tag"]
    assert set(events) == {s["asset"] for s in mixed}
    kind = {e["asset"]: e["kind"] for e in rows("equipment")}
    rules = {(e["kind"], e["event"]) for e in rows("events") if e["starts_when"] and e["ends_when"]}
    assert {(kind[e["asset"]], e["event"]) for e in rows("event-counts")} == rules


# what a register of a mill may be written in, and what may wait an hour: no machine's heat, load, force or flow
UNITS = {
    "A",
    "°C",
    "%",
    "bar",
    "mm/s",
    "m³/h",
    "count",
    "mm",
    "s",
    "kN",
    "l/min",
    "V",
    "Pa",
    "ms",
    "t",
    "ppm",
    "m/s",
    "mg/l",
    "MN",
    "µm",
    "W",
    "MW",
    "h",
    "°",
    "m/h",
    "µS/cm",
    "km",
    "MWh",
    "mg/m³",
    "t/h",
    "min",
    "ml/min",
    "MPa",
    "code",
    "m",
    "kg",
    "m³",
    "pH",
    "mbar",
    "N/mm²",
    "m/min",
    "l/h",
    "kW",
    "Mbit/s",
    "rpm",
    "kV",
    "kΩ",
    "kg/t",
    "I-unit",
    "N",
    "cm",
    "mm/m",
    "HV",
    "J",
    "MJ/m³",
    "MVA",
    "step",
    "Mvarh",
    "µg/l",
    "l",
    "lux",
    "MPa/s",
    "HBW",
    "mm²",
    "dB",
    "G",
    "mg",
    "mm²/s",
    "µg/min",
    "kg/h",
    "NTU",
    "Mvar",
    "1/s",
    "µs",
    "dBm",
}
FAST = {"°C", "A", "mm/s", "m³/h", "kN", "MN", "Pa", "m/s", "kW", "l/min"}
# limits set by a rating, a standard or a supply, far from a lightly loaded machine
RATED = {"A", "mm/s", "%", "s", "V", "kV", "µs"}
OFTEN = {"1 min, 1 s in events", "5 min"}
SLOWER = {"15 min": 35_040, "1 h": 8_760}


def wrong(sensors: list[dict[str, str]]) -> set[str]:
    """Sensors with a unit, size, source or storage that a look at the whole register shows to be wrong."""
    about = {s["id"]: (s["for_sensors_of"].split("; "), s["for_units"].split("; ")) for s in rows("sources")}
    kind = {e["asset"]: e["kind"] for e in rows("equipment")}
    found = set()
    groups: defaultdict[tuple[str, str], list[dict[str, str]]] = defaultdict(list)
    for s in sensors:
        groups[re.sub(r"\d+$", "#", s["asset"]), s["measure"]].append(s)
        if s["unit"] not in UNITS or (s["measure"].endswith("_temp") and s["unit"] != "°C"):
            found.add(s["tag"])
        cited = [x for x in s["source"].split("; ") if x]
        if s["alarm_basis"].startswith("source: "):
            cited.append(s["alarm_basis"].removeprefix("source: "))
        if any(kind[s["asset"]] not in about[x][0] or s["unit"] not in about[x][1] for x in cited):
            found.add(s["tag"])
        by_piece = s["read"] not in OFTEN | set(SLOWER) and not s["read"].startswith("1 s ")
        if s["read"] in SLOWER and (s["unit"] in FAST - {"°C"} or int(s["rows_a_year"]) != SLOWER[s["read"]]):
            found.add(s["tag"])
        if s["unit"] == "°C" and s["read"] == "1 h":
            found.add(s["tag"])
        if (by_piece and int(s["rows_a_year"]) < 1) or s["read"].split()[-1] in ("d", "day", "week", "month"):
            found.add(s["tag"])
        low, high = float(s["normal_low"]), float(s["normal_high"])
        margin = max(float(s["alarm_high"] or high) - high, low - float(s["alarm_low"] or low))
        if margin > (12 if s["unit"] in RATED else 5) * (high - low) and s["unit"] != "count":
            found.add(s["tag"])
        if re.fullmatch(r"fce\d\.(preheat|heat\d|soak)_\w*temp\w*", s["tag"]) and not 700 < low < high < 1_400:
            found.add(s["tag"])  # slabs leave at 1,180 to 1,250 °C after three hours
        # a finishing stand is built for somewhat more than 3,000 t (SWANSEA-2001): about 15 MN on each side
        if re.fullmatch(r"f\d\.force_(os|ds)", s["tag"]) and float(s["normal_high"]) > 15:
            found.add(s["tag"])
    for group in groups.values():
        if len({s["unit"] for s in group}) > 1:
            common = Counter(s["unit"] for s in group).most_common(1)[0][0]
            found |= {s["tag"] for s in group if s["unit"] != common}
    return found


def test_units_sizes_sources_and_storage_make_sense() -> None:
    assert wrong(rows("sensors")) == set()


@pytest.mark.parametrize(
    "tag, change",
    [
        ("f1.force_os", {"normal_low": "41", "normal_high": "91.3", "alarm_high": "119"}),
        ("fce1.heat1_top_temp", {"unit": "°F"}),
        ("fce1.heat1_top_temp", {"source": "US8070556"}),
        ("fce1.heat1_top_temp", {"source": "FEMP-TOWER"}),
        ("fce1.heat1_top_temp", {"read": "1 d", "rows_a_year": "365"}),
        ("f4.motor_current", {"read": "1 h", "rows_a_year": "8760"}),
        ("fce2.pressure", {"unit": "mbar"}),
        ("fce1.soak_top_os_temp", {"normal_low": "150", "normal_high": "250"}),
        ("st1.nox", {"alarm_high": "5000"}),
        ("f7.speed", {"read": "1 d", "rows_a_year": "365"}),
    ],
)
def test_a_wrong_unit_size_source_or_storage_is_noticed(tag: str, change: dict[str, str]) -> None:
    sensors = rows("sensors")
    next(s for s in sensors if s["tag"] == tag).update(change)
    assert tag in wrong(sensors)


def energy_out_of_range(flows: list[dict[str, str]]) -> list[str]:
    """Furnaces whose gas, a tonne of slab, lies outside the 1,200 to 1,500 MJ published (BAT-2022)."""
    out = []
    for n in "12":
        tonnes = next(float(f["tonnes"]) for f in rows("material") if f["flow"] == f"Slabs charged to furnace {n}")
        gas = sum(float(f["amount"]) for f in flows if f["flow"].startswith(f"Furnace {n}, "))
        if not 1_200 <= gas * 36 / tonnes <= 1_500:
            out.append(f"FCE-{n}")
    return out


def test_each_furnaces_gas_fits_its_slabs_and_its_zones() -> None:
    flows, sensors = rows("supplies"), rows("sensors")
    assert energy_out_of_range(flows) == []
    for n in "12":
        zones = [s for s in sensors if re.fullmatch(rf"fce{n}\..*_gas", s["tag"])]
        mean = next(float(f["mean"]) for f in flows if f["flow"] == f"Furnace {n}, heating")
        assert len(zones) == 9
        assert sum(float(s["normal_low"]) for s in zones) < mean < sum(float(s["normal_high"]) for s in zones)
    heating = next(f for f in flows if f["flow"] == "Furnace 1, heating")
    meter = next(f for f in flows if f["measured_by"] == "mtg.volume")
    meter["amount"] = str(float(meter["amount"]) - float(heating["amount"]) / 2)
    heating["amount"] = str(float(heating["amount"]) / 2)
    assert unbalanced(flows, "balance", "amount", 0.007) == []  # the meter was changed with it
    assert energy_out_of_range(flows) == ["FCE-1"]


def test_vibration_limits_follow_the_motors_size() -> None:
    """Zone B ends at 2.8 mm/s and zone D starts at 4.5 mm/s up to 300 kW, at 4.5 and 7.1 above (DIN-10816)."""
    rated: defaultdict[str, float] = defaultdict(float)
    for c in rows("consumers"):
        rated[c["asset"]] = max(rated[c["asset"]], float(c["rated_kw"]))
    checked = 0
    for s in rows("sensors"):
        if s["unit"] == "mm/s" and s["alarm_basis"] == "source: DIN-10816" and 0 < rated[s["asset"]] < 300:
            assert float(s["alarm_high"]) <= 4.5, s["tag"]
            checked += 1
    assert checked >= 20


def test_what_the_comparison_missed_is_in_the_list() -> None:
    kinds = {e["asset"]: e["kind"] for e in rows("equipment")}
    slitting = {"decoiler", "straightener", "slitter", "looping pit", "tension unit", "recoiler", "strapping", "scale"}
    sheets = {"decoiler", "straightener", "leveller", "shear line", "stacker", "strapping", "gauge"}
    lines = (("SL-", slitting), ("CL-", sheets))
    for prefix, needed in lines:
        have = {k for a, k in kinds.items() if a.startswith(prefix)}
        assert needed - have == set(), prefix
    tags = {s["tag"] for s in rows("sensors")}
    assert {"slsh.knife_clearance", "slsh.knife_overlap"} <= tags
    assert kinds["CH-X1"] == "shear"  # the slitting line's trim chopper
    elements = [t for t in tags if t.startswith("spl1.")]
    assert len(elements) >= 15
    assert sum(k in ("test machine", "machine tool", "analyser", "bath") for k in kinds.values()) >= 20


def test_instruments_are_calibrated_and_say_when_next() -> None:
    sensors, seen = {s["tag"] for s in rows("sensors")}, set()
    for c in rows("calibration"):
        assert c["tag"] in sensors and c["last"] < c["due"], c
        assert (c["state"] == "due") == (c["due"] <= "2025-10-01"), c
        found, most = abs(float(c["error_found"])), float(c["permissible_error"])
        assert c["result"].startswith("failed") == (found > most), c
        assert abs(float(c["error_left"])) <= most, c
        assert (int(c["next_interval_months"]) < int(c["interval_months"])) == (
            found > most and int(c["interval_months"]) > 1
        ), c
        seen.add(c["tag"])
    assert len(seen) == len(rows("calibration")) > 150
    assert {"tt1.tensile", "cht1.energy", "clwt.pack_weight", "mte.import_1"} <= seen


def test_waste_and_consumables_are_booked_out() -> None:
    waste, used = rows("waste"), rows("consumables")
    for w in waste:
        assert abs(float(w["loads_a_year"]) * float(w["mean_load"]) - float(w["tonnes_a_year"])) <= 0.01, w
        assert w["goes_to"] and w["comes_from"], w
    assert {"by-product", "hazardous", "scrap", "other"} == {w["kind"] for w in waste}
    for c in used:
        if c["way"] != "left open":
            each = float(c["pieces_or_hours"]) * float(c["mean_each"])
            assert abs(each - float(c["amount"])) <= 0.06 + 0.001 * each, c
    assert {c["balance"] for c in used} == {"Oils and greases", "Roll steel", "Oxygen", "Nitrogen"}
    assert wrongly_open(used, "balance", "amount") == []
    notes = next(r for r in rows("records") if r["table"] == "Waste notes")
    assert int(notes["rows_a_year"]) == sum(int(w["loads_a_year"]) for w in waste)


def test_every_record_table_names_its_columns() -> None:
    for r in rows("records"):
        assert r["columns"].count(",") >= 3 and r["rows_a_year"], r["table"]
    assert {"Stops", "Production", "Work orders", "Costs", "Calibrations"} <= {r["table"] for r in rows("records")}
