"""Checks of the register on what `build.py` wrote: `python3 checks.py`.

1. Material: the counters of every hand-over agree within their instruments' errors, and no longer do with 3 % missing.
2. Twins: every pair of a type with three quarters of its ranges alike is in `alike.csv` (`--write` writes it), none
   was drawn again or left out to shorten it, and a copy nudged by 0.1 to 0.6 % is found.
3. Energy: a machine's power fits the flow and pressure, heat or current its own sensors show; the year fits
   published plants.
4. Joints: two machines on one pipe, duct or busbar show the same flow, temperature, pressure or current there.
5. Counters: rejects counted over the year fit the rejects a minute, and the scales' counters what they weigh.

Each has a fault planted to prove that it finds one. What a check can't see is printed too."""

import csv
import math
import sys
from collections import defaultdict
from collections.abc import Iterator
from functools import cache
from pathlib import Path

import balances
import design
import material
import rooms
import work

ROOT = Path(__file__).resolve().parent
NEAR = 0.10  # of a range's width: two ranges whose ends are nearer than this are alike (the lead, 2027-01-02)
NUDGE = 0.007  # of the value: nor is a narrow range another's own because someone moved it by half a per cent
ALIKE = 0.75  # of the sensors that can differ: from here on, a machine is a copy of its twin
Ranges = dict[str, dict[str, tuple[float, float]]]


def table(name: str) -> list[dict[str, str]]:
    with (ROOT / name).open() as f:
        return list(csv.DictReader(f))


@cache
def sensors() -> dict[str, dict[str, dict[str, str]]]:
    out: dict[str, dict[str, dict[str, str]]] = defaultdict(dict)
    for row in table("sensors.csv"):
        out[row["machine"]][row["tag"].split(".")[1]] = row
    return out


def span(machine: str, key: str) -> tuple[float, float]:
    row = sensors()[machine][key]
    return float(row["normal_low"]), float(row["normal_high"])


def total(key: str) -> bool:
    """A yearly counter: two machines that share the work evenly must count alike."""
    return key in ("total", "energy", "sprayed") or key.endswith("_total")


def comparable() -> dict[str, Ranges]:
    """By type and machine, every range but those of states and counts of none (on or off, a position, the weather)."""
    out: dict[str, Ranges] = defaultdict(dict)
    for machine, rows in sensors().items():
        out[kind_of(machine)][machine] = {k: span(machine, k) for k, r in rows.items() if r["own_range_by"] != "same"}
    return out


def near(a: tuple[float, float], b: tuple[float, float]) -> bool:
    width = max(a[1] - a[0], b[1] - b[0])
    return all(abs(x - y) <= max(NEAR * width, NUDGE * abs(x)) for x, y in zip(a, b, strict=True))


def alike(a: dict[str, tuple[float, float]], b: dict[str, tuple[float, float]]) -> float:
    keys = a.keys() & b.keys()
    return sum(near(a[k], b[k]) for k in keys) / len(keys) if keys else 0.0


def copies(types: dict[str, Ranges]) -> list[tuple[str, str, str, float, int]]:
    out = []
    for code, group in types.items():
        names = list(group)
        for i, one in enumerate(names):
            for other in names[:i]:
                share = alike(group[one], group[other])
                if share >= ALIKE:
                    out.append((code, other, one, share, len(group[one])))
    return out


def alike_rows() -> list[dict[str, str]]:
    """Every pair that is alike, and what sets the two apart all the same."""
    about = {r["machine"]: r for r in table("equipment.csv")}
    types = comparable()
    out = []
    for code, one, other, share, n in copies(types):
        a, b = types[code][one], types[code][other]
        out.append(
            {
                "type": code,
                "machine": other,
                "like": one,
                "share_of_ranges": f"{share:.2f}",
                "ranges": str(n),
                "alike": " ".join(k for k in a if near(a[k], b[k])),
                "apart": " ".join(k for k in a if not near(a[k], b[k])),
                "built": f"{about[other]['built']} and {about[one]['built']}",
                "condition": f"{about[other]['condition']} and {about[one]['condition']}",
            }
        )
    return out


def twins() -> Iterator[str]:
    """Pairs that `alike.csv` doesn't name, and names there that aren't alike any more."""
    listed = {(r["like"], r["machine"]) for r in table("alike.csv")}
    found = {(r["like"], r["machine"]) for r in alike_rows()}
    yield from (f"{b} is {a} again, and alike.csv doesn't say so" for a, b in sorted(found - listed))
    yield from (f"alike.csv names {b} and {a}, which aren't alike" for a, b in sorted(listed - found))


def planted_copies() -> Iterator[str]:
    """A copy of each type's first machine, each end moved by 0.1, 0.3 and 0.6 %."""
    for code, group in comparable().items():
        first = next(iter(group))
        if not group[first]:
            continue
        for nudge in (0.001, 0.003, 0.006):
            for sign in (1, -1):
                copy = {k: (a * (1 + sign * nudge), b * (1 + sign * nudge)) for k, (a, b) in group[first].items()}
                if alike(group[first], copy) < ALIKE:
                    yield f"{code}: a copy of {first} nudged by {sign * nudge:+.1%} isn't found"


@cache
def kinds() -> dict[str, str]:
    return {r["machine"]: r["type"] for r in table("equipment.csv")}


def kind_of(machine: str) -> str:
    return kinds()[machine]


@cache
def hours() -> dict[str, dict[str, str]]:
    return {r["machine"]: r for r in table("machine-work.csv")}


def materials(change: dict[str, float] | None = None) -> list[dict[str, str]]:
    """The hand-overs, with some counters' readings multiplied."""
    c = dict(material.counters())
    for tag, k in (change or {}).items():
        c[tag] *= k
    return [r for r in material.stages(c) if r["closes"] != "yes"]


def material_faults() -> tuple[list[str], list[str]]:
    """Counters whose reading may be 3 % off, or missing, without any hand-over failing."""
    off, gone = ([tag for tag in material.counters() if not materials({tag: k})] for k in (0.97, 0.0))
    return off, gone


# A counter of a year and the sensor that shows the same flow as it goes: how much of the one is a unit of the other.
FLOWS = (
    ("BLR", "steam_total", "steam_flow", 1.0),  # t, t/h
    ("BLR", "gas_total", "gas_flow", 1.0),
    ("GAS", "total", "flow", 1.0),
    ("ACP", "air_total", "flow", 60.0),  # m3, m3/min
    ("PWG", "total", "ro2_perm_f", 1.0),
    ("ETP", "total", "out_flow", 1.0),
    ("WMT", "total", "flow", 1.0),
    ("VIS", "total", "rate", 1.0),
    ("VIS", "rejected_total", "rejects", 60.0),
    ("TPR", "total", "output", 1.0),
    ("TPR", "rejected_total", "rejected", 60.0),
    ("MDT", "total", "rejects", 60.0),
    ("BLI", "total", "good", 60.0),
    ("BLI", "rejected_total", "rejected", 60.0),
    ("CRT", "total", "good", 60.0),
    ("LDS", "total", "flow", 0.06),  # kg, g/min
    ("LIW", "total", "flow", 1.0),
    ("MVM", "energy", "power", 1.0),
    ("EMT", "energy", "power", 1.0),
)


def flows(wrong: float = 1.0) -> Iterator[str]:
    """A counter's year over the machine's hours is a mean its own flow sensor must be able to show. `wrong` is a fault
    planted in the counter."""
    for code, counter, flow, unit in FLOWS:
        for machine in (m for m, c in kinds().items() if c == code and counter in sensors()[m]):
            working = float(hours()[machine]["hours_working"]) if machine in hours() else work.YEAR
            mean = float(sensors()[machine][counter]["normal_high"]) * wrong / working / unit
            low, high = span(machine, flow)
            if not low <= mean <= high:
                yield f"{machine}: {counter} over {working:.0f} h is {mean:.4g}, its {flow} shows {low:g} to {high:g}"


def steam_air(t: float, rh: float) -> float:
    """g of water in a kg of air."""
    return balances.sat(t) * rh / 100


def middle(machine: str, key: str) -> float:
    return sum(span(machine, key)) / 2


def physics() -> Iterator[tuple[str, str, float, float, float]]:
    """Machine, what, one way to know it, another way, and how far apart they may be as a factor: each way uses other
    sensors than the register was made from."""
    for machine, rows in sensors().items():
        kw = {k: middle(machine, k) / work.AMPS for k, r in rows.items() if r["unit"] == "A"}
        code = machine.split("-")[0]
        if code in ("CHP", "CWP", "SCP"):  # flow x head, 55 to 80 % of it useful
            head = middle(machine, "discharge") - middle(machine, "suction")
            yield (
                machine,
                "kW: flow x head / 0.68, and its current",
                middle(machine, "flow") * head / 36 / 0.68,
                kw["current"],
                1.35,
            )
        if code == "HW":
            head = middle(machine, "flow") * middle(machine, "dp") / 36 / 0.45
            yield machine, "kW: flow x head / 0.45, and its current", head, kw["pump_current"], 1.4
        if code == "DC":  # duct, filter and fan
            rise = -middle(machine, "duct_pressure") / 10 + middle(machine, "filter_dp") / 1000
            yield (
                machine,
                "kW: airflow x pressure / 0.6, and its current",
                middle(machine, "airflow") / 3600 * rise / 0.6,
                kw["fan_current"],
                1.35,
            )
        if code == "AHU":  # filters, coils and silencers (300 Pa, assumed) and the duct; the return fan is apart
            rise = sum(middle(machine, k) for k in ("g4_dp", "f9_dp", "duct_pressure")) + 300
            rise += middle(machine, "hepa_dp") if "hepa_dp" in rows else 0
            yield (
                machine,
                "kW: airflow x pressure / 0.6, and its current",
                middle(machine, "supply_flow") / 3.6e6 * rise / 0.6,
                kw["fan_current"],
                1.4,
            )
        if code == "CH":
            cold = middle(machine, "chw_flow") * 1.163 * (middle(machine, "chw_return") - middle(machine, "chw_supply"))
            yield (
                machine,
                "kW of cooling for each kW: water side over current, and published (N135)",
                cold / kw["current"],
                5.5,
                1.45,
            )
            water = middle(f"CWP-{machine[-2:]}", "flow") * 1.163
            given = water * (middle(machine, "cw_out") - middle(machine, "cw_in"))
            yield (
                machine,
                "kW its condenser gives off: on the water, and the cold and the power",
                given,
                cold + kw["current"],
                1.35,
            )
            mean = float(rows["cooling_total"]["normal_high"]) * 1000 / float(hours()[machine]["hours_working"])
            yield machine, "kW of cooling: its counter over its hours, and flow x difference", mean, cold, 1.5
        if code == "AC":
            yield (
                machine,
                "kW per m3/min at its most, and 6.0 (N121)",
                span(machine, "current")[1] / work.AMPS / span(machine, "flow")[1],
                6.0,
                1.25,
            )
        if code == "BO":  # Siegert's formula for natural gas: what goes up the chimney
            lost = (middle(machine, "stack_temp") - 20) * (0.66 / (21 - middle(machine, "o2")) + 0.009) / 100
            made = span(machine, "steam_flow")[1] * work.STEAM_KWH
            used = span(machine, "gas_flow")[1] * balances.GAS_KWH / 1.11  # to the lower heating value
            yield (
                machine,
                "efficiency on the lower heating value: steam over gas, and the chimney's",
                made / used,
                1 - lost - 0.03,
                1.08,
            )
        if machine.endswith("-FBD"):  # water let go by the granules, and carried off by the air
            n = int(machine[1])
            for m in design.LINES[n]:
                wet = m.solution * (1 - m.solids / 100) if m.solids > 1 else m.solution * (1 - m.solids)
                out = steam_air(at(machine, "outlet_temp", m.name), at(machine, "outlet_rh", m.name)) - middle(
                    machine, "inlet_rh"
                )
                carried = at(machine, "inlet_flow", m.name) * balances.AIR * out / 1000
                yield (
                    f"{machine}, {m.name}",
                    "kg/h of water: the binder's, and what the air carries",
                    wet,
                    carried,
                    1.45,
                )
        if code == "CP":
            made = design.PANS[int(machine[-1])][1]
            wet = middle(machine, "spray_rate") * 0.06 * (1 - middle(machine.replace("CP", "CS"), "solids") / 100)
            out = steam_air(middle(machine, "exhaust_temp"), middle(machine, "exhaust_rh")) - middle(
                machine, "inlet_hum"
            )
            yield (
                machine,
                f"kg/h of water ({len(made)} products): sprayed, and what the air carries",
                wet,
                middle(machine, "inlet_flow") * balances.AIR * out / 1000,
                1.45,
            )


def joined() -> Iterator[tuple[str, float, float, float]]:
    """What both sides of a joint show: what, one side, the other, and how far apart they may be, in the unit."""
    rows = sensors()

    def ends(
        what: str, a: tuple[str, str], b: tuple[str, str], off: float
    ) -> Iterator[tuple[str, float, float, float]]:
        for end, x, y in zip(("lowest", "highest"), span(*a), span(*b), strict=True):
            yield f"{what}, {end}: {a[0]} {a[1]} and {b[0]} {b[1]}", x, y, off

    for i in (1, 2, 3):
        chiller, tower = f"CH-{i:02}", f"CT-{i:02}"
        yield from ends("chilled water, m3/h", (f"CHP-{i:02}", "flow"), (chiller, "chw_flow"), 12)
        yield from ends("tower water to the chiller, degC", (tower, "basin"), (chiller, "cw_in"), 0.8)
        yield from ends("tower water back, degC", (chiller, "cw_out"), (tower, "return"), 0.8)
        board, supply = f"MS-{i:02}", f"TR-{i:02}"
        for end in (0, 1):
            kva = span(supply, "load")[end]
            amps = sum(span(board, f"i_l{k}")[end] for k in (1, 2, 3)) / 3
            yield f"{supply} and {board}, kVA at its {'highest' if end else 'lowest'}", kva, amps * 0.6928, 0.06 * kva
            bank = span(board, "power")[end]
            yield f"{board}, kW and A", bank, amps * 0.6928 * 0.96, 0.06 * bank
        reactive, steps = span(f"CB-{i:02}", "kvar")[1], span(f"CB-{i:02}", "stages")[1]
        yield f"CB-{i:02}, kvar and stages of 50", reactive, steps * 50, 50
    for end in (0, 1):
        boards = sum(span(f"MS-{i:02}", "power")[end] for i in (1, 2, 3))
        main = span("MV-01", "power")[end]  # boards seldom have their highest quarter of an hour together
        yield f"the boards and the supply, kW, {'highest' if end else 'lowest'}", boards, main, 0.25 * main
    for m in rows:
        code = kind_of(m)
        if code == "FBD":
            dew = [balances.sat(v) for v in span(m.replace("FBD", "DAH"), "dew")]
            for end, x, y in zip(("driest", "wettest"), dew, span(m, "inlet_rh"), strict=True):
                yield f"{m}, g/kg in its air, {end}: the dew point's, and its own", x, y, 1.0
        if code == "AHU":
            for end in (0, 1):  # the fan warms the air by 1 to 3 K, and a probe may be half a degree off
                heated = span(m, "heat_temp")[end] + 1.9
                yield (
                    f"{m}, degC: its supply, and its heater with the fan's 1.9 K",
                    span(m, "supply_temp")[end],
                    heated,
                    0.9,
                )
            yield (
                f"{m}, degC after its heater, no colder than after its cooler",
                *(
                    max(span(m, "cool_temp")[0], span(m, "heat_temp")[0]),
                    span(m, "heat_temp")[0],
                ),
                0.5,
            )
        if code == "RFL":
            pump = span(f"{m[:2]}-VP1", "vacuum")[1]
            yield f"{m}, mbar: 80 to 100 % of its pump's", span(m, "vacuum")[1], 0.9 * pump, 0.1 * pump
    of = defaultdict(list)
    for r in rooms.rooms():
        of[r.ahu].append((span(r.tag, "temp"), span(r.tag, "rh"), r.supply))
    for unit, mine in of.items():
        size = sum(s for *_, s in mine)
        for end, name in ((0, "lowest"), (1, "highest")):
            for k, key, off in ((0, "return_temp", 1.2), (1, "return_rh", 4)):
                mean = sum(x[k][end] * x[2] for x in mine) / size
                yield f"{unit}, {key}, {name}: its rooms' and its own", mean, span(unit, key)[end], off
    low, high = (f([span(f"AC-{i:02}", "after_temp")[e] for i in (1, 2, 3)]) for e, f in ((0, min), (1, max)))
    for m in ("AD-01", "AD-02"):
        yield f"{m}, degC: the coldest compressor air, and its inlet", low, span(m, "inlet_temp")[0], 2
        yield f"{m}, degC: the hottest compressor air, and its inlet", high, span(m, "inlet_temp")[1], 2
    for end in (0, 1):
        for m in ("AR-01", "AR-02"):
            yield f"{m}, bar lost to the farthest point", span(m, "pressure")[end] - 0.12, span(m, "far_p")[end], 0.11
        for m in ("LO-01", "LO-02"):
            yield f"{m}, K from supply to return", span(m, "return_temp")[end], span(m, "supply_temp")[end] + 0.4, 0.5


@cache
def setpoints() -> dict[tuple[str, str, str], tuple[float, float]]:
    return {
        (r["machine"], r["sensor"], r["medicine"]): (float(r["normal_low"]), float(r["normal_high"]))
        for r in table("setpoints.csv")
    }


def at(machine: str, key: str, medicine: str) -> float:
    """The middle of a sensor's range while the machine makes a medicine."""
    return sum(setpoints().get((machine, key, medicine), span(machine, key))) / 2


def year(tag: str) -> float:
    machine = next(m for m in sensors() if m.lower().replace("-", "") == tag.split(".")[0])
    return float(sensors()[machine][tag.split(".")[1]]["normal_high"])


def sums() -> Iterator[tuple[str, float, float, float]]:
    """A main meter, what is behind it, and how much of the one may be missing in the other."""
    meters = {m: float(r["energy"]["normal_high"]) for m, r in sensors().items() if m.startswith("EM-")}
    yield (
        "electricity: the sub-meters, and the main less 1.4 % lost in the transformers",
        sum(meters.values()),
        year("mv01.energy") / 1.014,
        0.003,
    )
    fed: dict[str, float] = defaultdict(float)
    for row in hours().values():
        fed[row["meter"]] += float(row["mwh_a_year"]) * 1000
    for meter, kwh in meters.items():
        yield f"{meter}: its machines, and the meter", fed[meter], kwh, 0.006
    yield (
        "town water: the sub-meters, and the main",
        sum(year(f"wm{i:02}.total") for i in range(2, 7)),
        year("wm01.total"),
        0.035,
    )
    yield (
        "gas: the two boilers, and the station",
        year("bo01.gas_total") + year("bo02.gas_total"),
        year("gs01.total"),
        0.01,
    )
    out = year("et01.total") + work.tower_loss()
    yield "water: effluent and what the towers evaporate, and the main", out, year("wm01.total"), 0.15


def published() -> Iterator[tuple[str, float, float, float]]:
    """What the whole year comes to, and the range published plants give."""
    kwh = year("mv01.energy")
    kg = sum(year(f"p{p}bli.total") * m.blister * m.coated / 1e6 for p, m in design.PACKING.items())
    area = sum(r.area for r in rooms.rooms()) + sum(n * a for _, n, a, *_ in rooms.OTHER)
    yield "electricity, kWh a kg of tablets (N97: 10.3, sd 8.0)", kwh / kg, 2.3, 18.3
    yield "electricity, kWh a m2 (US tablet plants)", kwh / area, 218, 1860
    yield "gas, kWh a m2 (US tablet plants)", year("gs01.total") * balances.GAS_KWH / area, 359, 2243
    pumps = [f"{x}-{i:02}" for x in ("CHP", "CWP", "SCP", "CT", "CH") for i in (1, 2, 3)]
    used = sum(float(hours()[m]["mwh_a_year"]) for m in pumps)
    yield (
        "chilled water plant, cooling for each kWh (N135: 3.69 to 5.45)",
        sum(year(f"ch{i:02}.cooling_total") for i in (1, 2, 3)) / used,
        3.69,
        5.45,
    )
    air = sum(
        float(hours()[m]["mwh_a_year"])
        for m in hours()
        if m.startswith(("AHU", "DC-", "DH", "CH", "CWP", "SCP", "CT", "XF"))
    )
    yield "air and its cooling, share of the electricity (N106: about 65 %)", air * 1000 / kwh, 0.4, 0.75


def missed() -> Iterator[str]:
    """Faults planted on purpose that no check finds."""
    yield from planted_copies()
    big = [f"l{n}tpr.total" for n in design.LINES] + [f"vi{i:02}.total" for i in (1, 2)]
    big += [f"th{i:02}.total" for i in design.PANS] + ["fs01.total", "fs02.total"]
    big += [f"p{i}{x}.total" for i in design.PACKING for x in ("bli", "crt", "cpk")] + ["lb01.total", "lb02.total"]
    yield from (f"{tag}: 3 % missing isn't found" for tag in big if not materials({tag: 0.97}))
    if not materials({"bc02.total": 0.8}):  # the burned waste is a fortieth of the powder
        yield "bc02.total: a fifth missing isn't found"
    many = sum(1 for m in sensors() for code, counter, *_ in FLOWS if counter in sensors()[m] and code == kind_of(m))
    found = len(list(flows(20)))
    if found < many:
        yield f"flows: a counter 20 times too high is found on {found} of {many}"
    for m, what, a, b, k in physics():
        if 1 / k <= 2.5 * a / b <= k:
            yield f"{m}: {what}: 2.5 times too much isn't found"
    unseen = [what for what, a, b, off in joined() if abs(a - 1.5 * b) <= off or abs(a - b / 1.5) <= off]
    yield from (f"joint {what}: one side half as much again isn't found" for what in unseen)
    for what, a, b, k in sums():
        if abs(0.8 * a / b - 1) <= k:
            yield f"{what}: a fifth missing isn't found"


def counters() -> Iterator[str]:
    """A yearly counter starts at zero, grows and has no alarm limit."""
    for machine, rows in sensors().items():
        for key, r in rows.items():
            if total(key) and "in the batch" not in r["what"]:
                low, high = span(machine, key)
                if low or not high or r["limit_low"] or r["limit_high"]:
                    yield f"{machine} {key}: a counter from {low:g} to {high:g}, limit {r['limit_high'] or 'none'}"


def findings() -> list[str]:
    out = [*twins(), *missed(), *flows(), *counters()]
    out += [
        f"{r['hand_over']}: {r['difference_percent']} % apart, {r['allowed_percent']} % allowed" for r in materials()
    ]
    out += [f"{m}: {what}: {a:.3g} and {b:.3g}" for m, what, a, b, k in physics() if not 1 / k <= a / b <= k]
    out += [f"{what}: {a:.4g} and {b:.4g}, {off:.3g} apart allowed" for what, a, b, off in joined() if abs(a - b) > off]
    out += [f"{what}: {a:,.0f} and {b:,.0f}" for what, a, b, k in sums() if abs(a / b - 1) > k]
    out += [f"{what}: {v:.3g} is outside {a:g} to {b:g}" for what, v, a, b in published() if not a <= v <= b]
    return out


def main() -> None:
    if "--write" in sys.argv:
        rows = alike_rows()
        with (ROOT / "alike.csv").open("w", newline="") as f:
            writer = csv.DictWriter(f, list(rows[0]), lineterminator="\n")
            writer.writeheader()
            writer.writerows(rows)
    found = findings()
    print(f"{len(found)} findings", *found, sep="\n")
    away, gone = material_faults()
    total_ = len(material.counters())
    print(f"material: 3 % missing from a counter goes unnoticed for {len(away)} of {total_}: {' '.join(away)}")
    print(f"material: a counter that stands still goes unnoticed for {len(gone)} of {total_}: {' '.join(gone)}")
    for what, v, a, b in published():
        print(f"{what}: {v:.3g}, published {a:g} to {b:g}")
    apart = sorted(math.exp(abs(math.log(a / b))) for _, _, a, b, _ in physics())
    blind = [
        f"{m} ({what})" for m, what, a, b, k in physics() if 1 / k <= 1.6 * a / b <= k or 1 / k <= a / b / 1.6 <= k
    ]
    print(f"physics: {len(apart)} comparisons, half within {apart[len(apart) // 2]:.2f}, the worst {apart[-1]:.2f}")
    joints = list(joined())
    unseen = [what for what, a, b, off in joints if abs(a - 1.1 * b) <= off and abs(a - b / 1.1) <= off]
    print(f"joints: {len(joints)} comparisons; one side 10 % wrong goes unnoticed for {len(unseen)}")
    print(f"physics: a machine 1.6 times too strong or too weak goes unnoticed for {len(blind)}: {'; '.join(blind)}")
    near_by: dict[str, list[int]] = defaultdict(lambda: [0, 0])
    for group in comparable().values():
        names = list(group)
        for i, one in enumerate(names):
            for other in names[:i]:
                for k in group[one].keys() & group[other].keys():
                    n = near_by[sensors()[one][k]["own_range_by"]]
                    n[0] += near(group[one][k], group[other][k])
                    n[1] += 1
    print(
        "twins: pairs of ranges within 10 %, by rule:",
        ", ".join(f"{r} {a / b:.0%}" for r, (a, b) in sorted(near_by.items())),
    )
    pairs = defaultdict(int)
    for r in table("alike.csv"):
        pairs[r["type"]] += 1
    all_ = sum(len(g) * (len(g) - 1) // 2 for g in comparable().values())
    print(f"twins: {sum(pairs.values())} of {all_} pairs alike:", ", ".join(f"{k} {v}" for k, v in pairs.items()))
    if found:
        sys.exit(1)


if __name__ == "__main__":
    main()
