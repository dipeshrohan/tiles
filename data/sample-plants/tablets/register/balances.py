"""How many supporting machines the plant needs, from air, heat, steam, compressed air, water and test hours.

`build.py` writes the rows to `balances.csv`. Each row says whether its value is an input from a source
(E12 is the 12th row of `sources/tab-extra.csv`), an assumed input, derived from the rows above it, or the
count proposed. Physical constants (air 1.2 kg/m3 and 1.006 kJ/kg K, water 2,501 kJ/kg to evaporate and
4.19 kJ/kg K) carry no source."""

import math

import design

ROWS: list[dict[str, str]] = []
AIR, CP, LATENT, WATER = 1.2, 1.006, 2501, 4.19


def put(part: str, item: str, value: float, unit: str, basis: str, how: str) -> float:
    text = f"{value:,.1f}".rstrip("0").rstrip(".") if abs(value) < 100 else f"{value:,.0f}"
    ROWS.append({"part": part, "item": item, "value": text, "unit": unit, "basis": basis, "how": how})
    return value


def sat(t: float) -> float:
    """Moisture of saturated air, g/kg, at sea level (Magnus)."""
    p = 6.112 * math.exp(17.62 * t / (243.12 + t))
    return 622 * p / (1013.25 - p)


def heat(t: float, w: float) -> float:
    """Enthalpy of moist air, kJ/kg, w in g/kg."""
    return CP * t + w / 1000 * (LATENT + 1.86 * t)


# The rooms: group, rooms, m2 each, height m, air changes an hour, m3/h of outdoor air a room beyond the share,
# and whether each room group of the same number shares air (False: each line its own, so powders don't mix).
# Areas, heights and the changes of the less strict rooms are assumed; 20 is the top of H59's 6 to 20.
ROOMS = [
    ("dispensary and sampling", 6, 35, 3, 20, 400, "shared"),
    ("line suites", 6, 220, 3, 20, 1200, "own"),
    ("coating", 5, 60, 3, 20, 500, "own"),
    ("inspection and bulk tablets", 3, 120, 3, 15, 0, "shared"),
    ("washing and tools", 6, 55, 3, 15, 800, "shared"),
    ("air locks and gowning", 16, 18, 3, 20, 0, "shared"),
    ("corridors", 4, 150, 3, 12, 0, "shared"),
    ("packing", 6, 200, 3.5, 10, 0, "own"),
    ("warehouse", 4, 2200, 9, 0.8, 0, "own"),
    ("laboratory", 8, 75, 3, 8, 1500, "shared"),
]
AHU_MAX = 18_000  # m3/h, assumed: the largest unit in types/7-air.txt
FRESH = 0.15  # H29: 10 to 20 %
OUT_T, OUT_W = 30.6, 14.0  # E12: 87 degF, 98 gr/lb
WIN_T = 3.9  # E13: 39 degF
ROOM_T, ROOM_W = 23.0, 7.9  # 45 %RH at 23 degC, the middle of types/7-air.txt
COIL_T = 11.0  # assumed
SUPPLY_T = 17.0  # assumed
SFP = 3.5  # kW per m3/s, supply and return together, assumed (two filters and a HEPA)


def air() -> dict[str, float]:
    units: dict[str, int] = {}
    total = fresh_total = 0.0
    for name, rooms, area, height, changes, extra, sharing in ROOMS:
        each = area * height * changes
        flow = rooms * each
        n = rooms * math.ceil(each / AHU_MAX) if sharing == "own" else math.ceil(flow / AHU_MAX)
        fresh = max(flow * FRESH, rooms * extra)
        put("air", f"Supply air, {name}", flow, "m3/h", "derived",
            f"{rooms} x {area} m2 x {height} m x {changes} changes/h (areas assumed; at most 20: H59)")  # fmt: skip
        put("air", f"Air handling units, {name}", n, "units", "proposed",
            f"at most {AHU_MAX:,} m3/h each, " + ("one a line, pan or hall, so their air isn't shared" if sharing == "own"
            else "shared by the rooms"))  # fmt: skip
        units[name] = n
        total += flow
        fresh_total += fresh
    put("air", "Supply air, all", total, "m3/h", "derived", "the sum")
    put("air", "Outdoor air, all", fresh_total, "m3/h", "derived",
        "15 % (H29), or what is extracted from the rooms when that is more (assumed)")  # fmt: skip
    put("air", "Air handling units, all", sum(units.values()), "units", "proposed", "the sum")
    return {"total": total, "fresh": fresh_total, "fan": total / 3600 * SFP}


def process() -> dict[str, float]:
    """Drying and coating air, and the heat they take."""
    water = {}
    for name, (_, route, _, _, core) in design.MEDICINES.items():
        if route == "wet":
            dry = sum(core.get(k, 0) for k in ("active", "cellulose", "lactose", "binder")) * design.LINE_RATE / 1e6
            put("process", f"Dry granules an hour, {name}", dry, "kg/h", "derived", "the formula at the line's rate")
            water[name] = (dry, dry * 0.23)
    top = max(d for d, _ in water.values())
    lines = {"diabetes 500 mg": 2, "blood pressure 50 mg": 2}
    dry_air = sum(water[n][0] / 25 * 400 * k for n, k in lines.items())
    put("process", "Dryer air, four wet lines", dry_air, "m3/h", "derived",
        "400 m3/h for 25 kg/h (K112), scaled by the granules; two lines each medicine")  # fmt: skip
    put("process", "Dryer air, largest line", top / 25 * 400, "m3/h", "derived", "the same, diabetes")
    evap = sum(water[n][1] * k for n, k in lines.items())
    put("process", "Granulation water evaporated", evap, "kg/h", "derived", "23 % of the dry powder (K100)")
    coat_each = 2680 * design.COAT_KG / 140
    coat = 4 * coat_each
    put("process", "Coating air, four pans at once", coat, "m3/h", "derived",
        "2,300 to 3,060 m3/h for 120 to 160 kg (C82) scaled to 350 kg; four of five at once assumed")  # fmt: skip
    return {"dry": dry_air, "coat": coat, "evap": evap}


def cooling(a: dict[str, float], p: dict[str, float]) -> float:
    mixed = (a["fresh"] * heat(OUT_T, OUT_W) + (a["total"] - a["fresh"]) * heat(ROOM_T, ROOM_W)) / a["total"]
    off = heat(COIL_T, min(sat(COIL_T), OUT_W))
    share = 0.85  # assumed: the warehouse, offices and corridors aren't all cooled to the coil's 11 degC at once
    coils = put("cooling", "Air handling coils", a["total"] / 3600 * AIR * (mixed - off) * share, "kW", "derived",
                "all supply air mixed with outdoor air at 87 degF and 98 gr/lb (E12), cooled to 11 degC; 85 % at once")  # fmt: skip
    proc = (p["dry"] + p["coat"]) / 3600 * AIR * (heat(OUT_T, OUT_W) - heat(9, sat(9)))
    put("cooling", "Pre-cooling the drying and coating air", proc, "kW", "derived", "outdoor air cooled to 9 degC")
    small = put("cooling", "Machines and purified water", 150, "kW", "assumed",
                "blister machines, granulators, presses, water loops")  # fmt: skip
    load = put("cooling", "Chilled water load on a design day", coils + proc + small, "kW", "derived", "the sum")
    need = math.ceil(load / 1200)
    put("cooling", "Chillers", need + 1, "machines", "proposed",
        f"1,200 kW each (types/9-energy.txt): {load / 1200:.1f} carry the load, and one stands by")  # fmt: skip
    power = load / 3.517 * 0.6
    put("cooling", "Chillers' power on a design day", power, "kW", "derived",
        "0.6 kW a ton (assumed; makers claim 0.48 to 0.52 at best, E14)")  # fmt: skip
    rejected = load + power
    put("cooling", "Water evaporated by the towers, design day", rejected * 3.6 / 2430, "m3/h", "derived",
        "the heat of the load and the chillers' power")  # fmt: skip
    return power


def steam(a: dict[str, float], p: dict[str, float]) -> float:
    mixed_t = (a["fresh"] * WIN_T + (a["total"] - a["fresh"]) * ROOM_T) / a["total"]
    winter = put("steam", "Heating the supply air, winter design", a["total"] / 3600 * AIR * CP
                 * max(0.0, 20 - mixed_t), "kW", "derived", "outdoor air at 39 degF (E13), supplied at 20 degC")  # fmt: skip
    reheat = put("steam", "Reheating after the coils, summer", a["total"] / 3600 * AIR * CP * (SUPPLY_T - COIL_T)
                 * 0.5, "kW", "derived", "from 11 to 17 degC, half the air (assumed)")  # fmt: skip
    dry = (p["dry"] * (80 - 9) + p["coat"] * (65 - 9)) / 3600 * AIR * CP
    put("steam", "Heating the drying and coating air", dry, "kW", "derived", "from 9 to 80 degC (K108) and 65 degC")
    desiccant = put("steam", "Reactivating the dehumidifiers", 3 * 3700 / 3600 * AIR * CP * 97, "kW", "derived",
                    "three at once, 3,700 m3/h each (assumed) warmed by 95 to 100 K (H36)")  # fmt: skip
    wash = put("steam", "Hot water for washing", 4000 / 3600 * WATER * 60, "kW", "derived",
               "4 m3 an hour at once (assumed), from 15 to 75 degC")  # fmt: skip
    load = max(winter, reheat) + dry + desiccant + wash
    put(
        "steam", "Steam load on a design day", load, "kW", "derived", "the larger of winter and reheating, and the rest"
    )
    flow = load * 3.6 / 2050 * 1.15
    put("steam", "Steam at the boilers", flow, "t/h", "derived",
        "2,050 kJ/kg at 7.7 bar, and 15 % for the deaerator and losses (assumed)")  # fmt: skip
    put("steam", "Boilers", math.ceil(flow / 5) + 1, "machines", "proposed",
        f"5 t/h each (types/9-energy.txt): {flow / 5:.1f} carry the load, and one stands by")  # fmt: skip
    return flow


def dehumidify(p: dict[str, float]) -> None:
    need = (p["dry"] + p["coat"]) / 11500
    put("air", "Desiccant dehumidifiers", math.ceil(need) + 1, "machines", "proposed",
        f"11,500 m3/h each (H46, H47): {need:.1f} dry the coating and dryer air below what chilled water reaches, "
        "and one the bulk tablet stores; the rooms' 40 to 55 %RH needs none")  # fmt: skip


def compressed() -> float:
    users = [
        ("Presses", 6, 0.100, "derived", "100 l/min average each (C35)"),
        ("Tablet dedusters", 6, 0.10, "assumed", "a small one takes 1 to 2 cfm (C55)"),
        ("Blister machines", 6, 0.5, "assumed", "a small one needs 0.25 m3/min or more (P38, not found again)"),
        ("Cartoners", 6, 0.06, "assumed", "a small one takes 2 m3/h (P78, not found again)"),
        ("Weighers, serialisation, bundlers, case packers", 6, 0.45, "assumed", "for the four machines of a line"),
        ("Coating guns, four pans at once", 4, 2.4, "assumed", "8 guns a pan at 0.3 m3/min for atomising and pattern"),
        ("Powder conveying, six lines", 6, 0.8, "assumed", "valves, filters and refill hoppers"),
        ("Granulator, dryer and mill valves", 4, 0.6, "assumed", "and the dryer filters' blow-back"),
        ("Dust collectors' pulses", 9, 0.35, "assumed", ""),
        ("Inspection machines' ejectors", 2, 1.0, "assumed", ""),
        ("Washing, palletising, valves of the plant rooms", 1, 3.0, "assumed", ""),
    ]
    total = sum(put("compressed air", name, n * each, "m3/min", basis, how or f"{n} x {each} m3/min")
                for name, n, each, basis, how in users)  # fmt: skip
    flow = total * 1.15 / 0.86
    put("compressed air", "Air to be made", flow, "m3/min", "derived",
        "15 % leaks (assumed) and 14 % of the dryers' rating to purge them (U179: 10 to 18)")  # fmt: skip
    need = math.ceil(flow / 34)
    put("compressed air", "Compressors", need + 1, "machines", "proposed",
        f"34 m3/min each (types/9-energy.txt): {flow / 34:.1f} carry the load, and one stands by")  # fmt: skip
    return flow


def water(p: dict[str, float], steam_flow: float) -> None:
    days = design.LINE_HOURS / 24
    loads = sum(n * (sum(c.values()) + f) for n, _, _, f, c in design.MEDICINES.values()) / 1e9 * 1000 / design.COAT_KG
    pw = [
        ("Granulation", p["evap"] * 24 * design.LINE_OEE / 1000, "derived", "23 % of the powder, 55 % of the day"),
        ("Coating suspension", loads / days * 42 / 1000, "derived", "42 kg a load: 3 % coat at 20 % solids (C108)"),
        ("Washing the coating pans", 5 * 590 / 0.3 / 1000 / 7, "derived", "1,967 L a wash (E15), once a week each"),
        ("Washing the lines", 6 * 3.0 / 7, "assumed", "3 m3 of purified water a line, once a week"),
        ("Rinsing containers and parts", 30 * 40 * 5 / 1000, "derived", "30 a day (assumed), 5 min at 40 l/min (H175)"),
        ("Laboratory", 2.0, "assumed", ""),
    ]
    day = sum(put("water", f"Purified water, {n}", v, "m3/day", b, h or "no source") for n, v, b, h in pw)
    put("water", "Purified water a day", day, "m3/day", "derived", "the sum")
    put("water", "Purified water generators", 2, "machines", "proposed",
        f"3.8 m3/h each (types/8-water.txt) makes the day's water in {day / 3.8:.1f} h: one is enough, one stands by")  # fmt: skip
    city = put("water", "Town water for washing", 30 * 100 * 8 / 1000 + 6 * 6 / 7, "m3/day", "derived",
               "30 containers a day, 8 min at 100 l/min (H174); 6 m3 a line wash (assumed)")  # fmt: skip
    reject = day * (1 / (0.72 * 0.82) - 1)
    put("water", "Water the membranes reject", reject, "m3/day", "derived", "72 % and 82 % recovered (H120, H121)")
    blow = steam_flow * 24 * 0.5 * 0.06 + 10
    put("water", "Blowdown of boilers and towers", blow, "m3/day", "derived",
        "6 % of the feedwater at half load (U60: 4 to 8), and 10 m3 from the towers (assumed)")  # fmt: skip
    drain = day - p["evap"] * 24 * design.LINE_OEE / 1000 - loads / days * 42 / 1000 + city + reject + blow + 15
    put(
        "water",
        "Effluent a day",
        drain,
        "m3/day",
        "derived",
        "all but what evaporates, and 15 m3 from people (assumed)",
    )
    put("water", "Effluent an hour, average", drain / 24, "m3/h", "derived", "one plant, as proposed")


def laboratory() -> None:
    """Instruments: tests a year x hours each / the hours an instrument works."""
    hours = 300 * 16
    lots, powders, pulls = 1000, 250, 250
    put("laboratory", "Lots a year", lots, "lots", "assumed", "about 3 million tablets each")
    put("laboratory", "Deliveries of powder tested", powders, "a year", "assumed", "")
    put(
        "laboratory",
        "Stability samples drawn",
        pulls,
        "a year",
        "assumed",
        "three medicines, 9 lots, 3 climates, 3 times",
    )
    work = [
        ("Liquid chromatographs", (lots + pulls) * 18.5 + powders * 8 + 400 * 3, 1, 7200 * 0.5,
         "18.5 h a lot (content, impurities, dissolution), 8 h a powder, 3 h a cleaning check; half of 7,200 h"),
        ("Dissolution testers", lots * 3.5 + pulls * 3, 4, hours * 0.7, "3.5 tests a lot, 4 h each"),
        ("Disintegration testers", lots * 2, 1, hours * 0.7, "2 a lot, 1 h each"),
        ("Hardness testers", lots * 4, 0.5, hours * 0.7, "4 a lot, half an hour each"),
        ("Friability testers", lots * 2, 0.5, hours * 0.7, "2 a lot, half an hour each"),
        ("Water titrators", lots * 2 + powders * 2 + pulls, 0.5, hours * 0.7, "half an hour each"),
        ("Ultraviolet spectrometers", 1000, 1, hours * 0.7, "1,000 tests, 1 h each"),
        ("Infrared spectrometers", 5200, 0.25, hours * 0.7, "each container of active ingredient"),
        ("Particle sizers", 1800, 1, hours * 0.7, "1 h each"),
        ("Tapped density testers", 1800, 0.5, hours * 0.7, "half an hour each"),
    ]  # fmt: skip
    for name, tests, each, available, how in work:
        need = tests * each / available
        put("laboratory", name, max(2, math.ceil(need * 1.2)), "instruments", "proposed",
            f"{need:.1f} by hours ({how}; assumed, people's work is 0.5 to 3.8 h a test: E16), "
            "a fifth more, and never fewer than two")  # fmt: skip


def power(a: dict[str, float], chillers: float, air_flow: float) -> None:
    parts = [
        ("Fans of the air handling", a["fan"], f"{SFP} kW per m3/s (assumed)"),
        ("Chillers", chillers, "above"),
        ("Pumps and towers", chillers * 0.35, "35 % of the chillers' power (assumed)"),
        ("Compressors", air_flow * 200 / 34, "200 kW for 34 m3/min (types/9-energy.txt)"),
        ("Lines", 6 * 160, "160 kW each (assumed)"),
        ("Coating", 5 * 60, "60 kW a pan (assumed)"),
        ("Packing", 6 * 60, "60 kW a line (assumed)"),
        ("Lights, warehouse, laboratory, offices, water, dust", 650, "assumed"),
    ]
    total = sum(put("power", n, v, "kW", "assumed" if "assumed" in h else "derived", h) for n, v, h in parts)
    put("power", "Largest load", total * 0.8 / 0.95, "kVA", "derived", "80 % at once (assumed), power factor 0.95")
    need = total * 0.8 / 0.95 / (2500 * 0.7)
    put("power", "Transformers", math.ceil(need) + 1, "machines", "proposed",
        f"2.5 MVA each, loaded to 70 % (assumed): {need:.1f} carry the load, and one stands by")  # fmt: skip


def balances() -> list[dict[str, str]]:
    ROWS.clear()
    a, p = air(), process()
    dehumidify(p)
    chillers = cooling(a, p)
    flow = steam(a, p)
    made = compressed()
    water(p, flow)
    laboratory()
    power(a, chillers, made)
    return ROWS
