"""The equipment and sensor register of the die-casting plant made again (#702): every machine and
every sensor it has, before anything is simulated.

It reads the machine types (``register/machine-types-*.txt``: what a kind of machine measures, in
which range, how often, and where each value comes from), each machine's own history
(``register/machines.txt``), the plant's machines below and what they need (``balance.py``), and writes
``equipment.csv``, ``sensors.csv``, ``streams.csv``, ``balance.csv`` and ``totals.json``. It makes no readings.

    uv run python -m tiles_api.sample_plant.die_casting.register
"""

import ast
import csv
import io
import json
import math
import operator
import re
from collections import Counter, defaultdict
from collections.abc import Iterator
from dataclasses import dataclass, field, replace
from functools import lru_cache
from pathlib import Path

from .. import DATA
from . import balance, own, plant

REGISTER = DATA / "die-casting" / "register"
BASIS = {"S": "sourced", "D": "derived", "A": "assumed", "-": ""}

# The year the present plant has, which the new one keeps: 793 shifts of 8 hours, and its shots.
DAYS = 365
SHIFTS = 793
MINUTES = DAYS * 1440
MANNED_HOURS = SHIFTS * 8
PLANT_YEAR = 2025.75  # the year of readings starts on 1 October 2025
TRANSFORMER_KVA = 1600
# Waste water a machine gives, m3 a year: what it takes less what evaporates and leaves on parts.
EFFLUENT = {
    "spray-robot": 85,
    "washer": 1000,
    "box-washer": 800,
    "impregnation": 560,
    "coolant-plant": 240,
    "quench": 20,
    "ingot-store": 1400,
}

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
    size: dict[str, float] = field(default_factory=dict)
    older: bool = False  # without the sensors marked "*"
    new: bool = True  # not in the present plant
    built: int = 0
    maker: str = ""
    wear: float = 0.5  # 0 new, 1 worn out
    warmth: float = 0.0  # its place, °C above the hall's mean
    note: str = ""  # its condition, and what sets it apart
    changes: tuple[tuple[str, str], ...] = ()  # its own ranges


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
    why_no_limit: str
    largest_step: float | None  # the most it may differ from the reading before; none when it can step
    moved_by: str


# Each cell: shots a year (the present plant's MES), locking force kN, pumps, core slides, squeeze pins,
# die thermocouples, cooling zones, tie to the sizes of what serves it.
CELLS = (
    (1, 186_802, 22_000, 3, 4, 3, 10, 16, 16.0, 1700, 1300, 110),
    (2, 188_461, 22_000, 3, 4, 3, 10, 16, 16.0, 1700, 1300, 110),
    (3, 224_405, 16_000, 2, 4, 2, 8, 12, 10.5, 1300, 1080, 74),
    (4, 245_857, 16_000, 2, 4, 2, 8, 12, 9.8, 1300, 1080, 74),
    (5, 354_327, 8_000, 1, 2, 0, 0, 6, 4.2, 900, 700, 45),
    (6, 309_278, 8_000, 1, 2, 0, 0, 6, 6.2, 900, 700, 45),
)
MELTED = (10_580, 3_595)  # tonnes a year: AlSi9Cu3(Fe) in MF-01, AlSi10MnMg in MF-02
FILL_MS = {"TH-410": 75.0, "EM-220": 58.0, "CV-90": 45.0, "BR-35": 32.0}  # cavity fill times, assumed
# Each die: the shots on it on 1 October 2025; and how long a die of its product lasts. The mean over the
# products is the reference document's 150,000 (bref05); large dies and the low-iron alloy wear sooner.
DIES = {
    "TH-410": (130_000, (128_000, 88_000, 41_000, 6_000, 0)),
    "EM-220": (125_000, (104_000, 84_000, 52_000, 27_000, 3_000)),
    "CV-90": (155_000, (149_000, 109_000, 62_000, 11_000)),
    "BR-35": (175_000, (172_000, 151_000, 126_000, 93_000, 61_000, 34_000, 5_000)),
}
TH, EM = 364_000, 316_000  # good transmission and motor housings a year: machined, washed, leak-tested
COVERS = 500_000


def listed() -> tuple[Machine, ...]:
    """The machines and their sizes, before their own history and what the balance gives them."""
    out: list[Machine] = []

    def add(
        asset: str,
        label: str,
        kind: str,
        area: str,
        events: int = 0,
        *,
        new: bool = True,
        older: bool = False,
        key: str = "",
        **size: float,
    ) -> None:
        name = key or asset.replace("-", "").lower()
        out.append(Machine(asset, f"{label} {asset}", kind, area, name, events, size, older, new))

    # 01 and 02: receiving and melting. About 14,150 t of melt a year, in charges of about 430 kg.
    add("WB-01", "Weighbridge", "weighbridge", "Receiving", 1_500)
    add("IS-01", "Ingot and returns store", "ingot-store", "Receiving")
    for n, charges, rate in ((1, 24_800, 2000.0), (2, 8_500, 1500.0)):
        add(f"CL-{n:02d}", "Charging lift", "charging-lift", "Melting", charges)
        add(
            f"MF-{n:02d}",
            "Tower melting furnace",
            "melting-furnace",
            "Melting",
            charges // 2,
            new=False,
            rate=rate,
            melted=MELTED[n - 1],
        )
        add(f"EF-{n:02d}", "Furnace exhaust filter", "furnace-filter", "Melting", 180, air=16000 if n == 1 else 11500)
    add("DP-01", "Dross press", "dross-press", "Melting", 1_900)
    add("DG-01", "Degassing station", "degassing", "Melting", 12_400, new=False)
    add("DG-02", "Degassing station", "degassing", "Melting", 4_300)
    for n in range(1, 5):
        add(f"TL-{n:02d}", "Transport ladle", "ladle", "Melting", 4_300 if n == 4 else 4_133)
    for n in (1, 2):
        add(f"LH-{n:02d}", "Ladle preheating station", "ladle-preheater", "Melting", 620)

    # 05: the six cells.
    for n, shots, lock, pumps, slides, pins, couples, zones, kg, furnace, inject, kw in CELLS:
        c, area, old = f"{n:02d}", f"Cell DC-{n:02d}", n > 4
        cast = [plant.PRODUCT[d] for d in plant.CELLS[n - 1].dies]
        cyc = round(SHIFTS * 8 * 3600 * balance.RUNNING / shots)  # seconds a shot while it runs
        pace = cyc * len(cast) / sum(p.cycle_s for p in cast)
        units = 3 if n < 3 else 2
        fill = [FILL_MS[p.code] for p in cast]
        cell: dict[str, float] = {
            "cyc": cyc,
            "cycl": min(p.cycle_s for p in cast) * pace,
            "cych": max(p.cycle_s for p in cast) * pace,
            "shot": kg,
            "shotl": min(SHOT_KG[p.code] for p in cast),
            "shoth": max(SHOT_KG[p.code] for p in cast),
            "v2l": min(p.speed_2nd for p in cast),
            "v2h": max(p.speed_2nd for p in cast),
            "barl": min(p.intensification_bar for p in cast),
            "barh": max(p.intensification_bar for p in cast),
            "diel": min(p.die_temp_c for p in cast),
            "dieh": max(p.die_temp_c for p in cast),
            "filll": min(fill),
            "fillh": max(fill),
            "cast": shots * kg / 1000,
            "units": units,
            "lock": lock,
            "inj": inject,
            "pumps": pumps,
            "slides": slides,
            "sq": pins,
            "tc": couples,
            "zones": zones,
            "stroke": 850 if n < 3 else 740 if n < 5 else 560,
            "pkw": kw,
            "hf": furnace,
            "hkw": 36 if n < 3 else 30 if n < 5 else 24,
            "trim": (900 if n < 5 else 500),
            "air": 14000 if n < 3 else 11000 if n < 5 else 7500,
            "makeup": 300 if n < 3 else 240 if n < 5 else 190,
            "fills": round(shots * kg / 850),
        }

        def part(asset: str, label: str, kind: str, events: int = 0, *, new: bool = True, **more: float) -> None:
            name = asset.replace("-", "").lower()
            out.append(Machine(asset, f"{label} {asset}", kind, area, name, events, {**cell, **more}, old, new))  # noqa: B023

        part(f"DC-{c}", "Die-casting machine", "die-caster", shots, new=False)
        part(f"HF-{c}", "Holding furnace", "holding-furnace", shots, new=False)
        part(f"DK-{c}", "Die cooling manifold", "die-cooling", shots)
        if not old:
            part(f"JC-{c}", "Jet cooling unit", "jet-cooler", shots)
        for i in range(1, units + 1):
            part(f"TO-{c}{chr(64 + i)}", "Oil temperature unit", "tcu-oil", tkw=24 if old or i == 3 else 36)
        for i in range(1, 0 if old else 3):
            part(f"TW-{c}{chr(64 + i)}", "Water temperature unit", "tcu-water", tkw=18)
        part(f"SR-{c}", "Spray robot", "spray-robot", shots, new=False)
        part(f"ER-{c}", "Extraction robot", "extraction-robot", shots, new=False)
        part(f"QT-{c}", "Quench tank", "quench", shots)
        part(f"CC-{c}", "Cooling conveyor", "cell-conveyor", shots)
        part(f"PM-{c}", "Part marker", "part-marker", shots)
        part(f"TP-{c}", "Trim press", "trim-press", shots, new=False)
        part(f"VU-{c}", "Vacuum unit", "vacuum-unit", shots, new=False)
        part(f"TG-{c}", "Die thermal camera", "thermography", shots)
        part(f"HX-{c}", "Hood and mist filter", "cell-extraction")

    # 06: the die shop. A product's shots of the year are spread over its dies by the life each has left.
    for product, (life, done) in DIES.items():
        need = die_shots(product)
        left = sum(life - d for d in done)
        for i, start in enumerate(done, 1):
            end = start + need * (life - start) / left
            asset = f"D-{product}-{i}"
            add(
                asset,
                "Casting die",
                "die",
                "Die shop",
                key=f"die.{product.lower()}.{i}",
                life=life,
                die0=start,
                die1=end,
            )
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
        add(f"DE-{n:02d}", "Wet dust collector", "dust-collector", "Finishing", air=8200 if n == 1 else 6600)
    for n in (1, 2):
        add(f"FT-{n:02d}", "Fettling cell", "fettling", "Finishing", TH if n == 1 else EM, new=n > 1)
    add("IM-01", "Impregnation plant", "impregnation", "Finishing", 1_900, new=False)
    for n in range(1, 13):
        add(
            f"CNC-{n:02d}",
            "Machining centre",
            "machining-centre",
            "Machining",
            TH // 7 if n < 8 else EM // 5,
            new=n > 4,
        )
    load = (TH // 7 * 2, TH // 7 * 2, TH // 7 * 2, TH // 7 + EM // 5, EM // 5 * 2, EM // 5 * 2)
    for n in range(1, 7):
        add(f"LR-{n:02d}", "Loading robot", "loading-robot", "Machining", load[n - 1])
    add("KF-01", "Central coolant plant", "coolant-plant", "Machining")
    add("SX-01", "Chip centrifuge and briquetting press", "chip-plant", "Machining")
    for n in (1, 2):
        add(f"ME-{n:02d}", "Coolant mist extraction", "mist-extraction", "Machining", air=12600 if n == 1 else 10000)
        # two housings a wash
        add(f"WS-{n:02d}", "Washer", "washer", "Machining", (TH if n == 1 else EM) // 2, new=n > 1)
    for n in (1, 2, 3):
        add(f"LT-{n:02d}", "Leak tester", "leak-tester", "Machining", EM if n == 3 else TH // 2, new=n > 1)

    # 10: quality. Housings and covers are X-rayed (two covers an image), as in the present plant.
    for n in (1, 2):
        add(f"XR-{n:02d}", "X-ray inspection", "x-ray", "Quality lab", TH + COVERS // 2 if n == 1 else EM, new=False)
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
    add("WM-01", "Town water intake", "water-intake", "Utilities")
    add("GE-01", "Emergency generator", "generator", "Utilities")
    add("UP-01", "Battery supply", "ups", "Utilities")
    for n in range(1, 5):
        flow, kw = (15.8, 90) if n == 3 else (13.2, 75)
        add(f"CP-{n:02d}", "Air compressor", "compressor", "Utilities", new=n > 2, air=flow, pkw=kw)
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
    add("NT-01", "Liquid nitrogen tank", "nitrogen-supply", "Utilities")
    add("EP-01", "Effluent plant", "effluent-plant", "Utilities")
    add("SW-01", "Sewer monitor", "sewer-monitor", "Utilities")
    for n in range(1, 6):
        add(
            f"AH-{n:02d}",
            "Supply air unit",
            "hall-ventilation",
            "Utilities",
            air=(45000, 42000, 30000, 36000, 20000)[n - 1],
        )
    add("RX-01", "Roof exhaust", "roof-exhaust", "Utilities")
    for n in (1, 2):
        add(f"BO-{n:02d}", "Heating boiler", "boiler", "Utilities")
    add("HR-01", "Heat recovery", "heat-recovery", "Utilities")
    add("WX-01", "Outside and hall climate", "weather", "Utilities", key="hall")
    add("FW-01", "Fire water and sprinklers", "fire-water", "Utilities")
    add("GA-01", "Gas and smoke detection", "gas-alarm", "Utilities")
    return tuple(out)


def die_shots(product: str) -> float:
    """Shots of a product in the year; a cell with two products gives each half its running time."""
    total = 0.0
    for cell, (_, shots, *_) in zip(plant.CELLS, CELLS, strict=True):
        if product in cell.dies:
            times = {d: 1 / plant.PRODUCT[d].cycle_s for d in cell.dies}
            total += shots * times[product] / sum(times.values())
    return total


def history() -> dict[str, tuple[str, int, float, float, str, tuple[tuple[str, str], ...]]]:
    """Each machine of ``machines.txt``: maker, year built, wear, place, note and its own ranges."""
    out: dict[str, tuple[str, int, float, float, str, tuple[tuple[str, str], ...]]] = {}
    maker = ""
    for text in (REGISTER / "machines.txt").read_text().splitlines():
        if text.startswith("@"):
            maker = text.split("|")[1].strip()
        elif text and not text.startswith("#"):
            asset, built, wear, warmth, note, changes = (x.strip() for x in text.split("|"))
            found = [re.fullmatch(r"([a-z0-9_#]+)([=+*].+)", c.strip()) for c in changes.split(";") if c.strip()]
            if None in found or asset in out:
                raise ValueError(f"machines.txt: {text}")
            own_ranges = tuple((c[1], c[2]) for c in found if c)
            out[asset] = (maker, int(built), float(wear), float(warmth), note, own_ranges)
    return out


@dataclass(frozen=True)
class Need:
    """A supply's year: what is asked of it on average, at most and at least, and what is there for it."""

    what: str
    unit: str
    mean: float
    peak: float
    year: float
    year_unit: str
    supply: str
    capacity: float
    how: str


@lru_cache
def site() -> tuple[dict[str, dict[str, float]], tuple[Need, ...]]:
    """The sizes the balance gives: each area's meters and the site's, and what each supply must carry."""
    hours = balance.HOURS
    plan = listed()
    area: dict[str, dict[str, float]] = {a: defaultdict(float) for a in balance.AREAS}
    heat = [0.0, 0.0]

    def count(at: dict[str, float], name: str, use: balance.Use, year: float, apart: float = 1.0) -> None:
        at[name + "mean"] += use.mean
        at[name + "peak"] += use.run * apart
        at[name + "low"] += use.wait * 0.85
        at[name + "year"] += use.mean * year

    for m in plan:
        at = area[balance.AREA.get(m.area, "")]
        count(at, "kw", balance.electricity(m.kind, m.size), hours, 0.95)
        count(at, "gas", balance.gas(m.kind, m.size), hours)
        count(at, "air", balance.air(m.kind, m.size), hours * 60)
        size = {**m.size, "cast": sum(MELTED)} if m.kind == "lube-mixer" else m.size
        at["water"] += balance.town_water(m.kind, size)
        cool = balance.cooling(m.kind, m.size)
        heat = [heat[0] + cool.mean, heat[1] + cool.run]
    count(area["BLD"], "kw", balance.BUILDINGS, hours)
    area["BLD"]["water"] += balance.PEOPLE_WATER
    gone, let_out = balance.evaporated(heat[0])
    area["UTI"]["water"] += (gone + let_out) * hours
    # boilers, furnaces and ovens at full fire together are rarer than their means: the peak is their rating's
    area["MEL"]["gaspeak"] = 0.85 * sum(m.size["rate"] for m in plan if m.kind == "melting-furnace") * 0.085 + 30
    area["FIN"]["gaspeak"] = 32
    area["BLD"]["gaspeak"], area["BLD"]["gaslow"] = 66, 0.0
    boilers = balance.Use(33, 0, 0.2)
    for name, by in (("gasmean", boilers.mean * 2), ("gasyear", boilers.mean * 2 * hours)):
        area["BLD"][name] += by
        area["UTI"][name] -= by
    air_mean = sum(a["airmean"] for a in area.values()) + balance.NIGHT_LEAK
    air_peak = sum(a["airpeak"] for a in area.values()) * 1.15 + balance.NIGHT_LEAK
    for_air = balance.Use(air_peak * 6.2, balance.NIGHT_LEAK * 7.5, 0)
    area["UTI"]["kwmean"] += air_mean * 6.5
    area["UTI"]["kwyear"] += air_mean * 6.5 * hours
    area["UTI"]["kwpeak"] += for_air.run
    area["UTI"]["kwlow"] += for_air.wait

    sizes: dict[str, dict[str, float]] = {}
    for code, a in area.items():
        sizes[f"EM-{code}"] = {
            "kwlow": a["kwlow"],
            "kwpeak": a["kwpeak"],
            "kwh": a["kwyear"],
            "water": a["water"],
            "air": a["airpeak"],
            "airlow": a["airlow"],
            "airpeak": a["airpeak"] * 1.1,
            "gas": a["gasyear"] if a["gasyear"] > 1 else 0,
            "gas_flow": a["gasyear"] if a["gasyear"] > 1 else 0,
            "gaslow": a["gaslow"],
            "gaspeak": a["gaspeak"],
        }
    loss = balance.TRANSFORMER_LOSS
    site_kw = {"mean": 0.0, "peak": 0.0, "low": 0.0, "year": 0.0}
    for asset, codes in balance.FED.items():
        load = {k: sum(area[c]["kw" + k] for c in codes) for k in site_kw}
        # a winding warms with the square of its load, over a room of 15 to 35 °C; 20 K come from the core
        wind = {k: 20 + 80 * (load[k] / TRANSFORMER_KVA) ** 1.6 for k in ("low", "peak")}
        sizes[asset] = {"kwlow": load["low"], "kwpeak": load["peak"]}
        sizes[asset] |= {"windl": 15 + wind["low"], "windh": 37 + wind["peak"]}
        for k in site_kw:
            site_kw[k] += load[k] + (loss * hours if k == "year" else loss)
    # the areas' peaks don't fall together
    site_kw["peak"] *= 0.93
    gas = {k: sum(a["gas" + k] for a in area.values()) for k in ("mean", "peak", "low", "year")}
    total_water = sum(a["water"] for a in area.values())
    cold = heat[1] * 1.1
    evap = sum(balance.evaporated(cold))
    sizes["MV-01"] = {"kwlow": site_kw["low"], "kwpeak": site_kw["peak"], "kwh": site_kw["year"]}
    sizes["GS-01"] = {"gaslow": gas["low"] + 2, "gaspeak": gas["peak"] * 0.95, "gas": gas["year"]}
    sizes["WM-01"] = {"water": total_water, "waterlow": 0.3, "waterpeak": total_water / hours * 3.2}
    sizes["AN-01"] = {"airlow": balance.NIGHT_LEAK * 0.9, "airpeak": air_peak, "leak": balance.NIGHT_LEAK}
    sizes["WT-01"] = {"treated": (gone + let_out) * hours + 900 + area["LN2"]["water"]}
    sizes["PS-01"] = {"coolpeak": cold}
    for n in (1, 2):
        sizes[f"CT-{n:02d}"] = {"evap": evap / 2}
    made = sum(m.size["air"] for m in plan if m.kind == "compressor")
    largest = max(m.size["air"] for m in plan if m.kind == "compressor")
    waste = 0.0
    for kind, m3 in EFFLUENT.items():
        waste += m3 * sum(1 for m in plan if m.kind == kind)
    melt = sum(MELTED)
    nitrogen = (16_700 * 0.13 + 55 * 60 * 7 + 1_200, 55 * 60)
    ups = 400.0
    needs = (
        Need(
            "Electricity",
            "kW",
            site_kw["mean"],
            site_kw["peak"],
            site_kw["year"] / 1e6,
            "GWh",
            "two of three transformers of 1,600 kVA",
            2 * 1600 * 0.95,
            "every machine, the compressors, buildings and transformer losses; one transformer can stand still",
        ),
        Need(
            "Natural gas",
            "m3/h",
            gas["mean"],
            gas["peak"] * 0.95,
            gas["year"] / 1e3,
            "thousand m3",
            "gas station",
            500,
            f"melting at 620 kWh a tonne for {melt:,} t, ladles, the ageing oven, heating",
        ),
        Need(
            "Compressed air",
            "m3/min",
            air_mean,
            air_peak,
            air_mean * 60 * hours / 1e6,
            "million m3",
            "three of four compressors",
            made - largest,
            f"blow-off air a shot, machining, drying, and {balance.NIGHT_LEAK:g} m3/min of leaks",
        ),
        Need(
            "Cooling water, heat",
            "kW",
            heat[0],
            cold,
            heat[0] * hours / 1e6,
            "GWh",
            "two cooling towers of 650 kW",
            1300,
            "half the heat of each shot through the die, hydraulics, quenching, the chillers",
        ),
        Need(
            "Cooling water, flow",
            "m3/h",
            heat[0] / 4.19 * 3.6 / 6,
            cold / 4.19 * 3.6 / 6,
            heat[0] / 4.19 * 3.6 / 6 * hours / 1e6,
            "million m3",
            "three of four pumps of 56 m3/h",
            168,
            "that heat at 6 K between out and back",
        ),
        Need(
            "Town water",
            "m3/h",
            total_water / hours,
            total_water / hours * 3.2,
            total_water / 1e3,
            "thousand m3",
            "intake of DN 50",
            15,
            f"towers {(gone + let_out) * hours:,.0f} m3, release agent, quenching, washing, people",
        ),
        Need(
            "Waste water",
            "m3/h",
            waste / hours,
            1.2,
            waste / 1e3,
            "thousand m3",
            "evaporator of 750 l/h, with its tank",
            0.75,
            "release agent run-off, washers, impregnation, coolant changes, floors",
        ),
        Need(
            "Nitrogen",
            "m3/h",
            nitrogen[0] / hours,
            15,
            nitrogen[0] / 1e3,
            "thousand m3",
            "tank of 3,000 l, 2,000 m3 of gas, filled every three to four weeks",
            24,
            "nitriding in 55 batches, degassing 16,700 ladles at 0.13 m3, accumulators",
        ),
        Need(
            "Melt, AlSi9Cu3(Fe)",
            "t/h",
            MELTED[0] / (SHIFTS * 8),
            MELTED[0] / (SHIFTS * 8) * 1.1,
            MELTED[0] / 1e3,
            "thousand t",
            "MF-01",
            2.0,
            "shots by their weight, biscuit and runners included",
        ),
        Need(
            "Melt, AlSi10MnMg",
            "t/h",
            MELTED[1] / (SHIFTS * 8),
            MELTED[1] / (SHIFTS * 8) * 1.1,
            MELTED[1] / 1e3,
            "thousand t",
            "MF-02",
            1.5,
            "the same for the motor housing",
        ),
        Need(
            "Emergency power",
            "kW",
            0,
            320,
            0.004,
            "GWh",
            "generator",
            ups,
            "holding furnaces' control and dosing, pumps, light, computers: not casting",
        ),
    )
    return sizes, needs


@lru_cache
def machines() -> tuple[Machine, ...]:
    """Every machine, with its own history and the sizes the balance gives."""
    told = history()
    given, _ = site()
    plan = listed()
    strangers = set(told) ^ {m.asset for m in plan}
    if strangers:
        raise ValueError(f"only in one of machines.txt and the plan: {sorted(strangers)}")
    out: list[Machine] = []
    for m in plan:
        maker, built, wear, warmth, note, changes = told[m.asset]
        since = PLANT_YEAR - built  # years it has run
        kwh = balance.electricity(m.kind, m.size).mean * balance.HOURS
        runs = MANNED_HOURS * {"CP-01": 0.3, "CP-02": 0.55, "CP-03": 1.3, "CP-04": 1.2, "GE-01": 0.003}.get(m.asset, 1)
        count = m.shots or 20_000  # a crane's starts
        size = {**m.size, "count0": count * since, "count1": count * (since + 1)}
        size |= {"kwh0": kwh * since, "kwh1": kwh * (since + 1), "run0": runs * since, "run1": runs * (since + 1)}
        size |= given.get(m.asset, {})
        out.append(
            replace(m, size=size, built=built, maker=maker, wear=wear, warmth=warmth, note=note, changes=changes)
        )
    return tuple(out)


# Tags the present plant has under another machine's name: they keep it.
KEPT = {
    **{f"sr{n:02d}.spray_pressure": f"dc{n:02d}.spray_pressure" for n in range(1, 7)},
    **{f"dk{n:02d}.flow_fixed": f"dc{n:02d}.cooling_flow_fixed" for n in range(1, 7)},
    **{f"dk{n:02d}.flow_moving": f"dc{n:02d}.cooling_flow_moving" for n in range(1, 7)},
    **{f"to{n:02d}a.oil_temp": f"dc{n:02d}.tcu_oil_temp" for n in range(1, 7)},
    "ha01.hydrogen": "lab.hydrogen",
}
KEPT_KEYS = ("oil_temp", "hydrogen", "flow_fixed", "flow_moving", "spray_pressure")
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
    "tcu": [(m.key, m.asset) for m in listed() if m.kind == "tcu-oil"],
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


OPERATORS = {ast.Add: operator.add, ast.Sub: operator.sub, ast.Mult: operator.mul, ast.Div: operator.truediv}


def number(text: str, size: dict[str, float]) -> float | None:
    """A figure, or "=" and a sum of figures and the machine's sizes."""
    if not text:
        return None
    if not text.startswith("="):
        return float(text)

    def value(node: ast.expr) -> float:
        if isinstance(node, ast.BinOp) and type(node.op) in OPERATORS:
            return float(OPERATORS[type(node.op)](value(node.left), value(node.right)))
        if isinstance(node, ast.Name):
            return size[node.id]
        if isinstance(node, ast.Constant) and isinstance(node.value, int | float):
            return float(node.value)
        raise ValueError(text)

    return value(ast.parse(text[1:], mode="eval").body)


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


def rounded(x: float | None, span: float) -> float | None:
    """A figure as an instrument's sheet gives it: to about a two-hundredth of the range."""
    if x is None:
        return None
    places = max(0, -math.floor(math.log10(span / 200))) if span > 0 else 3
    return round(x, min(places, 6))


def changed(m: Machine, key: str, low: float, high: float) -> tuple[float, float, str] | None:
    """A machine's own range for a sensor, and its own limits when it gives them."""
    found = None
    for pattern, change in m.changes:
        if not re.fullmatch(pattern.replace("#", r"\d+"), key):
            continue
        if change[0] == "=":
            span, _, limit = change[1:].partition("/")
            low, high = (float(x) for x in span.split(".."))
            if "#" in pattern:
                low, high = own.place(key, low, high)
            found = low, high, limit
        elif change[0] == "+":
            low, high = low + float(change[1:]), high + float(change[1:])
            found = low, high, ""
        else:
            low, high = low * float(change[1:]), high * float(change[1:])
            found = low, high, ""
    return found


EVERY = {"1m": 1.0, "5m": 5.0, "hour": 60.0}


@lru_cache
def sensors() -> tuple[Sensor, ...]:
    types = kinds()
    by_key = {m.key: m for m in machines()}
    out: list[Sensor] = []
    for m in machines():
        for line in types[m.kind][2]:
            if line.key.startswith("*") and m.older:
                continue
            bare = line.key.lstrip("*?")
            if line.key.startswith("?") and not m.size.get(bare):
                continue
            for key, measures, of in each(Line(bare, *list(vars(line).values())[1:]), m):
                tag = KEPT.get(f"{m.key}.{key}", f"{m.key}.{key}")
                type_low, type_high = limits(of.normal, m.size)
                alarm_low, alarm_high = limits(of.alarm, m.size)
                if type_low is None or type_high is None:
                    raise ValueError(f"{tag}: no normal range")
                # a laboratory's sensor is as worn as the machine whose oil it measures
                about = by_key.get(key.split("_")[0], m) if m.kind == "fluid-lab" else m
                low, high = type_low, type_high
                if line.key.count("{i:"):
                    low, high = own.place(key, low, high)
                if about is not m:
                    low, high = low * (1 + 0.1 * (about.wear - 0.5)), high * (1 + 0.2 * (about.wear - 0.5))
                    if key.endswith(("_water", "_viscosity", "_ph")):
                        mid = (type_high - type_low) * 0.3 * (about.wear - 0.5)
                        low, high = type_low - mid, type_high - mid
                low, high = own.adapt(m.kind, key, of.unit, low, high, m.wear, m.warmth)
                mine = changed(m, key, low, high)
                if mine:
                    low, high, limit = mine
                    if limit:
                        alarm_low, alarm_high = limits(limit, m.size)
                if key.endswith("_temp_return") and m.kind in ("tcu-oil", "tcu-water"):
                    # the die cools what comes in hot, and warms it once it casts at full pace
                    supply = changed(m, key.removesuffix("_return"), 0, 0)
                    if supply:
                        low, high = supply[0] - 5, supply[1] + 7
                moved = (low, high) != (type_low, type_high)
                if moved:
                    low, high = own.inside(low, high, alarm_low, alarm_high)
                basis = BASIS["A" if mine else "D" if moved and of.basis[0] == "S" else of.basis[0]]
                how = own.pace(m.kind, key, of.unit)
                step = own.largest_step(how, low, high, EVERY[of.rate]) if of.rate in EVERY else None
                out.append(
                    Sensor(
                        m.asset,
                        tag,
                        measures,
                        of.unit,
                        rounded(low, high - low) or 0.0,
                        rounded(high, high - low) or 0.0,
                        rounded(alarm_low, high - low),
                        rounded(alarm_high, high - low),
                        of.rate,
                        basis,
                        BASIS[of.basis[1]],
                        BASIS[of.basis[2]],
                        of.sources,
                        rows(of.rate, m),
                        own.no_limit(m.kind, key) if alarm_low is None and alarm_high is None else "",
                        rounded(step, step or 0),
                        how.why if of.rate in EVERY and of.unit != "1" else "",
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


def twins() -> list[tuple[str, str, float]]:
    """Each two machines of a type: the share of their measured ranges that are the same."""
    ranges: dict[str, dict[str, tuple[float, float]]] = defaultdict(dict)
    kind = {m.asset: m.kind for m in machines()}
    for s in sensors():
        # codes, controllers' outputs and counters are the same by nature
        if s.unit != "1" and not (s.low == 0 and s.high == 100):
            ranges[s.asset][s.tag.rsplit(".", 1)[-1]] = (s.low, s.high)
    out: list[tuple[str, str, float]] = []
    assets = list(ranges)
    for i, a in enumerate(assets):
        for b in assets[i + 1 :]:
            shared = ranges[a].keys() & ranges[b].keys()
            if kind[a] == kind[b] and shared:
                out.append((a, b, sum(ranges[a][k] == ranges[b][k] for k in shared) / len(shared)))
    return out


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
        if s.low in (s.alarm_low,) or s.high in (s.alarm_high,):
            out.append(f"{s.tag}: its normal range reaches its limit")
        if s.limit_basis == "" and not s.why_no_limit:
            out.append(f"{s.tag}: no limit, and no reason why")
    keys = defaultdict(set)
    for s in found:
        keys[s.asset].add(s.tag.rsplit(".", 1)[-1])
    for m in machines():
        for pattern, _ in m.changes:
            # a kept tag has the present plant's name for it
            if not any(re.fullmatch(pattern.replace("#", r"\d+"), k) for k in keys[m.asset] | set(KEPT_KEYS)):
                out.append(f"{m.asset}: machines.txt changes {pattern}, which it doesn't have")
    out += [f"{a} and {b}: the same range for every sensor" for a, b, same in twins() if same == 1]
    for n in site()[1]:
        if not 0.3 * n.capacity <= n.peak <= n.capacity and n.what not in ("Waste water", "Melt, AlSi10MnMg"):
            out.append(f"{n.what}: a peak of {n.peak:.0f} {n.unit} for a supply of {n.capacity:.0f}")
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
        "by_what": dict(Counter(own.what(m.kind) for m in machines())),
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
        "twins_mean_share_of_same_ranges": round(sum(t[2] for t in twins()) / len(twins()), 3),
        "basis": {k: dict(sorted(v.items())) for k, v in basis.items()},
        "by_step": dict(sorted(steps.items())),
    }


def files() -> dict[str, str]:
    types = kinds()
    found = sensors()
    count = Counter(s.asset for s in found)
    equipment = io.StringIO()
    e = csv.writer(equipment, lineterminator="\n")
    e.writerow(
        (
            "asset",
            "label",
            "kind",
            "step",
            "area",
            "in_present_plant",
            "sensors",
            "events_a_year",
            "what",
            "maker",
            "built",
            "wear",
            "condition_and_what_sets_it_apart",
        )
    )
    for m in machines():
        e.writerow(
            (
                m.asset,
                m.label,
                m.kind,
                types[m.kind][1],
                m.area,
                "no" if m.new else "yes",
                count[m.asset],
                m.shots,
                own.what(m.kind),
                m.maker,
                m.built,
                m.wear,
                m.note,
            )
        )
    readings = io.StringIO()
    w = csv.writer(readings, lineterminator="\n")
    w.writerow(Sensor.__dataclass_fields__)
    for s in found:
        w.writerow(f"{v:.10g}" if isinstance(v, float) else "" if v is None else v for v in vars(s).values())
    others = io.StringIO()
    o = csv.writer(others, lineterminator="\n")
    o.writerow(("asset", "tag", "what", "readings_a_year"))
    o.writerows((a, t, what, n or "") for a, t, what, n in streams())
    needs = io.StringIO()
    b = csv.writer(needs, lineterminator="\n")
    b.writerow(("what", "unit", "mean", "peak", "a_year", "year_unit", "supplied_by", "capacity", "worked_out_from"))
    for x in site()[1]:
        b.writerow(
            (
                x.what,
                x.unit,
                f"{x.mean:.3g}",
                f"{x.peak:.4g}",
                f"{x.year:.4g}",
                x.year_unit,
                x.supply,
                f"{x.capacity:.4g}",
                x.how,
            )
        )
    return {
        "balance.csv": needs.getvalue(),
        "streams.csv": others.getvalue(),
        "equipment.csv": equipment.getvalue(),
        "sensors.csv": readings.getvalue(),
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
