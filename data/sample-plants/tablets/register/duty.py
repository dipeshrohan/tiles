"""Each machine's own normal range and alarm limits, for every sensor whose value follows the product, the room or
the load (`design` in `types/*.txt`).

`own(machine, code, key)` gives one `Duty` a medicine (or one without a medicine); a machine that makes two
medicines has the widest of its ranges in `sensors.csv` and each medicine's own in `setpoints.csv`. The process
numbers come from `design.py`, the rooms' from `rooms.py`, air, water and power from `balances.py`; tolerances, powder
densities and motor constants here are assumed."""

import itertools
import math
import zlib
from collections.abc import Iterator
from dataclasses import dataclass
from functools import cache

import balances
import controls
import design
import fleet
import material
import rooms
import work
from design import CHOL, DIAB, PRESSURE, Medicine
from work import AMPS

DENSITY = {  # loose, g/mL, assumed but for metformin granules (E40, E41)
    "active": {CHOL.name: 0.42, DIAB.name: 0.60, PRESSURE.name: 0.36},
    "cellulose": 0.32,
    "lactose": 0.60,
    "granules": {DIAB.name: 0.60, PRESSURE.name: 0.50},
    "disintegrant": 0.50,
    "glidant": 0.06,
    "lubricant": 0.18,
}
HOPPERS = (2, 5, 10, 20, 40, 80)  # L
SCREWS = (0.4, 0.8, 1.5, 3, 6, 12, 25)  # mL a turn


@dataclass(frozen=True)
class Duty:
    low: float
    high: float
    limit_low: float | None
    limit_high: float | None
    how: str
    medicine: str = ""


def near(machine: str, salt: str = "", width: float = 0.03) -> float:
    """A machine's own steady difference, as a factor: the same every time, from its tag."""
    return 1 + width * (zlib.crc32(f"{machine}/{salt}".encode()) % 2001 / 1000 - 1)


def density(part: str, m: Medicine) -> float:
    d = DENSITY[part]
    return d[m.name] if isinstance(d, dict) else d


@dataclass(frozen=True)
class Feeder:
    part: str
    flow: float  # kg/h
    hopper: float  # L
    screw: float  # mL a turn
    rpm: float
    refill: float  # kg
    refills: float  # an hour


@cache
def feeder(line: int, n: int) -> dict[str, Feeder]:
    """A feeder's hopper and screw, chosen for its largest duty, and what each medicine asks of it."""
    part = design.feeders(line)[n - 1]
    made = [m for m in design.LINES[line] if design.feeder_flow(m, part) > 0]
    litres = {m.name: design.feeder_flow(m, part) / density(part, m) for m in made}  # L/h
    most = max(litres.values())
    hopper = next(v for v in HOPPERS if most / (0.3 * v) <= 12)  # refilled from 50 to 80 % (K19 to K21)
    screw = next(v for v in SCREWS if most * 1000 / 60 / v <= 220)
    return {
        m.name: Feeder(
            part,
            design.feeder_flow(m, part),
            hopper,
            screw,
            litres[m.name] * 1000 / 60 / screw,
            0.3 * hopper * density(part, m),
            litres[m.name] / (0.3 * hopper),
        )
        for m in made
    }


def off(d: Duty, k: float) -> Duty:
    """The machine runs a little beside the product's target; the limits stay the product's."""
    return Duty(d.low * k, d.high * k, d.limit_low, d.limit_high, d.how, d.medicine)


def line_of(machine: str) -> int:
    return int(machine[1])


def sat_pressure(t: float) -> float:
    return 6.112 * math.exp(17.62 * t / (243.12 + t))


def outlet_rh(m: Medicine) -> float:
    """Relative humidity of the air leaving the dryer: 7 g/kg coming in and the water it took off."""
    w = 7 + m.water / (m.dryer_air * design.AIR) * 1000
    return 100 * (w * 1013.25 / (622 + w)) / sat_pressure(m.dry_out)


def spread(v: float, normal: float, limit: float, how: str, m: str = "", top: float = math.inf) -> Duty:
    """A value held within `normal` (share) and alarmed outside `limit`."""
    return Duty(v * (1 - normal), v * (1 + normal), v * (1 - limit), min(v * (1 + limit), top), how, m)


def below(low: float, high: float, limit: float | None, how: str, m: str = "") -> Duty:
    return Duty(low, high, None, limit, how, m)


def line_duty(machine: str, code: str, key: str, m: Medicine) -> Duty | None:
    """Feeders to press, for one medicine."""
    n, f, name = line_of(machine), near(machine, key), m.name
    wet = m.route == "wet"
    before = m.total - m.kg_h("lubricant") if not wet else m.granules - m.kg_h("binder")
    if code in ("LIW", "RFL"):
        slot = int(machine[-1])
        duties = feeder(n, slot)
        if name not in duties:
            return None
        d = duties[name]
        rpm, rho = d.rpm * f, d.refill / (0.3 * d.hopper)
        text = f"{d.part}, {d.flow:.3g} kg/h"
        match key:
            case "flow":
                return Duty(d.flow * 0.97, d.flow * 1.03, None, None, text, name)
            case "setpoint":
                return Duty(d.flow * 0.995, d.flow * 1.005, None, None, text, name)
            case "dev":
                e = (2.4 if d.flow < 1 else 1.3 if d.flow < 5 else 0.8) * near(machine, key, 0.12)
                return Duty(-e, e, -5, 5, f"{text}; small flows wander more", name)
            case "weight":
                v = d.hopper * rho
                return Duty(0.5 * v, 0.8 * v, 0.2 * v, 0.9 * v, f"{d.hopper:g} L hopper refilled from 50 to 80 %", name)
            case "speed":
                return Duty(
                    rpm * 0.9, rpm * 1.1, rpm * 0.6, rpm * 1.4, f"{text}, a screw of {d.screw:g} mL a turn", name
                )
            case "agitator":
                v = rpm / 5
                return below(v * 0.9, v * 1.1, 149, "a fifth of the screw's speed (K14)", name)
            case "drive":
                return below(rpm * 0.9 / 4, rpm * 1.1 / 4, rpm * 1.45 / 4, "screw speed of 400 rpm at full drive", name)
            case "factor":
                v = d.screw * rho
                return Duty(v * 0.92, v * 1.02, None, None, f"{d.screw:g} mL a turn at {rho:.2g} g/mL", name)
            case "refill_s":
                v = (6 + 0.45 * d.refill) * f
                return below(v - 0.5, v + 0.9, v * 1.5 + 1, f"{d.refill:.2g} kg each", name)
            case "refills":
                return below(
                    d.refills * 0.9, d.refills * 1.12, d.refills * 1.7, f"{text} at {d.refill:.2g} kg each", name
                )
    kw = {tag: power for tag, power, *_ in work.line(n, m)}.get(machine, 0.0)
    if code == "DLM":
        if key == "speed":
            return spread((420 + 6 * before) * f, 0.03, 0.2, f"{before:.0f} kg/h of powder", name)
        v = kw * AMPS * f
        return below(v * 0.85, v * 1.15, v * 1.7, f"{before:.0f} kg/h of powder", name)
    if code == "BLC":
        first = machine.endswith("1")
        flow = before if first else m.total
        speed = {CHOL.name: 310, DIAB.name: 240, PRESSURE.name: 280}[name] * (1 if first else 0.88) * f
        hold = flow * 50 * (260 / speed) / 3.6
        torque = 0.4 + 3.0 * hold / 1000
        text = f"{flow:.0f} kg/h, {50 * 260 / speed:.0f} s in the blender"
        match key:
            case "speed":
                return spread(speed, 0.02, 0.12, text, name, 450)
            case "holdup":
                return spread(hold, 0.12, 0.4, text, name)
            case "torque":
                return below(torque * 0.85, torque * 1.15, torque * 1.7, text, name)
            case "current":
                v = kw * AMPS * f
                return below(v * 0.9, v * 1.1, v * 1.45, text, name)
    if code == "LDS":
        g = m.solution * 1000 / 60
        text = f"{m.solution:.1f} kg/h of solution at {m.solids:.1f} % binder"
        match key:
            case "flow":
                return spread(g, 0.03, 0.12, text, name)
            case "ratio":
                r = 100 * m.liquid
                return Duty(r - 0.6, r + 0.6, r - 2.5, r + 2.5, "kg of water per 100 kg of dry granules", name)
            case "pump_a" | "pump_b":
                return spread(g / 2 / 1.03 / 0.95 * f, 0.06, 0.3, f"half of {g:.0f} g/min, 0.95 mL a turn", name)
    if code == "BSV":
        if key == "solids":
            return Duty(
                m.solids - 0.3, m.solids + 0.3, m.solids - 0.8, m.solids + 0.8, "binder per kg of solution", name
            )
        v = (120 if m is DIAB else 112) * f
        return spread(v, 0.15, 0.4, f"{m.solids:.1f} % of the lowest-viscosity hypromellose", name)
    if code == "TSG":
        torque = m.sme * m.granules * 1000 / (m.screw * math.pi / 30) * f
        match key:
            case "feed":
                return spread(
                    before, 0.03, 0.12, "the powders before granulation; the binder comes in the solution", name
                )
            case "speed":
                return spread(m.screw, 0.01, 0.08, "set for the medicine", name)
            case "torque":
                return below(
                    torque * 0.87, torque * 1.13, min(torque * 1.5, 34), f"{m.sme:g} kWh/kg at {m.screw:g} rpm", name
                )
            case "current":
                v = 4 + 0.55 * torque
                return below(v * 0.9, v * 1.1, v * 1.4, "from the torque", name)
            case "size":
                return spread((1050 if m is DIAB else 800) * f, 0.15, 0.38, "set by liquid and screw", name)
    if code == "WGT":
        flow = (122 if m is DIAB else 98) * f
        if key == "air_flow":
            return spread(flow, 0.05, 0.15, f"{m.granules:.0f} kg/h of granules", name)
        v = (62 if m is DIAB else 36) * f
        return below(v * 0.75, v * 1.25, v * 2.2, f"{m.granules:.0f} kg/h of granules", name)
    if code == "FBD":
        air = f"{m.dryer_air:.0f} m3/h takes off {m.water:.1f} kg/h of water"
        end = m.dry_out
        match key.split("_")[0], key:
            case _, "inlet_temp":
                return Duty(m.dry_in - 1.5, m.dry_in + 1.5, m.dry_in - 6, m.dry_in + 6, air, name)
            case _, "inlet_flow":
                return spread(m.dryer_air * near(machine, key, 0.02), 0.04, 0.15, air, name)
            case _, "outlet_temp":
                return Duty(end - 2.5, end + 2.5, end - 7, end + 7, air, name)
            case _, "outlet_rh":
                rh = outlet_rh(m) * f
                return below(rh - 5, rh + 5, rh + 16, air, name)
            case _, "fill_time":
                return Duty(m.fill_s - 2, m.fill_s + 3, m.fill_s - 12, m.fill_s + 15, "set for the medicine", name)
            case _, "dry_time":
                v = 4 * m.fill_s
                return Duty(
                    v * 0.97,
                    v * 1.04,
                    v * 0.85,
                    v * 1.25,
                    "four of the six cells dry while one fills and one empties",
                    name,
                )
            case "temp", _:
                b = 30 * (f - 1)
                return Duty(
                    end - 9 + b,
                    end + 4 + b,
                    end - 14,
                    end + 9,
                    "from wet to dry, each cell with its own difference",
                    name,
                )
            case "filter", _:
                v = m.dryer_air / 75 * near(machine, key, 0.15)
                return below(v * 0.45, v * 1.35, v * 2.6, air, name)
            case _, "moisture":
                low = 1.2 if m is DIAB else 1.6
                b = 2 * (f - 1)
                return below(low + b, low + 1 + b, 2.7 if m is DIAB else 3.2, "the medicine's target", name)
    if code == "NIM":
        low = 1.25 if m is DIAB else 1.65
        b = 2 * (f - 1)
        return below(low + b, low + 0.9 + b, 2.7 if m is DIAB else 3.2, "the medicine's target", name)
    if code == "DAH":
        size = 900 if DIAB in design.LINES[n] else 500
        if key == "fan_speed":
            v = 100 * m.dryer_air / size * f
            return below(v * 0.95, min(v * 1.05, 94), 100, f"{m.dryer_air:.0f} of {size} m3/h", name)
        v = kw * AMPS * f
        return below(v * 0.9, v * 1.1, v * 1.4, f"{m.dryer_air:.0f} m3/h against 8 kPa", name)
    if code == "DGM":
        if key == "key_mass":
            return spread(
                m.granules * m.fill_s / 3.6,
                0.05,
                0.15,
                f"one dryer cell: {m.granules:.0f} kg/h x {m.fill_s:.0f} s",
                name,
            )
        v = kw * AMPS * f
        return below(v * 0.88, v * 1.12, v * 1.6, f"{m.granules:.0f} kg/h", name)
    if code == "LNC":
        if key == "throughput":
            return Duty(m.total * 0.97, m.total * 1.03, None, None, "the formula at the press's rate", name)
        v = (100 + 60 + (15 + 5 * m.fill_s + 30 if wet else 0)) * f
        return Duty(
            v * 0.94,
            v * 1.06,
            None,
            None,
            "blenders, feed frame" + (", granulator, dryer and mill" if wet else ""),
            name,
        )
    if code == "SHP":
        litres = 20 if DIAB in design.LINES[n] else 12
        full = litres * m.fill_density
        return Duty(0.4 * full, 0.6 * full, 0.15 * full, 0.85 * full, f"{litres} L at 40 to 60 %", name)
    if code == "TPR":
        return press(machine, key, m, f)
    if code == "MDT":
        v = {CHOL.name: 4.0, DIAB.name: 9.0, PRESSURE.name: 4.6}[name] * near(machine, key, 0.15)
        return below(v * 0.5, v * 1.3, v * 3, "a larger tablet gives more", name)
    if code == "IPT":
        return tablet(key, m, False, f)
    return None


def press(machine: str, key: str, m: Medicine, f: float) -> Duty | None:
    name, force = m.name, m.force * f
    turret = m.rate / m.stations / 60
    amps = (work.PRESS_KW + work.PRESS_KW_KN * force) * AMPS
    text = f"{m.pressure:.0f} MPa on {m.area:.0f} mm2"
    small = m is not DIAB
    match key:
        case "main_force":
            return spread(force, 0.06, 0.2, text, name, 25)
        case "pre_force":
            return spread(force * 0.18, 0.1, 0.35, "18 % of the main force", name, 10)
        case "force_max":
            return below(force * 1.08, force * 1.17, min(force * 1.35, 25), text, name)
        case "force_min":
            return Duty(force * 0.83, force * 0.92, force * 0.65, None, text, name)
        case "ejection":
            low, high = (76, 104) if m is CHOL else (104, 138) if m is DIAB else (82, 112)
            return below(low * f, min(high * f, 140), 150 if m is DIAB else 135, "more on a longer die wall", name)
        case "takeoff":
            return below(
                (0.3 if small else 0.7) * f, (1.3 if small else 2.0) * f, 3.2 if small else 5, "by tablet size", name
            )
        case "speed":
            return spread(turret, 0.03, 0.2, f"{m.rate:,}/h from {m.stations} stations", name)
        case "output":
            return spread(m.rate, 0.03, 0.15, "the medicine's rate", name)
        case "feeder_1" | "feeder_2":
            v = turret * (0.85 if key == "feeder_1" else 1.05) * near(machine, key, 0.06)
            return spread(v, 0.08, 0.35, f"with the turret's {turret:.0f} rpm", name, 100)
        case "fill_depth":
            return spread(m.fill_depth * f, 0.03, 0.12, f"{m.weight:.0f} mg at {m.fill_density:g} g/mL", name)
        case "main_height":
            return spread(
                m.thickness * 0.88 * near(machine, key, 0.01), 0.02, 0.08, f"tablet of {m.thickness:.2f} mm", name
            )
        case "pre_height":
            return spread(
                m.thickness * 1.3 * near(machine, key, 0.02), 0.03, 0.1, f"tablet of {m.thickness:.2f} mm", name
            )
        case "powder_moist":
            low, high = (3.0, 4.2) if m is CHOL else (1.3, 2.3) if m is DIAB else (1.9, 2.9)
            return below(low * f, high * f, high + 0.8, "the formula and its drying", name)
        case "main_current":
            return below(amps * 0.91, amps * 1.09, amps * 1.35, f"{amps / AMPS:.1f} kW at {force:.1f} kN", name)
        case "lube_flow":
            v = m.stations * 0.05 * f
            return spread(v, 0.18, 0.5, f"{m.stations} stations", name)
    return None


def tablet(key: str, m: Medicine, coated: bool, f: float) -> Duty | None:
    w = m.coated if coated else m.weight
    thick = m.thickness + (0.08 if coated else 0)
    match key:
        case "weight":
            return off(spread(w, 0.015, 0.05, f"{w:.0f} mg", m.name), 1 + (f - 1) * 0.3)
        case "hardness":
            low, high = (x * f * (1.12 if coated else 1) for x in m.hardness)
            return Duty(low, high, low * 0.78, high * 1.25, "tensile strength on the tablet's own section", m.name)
        case "thickness":
            return off(spread(thick, 0.02, 0.05, f"{w:.0f} mg at 1.2 g/mL", m.name), 1 + (f - 1) * 0.4)
        case "diameter":
            return Duty(m.size - 0.03, m.size + 0.04 * f, m.size - 0.15, m.size + 0.15, "the punch", m.name)
    return None


def coating(machine: str, code: str, key: str, load: int, m: Medicine) -> Duty | None:
    f, name = near(machine, key), m.name
    share = m.coat / m.weight
    solids = design.COAT_SOLIDS[name] * 100
    spray = load * share / design.COAT_SOLIDS[name] / design.COAT_EFFICIENCY  # kg a load
    air, k = 2680 * load / 140, load / 350
    if code == "CSP":
        if key == "solids":
            return Duty(solids - 0.6, solids + 0.6, solids - 1.8, solids + 1.8, "the medicine's recipe", name)
        return below(0, spray * 1.25 * f, spray * 1.5, f"one load's {spray:.0f} kg and a fifth more", name)
    rate, leaves = 2.05 * load, 46.9 if m is DIAB else 44.8
    inlet = {CHOL.name: 56.5, DIAB.name: 61.0, PRESSURE.name: 55.5}[name]
    match key:
        case "inlet_temp":
            return Duty(inlet - 2.2, inlet + 2.2, inlet - 8, inlet + 8, "the medicine's recipe", name)
        case "exhaust_temp":
            v = leaves
            return Duty(v - 1.7, v + 1.7, v - 5, v + 5, "the medicine's recipe", name)
        case "bed_temp":
            v = (43.9 if m is DIAB else 43.2) * near(machine, key, 0.005)
            return Duty(v - 1.0, v + 1.0, v - 4, v + 4.5, "the medicine's recipe", name)
        case "inlet_flow" | "exhaust_flow":
            v = air * (1 if key == "inlet_flow" else 1.04) * f
            return spread(v, 0.06, 0.14, f"2,680 m3/h for 140 kg (C82) scaled to {load} kg", name)
        case "exhaust_rh":
            wet = (
                7.5 + rate * 60 / 1000 * (1 - solids / 100) / (air * balances.AIR) * 1000
            )  # g/kg, with the spray's water
            v = wet / balances.sat(leaves) * 100 * f
            return below(v - 4, v + 4, 30, f"{rate:.0f} g/min into {air:,.0f} m3/h", name)
        case "pan_speed":
            v = (7.0 if load == 300 else 6.2) * f
            return spread(v, 0.09, 0.35, f"{load} kg", name)
        case "pan_current":
            v = 9.5 * k * f
            return below(v * 0.85, v * 1.15, v * 1.5, f"{load} kg", name)
        case "spray_rate":
            return spread(rate * f, 0.07, 0.25, "2.05 g/min per kg of load", name)
        case "gun_1" | "gun_2" | "gun_3":
            return spread(rate / 3 * f, 0.08, 0.28, "a third of the spray", name)
        case "spray_total":
            return below(0, spray * 1.03, spray * 1.15, f"{share:.1%} coat on {load} kg at {solids:g} % solids", name)
        case "fan_current":
            v = air * 1.04 / 3600 * 6.2 * AMPS * f  # 3.5 kPa through the bed, filter and duct
            return below(v * 0.9, v * 1.1, v * 1.3, f"{air * 1.04:,.0f} m3/h", name)
    return None


STROKE = {CHOL.name: 6, DIAB.name: 4, PRESSURE.name: 5}  # blisters a stroke, assumed


def packing(machine: str, code: str, key: str, m: Medicine) -> Duty | None:
    f, name = near(machine, key), m.name
    per_min = design.BLISTERS_MIN * near(machine[:2], "rate")
    cartons = per_min / m.carton
    what = f"{per_min:.0f} blisters of {m.blister} a minute"
    blister = m.blister * m.coated / 1000 + m.empty_blister
    carton = m.carton * blister + m.carton_g
    if code == "BLI":
        if key == "speed":
            return spread(per_min / STROKE[name], 0.02, 0.15, f"{what}, {STROKE[name]} a stroke", name, 150)
        if key == "good":
            return Duty(0, design.BLISTERS_MIN * (1.01 + 0.04 * fleet.chance(machine, key)), None, None, what, name)
        if key.startswith("form"):
            v = (136.5 if m is CHOL else 140.5 if m is DIAB else 137.5) + 60 * (f - 1)
            return Duty(v - 1.5, v + 1.5, v - 10, v + 10, "deeper pockets are formed hotter", name)
        v = 180 + 30 * (f - 1)
        return Duty(v - 1, v + 1, v - 8, v + 8, "each plate corner's own difference", name)
    if code in ("CRT", "SER"):
        if key == "speed":
            return spread(
                cartons * (1 if code == "CRT" else near(machine, key, 0.01)),
                0.03,
                0.25,
                f"{what}, {m.carton} a carton",
                name,
            )
        most = design.BLISTERS_MIN / m.carton * (1.01 + 0.04 * fleet.chance(machine, key))
        return Duty(0, most, None, None, f"{what}, {m.carton} a carton", name)
    if code == "CKW":
        if key == "mean":
            half = blister / 2
            return Duty(
                carton * 0.985,
                carton * 1.015,
                carton - half,
                carton + half,
                f"{m.carton} blisters of {blister:.1f} g; alarmed at half a blister",
                name,
            )
        v = (0.1 + carton * 0.002) * near(machine, key, 0.1)
        return below(v * 0.7, v * 1.3, v * 2.6, f"carton of {carton:.0f} g", name)
    if code == "BND":
        return spread(cartons / 10, 0.05, 0.3, "ten cartons a bundle", name)
    if code == "CPK":
        if key == "speed":
            return spread(cartons / m.case, 0.08, 0.5, f"{m.case} cartons a case", name)
        kg = carton * m.case / 1000 + 0.35
        return Duty(
            kg * 0.985,
            kg * 1.015,
            kg - 1.5 * carton / 1000,
            kg + 1.5 * carton / 1000,
            f"{m.case} cartons of {carton:.0f} g; alarmed at one and a half",
            name,
        )
    return None


def robot_cases(n: int) -> float:
    """Cases a minute reaching each palletiser when all its packing lines run."""
    lines = range(1, 5) if n == 1 else range(5, 10)
    return sum(design.BLISTERS_MIN / design.PACKING[i].carton / design.PACKING[i].case for i in lines)


@cache
def room_list() -> dict[str, rooms.Room]:
    return {r.tag: r for r in rooms.rooms()}


@cache
def clean_rooms() -> list[rooms.Room]:
    return [r for r in rooms.rooms() if r.grade == "D"]


@cache
def air_units() -> dict[str, tuple[str, float, float]]:
    return balances.ahus()


@cache
def loads() -> tuple[list[balances.Meter], list[tuple[str, float, float]]]:
    balances.balances()
    return list(balances.METERS), list(balances.WATER_METERS)


def room(r: rooms.Room, machine: str, key: str) -> Duty:
    text = f"{r.name}, grade {r.grade}"
    if key == "temp":
        return Duty(*r.temp, r.temp[0] - 2, min(r.temp[1] + 2, 27.5), text)
    if key == "rh":
        return Duty(*r.rh, None, min(r.rh[1] + 6, 65), text)
    low, high = (float(x) for x in rooms.limits_pa(r))
    return Duty(*r.pa, low, high, f"{r.flow}")


def place(machine: str, code: str, key: str) -> Duty | None:
    """Rooms, air, water and power."""
    n = int(machine.split("-")[-1]) if machine.split("-")[-1].isdigit() else 0
    f = near(machine, key)
    if code in ("ROM", "PRM"):
        return room(room_list()[machine], machine, key)
    if code == "DSP":
        r = room_list()[f"RM-{n:02}"]
        return room(r, machine, "dp")
    if code in ("PCT", "MBP"):
        r = clean_rooms()[n - 1]
        # Dust and people raise the count, clean air a minute lowers it (assumed).
        busy = (1.0 if r.open_product else 0.35) * (20 / r.changes) ** 0.7 * near(r.tag, key, 0.35)
        busy *= 0.5 + 0.7 * fleet.chance(r.tag, "people")  # some are crossed all day, some opened twice (assumed)
        most = {"p05": 420_000, "p5": 4_800, "air": 62, "settle": 24, "surface": 12, "moulds": 5}[key]
        limit = {"p05": 3_520_000, "p5": 29_300, "air": 200, "settle": 100, "surface": 50, "moulds": 25}[key]
        floor = {"p05": 0.15, "p5": 0.1}.get(key, 0.05)
        return below(most * busy * floor, most * busy, limit, f"{r.name}, {r.changes:g} air changes an hour")
    if code == "DCO":
        flow = 2600 if n <= 9 else 2400 if n == 10 else 4500
        if key == "airflow":
            return Duty(flow * 0.94 * f, flow * 1.06 * f, flow * 0.82, None, f"{flow:,} m3/h")
        if key != "fan_current":  # a counter without its own figure once took the fan's, unnoticed
            raise ValueError(f"{machine}: nothing for {key}")
        v = flow / 3600 * 7.5 * AMPS * f  # 4.5 kPa with filter and duct
        return below(v * 0.88, v * 1.12, v * 1.35, f"{flow:,} m3/h against 4.5 kPa")
    if code == "AHU":
        _, flow, fresh = air_units()[machine]
        share = 100 * fresh / flow
        kw = flow / 3600 * balances.SFP
        match key:
            case "supply_flow":
                return spread(flow * near(machine, key, 0.02), 0.05, 0.15, "its rooms' volumes and air changes")
            case "outside_damper":
                return Duty(max(share - 4, 5), min(share + 5, 97), None, None, f"{fresh:,.0f} m3/h of outdoor air")
            case "return_damper":
                return Duty(max(95 - share, 3), min(104 - share, 95), None, None, "what isn't outdoor air")
            case "fan_current":
                v = kw * 0.65 * AMPS * f
                return below(v * 0.85, v * 1.12, v * 1.4, f"{flow:,.0f} m3/h")
            case "return_fan":
                v = kw * 0.35 * AMPS * f
                return below(v * 0.85, v * 1.12, v * 1.45, f"{flow:,.0f} m3/h")
    if code == "EMT":
        m = loads()[0][n - 1]
        if key == "power":
            return below(m.low, m.high, m.high * 1.2, m.name)
        return Duty(0, m.year_mwh * 1000, None, None, m.name)
    if code == "MVM":
        total = loads()[0]
        low, high = (v * 1.014 for v in balances.together(total))
        if key == "power":
            return below(low, high, high * 1.12, "the sub-meters' sum and 1.4 % lost in the transformers")
        return Duty(0, sum(m.year_mwh for m in total) * 1014, None, None, "the sub-meters' sum and 1.4 %")
    if code == "WMT":
        name, top, day = loads()[1][n - 1]
        match key:
            case "flow":
                return below(0, top, top * 1.35, name)
            case "total":
                return Duty(0, day * 365, None, None, f"{name}: {day:.0f} m3 a day")
            case "night":
                v = day / 24 * (0.5 if n == 1 else 0.08 if "people" in name or "lab" in name else 0.45)
                return below(v * 0.5, v, v * 1.8 + 0.05, f"{name}; what runs at night")
    return None


def settled(machine: str, key: str) -> tuple[float, float]:
    """Another machine's own range, as the register gives it."""
    import build

    code, index = work.place_of()[machine]
    kind = build_types()[code]
    sensor = next(s for s in kind["sensors"] if s["key"] == key)
    h = fleet.history(machine, code, index, len(work.tags()[code]), kind["life"], kind["overhaul"])
    found, _ = build.own(machine, code, sensor, h, work.busy().get(machine))
    return min(d.low for d in found), max(d.high for d in found)


# Saturation pressure of the chillers' refrigerant (R134a), degC and kPa absolute (no source
# fetched: assumed, but the one stated point, 356 kPa at 5.5 degC in U94, lies on it).
BOILS = ((0, 292.8), (5, 349.7), (10, 414.6), (20, 571.7), (25, 665.4), (30, 770.2), (35, 886.9), (40, 1016.6))


def boils(t: float) -> float:
    for (a, p), (b, q) in itertools.pairwise(BOILS):
        if t <= b:
            return math.exp(math.log(p) + (math.log(q) - math.log(p)) * (t - a) / (b - a))
    raise ValueError(f"no pressure at {t} degC")


def reads_off(machine: str, key: str) -> float:
    """What a probe of this machine's own reads too high or too low, in its unit: another sensor doesn't share it."""
    code, index = work.place_of()[machine]
    kind = build_types()[code]
    h = fleet.history(machine, code, index, len(work.tags()[code]), kind["life"], kind["overhaul"])
    return sum(v * h.strength for name, how, v in h.effects if name == key and how == "+")


@cache
def build_types() -> dict[str, dict]:
    import build

    return build.types()


def air_unit(machine: str, key: str) -> Duty | None:
    """What an air handling unit's other sensors and its rooms say of one: one stream of air passes them all."""
    mine = [r for r in room_list().values() if r.ahu == machine]
    _, flow, fresh = air_units()[machine]
    share, size = fresh / flow, sum(r.supply for r in mine)
    by = fleet.chance(machine, "rooms") - 0.5
    if key == "heat_temp":  # the supply fan stands after the heating coil and warms the air
        rise = balances.SFP * 0.65 / 1.2
        low, high = (v - rise - reads_off(machine, "supply_temp") for v in settled(machine, "supply_temp"))
        return Duty(low, high, None, 32, f"its supply air, less {rise:.1f} K from the fan")
    if mine:
        temp, rh = ([sum(getattr(r, k)[i] * r.supply for r in mine) / size for i in (0, 1)] for k in ("temp", "rh"))
    else:  # a store's bay, or the laboratory: not among rooms.csv's rooms
        store = "Warehouse" in air_units()[machine][0]
        temp, rh = ([18.3 + by, 23.2 + by], [37 + 2 * by, 53 + 2 * by]) if store else ([20.6, 23.4], [36.0, 52.0])
    if key == "return_temp":  # lamps and motors under the ceiling, half a degree (assumed)
        return Duty(temp[0] + 0.1, temp[1] + 0.5, temp[0] - 2.5, 27.5, "its rooms' air")
    if key == "return_rh":
        return Duty(rh[0] - 1, rh[1] + 0.5, None, min(rh[1] + 6, 62), "its rooms' air")
    if key == "mixed_temp":
        outdoors = settled("WX-01", "temp")
        cold, warm = (share * v + (1 - share) * (t + 0.3) for v, t in zip(outdoors, temp, strict=True))
        return Duty(
            cold, warm, share * -2 + (1 - share) * 18, share * 42 + (1 - share) * 27, f"{share:.0%} from outdoors"
        )
    return None


def linked(machine: str, code: str, key: str) -> Duty | None:
    """What two machines joined by a pipe or a busbar both show: the one worked out from the other."""
    if (
        code == "RFL" and key == "vacuum"
    ):  # its line's pump, less what the pipe and the filter take (15 to 60 mbar, assumed)
        top = settled(f"{machine[:2]}-VP1", "vacuum")[1] - 15 - 45 * fleet.chance(machine, "pipe")
        return Duty(0, top, None, 780, "its line's vacuum pump, less the pipe's loss")
    if code == "AHU":
        return air_unit(machine, key)
    if code == "FBD" and key == "inlet_rh":  # g/kg: what its air unit's dew point holds
        off = reads_off(machine.replace("FBD", "DAH"), "dew") * 0.6  # a probe that drifts; some of it is true
        return Duty(
            *(balances.sat(v - off) for v in settled(machine.replace("FBD", "DAH"), "dew")),
            None,
            11,
            "its air unit's dew point",
        )
    if code == "DHU" and key == "dry_rh":  # the rotor warms the air it dries to 27 to 33 degC (assumed)
        cold, warm = (balances.sat(v) for v in settled(machine, "dry_dew"))
        return Duty(100 * cold / balances.sat(33), 100 * warm / balances.sat(27), None, 22, "its dew point, warmer")
    if code == "ADR" and key == "inlet_temp":  # the compressors' coolers, and a degree lost on the way (assumed)
        found = [settled(tag, "after_temp") for tag in work.tags()["ACP"]]
        off = fleet.chance(machine, key) - 0.5
        return Duty(
            min(a for a, _ in found) - 1 + off, max(b for _, b in found) - 1 + off, None, 49, "the compressors'"
        )
    if code == "ARC" and key == "far_p":  # what 200 m of main take at the least and the most flow (assumed)
        low, high = settled(machine, "pressure")
        lost = 0.1 + 0.1 * fleet.chance(machine, key)
        return Duty(low - lost, high - 0.03, 7, None, "its receiver, less the main's loss")
    if code == "PWL" and key == "return_temp":
        low, high = settled(machine, "supply_temp")
        gain = 0.3 + 0.5 * fleet.chance(machine, key)
        return Duty(low + 0.1, high + gain, None, 30, "the supply, warmed by its pump and the pipe")
    if code not in ("PMP", "CHL", "CTW", "TRF", "SWG", "CAP"):
        return None
    n = int(machine.split("-")[-1])
    if code == "PMP" and key == "flow":
        v = 200 if machine.startswith("CWP") else 150
        return Duty(v * 0.86, v * 1.12, 90, None, f"designed for {v} m3/h (work.py)")
    if code in ("CHL", "CTW"):
        slip = 0.6 * (fleet.chance(machine, key, "slip") - 0.5)  # two thermometers on one pipe (assumed)
        cold, warm = settled(f"CT-{n:02}", "basin")
        flow = sum(settled(f"CWP-{n:02}", "flow")) / 2
        # Its condenser gives off the cold its own chilled water shows, and the power that took.
        cooled, supply = settled(f"CH-{n:02}", "chw_return"), sum(settled(f"CH-{n:02}", "chw_supply")) / 2
        through = sum(settled(f"CHP-{n:02}", "flow")) / 2
        heat = [(v - supply) * through / flow * (1 + 1 / work.COP) for v in cooled]  # K, at its least and its most
        back = (cold + heat[0], warm + heat[1])
        if key == "chw_flow":
            k = 1 + slip / 30
            return Duty(*(v * k for v in settled(f"CHP-{n:02}", "flow")), 90, None, "its own pump's flow")
        if key == "cw_in":
            return Duty(cold + slip, warm + slip, None, 33, "its tower's basin")
        if key == "return":
            return Duty(*back, None, 40, "the basin, and the heat its chiller gives off")
        if key == "cw_out":
            return Duty(back[0] + slip, back[1] + slip, 19, 50, "what its tower gets back")
        if key == "cond_p":
            near_by = settled(machine, "cond_approach")
            return Duty(*(boils(a + b) for a, b in zip(back, near_by, strict=True)), None, 1100, "the refrigerant's")
        if key == "evap_p":
            (a, b), (c, d) = settled(machine, "chw_supply"), settled(machine, "evap_approach")
            return Duty(boils(a - d), boils(b - c), 300, None, "the refrigerant's")
        return None
    low, high = balances.board(n) if loads() else (0.0, 0.0)
    kva = (low / 0.96 * 1.01, high / 0.96 * 1.01)
    match key:
        case "power":
            return Duty(low, high, None, 1500, "the meters of its board")
        case "i_l1" | "i_l2" | "i_l3":
            k = 1000 / (3**0.5 * 400 * 0.96) * (1 + 0.03 * (fleet.chance(machine, key) - 0.5))
            return Duty(low * k, high * k, None, 2300, "its power at 400 V; the phases differ a little")
        case "kvar":  # from a power factor of 0.86 to 0.965 (assumed)
            return Duty(low * 0.32, high * 0.32, None, 600, "what its board's motors need")
        case "stages":
            return Duty(int(low * 0.32 / 50), math.ceil(high * 0.32 / 50), None, 12, "50 kvar each")
        case "load":
            return Duty(*kva, None, 1600, "its board, and 1 % lost")
        case "oil_temp" | "winding_temp":  # 60 K of rise at full load, a fifth of it without load (assumed)
            part = [(v / 1600) ** 1.6 for v in (kva[0], kva[1] * 0.85)]  # the oil is too slow for a peak
            oil = (22 + 60 * (0.2 + 0.8 * part[0]), 29 + 60 * (0.2 + 0.8 * part[1]))
            if key == "oil_temp":
                return Duty(*oil, None, 80, "its load and the room")
            hot = (kva[1] / 1600) ** 1.6
            return Duty(oil[0] + 20 * part[0] + 1, oil[1] + 20 * hot, None, 85, "the oil, and up to 20 K at full load")
    return None


def duties(machine: str, code: str, key: str, motor: bool = False, idle: bool = False) -> Iterator[Duty]:
    tag = f"{machine.lower().replace('-', '')}.{key}"
    if (year := (material.counters() | work.counters()).get(tag)) is not None:
        yield Duty(0, year, None, None, "what passed it in the year (material.py, work.py)")
        return
    if motor:
        low, high, how = work.motor(machine, key, idle)
        yield Duty(low, high, None, None, how)
        return
    if (mine := controls.own(machine, code, key)) is not None:
        yield Duty(*mine)
        return
    if (joined := linked(machine, code, key)) is not None:
        yield joined
        return
    if code == "GAS" and key == "flow":  # its two boilers, seldom both at their most
        most = sum(work.boiler(f"BO-{i:02}", "gas_flow")[1] for i in (1, 2)) * 0.85
        yield Duty(0, most, None, 450, "the two boilers; no flow between two fires")
        return
    if code == "HWS" and key == "flow":
        v = work.hot_water(machine)
        yield Duty(v * 0.75, v * 1.25, None, 30, "what its rooms, sinks or washers ask")
        return
    if code == "BLR":
        low, high, limit, how = work.boiler(machine, key)
        yield Duty(low, high, None, limit, how)
        return
    if code in ("COA", "CSP"):
        load, made = design.PANS[int(machine[-1])]
        found = [coating(machine, code, key, load, m) for m in made]
    elif code == "TBH":
        load, _ = design.PANS[int(machine[-1])]
        kg = (load + 190) * near(machine, key, 0.02)
        found = [below(0, kg, kg * 1.3, f"{load} kg of tablets and the container")]
    elif code == "VIS":
        v = (560_000 if machine.endswith("1") else 420_000) * near(machine, key)
        if key.startswith("rej"):  # a minute, and its three causes (shares assumed)
            part = {"rejects": 1.0, "rej_shape": 0.45, "rej_colour": 0.4, "rej_size": 0.15}[key]
            v *= 0.85 / 60 * design.SEEN_BAD * part
            yield below(v * 0.5, v * 1.7, v * 5, f"{design.SEEN_BAD:.1%} of the tablets")
            return
        found = [
            below(v * 0.75, v, 830_000, "round tablets" if machine.endswith("1") else "the long tablet, and some round")
        ]
    elif code == "HTW":
        found = [tablet(key, m, True, near(machine, key, 0.01)) for m in design.MEDICINES]
    elif code == "PAL":
        v = robot_cases(int(machine[-1]))
        found = [below(v * 0.3, v, 13, "the cases of its packing lines, a pick each")]
    elif code == "PLB":
        v = robot_cases(int(machine[-1])) * 60 / 72
        found = [Duty(0, math.ceil(v), None, None, "its robot's cases, 72 a pallet")]
    elif code in ("BLI", "CRT", "CKW", "SER", "BND", "CPK"):
        found = [packing(machine, code, key, design.PACKING[line_of(machine)])]
    elif machine[0] == "L" and machine[1].isdigit():
        found = [line_duty(machine, code, key, m) for m in design.LINES[line_of(machine)]]
    else:
        found = [place(machine, code, key)]
    yield from (d for d in found if d)


def running(machine: str) -> dict[str, float]:
    """Hours a year each medicine runs on a line."""
    n = line_of(machine)
    by = design.line_tablets(n)
    return {m.name: by[m.name] / m.rate for m in design.LINES[n]}


def events(machine: str, what: str) -> float:
    """How often a year something recorded once an event happens on a machine of a line."""
    by = {m.name: m for m in design.MEDICINES}
    if what in ("case", "roll"):
        m = design.PACKING[line_of(machine)]
        count = design.pack_line_blisters(line_of(machine))
        if what == "case":
            return count / m.carton / m.case
        strokes = count / STROKE[m.name]
        # A forming film of 1,200 m and a foil of 3,000 m, 0.12 m a stroke (assumed), and once an hour.
        return strokes * 0.12 / 1200 + strokes * 0.12 / 3000 + count / design.BLISTERS_MIN / 60
    hours = running(machine)
    if what == "refill":
        duty = feeder(line_of(machine), int(machine[-1]))
        return sum(h * duty[k].refills for k, h in hours.items() if k in duty)
    if what in ("cell", "key"):
        return sum(h * 3600 / by[k].fill_s for k, h in hours.items())
    if what == "batch":
        return sum(h * by[k].solution for k, h in hours.items()) / 160
    if what == "check":
        return sum(hours.values()) * 2
    raise KeyError(f"{machine}: {what}")
