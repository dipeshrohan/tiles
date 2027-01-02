"""The process design: the three medicines, how many lines they need, and what each line must carry.

Every input says where it comes from: a source row (V21 is the 21st row of `sources/tab-capacity.csv`) or
"assumed". `build.py` writes `capacity.csv` and `line-design.csv` from here; `duty.py` takes each machine's own
ranges from the same numbers, so a 600 mg tablet and a 170 mg one never share a weight, a force or an airflow."""

import math
from dataclasses import dataclass, field

GOOD = 3_000_000_000  # packed tablets a year: the user's choice, 2027-01-02
# What is lost, by cause; all assumed.
STARTS, STOPS = 1 / 12, 1 / 4  # a line's starts from standing and its short stops, an hour of running
START_POWDER_H, START_TABLETS_H, STOP_TABLETS_H = 4 / 60, 6 / 60, 1 / 60  # diverted each time, hours of flow
FORCE_REJECTS, METAL_REJECTS, TESTED_H = 0.0019, 0.0002, 80  # shares of the tablets; tablets tested an hour
DUST, HOLD_UP_KG = 0.003, 1.5  # taken by extraction; left in a line at each cleaning
HOODS, WORN = 0.3, 0.0001  # of what is spilt in the dispensary, its hoods' share; rubbed off tablets in packing
SPILT, SAMPLED = 0.001, 0.0005  # in the dispensary; opened for the laboratory
COAT_LOSS, SEEN_BAD, BLISTER_BAD, CARTON_BAD = 0.003, 0.009, 0.008, 0.005
COAT_EFFICIENCY, PUNCHED_OUT = 0.95, 0.12
COAT_SOLIDS = {"cholesterol 20 mg": 0.17, "diabetes 500 mg": 0.19, "blood pressure 50 mg": 0.175}  # recipes, by C108
AFTER_PRESS = 1 - (1 - COAT_LOSS) * (1 - SEEN_BAD) * (1 - BLISTER_BAD)
LINE_HOURS = 24 * 7 * 48  # assumed: around the clock, 4 weeks of shutdown and holidays
DIRECT_OEE = 0.50  # below V36's theoretical 55 % for direct compression
WET_OEE = 0.45  # assumed: no source; lower, as the dryer adds start-up, washing and stops
PACK_HOURS = 24 * 5 * 48  # assumed: three shifts, Monday to Friday
PACK_OEE = 0.30  # V102: a typical pharmaceutical packaging line
BLISTERS_MIN = 400  # assumed: below the 600 and 700 a minute of V97 and V95
COAT_CYCLE_H = 4.5  # V85's 2 to 3 h of coating, and assumed 2 h to load, heat, cool, empty and wash
COAT_OEE = 0.65  # assumed
VISION_RATE = 500_000  # tablets/h, assumed: below the 830,000 of V94
FULL = 0.85  # no more than this share of a group's capacity is planned, assumed

AIR, CP, LATENT = 1.2, 1.006, 2501.0  # kg/m3, kJ/kg K, kJ/kg


@dataclass(frozen=True, eq=False)  # each is itself, so that it can name a row
class Medicine:
    """One product. Weights in mg, sizes in mm, densities in g/mL."""

    name: str
    good: int  # packed tablets a year, assumed
    route: str
    rate: int  # tablets/h
    coat: float
    core: dict[str, float]
    area: float  # of the die, mm2
    size: float  # diameter, or length of the long one
    width: float
    fill_density: float
    tensile: tuple[float, float]  # MPa
    pressure: float  # main compression, MPa
    stations: int
    blister: int  # tablets
    carton: int  # blisters
    case: int  # cartons
    empty_blister: float  # g
    carton_g: float  # empty carton and leaflet, g
    liquid: float = 0.0  # kg of water per kg of dry granules
    fill_s: float = 0.0  # seconds to fill a dryer cell
    dry_in: float = 0.0  # dryer inlet and outlet air, degC
    dry_out: float = 0.0
    sme: float = 0.0  # specific energy of the granulator, kWh/kg
    screw: float = 0.0  # rpm
    rh: tuple[float, float] = field(default=(40.0, 50.0))  # its rooms, %RH

    @property
    def weight(self) -> float:
        return sum(self.core.values())

    @property
    def coated(self) -> float:
        return self.weight + self.coat

    @property
    def pressed(self) -> float:
        return self.good / (1 - AFTER_PRESS) / (1 - self.at_line)

    @property
    def at_line(self) -> float:
        """Share of the pressed tablets that never leaves the line."""
        diverted = STARTS * START_TABLETS_H + STOPS * STOP_TABLETS_H
        return diverted + FORCE_REJECTS + METAL_REJECTS + TESTED_H / self.rate

    def kg_h(self, *parts: str) -> float:
        return sum(self.core.get(p, 0) for p in parts) * self.rate / 1e6

    @property
    def total(self) -> float:
        """kg/h through the press."""
        return self.weight * self.rate / 1e6

    @property
    def granules(self) -> float:
        """Dry granules, kg/h (none when pressed directly)."""
        return self.kg_h("active", "cellulose", "lactose", "binder") if self.route == "wet" else 0.0

    @property
    def water(self) -> float:
        """Water the dryer takes off, kg/h: the granulation water but for 2 % left (K134)."""
        return self.granules * (self.liquid - 0.02) if self.route == "wet" else 0.0

    @property
    def solution(self) -> float:
        """Binder solution, kg/h: the water and the binder dissolved in it."""
        return self.granules * self.liquid + self.kg_h("binder") if self.route == "wet" else 0.0

    @property
    def solids(self) -> float:
        """Binder in its solution, %."""
        return 100 * self.kg_h("binder") / self.solution if self.solution else 0.0

    @property
    def dryer_air(self) -> float:
        """m3/h, from heat: what the air gives up between inlet and outlet, 15 % lost (assumed), takes up the water."""
        if self.route != "wet":
            return 0.0
        gain = CP * (self.dry_in - self.dry_out) * 0.85 / LATENT
        return self.water / gain / AIR

    @property
    def thickness(self) -> float:
        """mm, from an apparent density of 1.2 g/mL (assumed)."""
        return self.weight / 1.2 / self.area

    @property
    def fill_depth(self) -> float:
        return self.weight / self.fill_density / self.area

    @property
    def force(self) -> float:
        """Main compression force, kN."""
        return self.pressure * self.area / 1000

    @property
    def hardness(self) -> tuple[float, float]:
        """N: tensile strength x pi x width x thickness / 2."""
        k = math.pi * self.width * self.thickness / 2
        return self.tensile[0] * k, self.tensile[1] * k


ROUND8 = math.pi * 16
OBLONG = 9.0 * 8 + math.pi * 16  # 17 x 8 mm, assumed

# The statin is V61 to V67's open formula. The other two cores are assumed around published tablet weights
# (L35: 564 to 641 mg for 500 mg of metformin; V71: 196 mg for 50 mg of losartan). Rates: V21 gives 125,000/h;
# the diabetes tablet runs at 100,000/h so that its powder stays within a 24 mm granulator's 70 kg/h (E36).
# Fill densities: metformin granules 0.53 to 0.71 g/mL (E40, E41), the others assumed. Tensile strengths lie
# within L42's 0.8 to 2.4 MPa; the pressures, tooling, liquid and drying temperatures are assumed within K100,
# K101, K107 and K108.
CHOL = Medicine(
    "cholesterol 20 mg",
    1_000_000_000,
    "direct",
    125_000,
    5,
    {"active": 21.63, "cellulose": 118.87, "lactose": 15, "disintegrant": 10, "glidant": 1.5, "lubricant": 3},
    ROUND8,
    8,
    8,
    0.48,
    (1.5, 2.1),
    160,
    51,
    10,
    3,
    100,
    1.6,
    8.0,
    rh=(40, 50),
)
DIAB = Medicine(
    "diabetes 500 mg",
    800_000_000,
    "wet",
    100_000,
    18,
    {"active": 500, "cellulose": 48, "binder": 18, "disintegrant": 18, "glidant": 12, "lubricant": 4},
    OBLONG,
    17,
    8,
    0.62,
    (1.9, 2.5),
    150,
    36,
    14,
    4,
    60,
    3.2,
    11.0,
    liquid=0.20,
    fill_s=120,
    dry_in=75,
    dry_out=42,
    sme=0.030,
    screw=750,
    rh=(32, 42),
)
PRESSURE = Medicine(
    "blood pressure 50 mg",
    1_200_000_000,
    "wet",
    125_000,
    6,
    {"active": 50, "cellulose": 54, "lactose": 60, "binder": 6, "disintegrant": 14, "glidant": 4, "lubricant": 2},
    ROUND8,
    8,
    8,
    0.50,
    (1.6, 2.2),
    175,
    51,
    14,
    2,
    100,
    1.9,
    8.0,
    liquid=0.225,
    fill_s=140,
    dry_in=65,
    dry_out=40,
    sme=0.022,
    screw=620,
    rh=(36, 46),
)
MEDICINES = (CHOL, DIAB, PRESSURE)

# Which medicine each line makes. Line 6 changes over between the two granulated ones.
LINES: dict[int, tuple[Medicine, ...]] = {
    1: (CHOL,),
    2: (CHOL,),
    3: (CHOL,),
    4: (DIAB,),
    5: (DIAB,),
    6: (DIAB, PRESSURE),
    7: (PRESSURE,),
    8: (PRESSURE,),
    9: (PRESSURE,),
}
PACKING: dict[int, Medicine] = {
    1: CHOL,
    2: CHOL,
    3: CHOL,
    4: CHOL,
    5: DIAB,
    6: DIAB,
    7: PRESSURE,
    8: PRESSURE,
    9: PRESSURE,
}
# Each coating pan: its load in kg and what it coats (assumed: the two older pans are smaller).
PANS: dict[int, tuple[int, tuple[Medicine, ...]]] = {
    1: (300, (CHOL, PRESSURE)),
    2: (300, (PRESSURE, CHOL)),
    3: (350, (DIAB,)),
    4: (350, (DIAB,)),
    5: (350, (DIAB, CHOL)),
}
DIRECT = ("active", "cellulose", "lactose", "disintegrant", "glidant", "lubricant")
WET = ("active", "cellulose", "lactose", "granules", "disintegrant", "glidant", "lubricant")


# How much of the year's work each line and packing line gets against its equals: the newer and better kept ones run
# more (assumed). Line 6 takes what the other wet lines leave.
LINE_SHARE = {1: 1.02, 2: 0.91, 3: 1.07, 4: 1.03, 5: 0.96, 7: 1.04, 8: 0.94, 9: 1.01}
PACK_SHARE = {1: 1.05, 2: 0.93, 3: 1.08, 4: 0.94, 5: 1.06, 6: 0.94, 7: 0.97, 8: 1.1, 9: 0.93}


def is_wet(line: int) -> bool:
    return LINES[line][0].route == "wet"


def wet_lines() -> list[int]:
    return [n for n in LINES if is_wet(n)]


def line_tablets(line: int) -> dict[str, float]:
    """Tablets a year of each medicine pressed on a line: line 6 taking both of the wet ones."""
    made = LINES[line]
    if made[0].route == "direct":
        return {CHOL.name: CHOL.pressed / 3 * LINE_SHARE[line]}
    full = wet_need() / len(wet_lines())
    if made == (DIAB,):
        return {DIAB.name: full * one_line(DIAB) * LINE_SHARE[line]}
    if made == (PRESSURE,):
        return {PRESSURE.name: full * one_line(PRESSURE) * LINE_SHARE[line]}
    return {
        DIAB.name: DIAB.pressed - (LINE_SHARE[4] + LINE_SHARE[5]) * full * one_line(DIAB),
        PRESSURE.name: PRESSURE.pressed - (LINE_SHARE[7] + LINE_SHARE[8] + LINE_SHARE[9]) * full * one_line(PRESSURE),
    }


def one_line(m: Medicine) -> float:
    """Tablets a year from one line making only this medicine."""
    return m.rate * LINE_HOURS * (DIRECT_OEE if m.route == "direct" else WET_OEE)


def wet_need() -> float:
    return DIAB.pressed / one_line(DIAB) + PRESSURE.pressed / one_line(PRESSURE)


def line_running_hours(line: int) -> float:
    by = {m.name: m for m in LINES[line]}
    return sum(n / by[name].rate for name, n in line_tablets(line).items())


def feeder_flow(m: Medicine, feeder: str) -> float:
    """kg/h through a feeder."""
    return m.granules if feeder == "granules" else m.kg_h(feeder)


def feeders(line: int) -> tuple[str, ...]:
    return WET if is_wet(line) else DIRECT


def blisters(m: Medicine) -> float:
    return m.good / m.blister


def pack_line_blisters(line: int) -> float:
    m = PACKING[line]
    return blisters(m) / sum(1 for x in PACKING.values() if x is m) * PACK_SHARE[line]


def coated_tonnes() -> float:
    return sum(m.pressed * (1 - m.at_line) * m.coated for m in MEDICINES) / 1e9


def coat_loads() -> float:
    return coated_tonnes() * 1000 / (sum(load for load, _ in PANS.values()) / len(PANS))


def capacity() -> list[dict[str, str]]:
    rows: list[dict[str, str]] = []

    def add(item: str, value: float, unit: str, basis: str, how: str) -> float:
        text = f"{value:,.2f}".rstrip("0").rstrip(".")
        rows.append({"item": item, "value": text, "unit": unit, "basis": basis, "how": how})
        return value

    add("Packed tablets a year", GOOD, "tablets", "chosen", "the user, 2027-01-02")
    add(
        "Pressed tablets a year",
        sum(m.pressed for m in MEDICINES),
        "tablets",
        "derived",
        f"{AFTER_PRESS:.1%} lost in coating, inspection and packing, {CHOL.at_line:.1%} at the lines",
    )
    for m in MEDICINES:
        oee = DIRECT_OEE if m.route == "direct" else WET_OEE
        add(
            f"Pressed tablets a line a year, {m.name}",
            one_line(m),
            "tablets",
            "derived",
            f"{m.rate:,}/h x {LINE_HOURS:,} h (assumed calendar) x {oee:.0%} "
            + ("(below V36's theoretical 55 %)" if m.route == "direct" else "(assumed; no source for wet lines)"),
        )
    need = add("Lines needed, direct compression", CHOL.pressed / one_line(CHOL), "lines", "derived", "")
    add(
        "Lines proposed, direct compression",
        3,
        "lines",
        "proposed",
        f"two would be {need / 2:.0%} full with no reserve; three are {need / 3:.0%} full",
    )
    add("Lines needed, wet granulation", wet_need(), "lines", "derived", "the two granulated medicines together")
    add(
        "Lines proposed, wet granulation",
        len(wet_lines()),
        "lines",
        "proposed",
        f"{wet_need() / len(wet_lines()):.0%} full (at most {FULL:.0%}, assumed); two for diabetes, three for blood "
        "pressure, one that changes over between them",
    )
    add("Presses by the scale of a real plant", 13 * 3 / 5, "presses", "derived", "13 for 5 billion units (V42, V47)")
    add("Coated tablets a year", coated_tonnes(), "t", "derived", "the three formulas")
    hours = coat_loads() * COAT_CYCLE_H
    pans = add(
        "Coating pans needed",
        hours / (LINE_HOURS * COAT_OEE),
        "pans",
        "derived",
        f"{coat_loads():,.0f} loads of 330 kg on average x {COAT_CYCLE_H} h / ({LINE_HOURS:,} h x {COAT_OEE:.0%})",
    )
    add("Coating pans by the scale of a real plant", 8 * 3 / 5, "pans", "derived", "8 for 5 billion units (V42, V48)")
    add(
        "Coating pans proposed",
        len(PANS),
        "pans",
        "proposed",
        f"the real plant's scale; {pans / len(PANS):.0%} full, so pans needn't change medicine often",
    )
    see = add(
        "Inspection machines needed",
        sum(m.pressed * (1 - m.at_line) for m in MEDICINES) / (VISION_RATE * PACK_HOURS * 0.65),
        "machines",
        "derived",
        "500,000/h, 65 % (assumed)",
    )
    add("Inspection machines proposed", 2, "machines", "proposed", f"{see / 2:.0%} full")
    packs = 0.0
    for m in MEDICINES:
        n = sum(1 for x in PACKING.values() if x is m)
        one = BLISTERS_MIN * 60 * PACK_HOURS * PACK_OEE
        packs += blisters(m) / one
        add(
            f"Packing lines needed, {m.name}",
            blisters(m) / one,
            "lines",
            "derived",
            f"{blisters(m):,.0f} blisters of {m.blister}; 400 a minute (assumed) x {PACK_HOURS:,} h (assumed) x "
            f"{PACK_OEE:.0%} (V102); {n} proposed, {blisters(m) / one / n:.0%} full",
        )
    add(
        "Packing lines by the scale of a real plant",
        14 * 3 / 5,
        "lines",
        "derived",
        "14 for 5 billion units (V42, V49)",
    )
    add(
        "Packing lines proposed",
        len(PACKING),
        "lines",
        "proposed",
        f"the real plant's scale, rounded up; {packs / len(PACKING):.0%} full",
    )
    return rows


def line_design() -> list[dict[str, str]]:
    """The mass and heat balance of each line and medicine."""
    rows = []
    for line, made in LINES.items():
        for m in made:
            r: dict[str, str] = {"line": f"L{line}", "medicine": m.name}
            for k, v in (
                ("tablets_h", m.rate),
                ("core_mg", m.weight),
                ("powder_kg_h", m.total),
                ("dry_granules_kg_h", m.granules),
                ("binder_solution_kg_h", m.solution),
                ("binder_solids_percent", m.solids),
                ("water_evaporated_kg_h", m.water),
                ("heat_to_evaporate_kw", m.water * LATENT / 3600),
                ("dryer_inlet_degC", m.dry_in),
                ("dryer_outlet_degC", m.dry_out),
                ("dryer_air_m3_h", m.dryer_air),
                ("heater_from_9_degC_kw", m.dryer_air * AIR * CP * max(0, m.dry_in - 9) / 3600),
                ("granulator_kw", m.sme * m.granules),
                ("granulator_torque_nm", m.sme * m.granules * 1000 / (m.screw * math.pi / 30) if m.screw else 0),
                ("dryer_cell_kg_dry", m.granules * m.fill_s / 3600),
                ("fill_depth_mm", m.fill_depth),
                ("main_force_kn", m.force),
                ("running_hours_a_year", line_tablets(line)[m.name] / m.rate),
            ):
                r[k] = f"{v:.4g}" if v < 1000 else f"{v:.0f}"
            rows.append(r)
    return rows


if __name__ == "__main__":
    for row in capacity():
        print(f"{row['item']:58} {row['value']:>16} {row['unit']:9} {row['how']}")
    for row in line_design():
        print(row)
