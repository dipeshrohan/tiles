"""The equipment and sensor register of the die-casting plant made again (#702): every machine and
every sensor it has, before anything is simulated.

It reads the machine types (``register/machine-types-*.txt``: what a kind of machine measures, in
which range, how often, and where each value comes from) and the plant's machines below, and writes
``equipment.csv``, ``sensors.csv`` and ``totals.json``. It makes no readings.

    uv run python -m tiles_api.sample_plant.die_casting.register
"""

import csv
import io
import json
import re
from collections import Counter, defaultdict
from collections.abc import Iterator
from dataclasses import dataclass, field
from pathlib import Path

from .. import DATA

REGISTER = DATA / "die-casting" / "register"
BASIS = {"S": "sourced", "D": "derived", "A": "assumed", "-": ""}

# The year the present plant has, which the new one keeps: 793 shifts of 8 hours, and its shots.
DAYS = 365
SHIFTS = 793
MINUTES = DAYS * 1440

# What each product weighs with its biscuit, runners and overflows (kg a shot). Assumed: the plant's
# part weights over a yield of about 60%; BREF 2005 table 3.22 gives 66.5% for a foundry.
SHOT_KG = {"TH-410": 16.0, "EM-220": 10.5, "CV-90": 9.0, "BR-35": 4.2}


@dataclass(frozen=True)
class Machine:
    asset: str
    label: str
    kind: str
    area: str
    key: str  # the prefix of its tags
    shots: int = 0  # events in the year for the rates "shot", "part", "batch" and "sample"
    year: int = 0
    size: dict[str, float] = field(default_factory=dict)
    older: bool = False  # without the sensors marked "*"
    new: bool = True  # not in the present plant


@dataclass(frozen=True)
class Sensor:
    asset: str
    tag: str
    measures: str
    unit: str
    low: float
    high: float
    alarm_low: float | None
    alarm_high: float | None
    rate: str
    range_basis: str
    limit_basis: str
    rate_basis: str
    sources: str
    rows: int


# Each cell: shots a year (the present plant's MES), locking force kN, pumps, core slides, squeeze pins,
# die thermocouples, cooling zones, tie to the sizes of what serves it.
CELLS = (
    (1, 186_802, 22_000, 3, 4, 3, 10, 16, 16.0, 1700, 1300, 110, 2019),
    (2, 188_461, 22_000, 3, 4, 3, 10, 16, 16.0, 1700, 1300, 110, 2019),
    (3, 224_405, 16_000, 2, 4, 2, 8, 12, 10.5, 1300, 1080, 74, 2021),
    (4, 245_857, 16_000, 2, 4, 2, 8, 12, 9.8, 1300, 1080, 74, 2017),
    (5, 354_327, 8_000, 1, 2, 0, 0, 6, 4.2, 900, 700, 45, 2009),
    (6, 309_278, 8_000, 1, 2, 0, 0, 6, 6.2, 900, 700, 45, 2010),
)
RUNNING = 0.82  # the share of a manned shift a die-casting cell makes shots, worked out from cycle and shot counts
HOUSINGS = 680_000  # transmission and motor housings a year: machined, washed and leak-tested
COVERS = 500_000
BRACKETS = 1_050_000


def machines() -> tuple[Machine, ...]:
    out: list[Machine] = []

    def add(
        asset: str,
        label: str,
        kind: str,
        area: str,
        events: int = 0,
        *,
        year: int = 0,
        new: bool = True,
        older: bool = False,
        key: str = "",
        **size: float,
    ) -> None:
        name = key or asset.replace("-", "").lower()
        out.append(Machine(asset, f"{label} {asset}", kind, area, name, events, year, size, older, new))

    # 01 and 02: receiving and melting. About 14,150 t of melt a year, in charges of about 430 kg.
    add("WB-01", "Weighbridge", "weighbridge", "Receiving", 1_500)
    add("IS-01", "Ingot and returns store", "ingot-store", "Receiving")
    for n, charges, rate in ((1, 24_800, 2000.0), (2, 8_500, 1500.0)):
        add(f"CL-{n:02d}", "Charging lift", "charging-lift", "Melting", charges)
        add(f"MF-{n:02d}", "Tower melting furnace", "melting-furnace", "Melting", charges // 2, new=False, rate=rate)
        add(f"EF-{n:02d}", "Furnace exhaust filter", "furnace-filter", "Melting", 180)
    add("DP-01", "Dross press", "dross-press", "Melting", 1_900)
    add("DG-01", "Degassing station", "degassing", "Melting", 12_400, new=False)
    add("DG-02", "Degassing station", "degassing", "Melting", 4_300)
    for n in range(1, 5):
        add(f"TL-{n:02d}", "Transport ladle", "ladle", "Melting", 4_175)
    for n in (1, 2):
        add(f"LH-{n:02d}", "Ladle preheating station", "ladle-preheater", "Melting", 620)

    # 05: the six cells.
    for n, shots, lock, pumps, slides, pins, couples, zones, kg, furnace, inject, kw, year in CELLS:
        c, area, old = f"{n:02d}", f"Cell DC-{n:02d}", n > 4
        cyc = round(SHIFTS * 8 * 3600 * RUNNING / shots)  # seconds a shot while it runs: each cell has its own pace
        add(
            f"DC-{c}",
            "Die-casting machine",
            "die-caster",
            area,
            shots,
            year=year,
            new=False,
            older=old,
            lock=lock,
            inj=inject,
            shot=kg,
            pumps=pumps,
            slides=slides,
            sq=pins,
            tc=couples,
            stroke=850 if n < 3 else 740 if n < 5 else 560,
            pkw=kw,
            cyc=cyc,
        )
        fills = round(shots * kg / 850)
        add(
            f"HF-{c}",
            "Holding furnace",
            "holding-furnace",
            area,
            shots,
            new=False,
            hf=furnace,
            shot=kg,
            fills=fills,
            cyc=cyc,
        )
        add(f"DK-{c}", "Die cooling manifold", "die-cooling", area, shots, zones=zones, cyc=cyc)
        if not old:
            add(f"JC-{c}", "Jet cooling unit", "jet-cooler", area, shots, cyc=cyc)
        for i in range(1, (3 if n < 3 else 2) + 1):
            add(f"TO-{c}{chr(64 + i)}", "Oil temperature unit", "tcu-oil", area)
        for i in range(1, 0 if old else 3):
            add(f"TW-{c}{chr(64 + i)}", "Water temperature unit", "tcu-water", area)
        add(f"SR-{c}", "Spray robot", "spray-robot", area, shots, new=False, shot=kg, cyc=cyc)
        add(f"ER-{c}", "Extraction robot", "extraction-robot", area, shots, new=False, cyc=cyc)
        add(f"QT-{c}", "Quench tank", "quench", area, shots, cyc=cyc)
        add(f"CC-{c}", "Cooling conveyor", "cell-conveyor", area, shots, cyc=cyc)
        add(f"PM-{c}", "Part marker", "part-marker", area, shots, cyc=cyc)
        add(f"TP-{c}", "Trim press", "trim-press", area, shots, new=False, trim=900 if n < 5 else 500, cyc=cyc)
        add(f"VU-{c}", "Vacuum unit", "vacuum-unit", area, shots, new=False, cyc=cyc)
        add(f"TG-{c}", "Die thermal camera", "thermography", area, shots, cyc=cyc)
        add(
            f"HX-{c}", "Hood and mist filter", "cell-extraction", area, air=14000 if n < 3 else 11000 if n < 5 else 7500
        )

    # 06: the die shop. A die lasts about 150,000 shots, so 1.51 million shots a year wear out about ten.
    for product, count in (("TH-410", 5), ("EM-220", 5), ("CV-90", 4), ("BR-35", 7)):
        for i in range(1, count + 1):
            add(f"D-{product}-{i}", "Casting die", "die", "Die shop", key=f"die.{product.lower()}.{i}")
    for n in (1, 2):
        add(f"PH-{n:02d}", "Die preheating station", "die-preheater", "Die shop", 150)
    add("SP-01", "Die spotting press", "spotting-press", "Die shop", 220)
    add("ED-01", "Spark erosion machine", "edm", "Die shop", 260)
    add("UC-01", "Ultrasonic die cleaner", "ultrasonic-cleaner", "Die shop", 420)
    add("TF-01", "Stress-relief and nitriding oven", "tempering-oven", "Die shop", 55)
    add("KR-01", "Overhead crane, die casting", "crane", "Die casting", swl=40)
    add("KR-02", "Overhead crane, die shop", "crane", "Die shop", swl=25)
    add("KR-03", "Overhead crane, melting", "crane", "Melting", swl=10)

    # 07 to 09: heat treatment, finishing, machining.
    add("AO-01", "Ageing oven", "ageing-oven", "Finishing", 5_600)
    add("SB-01", "Shot blast", "shot-blast", "Finishing", 29_000, new=False, wheels=8)
    add("SB-02", "Shot blast for brackets", "shot-blast", "Finishing", 8_400, wheels=4)
    for n in (1, 2):
        add(f"DE-{n:02d}", "Wet dust collector", "dust-collector", "Finishing")
    for n in (1, 2):
        add(f"FT-{n:02d}", "Fettling cell", "fettling", "Finishing", HOUSINGS // 2, new=n > 1)
    add("IM-01", "Impregnation plant", "impregnation", "Finishing", 1_900, new=False)
    for n in range(1, 13):
        add(f"CNC-{n:02d}", "Machining centre", "machining-centre", "Machining", HOUSINGS // 12, new=n > 4)
    for n in range(1, 7):
        add(f"LR-{n:02d}", "Loading robot", "loading-robot", "Machining", HOUSINGS // 6)
    add("KF-01", "Central coolant plant", "coolant-plant", "Machining")
    add("SX-01", "Chip centrifuge and briquetting press", "chip-plant", "Machining")
    for n in (1, 2):
        add(f"ME-{n:02d}", "Coolant mist extraction", "mist-extraction", "Machining")
        # two housings a wash
        add(f"WS-{n:02d}", "Washer", "washer", "Machining", HOUSINGS // 4, new=n > 1)
    for n in (1, 2, 3):
        add(f"LT-{n:02d}", "Leak tester", "leak-tester", "Machining", HOUSINGS // 3, new=n > 1)

    # 10: quality. Housings and covers are X-rayed (two covers an image), as in the present plant.
    for n in (1, 2):
        add(f"XR-{n:02d}", "X-ray inspection", "x-ray", "Quality lab", (HOUSINGS + COVERS // 2) // 2, new=False)
    for n in range(1, 5):
        add(f"IB-{n:02d}", "Visual inspection bench", "inspection-bench", "Quality lab")
    add("CMM-01", "Coordinate measuring machine", "cmm", "Quality lab", 6_300, new=False)
    add("OES-01", "Spark spectrometer", "spectrometer", "Quality lab", 6_300)
    add("DI-01", "Density tester", "density-tester", "Quality lab", 6_300)
    add("HA-01", "Hydrogen analyser", "hydrogen-analyser", "Quality lab", 1_586)
    add("TT-01", "Tensile testing machine", "tensile-tester", "Quality lab", 1_200)
    add("HT-01", "Hardness tester", "hardness-tester", "Quality lab", 3_200)
    add("MB-01", "Metallography bench", "microscope", "Quality lab", 620)
    add("FL-LAB", "Oil and water laboratory", "fluid-lab", "Quality lab", key="fluidlab")

    # 11 and 12: packing, dispatch, transport.
    for n in (1, 2, 3):
        add(f"PK-{n:02d}", "Packing station", "packing", "Dispatch", 11_500)
    add("BW-01", "Container washer", "box-washer", "Dispatch")
    add("FG-01", "Finished goods store", "dispatch-store", "Dispatch")
    for n in range(1, 9):
        add(f"FL-{n:02d}", "Forklift", "forklift", "Transport", swl=5 if n < 3 else 2.5)
    add("BC-01", "Battery charging room", "charging-room", "Transport")
    add("SC-01", "Returns conveyor", "scrap-conveyor", "Transport", new=False)
    add("SC-02", "Returns conveyor", "scrap-conveyor", "Transport")

    # 13 to 18: what the plant runs on.
    add("MV-01", "Medium-voltage supply", "grid-supply", "Utilities")
    for n in (1, 2, 3):
        add(f"TR-{n:02d}", "Transformer", "transformer", "Utilities")
    for code, name in (
        ("MEL", "melting"),
        ("LN1", "die casting Line 1"),
        ("LN2", "die casting Line 2"),
        ("DSH", "die shop"),
        ("FIN", "finishing"),
        ("MAC", "machining"),
        ("QUA", "quality lab"),
        ("DIS", "dispatch and transport"),
        ("UTI", "utilities"),
        ("BLD", "buildings"),
    ):
        add(f"EM-{code}", f"Meters of {name}", "area-meter", "Utilities", key=f"meter.{code.lower()}")
    add("GS-01", "Natural gas station", "gas-station", "Utilities")
    add("GE-01", "Emergency generator", "generator", "Utilities")
    add("UP-01", "Battery supply", "ups", "Utilities")
    for n in range(1, 6):
        add(f"CP-{n:02d}", "Air compressor", "compressor", "Utilities", new=n > 2, air=14.8, pkw=75)
    for n in (1, 2):
        add(f"AD-{n:02d}", "Air dryer", "air-dryer", "Utilities")
    add("AN-01", "Air receivers and network", "air-network", "Utilities")
    for n in (1, 2):
        add(f"CT-{n:02d}", "Cooling tower", "cooling-tower", "Utilities", new=n > 1)
    add("PS-01", "Cooling water pump station", "cooling-pumps", "Utilities")
    for n in (1, 2):
        add(f"CH-{n:02d}", "Water chiller", "chiller", "Utilities")
    add("WT-01", "Water softening and dosing", "water-treatment", "Utilities")
    add("LM-01", "Release agent mixing plant", "lube-mixer", "Utilities")
    add("HY-01", "Hydraulic fluid store", "hydraulic-supply", "Utilities")
    add("VS-01", "Central vacuum station", "vacuum-station", "Utilities")
    add("NT-01", "Liquid nitrogen tank", "nitrogen-supply", "Utilities")
    add("EP-01", "Effluent plant", "effluent-plant", "Utilities")
    add("SW-01", "Sewer monitor", "sewer-monitor", "Utilities")
    for n in range(1, 6):
        add(f"AH-{n:02d}", "Supply air unit", "hall-ventilation", "Utilities")
    add("RX-01", "Roof exhaust", "roof-exhaust", "Utilities")
    for n in (1, 2):
        add(f"BO-{n:02d}", "Heating boiler", "boiler", "Utilities")
    add("HR-01", "Heat recovery", "heat-recovery", "Utilities")
    add("WX-01", "Outside and hall climate", "weather", "Utilities", key="hall")
    add("FW-01", "Fire water and sprinklers", "fire-water", "Utilities")
    add("GA-01", "Gas and smoke detection", "gas-alarm", "Utilities")
    return tuple(out)


# Tags the present plant has under another machine's name: they keep it.
KEPT = {
    **{f"sr{n:02d}.spray_pressure": f"dc{n:02d}.spray_pressure" for n in range(1, 7)},
    **{f"dk{n:02d}.flow_fixed": f"dc{n:02d}.cooling_flow_fixed" for n in range(1, 7)},
    **{f"dk{n:02d}.flow_moving": f"dc{n:02d}.cooling_flow_moving" for n in range(1, 7)},
    **{f"to{n:02d}a.oil_temp": f"dc{n:02d}.tcu_oil_temp" for n in range(1, 7)},
    "ha01.hydrogen": "lab.hydrogen",
}
# The melt's elements: name, normal range, limits. AlSi9Cu3(Fe) after EN 1706 AC-46000 (the limits are
# the standard's); AlSi10MnMg assumed, no source opened.
ELEMENTS = {
    "226": (
        ("si", "Silicon", "8.3..10.5", "8..11"),
        ("fe", "Iron", "0.65..1.1", "..1.3"),
        ("cu", "Copper", "2.2..3.6", "2..4"),
        ("mn", "Manganese", "0.15..0.45", "..0.55"),
        ("mg", "Magnesium", "0.12..0.45", "0.05..0.55"),
        ("cr", "Chromium", "0.02..0.11", "..0.15"),
        ("ni", "Nickel", "0.03..0.35", "..0.55"),
        ("zn", "Zinc", "0.3..1", "..1.2"),
        ("pb", "Lead", "0.02..0.2", "..0.35"),
        ("sn", "Tin", "0.01..0.12", "..0.25"),
        ("ti", "Titanium", "0.02..0.15", "..0.25"),
    ),
    "mnmg": (
        ("si", "Silicon", "9.6..11.2", "9.5..11.5"),
        ("fe", "Iron", "0.08..0.18", "..0.25"),
        ("cu", "Copper", "0.005..0.025", "..0.05"),
        ("mn", "Manganese", "0.48..0.72", "0.4..0.8"),
        ("mg", "Magnesium", "0.18..0.45", "0.1..0.6"),
        ("zn", "Zinc", "0.01..0.05", "..0.07"),
        ("ti", "Titanium", "0.05..0.13", "0.04..0.15"),
        ("sr", "Strontium", "0.01..0.022", "0.008..0.03"),
        ("p", "Phosphorus", "0.0002..0.0008", "..0.001"),
    ),
}
WORDS = {
    "xyz": [("x", "X"), ("y", "Y"), ("z", "Z")],
    "xyzb": [("x", "X"), ("y", "Y"), ("z", "Z"), ("b", "B")],
    "hyd": [(f"dc{n:02d}", f"DC-{n:02d}") for n in range(1, 7)],
    "products": [(p.lower().replace("-", ""), p) for p in SHOT_KG],
    "tcu": [(m.key, m.asset) for m in machines() if m.kind == "tcu-oil"],
}


@dataclass(frozen=True)
class Line:
    key: str
    measures: str
    unit: str
    normal: str
    alarm: str
    rate: str
    basis: str
    sources: str


def kinds() -> dict[str, tuple[str, str, list[Line]]]:
    """Each kind of machine: its name, its process step and its sensors."""
    out: dict[str, tuple[str, str, list[Line]]] = {}
    kind = ""
    for path in sorted(REGISTER.glob("machine-types-*.txt")):
        for text in path.read_text().splitlines():
            if not text.strip() or text.startswith("#"):
                continue
            if text.startswith("@"):
                kind, name, step = (x.strip() for x in text[1:].split("|"))
                out[kind] = (name, step, [])
                continue
            parts = [x.strip() for x in text.split("|")]
            if len(parts) != 8:
                raise ValueError(f"{path.name}: {text}")
            out[kind][2].append(Line(*parts))
    return out


def number(text: str, size: dict[str, float]) -> float | None:
    if not text:
        return None
    if not text.startswith("="):
        return float(text)
    product = re.fullmatch(r"=([a-z0-9.]+)([*/][0-9.]+)?([*/][0-9.]+)?([+][0-9.]+)?", text)
    if product is None:
        raise ValueError(text)
    first, *rest = product.groups()
    value = size[first] if first in size else float(first)
    for part in rest:
        if part:
            by = float(part[1:])
            value = value * by if part[0] == "*" else value / by if part[0] == "/" else value + by
    return float(f"{value:.3g}")


def limits(text: str, size: dict[str, float]) -> tuple[float | None, float | None]:
    if text == "-":
        return None, None
    low, high = text.split("..")
    return number(low, size), number(high, size)


def each(line: Line, m: Machine) -> Iterator[tuple[str, str, Line]]:
    """The sensors a line stands for on a machine: its key and what it measures, once a repeat."""
    repeat = re.search(r"\{i:(\w+)\}", line.key)
    if repeat:
        count = repeat[1]
        times = int(count) if count.isdigit() else int(m.size[count])
        for i in range(1, times + 1):
            yield line.key.replace(repeat[0], str(i)), line.measures.replace("{i}", str(i)), line
        return
    word = re.search(r"\{(\w+)\}", line.key)
    if word is None:
        yield line.key, line.measures, line
    elif word[1] == "elements":
        for alloy, name in (("226", "AlSi9Cu3(Fe)"), ("mnmg", "AlSi10MnMg")):
            for symbol, element, normal, limit in ELEMENTS[alloy]:
                basis, sources = ("DSA", line.sources) if alloy == "226" else ("AAA", "")
                yield (
                    f"{alloy}_{symbol}",
                    f"{element} in {name}",
                    Line(line.key, "", line.unit, normal, limit, line.rate, basis, sources),
                )
    else:
        for value, label in WORDS[word[1]]:
            yield line.key.replace(word[0], value), line.measures.replace("{i}", label), line


def rows(rate: str, m: Machine) -> int:
    """Readings in the year at the sensor's own rate."""
    events = int(m.size.get("fills", m.shots)) if rate == "batch" else m.shots
    fixed = {
        "1m": MINUTES,
        "5m": MINUTES // 5,
        "hour": DAYS * 24,
        "shift": SHIFTS,
        "day": DAYS,
        "week": 52,
        "month": 12,
        # a state or a setting: on each change, about 12 a day
        "event": DAYS * 12,
    }
    if rate in ("shot", "part", "batch", "sample"):
        if not events:
            raise ValueError(f"{m.asset}: no count for {rate}")
        return events
    return fixed[rate]


def sensors() -> tuple[Sensor, ...]:
    types = kinds()
    out: list[Sensor] = []
    for m in machines():
        for line in types[m.kind][2]:
            if line.key.startswith("*") and m.older:
                continue
            for key, measures, of in each(Line(line.key.lstrip("*"), *list(vars(line).values())[1:]), m):
                tag = KEPT.get(f"{m.key}.{key}", f"{m.key}.{key}")
                low, high = limits(of.normal, m.size)
                alarm_low, alarm_high = limits(of.alarm, m.size)
                if low is None or high is None:
                    raise ValueError(f"{tag}: no normal range")
                out.append(
                    Sensor(
                        m.asset,
                        tag,
                        measures,
                        of.unit,
                        low,
                        high,
                        alarm_low,
                        alarm_high,
                        of.rate,
                        BASIS[of.basis[0]],
                        BASIS[of.basis[1]],
                        BASIS[of.basis[2]],
                        of.sources,
                        rows(of.rate, m),
                    )
                )
    return tuple(out)


# A shot's curves: key, what it is, unit. Read at 200 Hz over the 2 s around the shot.
CURVES = (
    ("s", "Plunger position", "mm"),
    ("v", "Plunger speed", "m/s"),
    ("ph", "Shot cylinder pressure, head side", "bar"),
    ("pr", "Shot cylinder pressure, rod side", "bar"),
    ("pm", "Metal pressure", "bar"),
    ("vac", "Cavity vacuum", "mbar"),
)
CURVE_POINTS = 400
CURVE_HOURS = 52  # an hour a week of each machine


def streams() -> tuple[tuple[str, str, str, int], ...]:
    """What isn't a sensor of its own: the MES's stops and scrap as events, and the shots' curves. The
    counts of stops and scrap come from the simulation, so none are given here."""
    types = kinds()
    out: list[tuple[str, str, str, int]] = []
    for m in machines():
        if any(line.key == "state" for line in types[m.kind][2]):
            out.append((m.asset, f"mes.{m.key}.downtime", f"{m.asset} stops: the reason code", 0))
        if m.kind in ("die-caster", "trim-press", "fettling", "machining-centre", "leak-tester", "x-ray", "cmm"):
            out.append((m.asset, f"mes.{m.key}.scrap", f"{m.asset} scrapped parts: the defect code", 0))
    for n, shots, *_ in CELLS:
        for key, name, unit in CURVES:
            hourly = shots / (SHIFTS * 8)
            kept = round(hourly * CURVE_HOURS) * CURVE_POINTS
            out.append((f"DC-{n:02d}", f"dc{n:02d}.shot.{key}", f"DC-{n:02d} {name.lower()} of a shot, {unit}", kept))
    return tuple(out)


def problems() -> list[str]:
    """What is wrong with the register: an unknown source, a tag twice, a limit inside the normal range."""
    with (REGISTER / "sources.csv").open() as f:
        known = {r["id"] for r in csv.DictReader(f)}
    out: list[str] = []
    found = sensors()
    out += [f"{t}: twice" for t, n in Counter(s.tag for s in found).items() if n > 1]
    out += [f"{m.asset}: no sensor" for m in machines() if m.asset not in {s.asset for s in found}]
    for s in found:
        out += [f"{s.tag}: unknown source {x}" for x in s.sources.split() if x not in known]
        if "sourced" in (s.range_basis, s.limit_basis, s.rate_basis) and not s.sources:
            out.append(f"{s.tag}: sourced without a source")
        if s.low > s.high:
            out.append(f"{s.tag}: its range is the wrong way round")
        if s.alarm_low is not None and s.alarm_low > s.low:
            out.append(f"{s.tag}: its low limit is inside the normal range")
        if s.alarm_high is not None and s.alarm_high < s.high:
            out.append(f"{s.tag}: its high limit is inside the normal range")
        if (s.limit_basis == "") != (s.alarm_low is None and s.alarm_high is None):
            out.append(f"{s.tag}: limits and their basis disagree")
    used = {m.kind for m in machines()}
    out += [f"{k}: no machine of this kind" for k in kinds() if k not in used]
    return out


def totals() -> dict[str, object]:
    found = sensors()
    basis: dict[str, Counter[str]] = defaultdict(Counter)
    for s in found:
        basis["normal range"][s.range_basis] += 1
        basis["alarm limits"][s.limit_basis or "none"] += 1
        basis["read rate"][s.rate_basis] += 1
    types = kinds()
    steps: dict[str, list[int]] = {}
    count = Counter(s.asset for s in found)
    for m in machines():
        at = steps.setdefault(types[m.kind][1], [0, 0])
        at[0] += 1
        at[1] += count[m.asset]
    return {
        "machines": len(machines()),
        "kinds": len(types),
        "sensors": len(found),
        "sensors_named_by_a_source": sum(1 for s in found if s.sources),
        "readings_a_year": sum(s.rows for s in found),
        "event_streams": sum(1 for x in streams() if x[1].startswith("mes.")),
        "curves": sum(1 for x in streams() if ".shot." in x[1]),
        "curve_readings_kept": sum(x[3] for x in streams()),
        "curve_readings_of_every_shot": sum(c[1] for c in CELLS) * CURVE_POINTS * len(CURVES),
        "by_rate": {
            r: [sum(1 for s in found if s.rate == r), sum(s.rows for s in found if s.rate == r)]
            for r in sorted({s.rate for s in found})
        },
        "basis": {k: dict(sorted(v.items())) for k, v in basis.items()},
        "by_step": dict(sorted(steps.items())),
    }


def files() -> dict[str, str]:
    types = kinds()
    found = sensors()
    count = Counter(s.asset for s in found)
    equipment = io.StringIO()
    e = csv.writer(equipment, lineterminator="\n")
    e.writerow(("asset", "label", "kind", "step", "area", "in_present_plant", "sensors", "events_a_year"))
    for m in machines():
        e.writerow(
            (m.asset, m.label, m.kind, types[m.kind][1], m.area, "no" if m.new else "yes", count[m.asset], m.shots)
        )
    listed = io.StringIO()
    w = csv.writer(listed, lineterminator="\n")
    w.writerow(Sensor.__dataclass_fields__)
    for s in found:
        w.writerow(f"{v:g}" if isinstance(v, float) else "" if v is None else v for v in vars(s).values())
    others = io.StringIO()
    o = csv.writer(others, lineterminator="\n")
    o.writerow(("asset", "tag", "what", "readings_a_year"))
    o.writerows((a, t, what, n or "") for a, t, what, n in streams())
    return {
        "streams.csv": others.getvalue(),
        "equipment.csv": equipment.getvalue(),
        "sensors.csv": listed.getvalue(),
        "totals.json": json.dumps(totals(), indent=2) + "\n",
    }


def main(into: Path = REGISTER) -> None:
    wrong = problems()
    if wrong:
        raise SystemExit("\n".join(wrong))
    for name, text in files().items():
        (into / name).write_text(text)
    print(json.dumps(totals(), indent=2))


if __name__ == "__main__":
    main()
