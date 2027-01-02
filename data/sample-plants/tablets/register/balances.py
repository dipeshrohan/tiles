"""How many supporting machines the plant needs, from flows, heat, air, water, moves and test hours.

`build.py` writes the rows to `balances.csv` and refuses to build when a count proposed here isn't the count in
`machines.txt` (the column `type`). Each row says whether its value is an input from a source (E12 is the 12th row of
`sources/tab-extra.csv`), an assumed input, derived from the rows above it, or the count proposed. Physical constants
(air 1.2 kg/m3 and 1.006 kJ/kg K, water 2,501 kJ/kg to evaporate and 4.19 kJ/kg K) carry no source."""

import math
from dataclasses import dataclass
from functools import cache

import design
import material
import rooms

ROWS: list[dict[str, str]] = []
AIR, CP, LATENT, WATER = design.AIR, design.CP, design.LATENT, 4.19
N_LINES, N_WET, N_PACK, N_PANS = len(design.LINES), len(design.wet_lines()), len(design.PACKING), len(design.PANS)
DAYS = design.LINE_HOURS / 24
POWDER = sum(material.bought().values()) / 1000  # t a year
# Containers washed a day: powder brought to the lines in 150 kg, and tablets moved twice in 350 kg (assumed).
PAN_WASHES = N_PANS * 1.3 / 7  # a day
WASHES = round(POWDER / DAYS / 0.150 + 2 * POWDER / 1.02 / DAYS / 0.350)
# Lisbon, January to December: the mean of each day's lowest and highest temperature, degC (N1 to N12), and the mean
# relative humidity, % (N25 to N36: an earlier period, 1961 to 1990).
LISBON = (
    (7.8, 14.4, 80), (8.4, 15.7, 78), (10.3, 18.4, 71), (11.8, 19.9, 69), (14.1, 22.8, 66), (16.5, 26.1, 66),
    (18.0, 28.3, 63), (18.5, 29.0, 61), (17.4, 26.8, 67), (14.9, 22.6, 72), (11.2, 17.6, 77), (8.7, 14.9, 79),
)  # fmt: skip
BOILER = 0.82  # N145: 80 to 85 % from fuel to steam
GAS_KWH = 10.35  # kWh a m3 of natural gas, net (N147)
AIR_KW, AIR_IDLE = 6.0, 0.2  # kW per m3/min made (N119: 5.8; N128: 6.0 to 7.8); share of it while unloaded (N121)
EVAPORATED = 1.316  # L a kWh of heat given to a tower (N141)
POINTS = N_WET + N_PANS + 3 + 2 + 2 + N_LINES + 1 + 3  # where purified water is drawn


@dataclass(frozen=True)
class Meter:
    """An electricity meter: what it feeds, and the power while that runs."""

    name: str
    low: float
    high: float
    year_mwh: float


METERS: list[Meter] = []
PEAK = [0.0]  # kW, when everything that runs together runs
BOARDS = (  # what each of the three transformers and its switchboard feeds (assumed), by the meters' names
    (
        "line ",
        "coating pan",
        "air handling, lines",
        "air handling, coating",
        "dust",
        "dehumid",
        "inspection",
        "production",
    ),
    ("chiller", "compressor", "cooling pumps", "boiler", "purified", "effluent", "washing"),
    (
        "packing line",
        "air handling, packing",
        "air handling, dispensary",
        "warehouse",
        "laboratory",
        "offices",
        "server",
    ),
)
WATER_METERS: list[tuple[str, float, float]] = []  # name, m3/h at most, m3 a day


def put(part: str, item: str, value: float, unit: str, basis: str, how: str, kind: str = "") -> float:
    text = f"{value:,.1f}".rstrip("0").rstrip(".") if abs(value) < 100 else f"{value:,.0f}"
    ROWS.append({"part": part, "item": item, "value": text, "unit": unit, "basis": basis, "how": how, "type": kind})
    return value


def need(part: str, item: str, busy: float, count: int, kind: str, how: str) -> None:
    """A count proposed for a group that `busy` machines could just carry."""
    put(part, item, count, "machines", "proposed", f"{busy:.2f} would carry it ({how}); {busy / count:.0%} used", kind)


def sat(t: float) -> float:
    """Moisture of saturated air, g/kg, at sea level (Magnus)."""
    p = 6.112 * math.exp(17.62 * t / (243.12 + t))
    return 622 * p / (1013.25 - p)


def heat(t: float, w: float) -> float:
    """Enthalpy of moist air, kJ/kg, w in g/kg."""
    return CP * t + w / 1000 * (LATENT + 1.86 * t)


AHU_MAX = 18_000  # m3/h, assumed: the largest unit in types/7-air.txt
FRESH = 0.15  # H29: 10 to 20 %
OUT_T, OUT_W = 30.6, 14.0  # E12: 87 degF, 98 gr/lb
WIN_T = 3.9  # E13: 39 degF
ROOM_T, ROOM_W = 23.0, 7.9  # 45 %RH at 23 degC
COIL_T = 11.0  # assumed
SUPPLY_T = 17.0  # assumed
SFP = 3.5  # kW per m3/s, supply and return together, assumed (two filters and a HEPA)


def ahus() -> dict[str, tuple[str, float, float]]:
    """Each air handling unit: what it serves, its supply and its outdoor air, m3/h, from its rooms."""
    out: dict[str, tuple[str, float, float]] = {}
    groups: dict[str, list[rooms.Room]] = {}
    for r in rooms.rooms():
        groups.setdefault(r.ahu, []).append(r)
    for tag in sorted(groups):
        rs = groups[tag]
        flow = sum(r.supply for r in rs)
        out[tag] = (", ".join(r.name for r in rs), flow, max(flow * FRESH, sum(r.extract for r in rs)))
    n = len(out)
    for name, count, area, height, changes, extract in rooms.OTHER:
        for i in range(count):
            n += 1
            flow = area * height * changes
            out[f"AHU-{n:02}"] = (name + (f" bay {i + 1}" if count > 1 else ""), flow, max(flow * FRESH, extract))
    return out


def air() -> dict[str, float]:
    units = ahus()
    total = sum(f for _, f, _ in units.values())
    fresh = sum(f for _, _, f in units.values())
    largest = max(f for _, f, _ in units.values())
    put(
        "air",
        "Supply air, all",
        total,
        "m3/h",
        "derived",
        "each room's area x height x air changes (rooms.csv; areas assumed, 6 to 20 changes: H59)",
    )
    put(
        "air",
        "Outdoor air, all",
        fresh,
        "m3/h",
        "derived",
        "15 % (H29), or what the machines take out of the rooms when that is more (assumed)",
    )
    put(
        "air",
        "Air handling units",
        len(units),
        "machines",
        "proposed",
        f"one a line suite, pan, packing room and warehouse bay, so that powders and air aren't shared; the rest in "
        f"groups of rooms; the largest gives {largest:,.0f} m3/h (at most {AHU_MAX:,}, assumed)",
        "AHU",
    )
    return {"total": total, "fresh": fresh}


def process() -> dict[str, float]:
    """Drying and coating air, and the water they take off, every wet line at its largest product."""
    dry = evap = 0.0
    for n in design.wet_lines():
        m = max(design.LINES[n], key=lambda x: x.dryer_air)
        dry += m.dryer_air
        evap += m.water
        put(
            "process",
            f"Dryer air, line {n}",
            m.dryer_air,
            "m3/h",
            "derived",
            f"{m.name}: {m.water:.1f} kg/h of water evaporated by air from {m.dry_in:.0f} to {m.dry_out:.0f} degC, "
            "15 % lost (line-design.csv)",
        )
    coat = max(sum(2680 * load / 140 for load, _ in design.PANS.values()) - 2680 * 350 / 140, 0)
    put(
        "process",
        "Coating air, four pans at once",
        coat,
        "m3/h",
        "derived",
        "2,300 to 3,060 m3/h for 120 to 160 kg (C82) scaled by each pan's load; four of five at once assumed",
    )
    return {"dry": dry, "coat": coat, "evap": evap}


def dehumidify(p: dict[str, float]) -> None:
    busy = (p["dry"] + p["coat"]) / 11500
    put(
        "air",
        "Desiccant dehumidifiers",
        math.ceil(busy) + 1,
        "machines",
        "proposed",
        f"11,500 m3/h each (H46, H47): {busy:.1f} dry the coating and dryer air below what chilled water reaches, and "
        "one the diabetes line rooms' and bulk store's outdoor air",
        "DHU",
    )


def dust() -> None:
    put(
        "air",
        "Dust collectors",
        N_LINES + 2,
        "machines",
        "proposed",
        "one a line, as the powders of two medicines must not meet, and one each for the dispensary and packing; "
        "2,600, "
        "2,400 and 4,500 m3/h (assumed)",
        "DCO",
    )
    extract = 8 * 1.6 * 0.5 * 0.5 * 3600 + 2800 + 2000  # hoods, washing, charging room
    need(
        "air",
        "Roof fans, laboratory, washing and charging room",
        extract / 6000,
        7,
        "XFN",
        "ten fume hoods' sashes at 0.5 m/s, eight open (assumed), 2,800 m3/h from washing, 2,000 from the charging "
        "room; "
        "6,000 m3/h each; the charging room and each washing room on its own",
    )


def cooling(a: dict[str, float], p: dict[str, float]) -> tuple[float, float]:
    mixed = (a["fresh"] * heat(OUT_T, OUT_W) + (a["total"] - a["fresh"]) * heat(ROOM_T, ROOM_W)) / a["total"]
    off = heat(COIL_T, min(sat(COIL_T), OUT_W))
    coils = put(
        "cooling",
        "Air handling coils",
        a["total"] / 3600 * AIR * (mixed - off) * 0.85,
        "kW",
        "derived",
        "all supply air mixed with outdoor air at 87 degF and 98 gr/lb (E12), cooled to 11 degC; 85 % at once "
        "(assumed)",
    )
    proc = (p["dry"] + p["coat"]) / 3600 * AIR * (heat(OUT_T, OUT_W) - heat(9, sat(9)))
    put("cooling", "Pre-cooling the drying and coating air", proc, "kW", "derived", "outdoor air cooled to 9 degC")
    small = put(
        "cooling",
        "Machines and purified water",
        190,
        "kW",
        "assumed",
        "blister machines, granulators, presses, water loops",
    )
    load = put("cooling", "Chilled water load on a design day", coils + proc + small, "kW", "derived", "the sum")
    count = math.ceil(load / 1200) + 1
    put(
        "cooling",
        "Chillers",
        count,
        "machines",
        "proposed",
        f"1,200 kW each (types/9-energy.txt): {load / 1200:.1f} carry the load, and one stands by",
        "CHL",
    )
    put("cooling", "Cooling towers", count, "machines", "proposed", "one a chiller", "CTW")
    flow = load / (WATER * 5.5) * 3.6
    put("cooling", "Chilled water flow on a design day", flow, "m3/h", "derived", "warmed by 5.5 K (assumed)")
    put(
        "cooling",
        "Pumps of the cooling system",
        count * 3,
        "machines",
        "proposed",
        f"chilled, condenser and plant side: one each a chiller, {flow / (count - 1):.0f} m3/h each",
        "PMP",
    )
    power = load / 3.517 * 0.6
    put(
        "cooling",
        "Chillers' power on a design day",
        power,
        "kW",
        "derived",
        "0.6 kW a ton (assumed; makers claim 0.48 to 0.52 at best, E14)",
    )
    tower = put(
        "cooling",
        "Water the towers need, design day",
        (load + power) * EVAPORATED / 1000 * 1.5,
        "m3/h",
        "derived",
        "1.3 L a kWh of the load and the chillers' power (N141), and a third drained at 3 concentrations (U105)",
    )
    return power, tower


def steam(a: dict[str, float], p: dict[str, float]) -> float:
    mixed_t = (a["fresh"] * WIN_T + (a["total"] - a["fresh"]) * ROOM_T) / a["total"]
    winter = put(
        "steam",
        "Heating the supply air, winter design",
        a["total"] / 3600 * AIR * CP * max(0.0, 20 - mixed_t),
        "kW",
        "derived",
        "outdoor air at 39 degF (E13), supplied at 20 degC",
    )
    reheat = put(
        "steam",
        "Reheating after the coils, summer",
        a["total"] / 3600 * AIR * CP * (SUPPLY_T - COIL_T) * 0.5,
        "kW",
        "derived",
        "from 11 to 17 degC, half the air (assumed)",
    )
    dry = put(
        "steam",
        "Heating the drying and coating air",
        sum(
            m.dryer_air * (m.dry_in - 9)
            for m in (max(design.LINES[n], key=lambda x: x.dryer_air) for n in design.wet_lines())
        )
        / 3600
        * AIR
        * CP
        + p["coat"] * (62 - 9) / 3600 * AIR * CP,
        "kW",
        "derived",
        "from 9 degC to each line's own inlet temperature, and to 62 degC for coating",
    )
    desiccant = put(
        "steam",
        "Reactivating the dehumidifiers",
        4 * 3700 / 3600 * AIR * CP * 97,
        "kW",
        "derived",
        "four at once, 3,700 m3/h each (assumed) warmed by 95 to 100 K (H36)",
    )
    wash = put(
        "steam",
        "Hot water for washing",
        5000 / 3600 * WATER * 60,
        "kW",
        "derived",
        "5 m3 an hour at once (assumed), from 15 to 75 degC",
    )
    load = put(
        "steam",
        "Steam load on a design day",
        max(winter, reheat) + dry + desiccant + wash,
        "kW",
        "derived",
        "the larger of winter and reheating, and the rest",
    )
    flow = put(
        "steam",
        "Steam at the boilers",
        load * 3.6 / 2050 * 1.15,
        "t/h",
        "derived",
        "2,050 kJ/kg at 7.7 bar, and 15 % for the deaerator and losses (assumed)",
    )
    put(
        "steam",
        "Boilers",
        math.ceil(flow / 5) + 1,
        "machines",
        "proposed",
        f"5 t/h each (types/9-energy.txt): {flow / 5:.1f} carry the load, and one stands by",
        "BLR",
    )
    need(
        "steam",
        "Condensate stations",
        flow * 0.7 / 1.7,
        2,
        "CND",
        "70 % comes back (assumed), 1.7 t/h each; plant rooms and washing are far apart",
    )
    put("steam", "Deaerator", 1, "machines", "proposed", f"{flow:.1f} t/h; its tank holds 30 min (assumed)", "DEA")
    need(
        "steam",
        "Hot water sets",
        (max(winter, reheat) + wash + 150) / 450,
        3,
        "HWS",
        "450 kW each: air handling, washing, and 150 kW (assumed) for the laboratory and offices, each on its own",
    )
    return flow


# What takes compressed air: how many, m3/min each while it works, where the rate is from, and whose hours it follows.
AIR_USERS = (
    ("Presses", N_LINES, 0.100, "derived", "100 l/min average each (C35)", "lines"),
    ("Tablet dedusters", N_LINES, 0.10, "assumed", "a small one takes 1 to 2 cfm (C55)", "lines"),
    (
        "Blister machines",
        N_PACK,
        0.5,
        "assumed",
        "a small one needs 0.25 m3/min or more (P38, not found again)",
        "packing",
    ),
    ("Cartoners", N_PACK, 0.06, "assumed", "a small one takes 2 m3/h (P78, not found again)", "packing"),
    (
        "Weighers, serialisation, bundlers, case packers",
        N_PACK,
        0.45,
        "assumed",
        "for the four machines of a line",
        "packing",
    ),
    (
        "Coating guns, four pans at once",
        4,
        1.8,
        "assumed",
        "6 guns a pan at 0.3 m3/min for atomising and pattern",
        "pans",
    ),
    ("Powder conveying", N_LINES, 0.8, "assumed", "valves, filters and refill hoppers", "lines"),
    ("Granulator, dryer and mill valves", N_WET, 0.6, "assumed", "and the dryer filters' blow-back", "wet"),
    ("Dust collectors' pulses", N_LINES + 2, 0.35, "assumed", "", "dust"),
    ("Inspection machines' ejectors", 2, 1.0, "assumed", "", "inspection"),
    ("Washing, palletising, valves of the plant rooms", 1, 3.5, "assumed", "", "half"),
)
LEAK_M3_MIN = 0.15 * sum(n * each for _, n, each, *_ in AIR_USERS)  # 15 % of what is used at most (assumed)


def compressed() -> float:
    total = sum(
        put("compressed air", name, n * each, "m3/min", basis, how or f"{n} x {each} m3/min")
        for name, n, each, basis, how, _ in AIR_USERS
    )
    flow = put(
        "compressed air",
        "Air to be made",
        total * 1.15 / 0.86,
        "m3/min",
        "derived",
        "15 % leaks (assumed) and 14 % of the dryers' rating to purge them (U179: 10 to 18)",
    )
    count = math.ceil(flow / 34) + 1
    put(
        "compressed air",
        "Compressors",
        count,
        "machines",
        "proposed",
        f"34 m3/min each (types/9-energy.txt): {flow / 34:.1f} carry the load, and one stands by",
        "ACP",
    )
    need("compressed air", "Dryers", flow / 68, 2, "ADR", "68 m3/min each (assumed); one stands by")
    put("compressed air", "Filter sets after the dryers", 2, "machines", "proposed", "one a dryer", "CAF")
    need(
        "compressed air",
        "Receivers",
        flow * 0.1 / 5,
        2,
        "ARC",
        "6 s of the flow (assumed) at 5 m3 each; production, packing",
    )
    put(
        "compressed air",
        "Points where the air's particles and oil are checked",
        4,
        "points",
        "proposed",
        "after the filters, a line room, a coating room, packing (assumed)",
        "APC",
    )
    vac = N_PACK * 60 + 2 * 120 + 40
    need(
        "compressed air",
        "Central vacuum pumps",
        vac / 400,
        3,
        "VPU",
        f"{vac} m3/h: 60 a packing line, 120 an inspection machine, 40 the laboratory (assumed); 400 each; one "
        f"stands by, "
        "one for the laboratory",
    )
    return flow


def purified() -> list[tuple[str, float, str, str]]:
    """Purified water by user, m3 a running day."""
    granulation = sum(
        material.line(n)[m.name]["fed"] * (m.solution - m.kg_h("binder")) / m.total
        for n in design.wet_lines()
        for m in design.LINES[n]
    )
    sprayed = {p: material.counters()[f"cp{p:02}.sprayed"] for p in design.PANS}
    solids = sum(kg * material.measured()[f"cs{p:02}.solids"] for p, kg in sprayed.items()) / sum(sprayed.values())
    return [
        ("Granulation", granulation / 1000 / DAYS, "derived", "the powder each wet line was fed and its formula"),
        (
            "Coating suspension",
            sum(sprayed.values()) * (1 - solids) / 1000 / DAYS,
            "derived",
            f"the water in what the pans sprayed, {solids:.0%} solids on average (C108)",
        ),
        (
            "Washing the coating pans",
            PAN_WASHES * 0.263,
            "derived",
            "263 L of purified water a wash (E35), 1.3 a week a pan (assumed)",
        ),
        ("Washing the lines", N_LINES * 3.0 / 7, "assumed", "3 m3 of purified water a line, once a week"),
        ("Rinsing containers and parts", WASHES * 0.2, "derived", f"{WASHES} a day, 5 min at 40 l/min (H175)"),
        ("Laboratory", 2.5, "assumed", "no source"),
    ]


def water(p: dict[str, float], steam_flow: float, tower: float) -> None:
    import work

    day = sum(put("water", f"Purified water, {n}", v, "m3/day", b, h) for n, v, b, h in purified())
    put("water", "Purified water a day", day, "m3/day", "derived", "the sum")
    need(
        "water",
        "Purified water generators",
        day / (1.6 * 24),
        2,
        "PWG",
        f"1.6 m3/h each (types/8-water.txt), which makes a day's water in {day / 1.6:.0f} h; one stands by",
    )
    put("water", "Stores and loops", 2, "machines", "proposed", "production; laboratory and washing (assumed)", "PWL")
    put(
        "water",
        "Points of use",
        POINTS,
        "points",
        "proposed",
        f"{N_WET} binder vessels, {N_PANS} suspension tanks, 3 container washers, 2 parts washers, 2 wash skids, "
        f"{N_LINES} "
        "lines, the pan wash skid, 3 in the laboratory",
        "PWU",
    )
    used = work.water()
    how = {
        "purified water": "what is drawn, and what the membranes reject: 72 % and 82 % recovered (H120, H121)",
        "softeners": "what the boilers' steam and the towers' heat use up over the year (work.py)",
        "washing": f"{WASHES} containers a day, 8 min at 100 l/min (H174); 6 m3 a line wash (assumed); 1.7 m3 a pan "
        "wash (E35)",
        "laboratory": "assumed",
        "people": "400 people at 60 L (assumed)",
    }
    for name, m3 in used.items():
        put(
            "water",
            f"Town water, {name}",
            m3 / 365,
            "m3/day",
            "assumed" if how[name] == "assumed" else "derived",
            how[name],
        )
    whole = put(
        "water",
        "Town water a day, all",
        sum(used.values()) / 365,
        "m3/day",
        "derived",
        "the sum, a mean day of the year",
    )
    drain = put("water", "Effluent a day", work.effluent() / 365, "m3/day", "derived", "all but what evaporates")
    put("water", "Effluent plants", 1, "machines", "proposed", f"{drain / 24:.1f} m3/h on average, 12 at most", "ETP")
    need(
        "water",
        "Softeners",
        (steam_flow * 0.36 + tower) / 7,
        2,
        "SFN",
        "7 m3/h each; one for the boilers, one for the cooling towers",
    )
    per_hour = {
        "purified water": 3.0,
        "softeners": tower + steam_flow * 0.36,
        "washing": 12.0,
        "laboratory": 1.5,
        "people": 5.0,
    }
    WATER_METERS.append(
        ("Water main", sum(per_hour.values()) * 0.8, whole * 1.02)
    )  # 2 % lost before the users' meters (assumed)
    WATER_METERS.extend((f"Meter, {k}", per_hour[k], used[k] / 365) for k in used)
    put(
        "water",
        "Water meters",
        len(WATER_METERS),
        "meters",
        "proposed",
        "the main and one a large user; the users' sum is checked against the main",
        "WMT",
    )


def washing() -> None:
    containers = [m.pressed * m.weight / 1e9 / DAYS * 1000 / 350 for m in design.MEDICINES]
    full = put(
        "moves",
        "Containers filled a day, each stage",
        sum(containers),
        "a day",
        "derived",
        "powder pressed a day at 350 kg a container (assumed)",
    )
    feeding = sum(1 for n in design.LINES for f in design.feeders(n) if f in ("active", "cellulose", "lactose")) * 2
    wait = full * (2 + 4.5 + 2)
    total = put(
        "moves",
        "Containers in use",
        feeding + wait,
        "containers",
        "derived",
        f"{feeding} feeding (one in use and one waiting for each large powder), and {wait:.0f} of tablets: 2 days "
        "before coating, 4.5 before packing (weekends), 2 dirty and clean (assumed)",
    )
    put("moves", "Containers", 160, "containers", "proposed", f"{160 / total - 1:.0%} more than are in use", "IBC")
    need(
        "washing",
        "Container washers",
        WASHES * 1.05 / 24 / 0.75,
        3,
        "IBW",
        f"{WASHES} a day, 63 min each with drying, 75 % of the time",
    )
    need(
        "washing",
        "Parts washers",
        (N_LINES * 8 / 7 + 6) * 1.5 / 24 / 0.7,
        2,
        "PWM",
        "eight loads a line a week and 6 a day, 1.5 h each (assumed)",
    )
    need(
        "washing",
        "Wash-in-place skids",
        (N_LINES * 9 / 7 + N_WET * 0.8) / 24 / 0.7,
        2,
        "WIP",
        "9 h a line a week and 0.8 h a binder vessel a day (assumed); one for the wet lines, one for the others",
    )
    need(
        "washing",
        "Coating pan wash skid",
        N_PANS * 1.3 * 2.6 / 168,
        1,
        "PNW",
        "1.3 washes a pan a week, 2.6 h each (assumed)",
    )
    tools = sum(m.pressed for m in design.MEDICINES) / 1e8 + N_LINES * 12
    need(
        "washing",
        "Tool washer",
        tools * 8 / 5760,
        1,
        "TLW",
        f"{tools:.0f} sets a year (one each 100 million tablets: C133, and 12 cleanings a press), 8 h each (assumed)",
    )
    need("washing", "Tool cabinets", N_LINES * 2.5 / 8, 3, "TCB", "2.5 sets a press, 8 a cabinet (assumed)")


@cache
def pallets() -> tuple[float, float, float]:
    """Pallets in and out a year, and t of packing material."""
    cartons = {m.name: design.blisters(m) / m.carton for m in design.MEDICINES}
    packing = sum(design.blisters(m) * m.empty_blister + cartons[m.name] * m.carton_g for m in design.MEDICINES) / 1e6
    return POWDER / 0.5 + packing * 1.25 / 0.45, sum(cartons[m.name] / m.case for m in design.MEDICINES) / 72, packing


def vehicle_moves() -> float:
    """Moves of the automated vehicles a year: six a container cycle, one a pallet (assumed)."""
    came, went, _ = pallets()
    return WASHES * DAYS * 6 + came + went


def moves() -> None:
    powder = POWDER
    drums = put(
        "moves", "Drums and bags of powder a year", powder * 1000 / 50, "a year", "derived", "50 kg each (assumed)"
    )
    cartons = {m.name: design.blisters(m) / m.carton for m in design.MEDICINES}
    cases = sum(cartons[m.name] / m.case for m in design.MEDICINES)
    put(
        "moves",
        "Cartons a year",
        sum(cartons.values()),
        "a year",
        "derived",
        "three, four and two blisters a carton (assumed)",
    )
    put("moves", "Cases a year", cases, "a year", "derived", "60 or 100 cartons a case (assumed)")
    pallets_out = put("moves", "Pallets out a year", cases / 72, "a year", "derived", "72 cases a pallet (assumed)")
    came, _, packing = pallets()
    pallets_in = put(
        "moves",
        "Pallets in a year",
        came,
        "a year",
        "derived",
        f"{powder:,.0f} t of powder at 0.5 t, {packing:,.0f} t of film, foil, cartons and leaflets and a "
        "quarter for cases and waste, at 0.45 t (assumed)",
    )
    visits = put(
        "moves",
        "Lorries a year",
        pallets_out / 26 + pallets_in / 16 + 260,
        "a year",
        "derived",
        "26 pallets out, 16 in, and one of waste a working day (assumed)",
    )
    need("moves", "Weighbridge", visits * 2 * 3 / 60 / (250 * 11), 1, "WBR", "3 min each way, 11 h a working day")
    need(
        "moves",
        "Docks",
        visits * 1.3 / (250 * 11) * 2,
        4,
        "DCK",
        "1.3 h each, twice the average at peak (assumed); in and out kept apart, two each",
    )
    need(
        "moves",
        "Floor scales",
        drums * 2.5 / 60 / (250 * 11),
        2,
        "FSC",
        "2.5 min a drum; active ingredients on their own",
    )
    trips = (pallets_in * 3 + pallets_out * 3) / (250 * 16)
    need(
        "moves",
        "Reach trucks",
        trips * 2 / 12,
        3,
        "RTK",
        "three moves a pallet, twice the average at peak, 12 an hour each",
    )
    by_agv = put(
        "moves",
        "Moves by automated vehicles a year",
        vehicle_moves(),
        "a year",
        "derived",
        "six moves a container cycle, one a pallet (assumed)",
    )
    need(
        "moves",
        "Automated vehicles",
        by_agv / design.LINE_HOURS * 1.8 * 13 / 60 * 1.3 / 0.75,
        8,
        "AGV",
        "1.8 times the average at peak, 13 min a round trip, 30 % empty runs, a quarter of the time charging (assumed)",
    )
    put("moves", "Battery chargers", 3 + 8, "machines", "proposed", "one a truck and vehicle", "CHG")
    need(
        "moves",
        "Goods lifts",
        by_agv * 0.35 / design.LINE_HOURS * 1.8 * 4 / 60,
        2,
        "FLV",
        "a third of the moves change floors, 4 min each; one stands by",
    )
    put(
        "moves",
        "Pallet conveyor sections",
        10,
        "machines",
        "proposed",
        "three from each palletiser to the store, two to the docks, two for empty pallets (assumed)",
        "CNV",
    )
    put("moves", "Store zones", 24, "points", "proposed", "one point a rack block; not worked out, assumed", "STZ")
    put("moves", "Cold room", 1, "rooms", "proposed", "reference standards and media; assumed", "CLD")
    put("moves", "Charging room", 1, "rooms", "proposed", "", "CHR")
    booth = drums / 2 * 4 / 60 + 9 * 250 * 0.6
    need(
        "dispensing",
        "Dispensing booths",
        booth / (336 * 24 * 0.6),
        4,
        "DSP",
        "4 min a pair of drums and 0.6 h for each line's small powders a day (assumed); each medicine's active "
        "ingredient "
        "and the other powders on their own",
    )
    for code, name in (("BLF", "Floor balances"), ("BLB", "Bench balances"), ("TIP", "Drum tippers")):
        put("dispensing", name, 4, "machines", "proposed", "one a booth", code)
    need(
        "dispensing",
        "Sampling booths",
        drums * 6 / 60 / 2 / (250 * 11),
        2,
        "SMP",
        "6 min a drum, half of them opened; active ingredients on their own",
    )
    need(
        "dispensing",
        "Sifters",
        powder * 1000 * 0.3 / 400 / 5000,
        2,
        "SFT",
        "30 % of the powder is lumpy, 400 kg/h; active ingredients on their own",
    )
    need(
        "packing",
        "Palletising robots",
        cases / (design.PACK_HOURS * 0.5) / 60 / 8,
        2,
        "PAL",
        "8 cases a minute each, half the hours; four and five packing lines each",
    )
    put("packing", "Stretch wrappers", 2, "machines", "proposed", "one a robot", "SWR")
    put("packing", "Pallet labellers", 2, "machines", "proposed", "one a robot", "PLB")
    need("packing", "Leak testers", N_PACK * 6 / 30, 3, "LKT", "6 min a test every half hour (P142), three lines each")
    need(
        "waste",
        "Balers and container scales",
        (packing * 0.06 / 0.45 + powder * 0.05 / 0.2) * 0.3 / (250 * 11),
        2,
        "BAL",
        "6 % of the packing material and 5 % of the powder (assumed); paper and foil, powder for burning",
    )


def laboratory() -> None:
    """Instruments: tests a year x hours each / the hours an instrument works."""
    hours = 300 * 16
    lots, powders, pulls = 1000, 250, 250
    active = sum(m.pressed * m.core["active"] for m in design.MEDICINES) / 1e9 * 1.03 * 1000 / 50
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
    plates = (len([r for r in rooms.rooms() if r.grade == "D"]) * 5 + POINTS * 52 / 12 * 2 + 60 * 4) * 12 / 1000
    weighings = (lots * 18 + powders * 12 + pulls * 10) * 2.5 / 60
    work = [
        (
            "HPL",
            "Liquid chromatographs",
            (lots + pulls) * 18.5 + powders * 8 + 400 * 3,
            1,
            7200 * 0.5,
            "18.5 h a lot (content, impurities, dissolution), 8 h a powder, 3 h a cleaning check; half of 7,200 h",
        ),
        ("DIS", "Dissolution testers", lots * 3.5 + pulls * 3, 4, hours * 0.7, "3.5 tests a lot, 4 h each"),
        ("DTT", "Disintegration testers", lots * 2, 1, hours * 0.7, "2 a lot, 1 h each"),
        ("HTW", "Hardness testers", lots * 4, 0.5, hours * 0.7, "4 a lot, half an hour each"),
        ("FRI", "Friability testers", lots * 2, 0.5, hours * 0.7, "2 a lot, half an hour each"),
        ("KFT", "Water titrators", lots * 2 + powders * 2 + pulls, 0.5, hours * 0.7, "half an hour each"),
        ("UVS", "Ultraviolet spectrometers", 1000, 1, hours * 0.7, "1,000 tests, 1 h each"),
        ("FIR", "Infrared spectrometers", active, 0.25, hours * 0.7, "each 50 kg drum of active ingredient"),
        ("PSD", "Particle sizers", 1800, 1, hours * 0.7, "1 h each"),
        ("TAP", "Tapped density testers", 1800, 0.5, hours * 0.7, "half an hour each"),
        (
            "ABL",
            "Analytical balances",
            weighings,
            1,
            hours * 0.15,
            "18 weighings a lot, 2.5 min each; 15 % of the time, as each bench keeps one",
        ),
        ("TOC", "Organic carbon analyser", POINTS * 52 * 0.5, 0.35, hours * 0.7, "half of the weekly water samples"),
        ("PHM", "pH and conductivity meters", lots * 1.5 + POINTS * 52, 0.25, hours * 0.7, "a quarter of an hour each"),
        ("ACL", "Autoclaves", 750, 2.2, hours * 0.7, "media and waste, 2.2 h a cycle"),
        ("BSC", "Safety cabinets", lots * 0.5 + POINTS * 52 + 900, 0.6, hours * 0.7, "counts of lots, water and rooms"),
        ("DOV", "Drying ovens", 2400, 3, 7200 * 0.7, "glassware and losses on drying, 3 h a load"),
        (
            "LWS",
            "Ultrapure water units",
            300 * 90,
            1 / 60,
            300 * 16 / 8,
            "90 L a day at 1 L/min, in two hours of the day",
        ),
    ]
    for code, name, tests, each, available, how in work:
        busy = tests * each / available
        count = 1 if code == "TOC" else max(2, math.ceil(busy * 1.2))
        put(
            "laboratory",
            name,
            count,
            "instruments",
            "proposed",
            f"{busy:.1f} by hours ({how}; assumed, people's work is 0.5 to 3.8 h a test: E16), "
            + ("the one is enough" if count == 1 else "a fifth more, and never fewer than two"),
            code,
        )
    shelf = (27 * 3 * 2.2, 27 * 1.5, 27 * 1)
    for code, name, litres, count in (
        ("STB", "Stability chambers, 25 degC", shelf[0] * 15, 3),
        ("STC", "Stability chambers, 30 degC", shelf[1] * 15 + 400, 2),
        ("STD", "Stability chambers, 40 degC", shelf[2] * 15 + 300, 2),
    ):
        put(
            "laboratory",
            name,
            count,
            "chambers",
            "proposed",
            f"{litres:,.0f} L of samples (15 L a lot and year, assumed), 1,300 L each, and one to move them to",
            code,
        )
    put(
        "laboratory",
        "Plates incubated at once",
        plates * 1000 / 12 / 4 * 1.2,
        "plates",
        "derived",
        "five a clean room a month, two a weekly water sample, media checks",
    )
    for code, name, count, how in (
        ("INC", "Incubators for bacteria", 2, "400 plates each; one is enough, one stands by"),
        ("INF", "Incubators for yeasts and moulds", 2, "the same, kept longer"),
        ("LFR", "Refrigerators", 4, "standards, media, samples, quarantine (assumed)"),
        ("LFZ", "Freezers", 2, "standards; one stands by (assumed)"),
        ("FHD", "Fume hoods", 10, "two a room with solvents (assumed)"),
        ("LRM", "Laboratory rooms", 8, "600 m2 (assumed)"),
        ("MAS", "Air samplers", 2, "one in use, one being calibrated"),
        ("LOD", "Moisture balances", N_WET + 4, "one a wet line, four in the laboratory (assumed)"),
    ):
        put("laboratory", name, count, "rooms" if code == "LRM" else "instruments", "proposed", how, code)


GROUPS = {
    "lines 1 to 3": range(2, 5),
    "lines 4 to 6": range(5, 8),
    "lines 7 to 9": range(8, 11),
    "coating and inspection": (*range(11, 16), 17),
    "packing": range(21, 30),
}
REST = "dispensary, corridors, stores and laboratory"


def air_group(tag: str) -> str:
    return next((name for name, units in GROUPS.items() if int(tag[-2:]) in units), REST)


def meters() -> list[str]:
    """Every electricity meter, in the order of its tag."""
    import work

    count = {code: len(work.tags()[code]) for code in ("CHL", "ACP")}
    return [f"Meter, {name}" for name in (
        *(f"line {n}" for n in design.LINES),
        *(f"packing line {n}" for n in design.PACKING),
        *(f"coating pan {n}" for n in design.PANS),
        *(f"air handling, {name}" for name in (*GROUPS, REST)),
        *(f"chiller {i + 1}" for i in range(count["CHL"])),
        *(f"compressor {i + 1}" for i in range(count["ACP"])),
        "cooling pumps and towers",
        "boiler house",
        "purified and soft water",
        "effluent plant",
        "dust collectors",
        "dehumidifiers",
        "washing",
        "inspection and bulk tablets",
        "warehouse and charging",
        "laboratory",
        "production lights and sockets",
        "offices and canteen",
        "server rooms",
    )]  # fmt: skip


TOGETHER = ("line", "packing line", "coating pan", "chiller", "compressor", "air handling")  # start and stop as one


def together(meters: list[Meter]) -> tuple[float, float]:
    """What several meters draw at once, at least and at most: on a quiet Sunday 60 % of their mean (assumed), and
    three spreads over it when each comes and goes on its own."""
    mean = [m.year_mwh / 8.76 for m in meters]
    spread = sum(m.high * v - v * v for m, v in zip(meters, mean, strict=True)) ** 0.5
    return max(0.6 * sum(mean), sum(m.low for m in meters)), min(sum(m.high for m in meters), sum(mean) + 3 * spread)


def board(n: int) -> tuple[float, float]:
    """kW on switchboard n, 1 to 3."""
    mine = [m for m in METERS if m.name.removeprefix("Meter, ").startswith(BOARDS[n - 1])]
    return together(mine)


def power(chillers: float, made: float) -> None:
    """Every electricity meter: the machines on it (work.py), what they draw at rest and at most, and their year."""
    import work

    METERS.clear()
    on: dict[str, list[work.Work]] = {name: [] for name in meters()}
    for w in work.electricity():
        on[w.meter].append(w)
    peak = 0.0
    for name, ws in on.items():
        # At rest: what never stops, and what waits all year; a packing line is switched off for the week's end.
        low = sum(w.kw * 0.85 if w.hours > 8000 else w.still if w.hours + w.waits > 7900 else 0.0 for w in ws)
        high = sum(w.top for w in ws)
        if not name.removeprefix("Meter, ").startswith(TOGETHER):  # its machines come and go on their own
            shares = [(w.top, min(1.0, w.hours / 8760)) for w in ws]
            mean = sum(kw * s for kw, s in shares)
            high = min(high, mean + 3 * sum(kw * kw * s * (1 - s) for kw, s in shares) ** 0.5)
        METERS.append(Meter(name, low, high * 1.04, sum(w.mwh for w in ws)))
        put(
            "power",
            name,
            high,
            "kW",
            "derived",
            f"at most; {len(ws)} machines, each by its own work (machine-work.csv)",
        )
        if "chiller" not in name and "compressor" not in name:
            peak += high
    peak += chillers + made * AIR_KW
    whole = put(
        "power",
        "Electricity a year, all meters",
        sum(m.year_mwh for m in METERS),
        "MWh",
        "derived",
        "each machine's own power x its own hours (machine-work.csv)",
    )
    put(
        "power",
        "Electricity bought a year",
        whole * 1.014,
        "MWh",
        "derived",
        "1.4 % lost in the transformers (assumed)",
    )
    put("power", "Electricity meters", len(METERS), "meters", "proposed", "one a large user", "EMT")
    put(
        "power",
        "Incoming supply meter",
        1,
        "meters",
        "proposed",
        "the supplier's own, which the bill is made from",
        "MVM",
    )
    PEAK[0] = peak
    top = put("power", "Largest load", peak * 0.8 / 0.95, "kVA", "derived", "80 % at once (assumed), power factor 0.95")
    count = math.ceil(top / (1600 * 0.75)) + 1
    put(
        "power",
        "Transformers",
        count,
        "machines",
        "proposed",
        f"1.6 MVA each, loaded to 75 % (assumed): {top / 1200:.1f} carry the load, and one more lets any of them fail",
        "TRF",
    )
    put("power", "Main switchboards", count, "machines", "proposed", "one a transformer", "SWG")
    put("power", "Capacitor banks", count, "machines", "proposed", "one a switchboard", "CAP")
    need(
        "power",
        "Standby generators",
        (0.35 * peak + 90) / 0.95 / 1250,
        2,
        "GEN",
        "a third of the load must go on: dust and room fans at low speed, stores, servers, laboratory (assumed); "
        "1,250 kVA",
    )
    need(
        "power",
        "Uninterruptible supplies",
        (N_LINES * 9 + 60 + 35) / 160,
        3,
        "UPS",
        "9 kW a line, 60 kW of servers, 35 of laboratory; 160 kW each, each on its own",
    )
    put("power", "Gas station, fire pump, weather station", 1, "each", "proposed", "one a site", "GAS")


def computers() -> None:
    """The plant's computers and networks (controls.py)."""
    import controls

    for kind, name, count, unit, how in controls.counts():
        put("computers and networks", name, count, unit, "proposed", how, kind)
    for name, kw in controls.drawn().items():
        put(
            "computers and networks",
            f"{name}: what its racks draw",
            kw,
            "kW",
            "derived",
            "each machine's own (controls.py)",
        )


def balances() -> list[dict[str, str]]:
    ROWS.clear()
    WATER_METERS.clear()
    a, p = air(), process()
    dehumidify(p)
    dust()
    chillers, tower = cooling(a, p)
    flow = steam(a, p)
    made = compressed()
    water(p, flow, tower)
    washing()
    moves()
    laboratory()
    computers()
    power(chillers, made)
    return ROWS


if __name__ == "__main__":
    for row in balances():
        print(f"{row['type']:4}{row['item'][:52]:53}{row['value']:>12} {row['unit']:10} {row['how'][:130]}")
