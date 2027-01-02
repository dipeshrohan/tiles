"""The year's material: a counter at each place where powder or tablets change hands, and whether they close.

Each step's losses are worked out from what causes them (starts, stops, rejects, dust), so the powder that has to be
bought is a result, not an input. Every counter then reads what passed it with the error of its own instrument: two
counters of the same material never agree exactly, and `stages` allows no more than those errors explain. The rejects
have a second way of being known, the per-minute sensors of `sensors.csv`, which `checks.py` compares."""

import math
from functools import cache

import design
import fleet

# Accuracy of a counter over a year, as a share (assumed: a scale's class, a feeder's calibration, missed pulses).
SCALE, FEEDER, COUNT = 0.0005, 0.003, 0.0003


def reads(tag: str, true: float, error: float) -> float:
    """What the instrument shows: the same small error every time."""
    return true * (1 + error * (2 * fleet.chance(tag, "gain") - 1))


@cache
def line(n: int) -> dict[str, dict[str, float]]:
    """A line's year, kg and tablets, for each medicine."""
    out = {}
    for m in design.LINES[n]:
        hours = design.line_tablets(n)[m.name] / m.rate
        made = hours * m.rate
        starts, stops = hours * design.STARTS, hours * design.STOPS
        kg = {
            "tablets": made * m.weight / 1e6,
            "diverted powder": starts * design.START_POWDER_H * m.total,
            "dust": made * m.weight / 1e6 * design.DUST,
            "left in the line": hours / 120 * design.HOLD_UP_KG,  # washed out every 120 running hours
        }
        out[m.name] = kg | {
            "made": made,
            "diverted tablets": (starts * design.START_TABLETS_H + stops * design.STOP_TABLETS_H) * m.rate,
            "rejected by force": made * design.FORCE_REJECTS,
            "rejected for metal": made * design.METAL_REJECTS,
            "tested": hours * design.TESTED_H,
        }
        out[m.name]["fed"] = sum(kg.values())
        lost = sum(out[m.name][k] for k in LOST)
        out[m.name]["good"] = made - lost
    return out


LOST = ("diverted tablets", "rejected by force", "rejected for metal", "tested")


def load_share(pan: int, medicine: design.Medicine) -> float:
    """A pan's part of a medicine: by its size, among the pans that coat it."""
    return design.PANS[pan][0] / sum(w for w, made in design.PANS.values() if medicine in made)


def fed(medicine: design.Medicine) -> float:
    """Powder fed to the lines for a medicine, kg a year."""
    return sum(v["fed"] for n in design.LINES for k, v in line(n).items() if k == medicine.name)


def bought() -> dict[str, float]:
    """Powder a year by part, kg: what is fed, what stays in the dispensary and what the laboratory opens."""
    out: dict[str, float] = {}
    for m in design.MEDICINES:
        for part, mg in m.core.items():
            name = f"{part}, {m.name}" if part == "active" else part
            out[name] = out.get(name, 0) + fed(m) * mg / m.weight * (1 + design.SPILT + design.SAMPLED)
    return out


@cache
def counters() -> dict[str, float]:
    """Each counter's reading at the end of the year, by tag."""
    out: dict[str, float] = {}

    def put(machine: str, key: str, true: float, error: float) -> None:
        tag = f"{machine.lower().replace('-', '')}.{key}"
        out[tag] = reads(tag, true, error)

    powder = bought()
    active = sum(v for k, v in powder.items() if k.startswith("active"))
    small = sum(powder[k] for k in ("glidant", "lubricant"))
    put("FS-01", "total", active, SCALE)
    put("FS-02", "total", sum(powder.values()) - active, SCALE)
    weighed = 1 / (1 + design.SAMPLED)
    actives = [v for k, v in powder.items() if k.startswith("active")]
    rest = sum(powder.values()) - active
    for i, kg in enumerate([*actives, rest - small], 1):
        put(f"BF-{i:02}", "total", kg * weighed, SCALE)
    for i in range(1, 5):  # the two small powders are weighed on the bench balance of whichever booth is free
        put(f"BB-{i:02}", "total", small * weighed * (0.34, 0.27, 0.22, 0.17)[i - 1], SCALE)

    waste = sum(powder.values()) * weighed * design.SPILT / (1 + design.SPILT)
    put("DC-10", "total", waste * design.HOODS, 0.01)  # the rest is swept up
    at_line = after = 0.0
    for n in design.LINES:
        for i, part in enumerate(design.feeders(n), 1):
            kg = sum(
                line(n)[m.name]["fed"] * design.feeder_flow(m, part) / m.total
                for m in design.LINES[n]
                if design.feeder_flow(m, part) > 0
            )
            if kg:
                put(f"L{n}-FD{i}", "total", kg, FEEDER)
        if design.is_wet(n):
            solution = sum(line(n)[m.name]["fed"] * m.solution / m.total for m in design.LINES[n])
            put(f"L{n}-LD1", "total", solution, FEEDER)
        made = {m: line(n)[m.name] for m in design.LINES[n]}
        put(f"DC-{n:02}", "total", sum(v["dust"] for v in made.values()), 0.01)
        put(f"L{n}-DV1", "total", sum(v["diverted powder"] for v in made.values()), 0.01)
        put(f"L{n}-DV2", "total", sum(v["diverted tablets"] * m.weight / 1e6 for m, v in made.items()), 0.01)
        put(f"L{n}-TPR", "total", sum(v["made"] for v in made.values()), COUNT)
        put(f"L{n}-TPR", "rejected_total", sum(v["rejected by force"] for v in made.values()), COUNT)
        put(f"L{n}-MDT", "total", sum(v["rejected for metal"] for v in made.values()), COUNT)
        put(f"L{n}-IPT", "total", sum(v["tested"] for v in made.values()), COUNT)
        for m, v in made.items():
            at_line += v["diverted powder"] + v["dust"] + v["left in the line"]
            at_line += sum(v[k] for k in LOST) * m.weight / 1e6

    good = {
        m: sum(v["good"] for n in design.LINES for k, v in line(n).items() if k == m.name) for m in design.MEDICINES
    }
    for pan, (_, made_here) in design.PANS.items():
        sprayed = charged = dry = 0.0
        for m in made_here:
            share = load_share(pan, m)
            charged += good[m] * share * m.weight / 1e6
            solids = good[m] * share * m.coat / 1e6 / design.COAT_EFFICIENCY
            dry += solids
            sprayed += solids / design.COAT_SOLIDS[m.name]
        put(f"TH-{pan:02}", "total", charged, SCALE)
        put(f"CP-{pan:02}", "sprayed", sprayed, 0.002)
        after += dry * (1 - design.COAT_EFFICIENCY)
    coated = {m: v * (1 - design.COAT_LOSS) for m, v in good.items()}
    after += sum(v * design.COAT_LOSS * m.coated / 1e6 for m, v in good.items())
    for i in (1, 2):
        mine = sum(v for m, v in coated.items() if (m.size < 10) == (i == 1))
        put(f"VI-{i:02}", "total", mine, COUNT)
        put(f"VI-{i:02}", "rejected_total", mine * design.SEEN_BAD, COUNT)
    passed = {m: v * (1 - design.SEEN_BAD) for m, v in coated.items()}
    after += sum(v * design.SEEN_BAD * m.coated / 1e6 for m, v in coated.items())
    rubbed = sum(v * m.coated / 1e6 for m, v in passed.items()) * design.WORN
    put("DC-11", "total", rubbed, 0.01)
    after += rubbed
    cases = {}
    foil = 0.0
    for p, m in design.PACKING.items():
        filled = passed[m] / sum(1 for x in design.PACKING.values() if x is m) / m.blister * design.PACK_SHARE[p]
        bad = filled * design.BLISTER_BAD
        put(f"P{p}-BLI", "total", filled - bad, COUNT)
        put(f"P{p}-BLI", "rejected_total", bad, COUNT)
        after += bad * m.blister * m.coated / 1e6
        foil += bad * m.empty_blister / 1000
        cartons = (filled - bad) / m.carton
        refused = cartons * design.CARTON_BAD  # opened by hand, the blisters put back (assumed)
        put(f"P{p}-CRT", "total", cartons, COUNT)
        foil += refused * m.carton_g / 1000
        cases[p] = cartons / m.case
        put(f"P{p}-CPK", "total", cases[p], COUNT)
    for i, mine in ((1, range(1, 5)), (2, range(5, 10))):
        put(f"LB-{i:02}", "total", math.floor(sum(cases[p] for p in mine) / 72), 0)
    # Film and foil between the blisters' pockets is punched out and goes to the baler with the spoiled packs.
    foil += sum(design.blisters(m) * m.empty_blister / 1000 * design.PUNCHED_OUT for m in design.MEDICINES)
    put("BC-01", "total", foil, 0.001)
    put("BC-02", "total", waste + at_line + after, 0.001)
    return out


@cache
def measured() -> dict[str, float]:
    """The year's mean of what a tester measures, each with the tester's own error: mg a tablet and share of solids."""
    out = {f"l{n}ipt.weight, {m.name}": m.weight for n in design.LINES for m in design.LINES[n]}
    out = {k: reads(k, v, 0.0015) for k, v in out.items()}
    for p, (_, made) in design.PANS.items():  # the mean of a pan's medicines, each by what it sprays
        kg = {m: sum(line(n)[m.name]["good"] for n, ms in design.LINES.items() if m in ms) * m.coat for m in made}
        spread = {m: load_share(p, m) * v for m, v in kg.items()}
        mean = sum(spread.values()) / sum(v / design.COAT_SOLIDS[m.name] for m, v in spread.items())
        out[f"cs{p:02}.solids"] = reads(f"cs{p:02}.solids", mean, 0.01)
    return out


def stages(c: dict[str, float] | None = None) -> list[dict[str, str]]:
    """Each hand-over: what the counters before and after it read, and how far apart they may be.

    Only readings are used, never the shares the losses were made from: what no counter weighs (samples, sweepings,
    what a cleaning takes out, tablets broken in a pan) stays in the difference and in what is allowed for it."""
    c = c or counters()
    w = measured()
    rows: list[tuple[str, str, float, float, float, str]] = []

    def both(front: str, back: str) -> float:
        return sum(v for k, v in c.items() if k.startswith(front) and k.endswith(back))

    received, dispensed = both("fs", ".total"), both("bf", ".total") + both("bb", ".total")
    rows.append(
        (
            "Received and dispensed",
            "kg",
            received,
            dispensed,
            0.0015,
            "floor scales; dispensary balances (samples opened)",
        )
    )
    fed = pressed_kg = charged_kg = pressed_n = off_kg = 0.0
    for n, made in design.LINES.items():
        # A line that makes two medicines counts them apart in its batch records; the share of each is the recipe's.
        ran = {m: line(n)[m.name]["made"] for m in made}
        share = {m: v / sum(ran.values()) for m, v in ran.items()}
        mg = sum(w[f"l{n}ipt.weight, {m.name}"] * s for m, s in share.items())
        into = sum(v for k, v in c.items() if k.startswith(f"l{n}fd"))
        if design.is_wet(n):  # the granules were fed once already as powders; the binder came in its solution
            into -= c[f"l{n}fd4.total"]
            binder = sum(line(n)[m.name]["fed"] * m.solution / m.total * m.solids for m in made)
            into += (
                c[f"l{n}ld1.total"] * binder / sum(line(n)[m.name]["fed"] * m.solution / m.total for m in made) / 100
            )
        count = c[f"l{n}tpr.total"]
        out = count * mg / 1e6 + c[f"l{n}dv1.total"] + c[f"dc{n:02}.total"]
        rows.append(
            (
                f"Line {n}, fed and pressed",
                "kg",
                into,
                out,
                0.005,
                "feeders; the press's count x weight, diverter, dust drum",
            )
        )
        rejected = c[f"l{n}tpr.rejected_total"] + c[f"l{n}mdt.total"] + c[f"l{n}ipt.total"]
        fed += into
        pressed_kg += count * mg / 1e6
        off_kg += rejected * mg / 1e6 + c[f"l{n}dv2.total"]
        pressed_n += count - rejected - c[f"l{n}dv2.total"] * 1e6 / mg
    rows.append(("Dispensed and fed", "kg", dispensed, fed, 0.004, "balances; feeders (sweepings of the booths)"))
    charged_kg = both("th", ".total")
    rows.append(
        (
            "Pressed and charged to the pans",
            "kg",
            pressed_kg - off_kg,
            charged_kg,
            0.002,
            "the presses' good tablets x weight; bin lifts",
        )
    )
    seen, bad = both("vi", ".total"), both("vi", ".rejected_total")
    rows.append(
        (
            "Pressed and inspected",
            "tablets",
            pressed_n,
            seen,
            0.005,
            "the presses' good tablets; inspection's count (broken in the pans)",
        )
    )
    filled = sum((c[f"p{p}bli.total"] + c[f"p{p}bli.rejected_total"]) * m.blister for p, m in design.PACKING.items())
    rows.append(
        (
            "Inspected and blistered",
            "tablets",
            seen - bad,
            filled,
            0.001,
            "inspected less rejected; all blisters x tablets",
        )
    )
    for p, m in design.PACKING.items():
        a, b, d = c[f"p{p}bli.total"] / m.carton, c[f"p{p}crt.total"], c[f"p{p}cpk.total"]
        rows.append(
            (f"Packing line {p}, blisters and cartons", "cartons", a, b, 0.001, "good blisters over blisters a carton")
        )
        rows.append(
            (f"Packing line {p}, cartons and cases", "cases", b / m.case, d, 0.001, "cartons over cartons a case")
        )
    for i, mine in ((1, range(1, 5)), (2, range(5, 10))):
        a = sum(c[f"p{p}cpk.total"] for p in mine) / 72
        rows.append((f"Palletiser {i}, cases and pallets", "pallets", a, c[f"lb{i:02}.total"], 0.001, "cases over 72"))
    coat = sum(c[f"cp{p:02}.sprayed"] * w[f"cs{p:02}.solids"] for p in design.PANS)
    packed = sum(c[f"p{p}bli.total"] * m.blister * m.coated / 1e6 for p, m in design.PACKING.items())
    rows.append(
        ("All that came in and all that went out", "kg", received + coat, packed + c["bc02.total"], 0.003,
         "powder, and the solids of what was sprayed; packed tablets at their label's weight, and the burned waste")
    )  # fmt: skip
    return [
        {
            "hand_over": name,
            "unit": unit,
            "before": f"{a:.0f}",
            "after": f"{b:.0f}",
            "difference_percent": f"{(b / a - 1) * 100:+.3f}" if a else "",
            "allowed_percent": f"{allowed * 100:g}",
            "closes": "yes" if a and abs(b / a - 1) <= allowed else "no",
            "counters": how,
        }
        for name, unit, a, b, allowed, how in rows
    ]


if __name__ == "__main__":
    for row in stages():
        print(*row.values(), sep=" | ")
