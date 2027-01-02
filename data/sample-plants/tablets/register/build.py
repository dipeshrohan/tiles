"""Builds the tablet factory's equipment and sensor register: `python3 build.py [--check]`.

Reads `types/*.txt` (each machine type and its sensors), `machines.txt` (the machines of each type), `traits.txt`
(what makes a machine differ from its twins) and `sources/*.csv` (what was read, where). Refuses a claim its sources
don't bear, a sensor without an alarm limit or the reason for none, a normal range that touches its limit, and a number
of machines that isn't the one its balance proposes. Each machine's own range comes from `duty.py` (product, room, load)
or `fleet.py` (age and condition). Nothing here simulates anything. Standard library only."""

import csv
import io
import itertools
import json
import math
import re
import sys
from collections import Counter
from pathlib import Path

import balances
import controls
import design
import duty
import fleet
import material
import rooms
import work

ROOT = Path(__file__).resolve().parent
PREFIX = {
    "tab-hvac-water": "H",
    "utilities": "U",
    "tab-lab": "L",
    "tab-packaging": "P",
    "tab-granulation": "G",
    "tab-compression": "C",
    "tab-capacity": "V",
    "tab-continuous": "K",
    "tab-extra": "E",
    "tab-energy": "N",
    "tab-it": "I",
}
BASIS = {"S": "stated", "D": "derived", "A": "assumed", "-": ""}
KINDS = (
    "equipment",
    "vehicle",
    "container",
    "room",
    "sampling point",
    "meter",
    "control and network",
    "virtual server",
)
AIR = ("air", "line_air", "air_supply", "form_air", "pulse_pressure", "apply_p", "atom_air", "pattern_air")
RULES = ("design", "wear", "wear-", "load", "filter", "held", "range", "place", "cycle", "setting", "work", "same")
WHOLE = ("count", "number", "state", "0/1")
YEAR_S = 365 * 86400  # October 2025 to September 2026


EQUAL = re.compile("a miss stops the machine|one leaker fails the sample")


def sources() -> dict[str, dict[str, str]]:
    out = {}
    for path in sorted((ROOT / "sources").glob("*.csv")):
        for i, row in enumerate(csv.DictReader(path.open()), 1):
            out[f"{PREFIX[path.stem]}{i}"] = row
    return out


def numbers(row: dict[str, str]) -> set[float]:
    """The numbers a source row gives: its columns, and those in the quoted words."""
    text = " ".join(
        row.get(k) or ""
        for k in ("normal_low", "normal_high", "limit_low", "limit_high", "read_interval_s", "value_low", "value_high")
    )
    quote = (row["what_source_says"]).replace("\u2212", "-").replace("\u2013", " ").replace(",", "")
    return {abs(float(x)) for x in re.findall(r"\d+(?:\.\d+)?", text + " " + quote)}


def pair(text: str) -> tuple[str, str]:
    low, high = text.split("..")
    return low.strip(), high.strip()


def types() -> dict[str, dict]:
    out: dict[str, dict] = {}
    current: dict = {}
    for path in sorted((ROOT / "types").glob("*.txt")):
        for n, line in enumerate(path.read_text().splitlines(), 1):
            where = f"{path.name}:{n}"
            if not line.strip() or line.startswith("#"):
                continue
            if line.startswith("@"):
                code, name, step, kind, life, overhaul = (x.strip() for x in line[1:].split("|"))
                if code in out:
                    raise SystemExit(f"{where}: {code} twice")
                if kind not in KINDS:
                    raise SystemExit(f"{where}: {kind}")
                current = out[code] = {
                    "name": name,
                    "step": step,
                    "kind": kind,
                    "life": float(life),
                    "overhaul": float(overhaul),
                    "sensors": [],
                }
                continue
            parts = [x.strip() for x in line.split("|")]
            if len(parts) != 10:
                raise SystemExit(f"{where}: {len(parts)} fields, not 10")
            key, what, unit, normal, limits, rate, basis, rule, src, note = parts
            if len(basis) != 3 or set(basis) - set(BASIS):
                raise SystemExit(f"{where}: basis {basis}")
            if rule not in RULES:
                raise SystemExit(f"{where}: rule {rule}")
            if any(s["key"] == key for s in current["sensors"]):
                raise SystemExit(f"{where}: {key} twice")
            current["sensors"].append(
                {
                    "where": where,
                    "key": key,
                    "what": what,
                    "unit": unit,
                    "normal": pair(normal),
                    "limits": pair(limits),
                    "rate": rate,
                    "basis": basis,
                    "rule": rule,
                    "sources": [s for s in src.split(",") if s],
                    "note": note,
                }
            )
    return out


def problems(kinds: dict[str, dict], src: dict[str, dict[str, str]]) -> list[str]:
    """Claims that their sources don't bear."""
    out = []
    for kind in kinds.values():
        for s in kind["sensors"]:
            for ref in s["sources"]:
                if ref not in src:
                    out.append(f"{s['where']}: no source {ref}")
            cited = [src[r] for r in s["sources"] if r in src]
            # A number the source row itself worked out can only be "derived" here.
            found = set().union(*(numbers(r) for r in cited if r["confidence"] != "derived"))
            for part, values, basis in zip(
                ("normal", "limits", "rate"), (s["normal"], s["limits"], (s["rate"], "")), s["basis"], strict=True
            ):
                given = [v for v in values if v]
                if basis in "SD" and not cited:
                    out.append(f"{s['where']}: {part} {BASIS[basis]} without a source")
                if basis == "-" and given and part != "normal" and given != [""]:
                    out.append(f"{s['where']}: {part} given without a basis")
                if basis != "-" and not given:
                    out.append(f"{s['where']}: {part} has a basis and no value")
                if basis == "S":
                    for v in given:
                        if re.fullmatch(r"-?\d+(\.\d+)?", v) and abs(float(v)) not in found:
                            out.append(f"{s['where']}: {part} {v} isn't in {','.join(s['sources'])}")
            low, high = s["normal"]
            if low and high and float(low) > float(high):
                out.append(f"{s['where']}: normal range upside down")
            for v, lim, sign in ((low, s["limits"][0], 1), (high, s["limits"][1], -1)):
                if v and lim and sign * (float(v) - float(lim)) < 0:
                    out.append(f"{s['where']}: normal {v} is past the limit {lim}")
                if v and lim and float(v) == float(lim) and not EQUAL.search(s["note"]):
                    out.append(f"{s['where']}: normal {v} is the limit itself, so noise would alarm")
            if s["limits"] == ("", "") and "no limit: " not in s["note"]:
                out.append(f"{s['where']}: no alarm limit and no reason for none")
    return out


def expand(pattern: str) -> list[str]:
    """`L{1-2}-FD{1-6}`: L1-FD1 to L2-FD6."""
    found = re.search(r"\{(\d+)-(\d+)\}", pattern)
    if not found:
        return [pattern]
    low, high = found.groups()
    return [
        tag
        for n in range(int(low), int(high) + 1)
        for tag in expand(pattern[: found.start()] + str(n).zfill(len(low)) + pattern[found.end() :])
    ]


def shown(v: float | None, width: float, unit: str) -> str:
    """A number with as many decimals as its range needs."""
    if v is None:
        return ""
    if unit in WHOLE:
        return str(math.ceil(v - 1e-9))
    places = min(5, max(0, 1 - math.floor(math.log10(width / 3)))) if width > 0 else 3
    return f"{v:.{places}f}".rstrip("0").rstrip(".") if places else f"{v:.0f}"


def limit(v: float | None, width: float, s: dict, side: int) -> str:
    """An alarm limit: the type's as written, or the machine's own, set by people in rounder steps than it reads."""
    if v is None or s["rule"] != "design" or s["unit"] in WHOLE:
        return s["limits"][side]
    if s["limits"][side] and float(s["limits"][side]) == v:
        return s["limits"][side]
    step = 10.0 ** (math.floor(math.log10(width)) - 1) * 5
    return f"{(math.ceil(v / step - 1e-9) if side else math.floor(v / step + 1e-9)) * step:.6g}"


SUMS = ("EMT", "MVM", "WMT", "PDU")  # meters: what they read is the sum of what hangs on them
LINKED = {  # what a connected machine shows too: worked out from that one, and never moved on its own (duty.linked)
    "CHL": ("chw_flow", "cw_in", "cw_out", "cond_p", "evap_p"),
    "CTW": ("return",),
    "TRF": ("load", "oil_temp", "winding_temp"),
    "SWG": ("power", "i_l1", "i_l2", "i_l3"),
    "CAP": ("kvar", "stages"),
    "RFL": ("vacuum",),
    "AHU": ("heat_temp", "return_temp", "return_rh", "mixed_temp"),
    "FBD": ("inlet_rh",),
    "DHU": ("dry_rh",),
    "ADR": ("inlet_temp",),
    "ARC": ("far_p",),
    "PWL": ("return_temp",),
}
SET = ("setpoint",)  # what the recipe says is the same on every machine


def own(machine: str, code: str, s: dict, h: fleet.History, busy: float | None) -> tuple[list[duty.Duty], bool]:
    """A machine's own range: one for each medicine when it follows the product."""
    low, high = (float(x) for x in s["normal"])
    limits = [float(x) if x else None for x in s["limits"]]
    motor = s["rule"] == "work"
    out = (
        list(duty.duties(machine, code, s["key"], motor, low == 0))
        if motor or s["rule"] == "design"
        else [duty.Duty(*fleet.own_range(s["rule"], machine, s["key"], h, low, high, busy), *limits, "")]
    )
    moved = []
    for d in out:
        if motor:  # its traits are in its power already; the alarm is the type's
            d = duty.Duty(d.low, d.high, *limits, d.how)
        a, b = d.low, d.high
        if (
            s["rule"] == "design"
            and a != 0
            and not (code in SUMS or s["key"] in SET or s["key"] in LINKED.get(code, ()))
        ):
            a, b = fleet.wander(machine, s["key"], h, a, b)
            if s["basis"][0] == "S":  # a source states this range: the machine stays inside it
                a, b = max(a, min(low, d.low)), min(b, max(high, d.high))
        if not motor:
            a, b = fleet.moved(h, s["key"], a, b)
        if s["rule"] != "same" and s["unit"] not in WHOLE:  # a gap to the limit, so that noise doesn't alarm
            gap = 0.05 * max(b - a, 0.02 * abs(b))
            if d.limit_high is not None and b > d.limit_high - gap:
                a, b = min(a, d.limit_high - gap - 0.5 * (b - a)), d.limit_high - gap
            if d.limit_low is not None and a < d.limit_low + gap:
                a, b = d.limit_low + gap, max(b, d.limit_low + gap + 0.5 * (b - a))
        if s["unit"].startswith("%") and low >= 0 and high <= 100:
            b = min(b, 100.0)
        if low >= 0:
            a = max(a, 0.0)
        moved.append(duty.Duty(a, b, d.limit_low, d.limit_high, d.how, d.medicine))
    return moved, bool(moved)


def label(machine: str, code: str, name: str) -> str:
    """What a room, a unit of air or a meter is for, where the type's name doesn't say."""
    n = int(machine.split("-")[-1]) if machine.split("-")[-1].isdigit() else 0
    if code in ("ROM", "PRM"):
        r = duty.room_list()[machine]
        return f"{r.name} (grade {r.grade}; air goes {r.flow})"
    if code in ("PCT", "MBP"):
        return f"{name.split(' of a room')[0]}, {duty.clean_rooms()[n - 1].name}"
    if code == "AHU":
        serves, flow, _ = duty.air_units()[machine]
        return f"Air handling unit, {flow:,.0f} m3/h: {serves}"
    if code == "EMT":
        return duty.loads()[0][n - 1].name.replace("Meter", "Electricity meter")
    if code == "WMT":
        return duty.loads()[1][n - 1][0].replace("Meter", "Water meter")
    return controls.label(machine, code) or name


def machines(kinds: dict[str, dict]) -> tuple[list[dict[str, str]], dict[str, float]]:
    """The machines, and how often each thing that is recorded per event happens (a year, per machine)."""
    out, events = [], {}
    for n, line in enumerate((ROOT / "machines.txt").read_text().splitlines(), 1):
        if not line.strip() or line.startswith("#"):
            continue
        parts = [x.strip() for x in line.split("|")]
        if parts[0] == "event":  # event | TYPE | what | times a year per machine | why
            events[f"{parts[1]}:{parts[2]}"] = math.nan if parts[3] == "line" else float(parts[3])
            continue
        code, names, place, why = parts
        if code not in kinds:
            raise SystemExit(f"machines.txt:{n}: no type {code}")
        for entry in names.split(";"):
            pattern, _, words = entry.strip().partition("=")
            for tag in expand(pattern):
                out.append(
                    {
                        "machine": tag,
                        "type": code,
                        "kind": kinds[code]["kind"],
                        "what": words.strip() or label(tag, code, kinds[code]["name"]),
                        "step": kinds[code]["step"],
                        "place": place,
                        "why_this_many": why,
                    }
                )
    return out, events


def csv_text(rows: list[dict]) -> str:
    buffer = io.StringIO()
    writer = csv.DictWriter(buffer, list(rows[0]), lineterminator="\n")
    writer.writeheader()
    writer.writerows(rows)
    return buffer.getvalue()


def air_falls(sensors: list[dict]) -> list[str]:
    """Compressed air only loses pressure on its way: no machine has more than the main that feeds it."""
    top: dict[str, float] = {}
    for s in sensors:
        key = s["tag"].split(".")[1]
        if s["unit"] == "bar":
            name = f"{s['machine'].split('-')[0]}.{key}"
            top[name] = min(top.get(name, 99.0), float(s["normal_high"]))
    way = ["AC.pressure", "CF.outlet_p", "AR.pressure", "AR.far_p"]
    out = [f"compressed air: {b} rises above {a}" for a, b in itertools.pairwise(way) if top[b] > top[a]]
    for s in sensors:
        if s["tag"].split(".")[1] in AIR and s["unit"] == "bar" and float(s["normal_high"]) > top["AR.far_p"]:
            out.append(f"{s['tag']}: {s['normal_high']} bar is more than the main's {top['AR.far_p']}")
    return out


def counts(plant: list[dict[str, str]]) -> list[str]:
    """Machines proposed by a balance and not in machines.txt, or the other way round."""
    have = Counter(m["type"] for m in plant)
    want = {r["type"]: int(r["value"]) for r in balances.balances() if r["type"]}
    want |= {
        "COA": len(design.PANS),
        "VIS": 2,
        "BLI": len(design.PACKING),
        "TPR": len(design.LINES),
        "MBP": len(duty.clean_rooms()),
        "PCT": len(duty.clean_rooms()),
        "ROM": sum(r.kind == "ROM" for r in rooms.rooms()),
        "PRM": sum(r.kind == "PRM" for r in rooms.rooms()),
    }
    return [f"machines.txt: {have[c]} of {c}, and its balance says {n}" for c, n in want.items() if have[c] != n]


def build() -> dict[str, str]:
    src, kinds = sources(), types()
    found = problems(kinds, src)
    plant, events = machines(kinds)
    tags = Counter(m["machine"] for m in plant)
    found += [f"machines.txt: {t} twice" for t, c in tags.items() if c > 1]
    found += [f"types: {code} has no machine" for code in kinds if code not in {m["type"] for m in plant}]
    found += counts(plant)
    for code, k in kinds.items():
        if code not in fleet.traits() and k["kind"] not in ("room", "sampling point", "meter"):
            found.append(f"traits.txt: nothing says what makes a {code} differ")
    for code, known in fleet.traits().items():
        keys = {s["key"] for s in kinds[code]["sensors"]} if code in kinds else set()
        found += [f"traits.txt: {code} has no {key}" for _, moves in known for key, _, _ in moves if key not in keys]
    sensors, setpoints, basis, rows, by_rate, rules = [], [], Counter(), Counter(), Counter(), Counter()
    many, seen = Counter(m["type"] for m in plant), Counter()
    ranges: dict[tuple[str, str], list[tuple[str, str]]] = {}
    whole: dict[str, list[tuple]] = {}
    fleet_rows, busy = [], work.busy()
    for m in plant:
        code, kind = m["type"], kinds[m["type"]]
        h = fleet.history(m["machine"], code, seen[code], many[code], kind["life"], kind["overhaul"])
        seen[code] += 1
        fleet_rows.append(
            m
            | {
                "on_site_since": h.site_since,
                "built": h.built,
                "last_overhaul": h.overhauled,
                "wear": h.wear,
                "condition": h.condition,
                "what_makes_it_differ": h.differs or m["what"],
                "how_much": fleet.told(h),
            }
        )
        for year in re.findall(r"\b20\d\d\b", h.differs):
            if not h.built <= int(year) <= 2025:
                found.append(
                    f"traits.txt: {m['machine']} was built in {h.built}, and something happened to it in {year}"
                )
        if re.search(r"\b(?!harvest|west|rest)[a-z]+est\b", h.differs):
            found.append(f"traits.txt: {m['machine']}: {h.differs!r} compares it with machines nobody checked")
        mine = []
        for s in kind["sensors"]:
            duties, ok = own(m["machine"], code, s, h, busy.get(m["machine"]))
            if not ok:
                found.append(f"{s['where']}: duty.py has nothing for {m['machine']}")
                continue
            width = min(d.high - d.low for d in duties)
            low, high = min(d.low for d in duties), max(d.high for d in duties)
            lows, highs = [d.limit_low for d in duties], [d.limit_high for d in duties]
            limit_low = None if None in lows else min(lows)
            limit_high = None if None in highs else max(highs)
            # Twins held to one set value differ by their instrument alone.
            fine = width / 10 if s["rule"] == "cycle" and high < 100 else width
            text = [shown(v, fine, s["unit"]) for v in (low, high)]
            text += [limit(limit_low, width, s, 0), limit(limit_high, width, s, 1)]
            if float(text[0]) > float(text[1]):
                found.append(f"{s['where']}: {m['machine']} normal {text[0]} to {text[1]} is upside down")
            for v, lim, sign in ((text[0], text[2], 1), (text[1], text[3], -1)):
                if v and lim and sign * (float(v) - float(lim)) <= 0 and not EQUAL.search(s["note"]):
                    found.append(f"{s['where']}: {m['machine']} normal {v} is at or past its limit {lim}")
            outer = [float(x) if x else None for x in (*s["normal"], *s["limits"])]
            if s["rule"] == "design":
                slack = 0.02 * (outer[1] - outer[0])
                if low < outer[0] - slack or high > outer[1] + slack:
                    found.append(
                        f"{s['where']}: {m['machine']} {text[0]} to {text[1]} is outside the type's {s['normal']}"
                    )
                wide = 0.02 * (outer[1] - outer[0]) + width / 2  # half a step of rounding
                if (outer[2] is not None and (limit_low is None or limit_low < outer[2] - wide)) or (
                    outer[3] is not None and (limit_high is None or limit_high > outer[3] + wide)
                ):
                    found.append(f"{s['where']}: {m['machine']} limits {text[2:]} are outside the type's {s['limits']}")
            if len(duties) > 1:
                setpoints += [
                    {
                        "machine": m["machine"],
                        "sensor": s["key"],
                        "what": s["what"],
                        "unit": s["unit"],
                        "medicine": d.medicine,
                        **dict(
                            zip(
                                ("normal_low", "normal_high", "limit_low", "limit_high"),
                                (
                                    shown(d.low, width, s["unit"]),
                                    shown(d.high, width, s["unit"]),
                                    limit(d.limit_low, width, s, 0),
                                    limit(d.limit_high, width, s, 1),
                                ),
                                strict=True,
                            )
                        ),
                        "how": d.how,
                    }
                    for d in duties
                ]
            ranges.setdefault((code, s["key"]), []).append((text[0], text[1]))
            mine.append((text[0], text[1]))
            rules[s["rule"]] += 1
            # A range worked out for one machine is no longer the one a source states for the type.
            basis3 = s["basis"].replace("S", "D", 1) if s["rule"] == "design" and s["basis"][0] == "S" else s["basis"]
            if s["rule"] == "design" and basis3[1] in "S-" and {*text[2:]} - {"", *s["limits"]}:
                basis3 = f"{basis3[0]}{'D' if s['sources'] else 'A'}{basis3[2]}"
            if s["rate"].startswith("e:"):
                what = s["rate"][2:]
                key = f"{code}:{what}"
                if key not in events:
                    found.append(f"{s['where']}: how often {key} happens isn't given")
                times = events.get(key, 0)
                n = minute = round(duty.events(m["machine"], what) if math.isnan(times) else times)
                every = f"each {what}"
            else:
                n, minute, every = YEAR_S // int(s["rate"]), YEAR_S // max(60, int(s["rate"])), s["rate"]
            rows["own_rate"] += n
            by_rate[every if not every.startswith("each") else "event"] += n
            rows["a_minute_at_most"] += minute
            rows[f"sensors_{'event' if every.startswith('each') else every + '_s'}"] += 1
            for part, b in zip(("normal", "limits", "rate"), basis3, strict=True):
                if b != "-":
                    basis[part, BASIS[b]] += 1
            if limit_low is None and limit_high is None:
                rows["no_limit"] += 1
            sensors.append(
                {
                    "tag": f"{m['machine'].lower().replace('-', '')}.{s['key']}",
                    "machine": m["machine"],
                    "step": m["step"],
                    "what": s["what"],
                    "unit": s["unit"],
                    "normal_low": text[0],
                    "normal_high": text[1],
                    "limit_low": text[2],
                    "limit_high": text[3],
                    "read_every_s": every,
                    "normal_basis": BASIS[basis3[0]],
                    "limits_basis": BASIS[basis3[1]],
                    "rate_basis": BASIS[basis3[2]],
                    "own_range_by": s["rule"],
                    "how": " / ".join(dict.fromkeys(d.how for d in duties if d.how)),
                    "sources": " ".join(s["sources"]),
                    "readings_a_year": n,
                    "note": s["note"],
                }
            )
        whole.setdefault(code, []).append(tuple(mine))
    found += air_falls(sensors)
    stages = material.stages()
    found += [
        f"material: {r['hand_over']} doesn't close: {r['difference_percent']} %" for r in stages if r["closes"] != "yes"
    ]
    if found:
        raise SystemExit("\n".join(found))
    kinds_basis: Counter = Counter()
    for k in kinds.values():
        for s in k["sensors"]:
            for part, b in zip(("normal", "limits", "rate"), s["basis"], strict=True):
                if b != "-":
                    kinds_basis[part, BASIS[b]] += 1
    share = lambda c, part: {  # noqa: E731
        b: round(c[part, b] / (sum(v for (p, _), v in c.items() if p == part) or 1), 3)
        for b in ("stated", "derived", "assumed")
    }
    rule_of = {(c, s["key"]): s["rule"] for c, k in kinds.items() for s in k["sensors"]}
    unit_of = {(c, s["key"]): s["unit"] for c, k in kinds.items() for s in k["sensors"]}
    twins = {q: v for q, v in ranges.items() if len(v) > 1}
    alike = [q for q, v in twins.items() if len(set(v)) == 1]
    kind_of = Counter(m["kind"] for m in plant)
    sensor_kind = Counter(kinds[m["type"]]["kind"] for m in plant for _ in kinds[m["type"]]["sensors"])
    totals = {
        "in_all": len(plant),
        "by_kind": dict(kind_of.most_common()),
        "machine_types": len(kinds),
        "sensors": len(sensors),
        "sensors_by_kind": dict(sensor_kind.most_common()),
        "sensor_definitions": sum(len(k["sensors"]) for k in kinds.values()),
        "sensors_with_a_source": sum(bool(s["sources"]) for s in sensors),
        "sensors_without_an_alarm_limit": rows["no_limit"],
        "definitions_without_an_alarm_limit": sum(
            s["limits"] == ("", "") for k in kinds.values() for s in k["sensors"]
        ),
        "sources": len(src),
        "source_pages": len({r["url"] for r in src.values()}),
        "own_range_by": dict(rules.most_common()),
        "twins": {
            "types_with_several_machines": sum(n > 1 for n in many.values()),
            "machines_with_the_same_ranges_as_a_twin": sum(
                n for v in whole.values() for n in Counter(v).values() if n > 1
            ),
            "sensor_definitions_on_several_machines": len(twins),
            "the_same_range_on_every_twin": len(alike),
            "of_those_on_purpose_states_and_counts": sum(rule_of[q] == "same" or unit_of[q] in WHOLE for q in alike),
            "others": [".".join(q) for q in alike if rule_of[q] != "same" and unit_of[q] not in WHOLE],
        },
        "condition": dict(Counter(r["condition"] for r in fleet_rows).most_common()),
        "readings_a_year_at_own_rate": rows["own_rate"],
        "readings_a_year_by_read_rate_s": dict(by_rate.most_common()),
        "readings_a_year_at_most_one_a_minute": rows["a_minute_at_most"],
        "sensors_by_rate": {k[8:]: v for k, v in sorted(rows.items()) if k.startswith("sensors_")},
        "basis_of_each_sensor": {p: share(basis, p) for p in ("normal", "limits", "rate")},
        "basis_of_each_sensor_definition": {p: share(kinds_basis, p) for p in ("normal", "limits", "rate")},
        "machines_by_step": dict(sorted(Counter(m["step"] for m in plant).items())),
        "sensors_by_step": dict(sorted(Counter(s["step"] for s in sensors).items())),
    }
    room_rows = [
        {
            "room": r.tag,
            "name": r.name,
            "grade": r.grade,
            "area_m2": r.area,
            "height_m": r.height,
            "air_changes_an_hour": r.changes,
            "supply_air_m3_h": round(r.supply),
            "air_unit": r.ahu,
            "pressure_against": r.against,
            "air_goes": r.flow,
            "pressure_low_pa": r.pa[0],
            "pressure_high_pa": r.pa[1],
            "pressure_limit_low_pa": rooms.limits_pa(r)[0],
            "pressure_limit_high_pa": rooms.limits_pa(r)[1],
            "temperature_low": r.temp[0],
            "temperature_high": r.temp[1],
            "humidity_low": r.rh[0],
            "humidity_high": r.rh[1],
            "open_product": "yes" if r.open_product else "no",
            "taken_out_by_machines_m3_h": round(r.extract),
        }
        for r in rooms.rooms()
    ]
    return {
        "balances.csv": csv_text(balances.balances()),
        "machine-work.csv": csv_text(machine_work()),
        "material-balance.csv": csv_text(stages),
        "capacity.csv": csv_text(design.capacity()),
        "line-design.csv": csv_text(design.line_design()),
        "rooms.csv": csv_text(room_rows),
        "equipment.csv": csv_text(fleet_rows),
        "sensors.csv": csv_text(sensors),
        "setpoints.csv": csv_text(setpoints),
        "totals.json": json.dumps(totals, indent=2) + "\n",
    }


def machine_work() -> list[dict[str, str]]:
    """What each powered machine does in the year, and the meter that counts it."""
    meters = {f"{m.name}": f"EM-{i:02}" for i, m in enumerate(duty.loads()[0], 1)}
    return [
        {
            "machine": w.machine,
            "meter": meters[w.meter],
            "what_the_meter_feeds": w.meter.removeprefix("Meter, "),
            "hours_working": f"{w.hours:.0f}",
            "kw_working": f"{w.kw:.3g}",
            "kw_most": f"{w.top:.3g}",
            "hours_waiting": f"{w.waits:.0f}",
            "kw_waiting": f"{w.still:.3g}",
            "mwh_a_year": f"{w.mwh:.4g}",
            "how": w.how,
        }
        for w in work.electricity()
    ]


def main() -> None:
    stale = []
    for name, text in build().items():
        path = ROOT / name
        if "--check" in sys.argv:
            if not path.exists() or path.read_text() != text:
                stale.append(name)
        else:
            path.write_text(text)
    if stale:
        raise SystemExit(f"stale: {', '.join(stale)}; run python3 build.py")
    print((ROOT / "totals.json").read_text())


if __name__ == "__main__":
    main()
