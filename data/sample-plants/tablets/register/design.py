"""How many lines, coating pans and packing lines 3 billion tablets a year need, and each feeder's flow.

Every input says where it comes from: a source row (V21 is the 21st row of `sources/tab-capacity.csv`) or
"assumed". `build.py` writes the result to `capacity.csv`."""

import math

TARGET = 3_000_000_000  # the user's choice, 2027-01-02
LINE_RATE = 125_000  # tablets/h, V21: 15 million in 120 h
LINE_HOURS = 24 * 7 * 48  # assumed: around the clock, 4 weeks of shutdown and holidays
LINE_OEE = 0.55  # V36: theoretical, one line with its normal changeovers
PACK_HOURS = 24 * 5 * 48  # assumed: three shifts, Monday to Friday
PACK_OEE = 0.30  # V102: a typical pharmaceutical packaging line
BLISTER_RATE = 400 * 60  # blisters/h, assumed: below the 600 and 700 a minute of V97 and V95
COAT_KG = 350  # V84: 300 to 500 kg
COAT_CYCLE_H = 4.5  # V85's 2 to 3 h of coating, and assumed 2 h to load, heat, cool, empty and wash
COAT_OEE = 0.65  # assumed
VISION_RATE = 500_000  # tablets/h, assumed: below the 830,000 of V94

# name: tablets a year (assumed), route, tablets a blister, film coat mg, and the core in mg by feeder.
# The statin is V61 to V67's open formula. The other two cores are assumed around the published tablet
# weights (L35: 564 to 641 mg for 500 mg of metformin; V71: 196 mg for 50 mg of losartan).
MEDICINES = {
    "cholesterol 20 mg": (1_000_000_000, "direct", 10, 5, {
        "active": 21.63, "cellulose": 118.87, "lactose": 15, "disintegrant": 10, "glidant": 1.5, "lubricant": 3}),
    "diabetes 500 mg": (800_000_000, "wet", 14, 18, {
        "active": 500, "cellulose": 48, "binder": 18, "disintegrant": 18, "glidant": 12, "lubricant": 4}),
    "blood pressure 50 mg": (1_200_000_000, "wet", 14, 6, {
        "active": 50, "cellulose": 54, "lactose": 60, "binder": 6, "disintegrant": 14, "glidant": 4, "lubricant": 2}),
}  # fmt: skip
DIRECT = ("active", "cellulose", "lactose", "disintegrant", "glidant", "lubricant")
WET = ("active", "cellulose", "lactose", "granules", "disintegrant", "glidant", "lubricant")


def flows(route: str, feeder: str) -> list[float]:
    """kg/h through a feeder for each medicine of the route, at the line's rate."""
    out = []
    for _, kind, _, _, core in MEDICINES.values():
        if kind != route:
            continue
        mg = (
            sum(core.get(k, 0) for k in ("active", "cellulose", "lactose", "binder"))
            if feeder == "granules"
            else core.get(feeder, 0)
        )
        if mg:
            out.append(mg * LINE_RATE / 1e6)
    return out


def capacity() -> list[dict[str, str]]:
    rows: list[dict[str, str]] = []

    def add(item: str, value: float, unit: str, basis: str, how: str) -> float:
        rows.append(
            {"item": item, "value": f"{value:,.2f}".rstrip("0").rstrip("."), "unit": unit, "basis": basis, "how": how}
        )
        return value

    add("Tablets a year", TARGET, "tablets", "chosen", "the user, 2027-01-02")
    each = add("One line's good tablets a year", LINE_RATE * LINE_HOURS * LINE_OEE, "tablets", "derived",
               f"{LINE_RATE:,}/h (V21) x {LINE_HOURS:,} h (assumed calendar) x {LINE_OEE:.0%} (V36)")  # fmt: skip
    for route, name in (("direct", "direct compression"), ("wet", "wet granulation")):
        made = sum(m[0] for m in MEDICINES.values() if m[1] == route)
        need = add(f"Lines needed, {name}", made / each, "lines", "derived", f"{made:,} tablets / {each:,.0f}")
        add(f"Lines proposed, {name}", math.ceil(need), "lines", "proposed", "rounded up; each route has its own lines")
    add("Lines needed if one line could do either route", TARGET / each, "lines", "derived", "for comparison")
    add(
        "Lines at the best theoretical OEE",
        TARGET / (LINE_RATE * LINE_HOURS * 0.725),
        "lines",
        "derived",
        "72.5% (V38)",
    )
    tonnes = sum(n * (sum(core.values()) + coat) for n, _, _, coat, core in MEDICINES.values()) / 1e9
    add("Coated tablets a year", tonnes, "t", "derived", "the three formulas")
    loads = tonnes * 1000 / COAT_KG
    pans = add("Coating pans needed", loads * COAT_CYCLE_H / (LINE_HOURS * COAT_OEE), "pans", "derived",
               f"{loads:,.0f} loads of {COAT_KG} kg x {COAT_CYCLE_H} h / ({LINE_HOURS:,} h x {COAT_OEE:.0%})")  # fmt: skip
    add("Coating pans by the scale of a real plant", 8 * 3 / 5, "pans", "derived", "8 for 5 billion units (V42, V48)")
    add(
        "Coating pans proposed",
        5,
        "pans",
        "proposed",
        f"{math.ceil(pans)} are enough by the sum; 5 by the real plant's scale",
    )
    add(
        "Inspection machines needed",
        TARGET / (VISION_RATE * PACK_HOURS * 0.65),
        "machines",
        "derived",
        "500,000/h, 65% (assumed)",
    )
    add("Inspection machines proposed", 2, "machines", "proposed", "rounded up")
    blisters = add("Blisters a year", sum(n / per for n, _, per, _, _ in MEDICINES.values()), "blisters", "derived",
                   "10 or 14 tablets each (14: V106)")  # fmt: skip
    packs = add("Packing lines needed", blisters / (BLISTER_RATE * PACK_HOURS * PACK_OEE), "lines", "derived",
                f"400 a minute (assumed) x {PACK_HOURS:,} h (assumed) x {PACK_OEE:.0%} (V102)")  # fmt: skip
    add(
        "Packing lines by the scale of a real plant",
        14 * 3 / 5,
        "lines",
        "derived",
        "14 for 5 billion units (V42, V49)",
    )
    add("Packing lines proposed", math.ceil(packs), "lines", "proposed", "rounded up")
    return rows
