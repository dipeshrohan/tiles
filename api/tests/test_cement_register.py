"""The cement plant's equipment and sensor register (#702): complete, consistent and as its README says."""

import csv
import re
from collections import Counter, defaultdict
from itertools import combinations
from math import comb
from pathlib import Path

import pytest

REGISTER = Path(__file__).resolve().parents[2] / "data" / "sample-plants" / "cement" / "register"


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
    """Each reading two machines of a type share, and those whose ranges are close: both ends within a tenth of the
    wider range's width."""
    kinds: dict[tuple[str, str], list[dict[str, str]]] = {}
    for s in sensors:
        kinds.setdefault((re.sub(r"\d+[AB]?\d*", "#", s["asset"]), s["measure"]), []).append(s)
    shared = [pair for same in kinds.values() for pair in combinations(same, 2)]
    close = []
    for a, b in shared:
        low, high, low_2, high_2 = (float(x[k]) for x in (a, b) for k in ("normal_low", "normal_high"))
        most = 0.1 * max(high - low, high_2 - low_2)
        if abs(low - low_2) < most and abs(high - high_2) < most:
            close.append((a, b))
    return shared, close


Count = Counter[tuple[str, str]]


def by_machines(sensors: list[dict[str, str]]) -> tuple[Count, Count]:
    shared, close = (Counter((a["asset"], b["asset"]) for a, b in pairs) for pairs in shared_and_close(sensors))
    return shared, close


def copies(sensors: list[dict[str, str]]) -> set[tuple[str, str]]:
    """Pairs of machines with so many close readings that chance, at 10% each, gives it less often than 0.05 over all
    pairs of the register."""
    shared, close = by_machines(sensors)

    def chance(k: int, n: int) -> float:
        return sum(comb(n, i) * 0.1**i * 0.9 ** (n - i) for i in range(k, n + 1))

    return {pair for pair, k in close.items() if chance(k, shared[pair]) < 0.05 / len(shared)}


def test_machines_of_one_kind_are_not_copies() -> None:
    assert all(e["built"] and e["condition"] and e["sets_it_apart"] for e in rows("equipment"))
    sensors = rows("sensors")
    shared, close = shared_and_close(sensors)
    assert len(shared) > 10_000
    assert len(close) < 0.1 * len(shared)
    assert copies(sensors) == set()
    listed = {(t["tag_1"], t["tag_2"]) for t in rows("twins") if t["why"]}
    assert {(a["tag"], b["tag"]) for a, b in close} == listed


def test_machines_close_in_over_a_third_of_their_readings_are_named() -> None:
    shared, close = by_machines(rows("sensors"))
    found = {(*pair, str(shared[pair]), str(k)) for pair, k in close.items() if k * 3 > shared[pair]}
    named = {(x["asset_1"], x["asset_2"], x["readings_shared"], x["close"]) for x in rows("look-alikes")}
    assert named == found


@pytest.mark.parametrize(
    "original, twin", [("CM2", "CM3"), ("K1-KLN", "K2-KLN"), ("RM1", "RM2"), ("PK1", "PK2"), ("BC-204", "BC-206")]
)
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
    """Counts with one range on several machines, but for a fault or two and the oil's whole-number grade."""
    seen: defaultdict[tuple[str, ...], set[str]] = defaultdict(set)
    for s in sensors:
        if s["unit"] in ("count", "step") and float(s["normal_high"]) > 2 and "oil_particles" not in s["measure"]:
            kind = re.sub(r"\d+[AB]?\d*", "#", s["asset"])
            seen[kind, s["measure"], s["normal_low"], s["normal_high"]].add(s["tag"])
    return {tag for tags in seen.values() if len(tags) > 1 for tag in tags}


def test_counts_follow_each_machines_size_and_duty() -> None:
    sensors = rows("sensors")
    assert same_counts(sensors) == set()
    by_tag = {s["tag"]: s for s in sensors}
    first, second = by_tag["k1ab.shots"], by_tag["k2ab.shots"]
    second["normal_low"], second["normal_high"] = first["normal_low"], first["normal_high"]
    assert same_counts(sensors) == {"k1ab.shots", "k2ab.shots"}


PLACE = r"(?<![a-z])(in|out|top|bottom|left|right|upper|lower|drive|free|head|boot|[uvwxy])(?![a-z])|\d+"


def parallel(measure: str) -> str:
    """The measure without what tells one end, side, phase or number of a machine from another."""
    return re.sub(r"(_#)+$", "", re.sub(PLACE, "#", measure))


def by_parts(sensors: list[dict[str, str]]) -> tuple[Counter[tuple[str, str, str]], Counter[tuple[str, str, str]]]:
    """For every two parallel parts of one machine: how many readings both have, and how many of those are close."""
    same: defaultdict[tuple[str, str, str], list[dict[str, str]]] = defaultdict(list)
    for s in sensors:
        same[s["asset"], s["unit"], parallel(s["measure"])].append(s)
    shared: Counter[tuple[str, str, str]] = Counter()
    close: Counter[tuple[str, str, str]] = Counter()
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
        seen[s["asset"], s["unit"], parallel(s["measure"]), s["normal_low"], s["normal_high"]].append(s["tag"])
    return [pair for tags in seen.values() for pair in combinations(tags, 2)]


def test_parallel_parts_of_one_machine_are_not_copies() -> None:
    sensors = rows("sensors")
    assert equal_parts(sensors) == []
    shared, close = by_parts(sensors)
    assert sum(shared.values()) > 3_000
    assert sum(close.values()) < 0.1 * sum(shared.values())
    chance = {
        pair: sum(comb(shared[pair], i) * 0.1**i * 0.9 ** (shared[pair] - i) for i in range(k, shared[pair] + 1))
        for pair, k in close.items()
    }
    assert [pair for pair, by_chance in chance.items() if by_chance < 0.05 / len(shared)] == []
    found = {(*pair, str(shared[pair]), str(k)) for pair, k in close.items() if k * 3 > shared[pair]}
    named = {(x["asset"], x["part_1"], x["part_2"], x["readings_shared"], x["close"]) for x in rows("look-alike-parts")}
    assert named == found


def test_two_parts_with_the_same_range_are_noticed() -> None:
    sensors = rows("sensors")
    by_tag = {s["tag"]: s for s in sensors}
    first, second = by_tag["k2kln.gear1_oil_particles"], by_tag["k2kln.gear2_oil_particles"]
    second["normal_low"], second["normal_high"] = first["normal_low"], first["normal_high"]
    assert equal_parts(sensors) == [(first["tag"], second["tag"])]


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
    assert len(per_switchgear) == 8


def test_cement_mills_work_their_energy_a_tonne_times_their_tonnes() -> None:
    """The README's rule, worked out again from each cement's fineness and slag as the sensors and scales give them."""
    sensors = {s["tag"]: s for s in rows("sensors")}
    work: defaultdict[str, float] = defaultdict(float)
    for c in rows("consumers"):
        if re.fullmatch(r"CM\d(-RP)?", c["asset"]) and re.fullmatch(r"motor|drive\d", c["motor"]):
            work[c["asset"][:3]] += float(c["mean_shaft_kw"]) * float(c["hours_a_year"])
    assert len(work) == 5
    for mill, kwh in work.items():
        flows = [f for f in rows("material") if f["boundary"] == f"5 Cement mill {mill[-1]}"]
        cement = next(float(f["tonnes"]) for f in flows if f["flow"] == "Cement to the silos")
        slag = sum(float(f["tonnes"]) * 0.91 for f in flows if f["flow"] == "Blast furnace slag") / cement
        fineness = sensors[f"{mill.lower()}sa.blaine"]
        middle = (float(fineness["normal_low"]) + float(fineness["normal_high"])) / 2
        ball = (34.5 * (1 - slag) + 60 * slag) * (1 + 0.05 * (middle - 3500) / 100)
        press = {"CM2": 9, "CM3": 10}.get(mill, 0)
        # of a vertical mill's energy about 77% is its main drive's, the rest its fan's and separator's
        expected = 0.725 * 0.77 * ball if mill in ("CM4", "CM5") else ball - 2.25 * press + press
        assert abs(kwh / cement - expected) < 0.05 * expected, (mill, kwh / cement, expected)


def unbalanced(flows: list[dict[str, str]], name: str, amount: str, most: float) -> list[str]:
    came, went = defaultdict[str, float](float), defaultdict[str, float](float)
    for f in flows:
        (came if f["way"] == "in" else went)[f[name]] += float(f[amount])
    assert set(came) == set(went)
    return [b for b in came if abs(came[b] - went[b]) > most * came[b]]


def test_what_comes_in_goes_out() -> None:
    flows, sensors = rows("material"), {s["tag"]: s for s in rows("sensors")}
    checked = 0
    for f in flows:
        assert abs(float(f["pieces_a_year"]) * float(f["mean_each"]) - float(f["tonnes"])) <= 0.1, f
        if reading := number(f["reading_mean"]):
            assert (
                float(sensors[f["measured_by"]]["normal_low"])
                < reading
                < float(sensors[f["measured_by"]]["normal_high"])
            ), f
            checked += 1
    assert checked >= 50
    assert unbalanced(flows, "boundary", "tonnes", 0.004) == []
    for planted in ("Clinker", "Raw meal to the silo", "Stone tipped into crusher 2"):
        flows = rows("material")
        wrong = next(f for f in flows if f["flow"] == planted)
        wrong["tonnes"] = str(float(wrong["tonnes"]) * 0.985)
        assert unbalanced(flows, "boundary", "tonnes", 0.004) == [wrong["boundary"]]


def test_one_steps_product_is_the_next_steps_material() -> None:
    flows = rows("material")

    def total(step: str, flow: str) -> float:
        return sum(float(f["tonnes"]) for f in flows if f["boundary"][0] == step and re.match(flow, f["flow"]))

    for made, used in (
        (total("2", "Raw meal to the silo"), total("3", "Raw meal$")),
        (total("3", "Clinker$"), total("4", "Clinker of kiln")),
        (total("4", "Clinker to cement mill"), total("5", "Clinker$")),
        (total("5", "Cement to the silos"), total("6", "Cement of mill")),
        (total("7", "Fine coal to kiln"), total("7", "Coal and petcoke by") - total("7", "Water dried off")),
    ):
        assert made > 0 and abs(made - used) < 0.004 * made, (made, used)


def wrongly_open(flows: list[dict[str, str]]) -> list[str]:
    """Balances whose named difference isn't what comes in less the users' sum."""
    gap: defaultdict[str, float] = defaultdict(float)
    for f in flows:
        gap[f["balance"]] += float(f["amount"]) * (1 if f["way"] == "in" else -1)
    return [balance for balance, left in gap.items() if abs(left) > 1]


def test_what_the_meters_let_in_and_the_users_take_is_named_where_it_differs() -> None:
    flows, sensors = rows("supplies"), {s["tag"]: s for s in rows("sensors")}
    balances = ["Electricity", "Natural gas", "Water of the wells", "Compressed air", "Steam"]
    left_open = [f for f in flows if f["way"] == "left open"]
    assert [f["balance"] for f in left_open] == balances
    assert all("Likely: " in f["how"] for f in left_open)
    for f in flows:
        if f["way"] == "left open":
            continue
        times = float(f["hours_a_year"])
        assert abs(float(f["mean"]) * times - float(f["amount"])) <= 5 + 0.01 * float(f["amount"]), f
        sensor = sensors.get(f["measured_by"])
        if sensor and sensor["unit"] in (f["unit"], f["unit"].removesuffix("/h")):
            assert float(sensor["normal_low"]) < float(f["mean"]) < float(sensor["normal_high"]), f
    assert unbalanced([f for f in flows if f["way"] != "left open"], "balance", "amount", 0.06) == []
    assert wrongly_open(flows) == []
    meter = next(f for f in flows if f["measured_by"] == "mtg1.volume")
    meter["amount"] = str(float(meter["amount"]) * 1.02)
    assert wrongly_open(flows) == ["Natural gas"]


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


def test_support_machines_are_big_enough() -> None:
    """Adds up again, from the sensors' normal tops and the plain numbers, both sides of each row of balances.csv."""
    high = {s["tag"]: float(s["normal_high"]) for s in rows("sensors")}

    def total(text: str) -> float:
        out = 0.0
        for part in text.split(" + "):
            product = 1.0
            for factor in part.split("*"):
                product *= high[factor] if factor in high else float(factor)
            out += product
        return out

    assert len(rows("balances")) >= 18
    for b in rows("balances"):
        has, needs = total(b["has_from"]), total(b["needs_from"])
        assert abs(has - float(b["has"])) <= 0.01 * has, b["what"]
        assert abs(needs - float(b["needs"])) <= 0.01 * needs, b["what"]
        assert 0.99 <= has / needs <= 2.4, b["what"]


def test_readings_are_kept_every_minute_and_every_second_in_events() -> None:
    events: defaultdict[str, int] = defaultdict(int)
    for e in rows("event-counts"):
        assert int(e["seconds_a_year"]) == int(e["seconds_each"]) * int(e["times_a_year"]) > 0, e
        events[e["asset"]] += int(e["seconds_a_year"])
    mixed = [s for s in rows("sensors") if s["read"] == "1 min, 1 s in events"]
    assert len(mixed) > 4_000
    for s in mixed:
        seconds = events[s["asset"]]
        assert int(s["rows_a_year"]) == 365 * 24 * 60 + seconds - seconds // 60, s["tag"]
    assert {e["asset"] for e in rows("event-counts")} <= {s["asset"] for s in mixed}


def test_every_machine_with_a_motor_starts_and_stops() -> None:
    kind = {e["asset"]: e["kind"] for e in rows("equipment")}
    happens = {(e["asset"], e["event"]) for e in rows("event-counts")}
    # lighting, heaters, computers and an electrostatic filter's high voltage use electricity without a motor
    users = {c["asset"] for c in rows("consumers") if kind[c["asset"]] not in ("transformer", "room")} - {"K1-CEF"}
    motors = users & {e["asset"] for e in rows("event-counts")}
    assert len(motors) > 200
    assert {a for a in motors if (a, "Start") not in happens or (a, "Stop") not in happens} == set()
    rules = {(e["kind"], e["event"]) for e in rows("events") if e["starts_when"] and e["ends_when"]}
    assert {(kind[a], event) for a, event in happens} == rules


def test_a_flow_that_starts_at_zero_reaches_its_mean() -> None:
    sensors = {s["tag"]: s for s in rows("sensors")}
    measured = [f for f in rows("supplies") if f["measured_by"] and f["mean"]]
    assert len(measured) > 20
    for f in measured:
        s = sensors[f["measured_by"]]
        assert float(s["normal_low"]) <= float(f["mean"]) <= float(s["normal_high"]), f
