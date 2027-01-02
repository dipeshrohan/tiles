"""The year's electricity, steam, gas, compressed air and water, machine by machine, from what each one does.

A machine's use is its own power, worked out from the flow, pressure, heat or powder it handles, times its own hours;
never its nameplate. A meter reads the sum of the machines it feeds (`machine-work.csv` names them). Rates and hours
that no balance gives are assumed and say so. `checks.py` compares each power with the same machine's motor current in
`sensors.csv`, which comes from another place, and the whole with published figures."""

from collections.abc import Iterator
from dataclasses import dataclass
from functools import cache
from pathlib import Path

import balances
import controls
import design
import fleet
import material
import rooms

ROOT = Path(__file__).resolve().parent
YEAR = 8760.0
TON = 3.517  # kW of cooling
COP = TON / 0.6  # 0.6 kW a ton (assumed; makers claim 0.48 to 0.52 at best, E14)
STEAM_KWH = 2050 / 3.6  # kWh a tonne at 7.7 bar
SEE_RATE = {"vi01": 560_000 * 0.85, "vi02": 420_000 * 0.85}  # tablets/h on average (assumed: types/5-coating.txt)
PRESS_KW, PRESS_KW_KN = 2.0, 0.35  # a press's main drive: kW at no force, and for each kN of it (assumed)
PUMP, DRIVE = 0.75, 0.92  # efficiencies, assumed
# How much of the year's work each of a group carries: one leads, the others help or stand by (assumed).
BOILER_ON = (0.95, 0.45)  # of the year, hot and ready
BOILERS, CHILLERS, COMPRESSORS, GENERATORS = (0.68, 0.32), (0.5, 0.34, 0.16), (0.55, 0.33, 0.12), (0.6, 0.4)


@dataclass(frozen=True)
class Work:
    machine: str
    meter: str
    hours: float  # working
    kw: float  # while it works
    still: float  # kW while it waits
    waits: float  # hours
    how: str
    top: float = 0.0  # kW while it makes its heaviest product

    @property
    def mwh(self) -> float:
        return (self.hours * self.kw + self.waits * self.still) / 1000


@cache
def tags() -> dict[str, list[str]]:
    import build

    out: dict[str, list[str]] = {}
    for line in (ROOT / "machines.txt").read_text().splitlines():
        if line.strip() and not line.startswith(("#", "event")):
            code, names, *_ = (x.strip() for x in line.split("|"))
            out.setdefault(code, []).extend(
                t for e in names.split(";") for t in build.expand(e.strip().partition("=")[0])
            )
    return out


@cache
def busy() -> dict[str, float]:
    """How hard each machine works beside its twins, 0 to 1: its power while it works, where the twins' own work makes
    that differ by more than 15 %; a machine that isn't here has twins that work alike, or takes no power."""
    of = {w.machine: w.kw for w in electricity()}
    out: dict[str, float] = {}
    for group in tags().values():
        kw = [of[t] for t in group if t in of]
        if len(kw) > 1 and max(kw) > 1.15 * min(kw):
            out |= {t: (of[t] - min(kw)) / (max(kw) - min(kw)) for t in group if t in of}
    return out


@cache
def place_of() -> dict[str, tuple[str, int]]:
    """Each machine's type and its number among its twins."""
    return {tag: (code, i) for code, group in tags().items() for i, tag in enumerate(group)}


def own(machine: str) -> float:
    """A machine's own losses beside its twins': 6 % either way (assumed), and what its traits do to its motor."""
    code, i = place_of().get(machine, ("", 0))
    return (1 + 0.12 * (fleet.chance(machine, "losses") - 0.5)) * fleet.pull(machine, code, i)


AMPS = 1.7  # A per kW at 400 V, power factor 0.85
IDLE_AMPS = 3.2  # A per kW of a motor that turns without load, power factor 0.45
AMPS_ONE, ON, CHAMBERS = 5.1, 0.45, ("STB", "STC", "STD")  # A per kW on one phase; the share of time they cool
# The part of a machine's power its named motor takes, or that motor's own kW (the machine heats too); assumed.
MOTOR: dict[tuple[str, str], float | tuple[float]] = {
    ("CLD", "comp_current"): 0.8, ("BLI", "main_current"): (6.4,), ("CRT", "main_current"): (3.0,),
    ("BND", "current"): (1.5,), ("CPK", "current"): 0.9, ("DHU", "process_current"): 0.72,
    ("DHU", "react_current"): 0.28, ("ETP", "blower_current"): 0.73, ("PWG", "hp_current"): 0.45,
    ("IBW", "pump_current"): 0.54, ("PNW", "pump_current"): 0.75, ("CRU", "current"): 0.8, ("ACP", "current"): 0.93,
    ("STB", "comp_current"): 0.6, ("STC", "comp_current"): 0.6, ("STD", "comp_current"): 0.5,
    ("SWR", "current"): 0.8,
}  # fmt: skip


def motor(machine: str, key: str, idle: bool) -> tuple[float, float, str]:
    """The current of a machine's motor, A, lowest and highest: from its own power, and from rest if it starts and
    stops between readings."""
    w, code = on()[machine], place_of()[machine][0]
    part = MOTOR.get((code, key), 1.0)
    k = part[0] * own(machine) / w.kw if isinstance(part, tuple) else part
    low = 0.0 if idle else w.kw * k * AMPS * (0.6 if w.top > 1.3 * w.kw else 0.86)
    if code == "ACP":  # it keeps turning when no air is asked for
        low = w.still * k * IDLE_AMPS
    one = AMPS_ONE / AMPS / ON if code in CHAMBERS else 1.0
    return low * one, w.top * k * AMPS * 1.08 * one, f"{w.kw * k:.2g} kW on average: {w.how}"


@cache
def on() -> dict[str, Work]:
    return {w.machine: w for w in electricity()}


def metres(machine: str) -> float:
    """A conveyor's length: 4 to 13 m, as the building asks (assumed)."""
    return 4 + 9 * fleet.chance(machine, "metres")


def pump(m3_h: float, bar: float, efficiency: float = PUMP * DRIVE) -> float:
    return m3_h / 3600 * bar * 100 / efficiency


def fan(m3_h: float, kpa: float) -> float:
    return m3_h / 3600 * kpa / 0.6


def line(n: int, m: design.Medicine) -> Iterator[tuple[str, float, float, str]]:
    """A line's machines while it makes a medicine: kW working and waiting, and how it was worked out."""
    yield (
        f"L{n}-TPR",
        PRESS_KW + PRESS_KW_KN * m.force + 1.0,
        0.8,
        "the turret, more with the force, and 1 kW of feeders and cabinet (assumed)",
    )
    yield f"L{n}-DLM", 0.45 + 0.008 * m.total, 0.05, "a small mill's motor at part load (assumed)"
    for i in (1, 2):
        yield f"L{n}-BL{i}", 0.35 + 0.004 * m.total, 0.05, "50 s of powder turned (assumed)"
    yield f"L{n}-VP1", 2.4 + m.total * 0.006, 0.3, "the refills' vacuum, more with more powder (assumed)"
    for i, part in enumerate(design.feeders(n), 1):
        kg = design.feeder_flow(m, part)
        if kg:
            yield f"L{n}-FD{i}", 0.06 + kg * 0.001, 0.03, "its screw, agitator and controller (assumed)"
    for code, kw, still, how in (
        ("DDS", 0.55, 0.0, "a vibrating lifter (assumed)"),
        ("MDT", 0.1, 0.05, "a coil and its electronics (assumed)"),
        ("IPT", 0.25, 0.1, "a tablet tester (assumed)"),
        ("NIR", 0.15, 0.15, "a lamp and a detector, always warm (assumed)"),
        ("LNC", 0.9, 0.9, "controllers, drives' electronics and screens, never off (assumed)"),
        ("EXP", 0.1, 0.1, "always on (assumed)"),
    ):
        yield f"L{n}-{code}", kw, still, how
    if design.is_wet(n):
        yield (
            f"L{n}-TSG",
            m.sme * m.granules / 0.85 + 1.5,
            0.3,
            "its specific energy x its granules, and 1.5 kW of gear and cooling",
        )
        yield f"L{n}-DAH", fan(m.dryer_air, 8), 0.2, "its own dryer air against 8 kPa (assumed), 60 %"
        yield f"L{n}-DGM", 0.7 + m.granules * 0.012, 0.05, "milling its granules (assumed 12 Wh/kg)"
        yield f"L{n}-VP2", 2.6 + m.granules * 0.006, 0.3, "the granules' vacuum (assumed)"
        yield f"L{n}-LD1", 0.25, 0.05, "two small pumps (assumed)"
        yield f"L{n}-BSV", 0.7, 0.0, "a stirrer, four hours a vessel (assumed)"
        yield f"L{n}-NIM", 0.15, 0.15, "a lamp and a detector (assumed)"


@cache
def climate() -> tuple[tuple[float, float], ...]:
    """Each half of a month's hours, the cool one and the warm one: degC and g/kg. The moisture hardly changes in a
    day, so both have the month's mean (assumed)."""
    out = []
    for low, high, rh in balances.LISBON:
        w = balances.sat((low + high) / 2) * rh / 100
        out += [(low + (high - low) / 4, w), (high - (high - low) / 4, w)]
    return tuple(out)


def coil(flow: float, fresh: float, t: float, w: float) -> tuple[float, float, bool]:
    """What one air handling unit asks for with this air outside: kW of cold, kW of heat, and whether it dries."""
    b = balances
    mixed_t = (fresh * t + (flow - fresh) * b.ROOM_T) / flow
    mixed_w = (fresh * w + (flow - fresh) * b.ROOM_W) / flow
    kg_s = flow / 3600 * b.AIR
    if mixed_w > b.sat(b.COIL_T) * 0.98:  # moist: all of it down to the coil's temperature, half warmed again
        cold = kg_s * max(0.0, b.heat(mixed_t, mixed_w) - b.heat(b.COIL_T, b.sat(b.COIL_T)))
        return cold, kg_s * b.CP * (b.SUPPLY_T - b.COIL_T) * 0.5, True
    if mixed_t > b.SUPPLY_T:
        return kg_s * b.CP * (mixed_t - b.SUPPLY_T), 0.0, False
    return 0.0, kg_s * b.CP * (b.SUPPLY_T - mixed_t), False


@cache
def heat() -> dict[str, float]:
    """kWh a year of cooling and steam, each month's outdoor air over the plant's own flows."""
    b = balances
    out = dict.fromkeys(
        ("coils", "reheat", "winter", "process cooling", "drying", "coating", "desiccant", "washing", "offices"), 0.0
    )
    part = YEAR / 24
    dryers = {m: 0.0 for m in design.MEDICINES}
    for n in design.wet_lines():
        for m in design.LINES[n]:
            dryers[m] += design.line_tablets(n)[m.name] / m.rate
    coat = {p: 2680 * load / 140 for p, (load, _) in design.PANS.items()}
    for t, w in climate():
        for _, flow, fresh in b.ahus().values():
            cold_kw, warm_kw, dry = coil(flow, fresh, t, w)
            out["coils"] += cold_kw * part
            out["reheat" if dry else "winter"] += warm_kw * part
        cold = max(0.0, b.heat(t, w) - b.heat(9, min(w, b.sat(9))))
        for m, h in dryers.items():
            out["process cooling"] += m.dryer_air / 3600 * b.AIR * cold * h / 24
            out["drying"] += m.dryer_air / 3600 * b.AIR * b.CP * (m.dry_in - min(t, 9)) * h / 24
        for p, flow in coat.items():
            h = pan_hours(p) / 24
            out["process cooling"] += flow / 3600 * b.AIR * cold * h
            out["coating"] += flow / 3600 * b.AIR * b.CP * (62 - min(t, 9)) * h
    out["machines"] = 190 * 0.6 * 6500  # the design day's machines and loops, 60 % of it, as they run (assumed)
    out["desiccant"] = 3700 / 3600 * b.AIR * b.CP * 97 * dry_hours()
    out["washing"] = washing_water() * 0.6 * b.WATER * 60 / 3.6
    out["offices"] = 60 * YEAR * 0.4  # 150 kW at most (assumed)
    return out


def loads_a_pan(p: int) -> float:
    """Loads a year of a pan."""
    return material.counters()[f"th{p:02}.total"] / design.PANS[p][0]


def pan_hours(p: int) -> float:
    return loads_a_pan(p) * (design.COAT_CYCLE_H - 1.3)  # the air is off while it is loaded, emptied and washed


def dry_hours() -> float:
    """Hours the four dehumidifiers run, together: the process air they dry over 11,500 m3/h each, one all year."""
    air = sum(
        design.line_tablets(n)[m.name] / m.rate * m.dryer_air for n in design.wet_lines() for m in design.LINES[n]
    )
    air += sum(pan_hours(p) * 2680 * load / 140 for p, (load, _) in design.PANS.items())
    return air / 11500 + YEAR * 0.6


@cache
def steam() -> dict[str, float]:
    """Tonnes a year by user, as it leaves the boilers."""
    h = heat()
    users = {
        "air handling": h["reheat"] + h["winter"],
        "dryers": h["drying"],
        "coaters": h["coating"],
        "dehumidifiers": h["desiccant"],
        "washing": h["washing"],
        "laboratory and offices": h["offices"],
    }
    out = {k: v / STEAM_KWH for k, v in users.items()}
    out["deaerator and losses"] = sum(out.values()) * 0.15
    return out


@cache
def gas() -> dict[str, float]:
    """m3 a year of each boiler: one leads, the other helps on cold and busy days (assumed)."""
    each = sum(steam().values()) * STEAM_KWH / balances.BOILER / balances.GAS_KWH
    return {f"BO-{i:02}": each * share for i, share in enumerate(BOILERS, 1)}


@cache
def air() -> dict[str, float]:
    """Compressed air, m3 a year, by user: each one's rate (balances.csv) over its own hours."""
    lines = sum(design.line_running_hours(n) for n in design.LINES)
    wet = sum(design.line_running_hours(n) for n in design.wet_lines())
    pack = sum(pack_hours(p) for p in design.PACKING)
    pans = sum(pan_hours(p) for p in design.PANS)
    hours = {"lines": lines, "wet": wet, "packing": pack, "pans": pans, "half": YEAR * 0.5, "inspection": see_hours()}
    hours["dust"] = sum(dust_hours(i) for i in range(1, 12))
    out = {name: each * 60 * hours[by] for name, _, each, _, _, by in balances.AIR_USERS}
    out["leaks"] = balances.LEAK_M3_MIN * 60 * YEAR  # day and night, whoever works
    out["purge of the dryers"] = sum(out.values()) * 0.14 / 0.86
    return out


def hot_water(machine: str) -> float:
    """m3/h round each hot water set (assumed)."""
    return (18.5, 15.5, 6.0)[int(machine[-1]) - 1]


def boiler(machine: str, key: str) -> tuple[float, float, float, str]:
    """A boiler's steam (t/h), gas (m3/h) or feedwater (t/h), with its limit: off between two calls for steam, and up
    to 3.4 times its mean when dryers, coaters and the washers ask together (assumed)."""
    i = int(machine[-1]) - 1
    mean = sum(steam().values()) * BOILERS[i] / (YEAR * BOILER_ON[i])
    unit = {"steam_flow": 1.0, "feed_flow": 1.06, "gas_flow": STEAM_KWH / balances.BOILER / balances.GAS_KWH}[key]
    limit = {"steam_flow": 5.0, "feed_flow": 5.5, "gas_flow": 400.0}[key]
    return (
        0.0,
        mean * 3.4 * unit * (1 + 0.06 * (fleet.chance(machine, key) - 0.5)),
        limit,
        f"{mean * unit:.3g} on average",
    )


def pack_hours(p: int) -> float:
    return design.pack_line_blisters(p) / (1 - design.BLISTER_BAD) / design.BLISTERS_MIN / 60


def see_hours() -> float:
    """Hours both inspection machines run, together: each one's count over its own rate."""
    return sum(material.counters()[f"{x}.total"] / SEE_RATE[x] for x in SEE_RATE)


def dust_hours(i: int) -> float:
    return design.line_running_hours(i) * 1.1 if i <= 9 else 5400 if i == 10 else design.PACK_HOURS * 0.6


def washing_water() -> float:
    """Town water for washing, m3 a year: containers, lines and coating pans."""
    b = balances
    return b.DAYS * (b.WASHES * 0.8 + b.N_LINES * 6 / 7 + 1.727 * b.PAN_WASHES)


@cache
def water() -> dict[str, float]:
    """Town water, m3 a year by user."""
    drawn = sum(v for _, v, *_ in balances.purified()) * balances.DAYS
    steamed = sum(steam().values())
    return {
        "purified water": drawn / (0.72 * 0.82),
        "softeners": steamed * (0.3 + 0.06) + tower_loss() * 1.5,
        "washing": washing_water(),
        "laboratory": 3.0 * 300,
        "people": 21.0 * 365,
    }


def tower_loss() -> float:
    """What the towers evaporate, m3 a year: the cooling and the chillers' own power, N141."""
    h = heat()
    cold = h["coils"] + h["process cooling"] + h["machines"]
    return cold * (1 + 1 / COP) * balances.EVAPORATED / 1000


def effluent() -> float:
    """m3 a year: all the water but what the towers, dryers, pans and the steam that isn't caught let go."""
    dried = sum(v for name, v, *_ in balances.purified() if name in ("Granulation", "Coating suspension"))
    return sum(water().values()) - tower_loss() - dried * balances.DAYS - sum(steam().values()) * 0.25


@cache
def counters() -> dict[str, float]:
    """The year of each counter of gas, steam, air, cooling and water that isn't a meter of its own, with its own
    error (assumed: gas 0.5 %, steam, air and cooling 1 %, water 0.5 %)."""
    steamed, cold = sum(steam().values()), sum(heat()[k] for k in ("coils", "process cooling", "machines"))
    made, drawn = sum(air().values()), sum(v for _, v, *_ in balances.purified()) * balances.DAYS
    true = {"gs01.total": (sum(gas().values()), 0.005), "et01.total": (effluent(), 0.005)}
    for i, share in enumerate(BOILERS, 1):
        true[f"bo{i:02}.gas_total"] = (gas()[f"BO-{i:02}"], 0.005)
        true[f"bo{i:02}.steam_total"] = (steamed * share, 0.01)
    true |= {f"ch{i:02}.cooling_total": (cold * share / 1000, 0.01) for i, share in enumerate(CHILLERS, 1)}
    true |= {f"ac{i:02}.air_total": (made * share, 0.01) for i, share in enumerate(COMPRESSORS, 1)}
    true |= {f"pg{i:02}.total": (drawn * share, 0.005) for i, share in enumerate(GENERATORS, 1)}
    return {tag: material.reads(tag, v, error) for tag, (v, error) in true.items()}


LAB_POWER = (  # type, hours a year, kW each while it works (assumed)
    ("HPL", 4500, 0.35), ("DIS", 2900, 0.9), ("DTT", 1000, 0.4), ("HTW", 1000, 0.08), ("FRI", 500, 0.1),
    ("KFT", 690, 0.05), ("UVS", 1000, 0.12), ("FIR", 1240, 0.1), ("ABL", 1500, 0.02), ("PSD", 900, 0.15),
    ("TAP", 450, 0.06), ("TOC", 300, 0.2), ("PHM", 600, 0.01), ("ACL", 825, 4.5), ("BSC", 1000, 0.3),
    ("DOV", 3600, 0.7), ("LWS", 230, 0.25), ("STB", 8760, 0.75), ("STC", 8760, 0.8), ("STD", 8760, 1.0),
    ("INC", 8760, 0.12), ("INF", 8760, 0.1), ("LFR", 8760, 0.1), ("LFZ", 8760, 0.15), ("LOD", 325, 0.3),
    ("MAS", 90, 0.02),
)  # fmt: skip


@cache
def electricity() -> tuple[Work, ...]:
    """Every powered machine."""
    b, t = balances, tags()
    out: list[Work] = []

    def add(
        machine: str,
        meter: str,
        hours: float,
        kw: float,
        how: str,
        still: float = 0.0,
        present: float = 0.0,
        top: float = 0.0,
    ) -> None:
        k = own(machine)
        out.append(Work(machine, meter, hours, kw * k, still * k, max(0.0, present - hours), how, (top or kw) * k))

    for n in design.LINES:
        run = design.line_running_hours(n)
        each: dict[str, list[tuple[float, float, float, str]]] = {}
        for m in design.LINES[n]:
            h = design.line_tablets(n)[m.name] / m.rate
            for tag, kw, still, how in line(n, m):
                each.setdefault(tag, []).append((h * (4 / 3.2 if tag.endswith("BSV") else 1), kw, still, how))
        for tag, rows in each.items():
            hours = sum(r[0] for r in rows)
            kw = sum(r[0] * r[1] for r in rows) / hours
            add(tag, f"Meter, line {n}", hours, kw, rows[0][3], rows[0][2], design.LINE_HOURS, max(r[1] for r in rows))
        add(f"PH-{n:02}", f"Meter, line {n}", run / 20, 2.4, "a container lifted every two hours, 6 min (assumed)")
    for p, m in design.PACKING.items():
        run, meter = pack_hours(p), f"Meter, packing line {p}"
        foil = design.BLISTERS_MIN * 60 * m.empty_blister * 1.3 / 1000  # kg/h with what is punched out
        warm = 7 + foil * 0.35 / 3.6 * 1.3 * 3
        for code, kw, still, how in (
            ("BLI", 6.4 + warm, 5.5,
             f"6.4 kW of drives; heaters for {foil:.0f} kg/h of film and foil, 7 kW lost (assumed)"),
            ("CRT", 3.9, 0.9, "drives, glue and leaflet folder (assumed)"),
            ("CKW", 0.35, 0.2, "(assumed)"),
            ("SER", 1.0, 0.5, "printer, cameras, belt (assumed)"),
            ("BND", 2.1, 0.7, "a sealing bar and drives (assumed)"),
            ("CPK", 2.6, 0.5, "(assumed)"),
            *(
                (cv, 0.25 + 0.07 * metres(f"P{p}-{cv}"), 0.0, f"{metres(f'P{p}-{cv}'):.0f} m of belt (assumed)")
                for cv in ("CV1", "CV2", "CV3")
            ),
        ):  # fmt: skip
            add(f"P{p}-{code}", meter, run, kw, how, still, design.PACK_HOURS * 0.6)
    for p, (load, _) in design.PANS.items():
        meter, loads = f"Meter, coating pan {p}", loads_a_pan(p)
        flow = 2680 * load / 140
        add(
            f"CP-{p:02}",
            meter,
            pan_hours(p),
            fan(flow, 5.4) + load * 0.014,
            f"{flow:,.0f} m3/h against 5.4 kPa, and 14 W a kg turned (assumed)",
            0.5,
            design.LINE_HOURS,
        )
        add(f"CS-{p:02}", meter, loads * 3, 0.95, "stirs three hours a load (assumed)")
        add(f"TH-{p:02}", meter, loads * 0.3, 2.9, "lifts and tips (assumed)")
    for tag in t["AHU"]:
        name, flow, _ = b.ahus()[tag]
        add(
            tag,
            f"Meter, air handling, {b.air_group(tag)}",
            YEAR,
            flow / 3600 * b.SFP,
            f"{flow:,.0f} m3/h at {b.SFP} kW per m3/s, day and night",
        )
    for i, tag in enumerate(t["DCO"], 1):
        flow = 2600 if i <= 9 else 2400 if i == 10 else 4500
        hours = dust_hours(i)
        add(
            tag,
            "Meter, dust collectors",
            hours,
            flow / 3600 * 7.5,
            f"{flow:,} m3/h against 4.5 kPa, while it is needed",
        )
    for i, tag in enumerate(t["DHU"]):
        hours = YEAR * 0.6 if i == 3 else (dry_hours() - YEAR * 0.6) * (0.45, 0.35, 0.2)[i]
        add(
            tag,
            "Meter, dehumidifiers",
            hours,
            fan(11000, 1.4) + fan(3700, 1.6),
            "11,000 m3/h against 1.4 kPa and 3,700 against 1.6 (assumed)",
        )
    h = heat()
    cold = h["coils"] + h["process cooling"] + h["machines"]
    for i, tag in enumerate(t["CHL"]):
        kwh = cold * CHILLERS[i]
        hours = min(YEAR, kwh / (1200 * 0.62))
        add(
            tag,
            f"Meter, chiller {i + 1}",
            hours,
            kwh / hours / COP,
            f"{kwh / 1e6:.2f} GWh of cooling at 0.6 kW a ton",
            top=1200 * 0.9 / COP,
        )
        pumps = "Meter, cooling pumps and towers"
        add(f"CHP-{i + 1:02}", pumps, hours, pump(150, 2.3), "150 m3/h against 2.3 bar, as its chiller runs")
        add(f"CWP-{i + 1:02}", pumps, hours, pump(200, 2.2), "200 m3/h against 2.2 bar, as its chiller runs")
        add(
            f"SCP-{i + 1:02}",
            pumps,
            YEAR * (0.95, 0.7, 0.3)[i],
            pump(150, 2.3),
            "150 m3/h to the plant (assumed hours)",
        )
        add(t["CTW"][i], pumps, hours, 3.9, "its 12 kW fan at two thirds of its speed (assumed)", top=12.0)
    made = sum(air().values())
    for i, tag in enumerate(t["ACP"]):
        mine = made * COMPRESSORS[i]
        hours = mine / 60 / 34
        add(
            tag,
            f"Meter, compressor {i + 1}",
            hours,
            34 * b.AIR_KW,
            f"{mine / 1e6:.1f} M m3 at {b.AIR_KW} kW per m3/min",
            34 * b.AIR_KW * b.AIR_IDLE,
            hours * 1.35,
        )
    for tag in t["ADR"]:
        add(tag, "Meter, boiler house", YEAR * 0.5, 0.3, "valves and controls (assumed)")
    for i, tag in enumerate(t["BLR"]):
        add(tag, "Meter, boiler house", YEAR * BOILER_ON[i], 6.0, "its burner's fan (assumed)", top=9.5)
    add(
        "DA-01",
        "Meter, boiler house",
        YEAR,
        pump(6, 12.5, 0.5),
        "6 m3/h against 12.5 bar; what the boilers don't take goes back (assumed)",
    )
    for tag in t["CND"]:
        add(tag, "Meter, boiler house", YEAR * 0.4, 1.1, "a pump that starts on level (assumed)")
    for tag in t["HWS"]:
        v = hot_water(tag)
        add(tag, "Meter, boiler house", YEAR * 0.85, pump(v, 1.45, 0.42), f"{v:g} m3/h against 1.45 bar, 42 %")
    day = sum(v for _, v, *_ in b.purified())
    for i, tag in enumerate(t["PWG"]):
        add(
            tag,
            "Meter, purified and soft water",
            day * b.DAYS * GENERATORS[i] / 1.5,
            pump(2.4, 12, 0.5) + 2.1,
            "2.4 m3/h against 12 bar; 2.1 kW of second pump, cell and lamp (assumed)",
        )
    for tag in t["PWL"]:
        add(
            tag,
            "Meter, purified and soft water",
            YEAR,
            pump(9.8, 4.6, 0.5),
            "9.8 m3/h round the loop against 4.6 bar, never off",
        )
    add("ET-01", "Meter, effluent plant", YEAR, 6.8 + 2.5, "a blower and its small pumps (assumed)")
    washes = b.WASHES * b.DAYS
    for i, tag in enumerate(t["IBW"]):
        add(
            tag,
            "Meter, washing",
            washes * (0.4, 0.35, 0.25)[i] * 0.6,
            5.0,
            "6 m3/h against 8 bar, a drying fan and a turntable, 36 min a container (assumed)",
        )
    for tag in t["PWM"]:
        add(tag, "Meter, washing", 1900, 5.5, "a pump and a dryer (assumed)")
    for tag in t["WIP"]:
        add(tag, "Meter, washing", 1500, pump(10, 3.6, 0.45), "10 m3/h against 3.6 bar (assumed hours)")
    add("PN-01", "Meter, washing", b.N_PANS * 1.3 * 50 * 1.2, 3.6, "1.3 washes a pan a week, 1.2 h each (assumed)")
    add("TW-01", "Meter, washing", 139 * 3, 1.2, "a tool set three hours (assumed)")
    for tag in t["TCB"]:
        add(tag, "Meter, washing", YEAR * 0.4, 0.8, "a heater that goes on and off (assumed)")
    for tag in t["VIS"]:
        add(
            tag,
            "Meter, inspection and bulk tablets",
            material.counters()[f"vi{tag[-2:]}.total"] / SEE_RATE[f"vi{tag[-2:]}"],
            6.2,
            "its count over its own rate; drums, lamps and suction (assumed)",
            1.2,
            design.PACK_HOURS,
        )
    store, moves = "Meter, warehouse and charging", b.vehicle_moves()
    for i, tag in enumerate(t["CHG"]):
        kwh = 40 * 250 if i < 3 else moves / 8 * 0.13 * 2.2
        add(
            tag,
            store,
            kwh / (1.7 if i >= 3 else 3.4) / 1.15,
            (1.7 if i >= 3 else 3.4) * 1.15,
            "what its truck or vehicle uses, 15 % lost: 40 kWh a day, 0.3 kWh a move (assumed)",
        )
    for tag in t["CNV"]:
        add(tag, store, 2400, 0.3 + 0.06 * metres(tag), f"{metres(tag):.0f} m that start when a pallet comes (assumed)")
    for tag in t["FLV"]:
        add(tag, store, moves * 0.35 / 2 * 1.5 / 60, 9.0, "a third of the vehicles' moves, 90 s each (assumed)")
    add("CR-01", store, YEAR * 0.55, 3.6, "a compressor and its fans, 55 % of the time (assumed)")
    for tag in t["PAL"] + t["SWR"]:
        add(tag, store, design.PACK_HOURS * 0.45, 2.8 if tag[:2] == "PL" else 1.5, "(assumed)", 0.3, design.PACK_HOURS)
    for tag in t["PLB"]:
        add(tag, store, design.PACK_HOURS * 0.45, 0.3, "(assumed)")
    add("BC-01", store, 1100, 7.0, "a hydraulic pump (assumed)")
    for tag in t["SMP"]:
        add(tag, "Meter, production lights and sockets", 2400, fan(5200, 0.9), "5,200 m3/h against 0.9 kPa (assumed)")
    for tag in t["DSP"]:
        add(tag, "Meter, production lights and sockets", 6000, fan(7000, 1.0), "7,000 m3/h against 1 kPa (assumed)")
    for tag in t["SFT"]:
        add(tag, "Meter, production lights and sockets", 420, 1.3, "(assumed)")
    for tag in t["TIP"]:
        add(tag, "Meter, production lights and sockets", 600, 1.1, "(assumed)")
    for i, tag in enumerate(t["VPU"]):
        add(tag, "Meter, production lights and sockets", (4200, 900, 5000)[i], 6.3, "400 m3/h (assumed hours)")
    for tag in t["XFN"]:
        meter = "Meter, laboratory" if tag <= "XF-04" else "Meter, washing"
        add(tag, meter, YEAR * 0.9, fan(5200, 0.7), "5,200 m3/h against 0.7 kPa (assumed)")
    for code, hours, kw in LAB_POWER:
        for tag in t[code]:
            add(tag, "Meter, laboratory", hours, kw, "(assumed)")
    area = sum(r.area for r in rooms.rooms())
    wide = sum(n * a for _, n, a, *_ in rooms.OTHER)
    for tag, meter, kw, hours, how in (
        ("lights, production", "Meter, production lights and sockets", area * 0.009, YEAR * 0.85,
         f"{area:,.0f} m2 at 9 W (assumed)"),
        ("lights, stores and laboratory", store, wide * 0.006, YEAR * 0.7, f"{wide:,.0f} m2 at 6 W (assumed)"),
        ("bench instruments and sockets", "Meter, laboratory", 14.0, YEAR * 0.5, "(assumed)"),
        ("offices and canteen", "Meter, offices and canteen", 52.0, YEAR * 0.42, "200 people a day (assumed)"),
    ):  # fmt: skip
        out.append(Work(tag, meter, hours, kw, 0.0, 0.0, how, kw))
    for tag, meter, kw, how in controls.power_of():
        add(tag, meter, YEAR, kw, how)
    fed = (4.0 * b.N_LINES, sum(controls.drawn().values()), 17.0)
    for tag, kw, name in zip(
        t["UPS"], fed, ("production lights and sockets", "server rooms", "laboratory"), strict=True
    ):
        add(tag, f"Meter, {name}", YEAR, kw * 0.06, f"6 % of the {kw:.0f} kW it feeds is lost in it (assumed)")
    return tuple(out)
