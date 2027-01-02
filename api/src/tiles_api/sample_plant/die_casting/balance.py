"""What the die-casting plant made again needs (#702): electricity, gas, compressed air, cooling and
water, worked out machine by machine, so that what supplies them is sized for what really flows and the
meters of the areas add up to the site's.

Every figure is a plan's: a machine's mean while it runs, its mean while it waits, and the share of the
year it runs. They are the builder's own (assumed) unless the comment beside one says otherwise.
"""

from dataclasses import dataclass

HOURS = 8760
MANNED = 793 * 8 / HOURS  # the year's 793 shifts
RUNNING = 0.82  # the share of a manned shift a casting cell makes shots
CASTING = MANNED * RUNNING
MELT_KJ = 760  # kJ a kg of alloy gives off from 690 °C to 300 °C, freezing included (389 kJ/kg of it)
QUENCH_KJ = 220  # and from 300 °C to 60 °C
WATER_KJ = 4.19
GAS_KWH = 10.3  # net calorific value of a cubic metre
NIGHT_LEAK = 6.0  # m3/min the air network loses, day and night: a fifth of the mean use

AREAS = {
    "MEL": ("Receiving", "Melting"),
    "LN2": ("Cell DC-01", "Cell DC-02", "Cell DC-03", "Cell DC-04"),
    "LN1": ("Cell DC-05", "Cell DC-06"),
    "DSH": ("Die shop",),
    "FIN": ("Finishing",),
    "MAC": ("Machining",),
    "QUA": ("Quality lab",),
    "DIS": ("Dispatch", "Transport"),
    "UTI": ("Utilities",),
    "BLD": ("Buildings", "Die casting"),
}
AREA = {place: code for code, places in AREAS.items() for place in places}
# Which transformer feeds which areas.
FED = {"TR-01": ("LN2",), "TR-02": ("MEL", "LN1", "DSH", "FIN"), "TR-03": ("MAC", "QUA", "DIS", "UTI", "BLD")}
TRANSFORMER_LOSS = 9.0  # kW each, mean


@dataclass(frozen=True)
class Use:
    """One kind of use of one machine: its mean while it runs, while it waits, and its share of the year."""

    run: float
    wait: float
    share: float

    @property
    def mean(self) -> float:
        return self.run * self.share + self.wait * (1 - self.share)


def electricity(kind: str, s: dict[str, float]) -> Use:
    """kW."""
    table: dict[str, tuple[float, float, float]] = {
        "weighbridge": (0.3, 0.3, 1),
        "ingot-store": (1.5, 0.3, MANNED),
        "charging-lift": (4, 0.2, 0.2),
        "melting-furnace": (s.get("rate", 0) * 0.008, 4, 0.75),
        "furnace-filter": (s.get("air", 0) / 560, 8, 0.8),
        "dross-press": (9, 0.6, 0.08),
        "degassing": (3, 0.3, 0.25),
        "ladle-preheater": (1.2, 0.2, 0.5),
        "die-caster": (s.get("pkw", 0) * 0.55, s.get("pkw", 0) * 0.17, CASTING),
        "holding-furnace": (11 + s.get("hf", 0) * 0.0055, 9 + s.get("hf", 0) * 0.003, CASTING),
        "jet-cooler": (2.4, 0.4, CASTING),
        "tcu-oil": (s.get("tkw", 0) * 0.34, s.get("tkw", 0) * 0.1, CASTING),
        "tcu-water": (s.get("tkw", 0) * 0.36, s.get("tkw", 0) * 0.1, CASTING),
        "spray-robot": (2.8, 0.5, CASTING),
        "extraction-robot": (3.2, 0.5, CASTING),
        "quench": (1.5, 0.3, CASTING),
        "cell-conveyor": (1.1, 0.1, CASTING),
        "part-marker": (0.6, 0.2, CASTING),
        "trim-press": (s.get("trim", 0) * 0.012, s.get("trim", 0) * 0.002, CASTING),
        "vacuum-unit": (3.2, 0.3, CASTING),
        "thermography": (0.1, 0.1, 1),
        "cell-extraction": (s.get("air", 0) / 2000, 0.5, CASTING),
        "die-preheater": (20, 0.5, 0.1),
        "spotting-press": (10, 0.8, 0.06),
        "edm": (5, 0.4, 0.22),
        "ultrasonic-cleaner": (14, 1.5, 0.1),
        "tempering-oven": (42, 0.5, 0.36),
        "crane": (s.get("swl", 0) * 0.22, 0.1, 0.15),
        "ageing-oven": (21, 2, 0.66),
        "shot-blast": (s.get("wheels", 0) * 8 + 9, 1.5, 0.52),
        "dust-collector": (s.get("air", 0) / 620, 0.2, 0.55),
        "fettling": (8, 1, 0.52),
        "impregnation": (27, 9, MANNED),
        "machining-centre": (17, 4.5, 0.54),
        "loading-robot": (2.2, 0.5, 0.58),
        "coolant-plant": (46, 9, MANNED),
        "chip-plant": (17, 1, 0.5),
        "mist-extraction": (s.get("air", 0) / 900, 0.3, MANNED),
        "washer": (34, 7, 0.6),
        "leak-tester": (0.9, 0.3, MANNED),
        "x-ray": (5, 1.2, 0.5),
        "inspection-bench": (0.4, 0, MANNED),
        "cmm": (4.5, 3, 0.4),
        "spectrometer": (1.3, 0.6, 0.3),
        "density-tester": (0.6, 0.05, 0.2),
        "hydrogen-analyser": (0.3, 0.05, 0.1),
        "tensile-tester": (1.5, 0.1, 0.08),
        "hardness-tester": (0.3, 0.05, 0.1),
        "microscope": (0.5, 0.05, 0.1),
        "fluid-lab": (1, 0.3, 0.3),
        "packing": (1.4, 0.1, 0.6),
        "box-washer": (24, 1.5, 0.35),
        "dispatch-store": (6, 1.5, MANNED),
        "charging-room": (22, 3, 0.7),
        "scrap-conveyor": (1.5, 0, MANNED),
        "generator": (1.6, 1.6, 1),
        "ups": (3.5, 3.5, 1),
        "air-dryer": (3.2, 2, MANNED),
        "cooling-tower": (11, 2, MANNED),
        "cooling-pumps": (34, 12, MANNED),
        "chiller": (24, 2, 0.42),
        "water-treatment": (2.4, 0.3, 0.6),
        "lube-mixer": (3.5, 0.3, MANNED),
        "hydraulic-supply": (2.2, 0.1, 0.3),
        "effluent-plant": (30, 2, 0.78),
        "sewer-monitor": (0.2, 0.2, 1),
        "hall-ventilation": (s.get("air", 0) / 2700, s.get("air", 0) / 9000, MANNED),
        "roof-exhaust": (16, 5, MANNED),
        "boiler": (1.4, 0.1, 0.35),
        "heat-recovery": (1.8, 0, MANNED),
        "fire-water": (1, 0.3, 0.1),
        "gas-alarm": (0.2, 0.2, 1),
    }
    return Use(*table.get(kind, (0, 0, 0)))


# Lighting, offices, canteen and ventilation of the offices: on the buildings' meter, kW.
BUILDINGS = Use(105, 30, MANNED)


def gas(kind: str, s: dict[str, float]) -> Use:
    """m3/h. Melting takes about 620 kWh a tonne (the furnace maker's range, sources.csv striko_plus)."""
    tonnes = s.get("melted", 0) / HOURS  # a mean hour's
    return Use(
        *{
            "melting-furnace": (tonnes * 620 / GAS_KWH / 0.75, 7, 0.75),
            "ladle-preheater": (11, 0, 0.5),
            "ageing-oven": (20, 1, 0.66),
            "boiler": (33, 0, 0.2),
        }.get(kind, (0, 0, 0))
    )


def air(kind: str, s: dict[str, float]) -> Use:
    """m3/min."""
    table: dict[str, tuple[float, float, float]] = {
        "furnace-filter": (0.35, 0.05, 0.8),
        "degassing": (0.05, 0, 0.25),
        "die-caster": (0.15, 0.02, CASTING),
        "holding-furnace": (0.2, 0.03, CASTING),
        "jet-cooler": (0.2, 0, CASTING),
        # the blow-off air of each shot, 0.11 m3 a kg of metal
        "spray-robot": (0.1 + s.get("shot", 0) * 0.11 * 60 / s.get("cyc", 1), 0.02, CASTING),
        "extraction-robot": (0.08, 0, CASTING),
        "part-marker": (0.03, 0, CASTING),
        "trim-press": (0.2, 0, CASTING),
        "vacuum-unit": (0.05, 0, CASTING),
        "shot-blast": (0.3, 0, 0.52),
        "fettling": (0.45, 0.05, 0.52),
        "impregnation": (0.5, 0.05, MANNED),
        "machining-centre": (0.4, 0.12, 0.54),
        "loading-robot": (0.06, 0, 0.58),
        "coolant-plant": (0.15, 0, MANNED),
        "chip-plant": (0.1, 0, 0.5),
        "washer": (1.2, 0, 0.6),
        "leak-tester": (0.12, 0.02, MANNED),
        "cmm": (0.15, 0.15, 1),
        "packing": (0.06, 0, 0.6),
        "box-washer": (0.5, 0, 0.35),
        "effluent-plant": (0.3, 0, 0.78),
        "ultrasonic-cleaner": (0.2, 0, 0.1),
    }
    return Use(*table.get(kind, (0, 0, 0)))


def cooling(kind: str, s: dict[str, float]) -> Use:
    """kW given to the cooling water. Of a shot's heat, half goes to the die's water, a tenth each to the
    temperature units and the jet cooler; spraying, air and the casting itself take the rest."""
    shot = s.get("shot", 0) * MELT_KJ / s.get("cyc", 1)
    table: dict[str, tuple[float, float, float]] = {
        "die-caster": (s.get("pkw", 0) * 0.42, s.get("pkw", 0) * 0.1, CASTING),
        "die-cooling": (shot * 0.5, 0, CASTING),
        "jet-cooler": (shot * 0.1, 0, CASTING),
        "tcu-oil": (shot * 0.1 / s.get("units", 1), 0, CASTING),
        "quench": (s.get("shot", 0) * QUENCH_KJ / s.get("cyc", 1), 0, CASTING),
        "trim-press": (s.get("trim", 0) * 0.005, 0, CASTING),
        "tempering-oven": (8, 0, 0.3),
        "impregnation": (6, 2, MANNED),
        "coolant-plant": (6, 1, MANNED),
        "chiller": (105, 0, 0.42),
        "compressor": (0, 0, 0),  # cooled by air and by the heat recovery
    }
    return Use(*table.get(kind, (0, 0, 0)))


def town_water(kind: str, s: dict[str, float]) -> float:
    """m3 a year. The towers' is worked out from the heat (``evaporated``), not here."""
    casts = s.get("cast", 0)  # tonnes of metal shot a year
    return {
        "die-cooling": 15.0,
        "jet-cooler": casts * 0.02,
        "quench": 793 * s.get("makeup", 0) / 1000,
        "lube-mixer": casts * 0.09,  # 0.09 l of mix a kg of metal
        "ultrasonic-cleaner": 90.0,
        "impregnation": 620.0,
        "coolant-plant": 793 * 0.9,
        "washer": 1100.0,
        "box-washer": 900.0,
        "fluid-lab": 20.0,
        "hydraulic-supply": 25.0,
        "effluent-plant": -0.0,
        "water-treatment": 900.0,  # regenerating and reverse osmosis reject
    }.get(kind, 0.0)


PEOPLE_WATER = 210 * 45 * 250 / 1000 + 900  # 210 people, 45 l a working day, and floor cleaning


def evaporated(heat_kw: float, cycles: float = 3.0) -> tuple[float, float]:
    """A tower's water for its heat, m3/h: evaporated, and let out so that salts rise ``cycles`` times."""
    gone = heat_kw * 3600 / 2430 / 1000 * 0.85  # 15% of the heat leaves as warm air
    return gone, gone / (cycles - 1)
