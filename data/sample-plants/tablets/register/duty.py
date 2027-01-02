"""Each machine's own normal range and alarm limits, for every sensor whose value follows the product, the room or
the load (`design` in `types/*.txt`).

`own(machine, code, key)` gives one `Duty` a medicine (or one without a medicine); a machine that makes two
medicines has the widest of its ranges in `sensors.csv` and each medicine's own in `setpoints.csv`. The process
numbers come from `design.py`, the rooms' from `rooms.py`, air, water and power from `balances.py`; tolerances, powder
densities and motor constants here are assumed."""

import math
import zlib
from collections.abc import Iterator
from dataclasses import dataclass
from functools import cache

import balances
import design
import rooms
from design import CHOL, DIAB, PRESSURE, Medicine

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
AMPS = 1.7  # A per kW at 400 V, power factor 0.85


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
    if code == "DLM":
        if key == "speed":
            return spread((420 + 6 * before) * f, 0.03, 0.2, f"{before:.0f} kg/h of powder", name)
        v = (0.75 + 0.022 * before) * f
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
                v = 0.7 + 0.35 * torque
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
        v = m.dryer_air / 3600 * 9 / 0.5 * AMPS * f
        return below(v * 0.9, v * 1.1, v * 1.4, f"{m.dryer_air:.0f} m3/h against 9 kPa", name)
    if code == "DGM":
        if key == "key_mass":
            return spread(
                m.granules * m.fill_s / 3.6,
                0.05,
                0.15,
                f"one dryer cell: {m.granules:.0f} kg/h x {m.fill_s:.0f} s",
                name,
            )
        v = (1.3 + 0.03 * m.granules) * f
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
    amps = (4 + 0.42 * force) * AMPS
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
            return spread(w, 0.015, 0.05, f"{w:.0f} mg", m.name)
        case "hardness":
            low, high = (x * f * (1.12 if coated else 1) for x in m.hardness)
            return Duty(low, high, low * 0.78, high * 1.25, "tensile strength on the tablet's own section", m.name)
        case "thickness":
            return spread(thick, 0.02, 0.05, f"{w:.0f} mg at 1.2 g/mL", m.name)
        case "diameter":
            return Duty(m.size - 0.03, m.size + 0.04 * f, m.size - 0.15, m.size + 0.15, "the punch", m.name)
    return None


def coating(machine: str, code: str, key: str, load: int, m: Medicine) -> Duty | None:
    f, name = near(machine, key), m.name
    share = m.coat / m.weight
    solids = {CHOL.name: 17.0, DIAB.name: 19.0, PRESSURE.name: 17.5}[name]
    spray = load * share / (solids / 100) * 1.1  # kg a load, a tenth lost
    air, k = 2680 * load / 140, load / 350
    if code == "CSP":
        if key == "solids":
            return Duty(solids - 0.6, solids + 0.6, solids - 1.8, solids + 1.8, "the medicine's recipe", name)
        return below(0, spray * 1.25 * f, spray * 1.5, f"one load's {spray:.0f} kg and a fifth more", name)
    rate = 2.05 * load
    inlet = {CHOL.name: 56.5, DIAB.name: 61.0, PRESSURE.name: 55.5}[name]
    match key:
        case "inlet_temp":
            return Duty(inlet - 2.2, inlet + 2.2, inlet - 8, inlet + 8, "the medicine's recipe", name)
        case "exhaust_temp":
            v = 46.9 if m is DIAB else 44.8
            return Duty(v - 1.7, v + 1.7, v - 5, v + 5, "the medicine's recipe", name)
        case "bed_temp":
            v = (43.9 if m is DIAB else 43.2) * near(machine, key, 0.005)
            return Duty(v - 1.0, v + 1.0, v - 4, v + 4.5, "the medicine's recipe", name)
        case "inlet_flow" | "exhaust_flow":
            v = air * (1 if key == "inlet_flow" else 1.04) * f
            return spread(v, 0.06, 0.14, f"2,680 m3/h for 140 kg (C82) scaled to {load} kg", name)
        case "exhaust_rh":
            v = (20 if m is DIAB else 22) * f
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
            return Duty(0, per_min, None, None, what, name)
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
        return Duty(0, cartons, None, None, f"{what}, {m.carton} a carton", name)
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
        most = {"p05": 420_000, "p5": 4_800, "air": 62, "settle": 24, "surface": 12, "moulds": 5}[key]
        limit = {"p05": 3_520_000, "p5": 29_300, "air": 200, "settle": 100, "surface": 50, "moulds": 25}[key]
        floor = {"p05": 0.15, "p5": 0.1}.get(key, 0.05)
        return below(most * busy * floor, most * busy, limit, f"{r.name}, {r.changes:g} air changes an hour")
    if code == "DCO":
        flow = 2600 if n <= 9 else 2400 if n == 10 else 4500
        if key == "airflow":
            return Duty(flow * 0.94 * f, flow * 1.06 * f, flow * 0.82, None, f"{flow:,} m3/h")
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
        # Four fifths of what can run together (assumed, as for the transformers); a quiet Sunday is 60 % of the mean.
        low = sum(m.year_mwh for m in total) * 1000 / 8760 * 0.6
        high = balances.PEAK[0] * 0.8 * 1.014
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


def duties(machine: str, code: str, key: str) -> Iterator[Duty]:
    if code in ("COA", "CSP"):
        load, made = design.PANS[int(machine[-1])]
        found = [coating(machine, code, key, load, m) for m in made]
    elif code == "TBH":
        load, _ = design.PANS[int(machine[-1])]
        kg = (load + 190) * near(machine, key, 0.02)
        found = [below(0, kg, kg * 1.3, f"{load} kg of tablets and the container")]
    elif code == "VIS":
        v = (560_000 if machine.endswith("1") else 420_000) * near(machine, key)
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
