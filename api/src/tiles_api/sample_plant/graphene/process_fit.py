"""The process model for recommendations on the graphene plant (T13.02, T11.01's method): a roll's
sheet resistance, the plant's largest rejection (QC-RS, baseline.md), fitted to the MES's roll and run
tables and the lab's foil roughness (`mes/rolls.csv`, `mes/runs.csv`, `lab/foil-roughness.csv`, all as
the partner hands them over) and judged on runs it never saw.

The terms are what the plant's SOPs name as raising sheet resistance: a growth zone cooler than the
recipe's 1,035 °C (SOP-CVD-01: smaller grains), a base pressure above a level (SOP-CVD-02: oxygen in the
tube etches the graphene) and a rougher foil (SOP-EP-01: smaller grains), its roughness that of the
lot's first roll, as the lab measures it. The levels are chosen on the fitting half from a grid, by the
least squared error.

The data is used as it is exported: from 12 January to 6 February CVD-02's zone 2 thermocouple read
8 °C high (README: Known gaps), so its runs show the recipe's temperature while the furnace was cooler.
The fit keeps them, as T11.01's fit keeps die casting's stuck thermocouple; T15.06 fits without them.

The target is the die-casting model's rule on SOP-QA-01's grades: a mean absolute error of at most a
third of the width of grade B's band (350 to 450 Ω/sq), and a root mean square error of at most half
of it, set before the fit ran. `tiles-sample-plant fit graphene` writes the report and the fit to
data/sample-plants/graphene/process-model/.
"""

import csv
import json
import statistics
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import datetime
from pathlib import Path
from typing import Any

from tiles_api.models.process import GrapheneSheetResistance
from tiles_api.recommend import Limit
from tiles_api.sample_plant import DATA as PLANTS
from tiles_api.sample_plant import process_fit as pf
from tiles_api.sample_plant import sweeps
from tiles_api.sample_plant.graphene.plant import ZONE
from tiles_api.sample_plant.process_fit import Errors, Target

NAME = "graphene-sheet-resistance"  # the model, as the command reports it
RECORDS = "rolls"
SPLIT = datetime(2026, 4, 1, tzinfo=ZONE)
RECIPE_ZONE2 = 1035.0  # °C, SOP-CVD-01
PRESSURE_LEVELS = (0.002, 0.003, 0.004, 0.006, 0.008)  # mbar; 0.002 is normal, 0.010 the limit (SOP-CVD-02)
ROUGHNESS_LEVELS = (60.0, 65.0, 70.0, 75.0, 80.0)  # nm; 60 to 80 is normal (SOP-EP-01)
TERMS = ("base", "zone2_below", "base_pressure", "roughness")
# SOP-QA-01: grade B's sheet resistance band is 350 to 450 Ω/sq; a third and a half of its width.
TARGET = Target(33.0, 50.0)
DATA = "simulated: the graphene sample plant (Sorrel Carbon, Ashcombe), a made-up year, not a real plant's"


@dataclass(frozen=True)
class Roll:
    at: float  # its run's growth start
    asset: str  # its reactor
    zone2: float  # °C, as logged
    base_pressure: float  # mbar
    roughness: float  # nm, its foil lot's
    sheet_resistance: float  # Ω/sq


def rolls(data: Path = PLANTS / "graphene") -> list[Roll]:
    """Every roll inspected, with its run's and its foil lot's values, in the order grown."""
    with (data / "mes" / "runs.csv").open(newline="") as f:
        runs = {r["run"]: r for r in csv.DictReader(f)}
    ra: dict[str, float] = {}
    with (data / "lab" / "foil-roughness.csv").open(newline="") as f:
        for r in csv.DictReader(f):
            ra.setdefault(r["lot"], float(r["ra_nm"]))  # the lot's first roll, as the lab measures it
    out: list[Roll] = []
    with (data / "mes" / "rolls.csv").open(newline="") as f:
        for r in csv.DictReader(f):
            run = runs[r["run"]]
            if not r["sheet_resistance_ohm_sq"] or run["foil_lot"] not in ra:
                continue
            out.append(
                Roll(
                    datetime.fromisoformat(run["growth_start"]).timestamp(),
                    run["reactor"],
                    float(run["zone2_temp_c"]),
                    float(run["base_pressure_mbar"]),
                    ra[run["foil_lot"]],
                    float(r["sheet_resistance_ohm_sq"]),
                )
            )
    out.sort(key=lambda s: (s.at, s.asset))
    return out


def terms(s: Roll, pressure_level: float, roughness_level: float) -> list[float]:
    """The roll's terms, in TERMS' order."""
    return [
        1.0,
        max(0.0, RECIPE_ZONE2 - s.zone2),
        max(0.0, s.base_pressure - pressure_level),
        max(0.0, s.roughness - roughness_level),
    ]


def sheet_resistance(s: Roll) -> float:
    return s.sheet_resistance


@dataclass(frozen=True)
class Fit:
    pressure_level: float
    roughness_level: float
    coefficients: dict[str, float]  # by term, rounded as the model carries them
    residual_sd: float  # on the fitting half
    fitting: Errors
    held_out: Errors
    by_reactor: dict[str, Errors]  # held out

    @property
    def passed(self) -> bool:
        return self.held_out.meets(TARGET)


def fit(data: Sequence[Roll]) -> Fit:
    """Chooses the levels and the coefficients on the rolls grown before SPLIT; judges them after."""
    split = SPLIT.timestamp()
    train = [s for s in data if s.at < split]
    test = [s for s in data if s.at >= split]
    (p, r), coef = pf.choose(train, lambda s, lv: terms(s, *lv), sheet_resistance, (PRESSURE_LEVELS, ROUGHNESS_LEVELS))
    rounded = [round(c, 3) for c in coef]

    def judged(on: Sequence[Roll]) -> Errors:
        return pf.errors(rounded, lambda s: terms(s, p, r), sheet_resistance, on)

    on_train = judged(train)
    reactors = sorted({s.asset for s in test})
    return Fit(
        p,
        r,
        dict(zip(TERMS, rounded, strict=True)),
        round(on_train.rmse, 3),
        on_train,
        judged(test),
        {a: judged([s for s in test if s.asset == a]) for a in reactors},
    )


def _row(name: str, e: Errors) -> str:
    return pf.row(name, e, TARGET, digits=2)


def report(f: Fit) -> str:
    c = f.coefficients
    lines = [
        "# Process model: sheet resistance of the film",
        "",
        "Made by `tiles-sample-plant fit graphene` (`sample_plant/graphene/process_fit.py`) from the MES's",
        "roll and run tables and the lab's foil roughness: fitted on the runs grown from October to March,",
        "judged on those from April to September.",
        "",
        f"- **Data:** {DATA}; CVD-02's runs while its thermocouple read high (12 January to 6 February)"
        " are in, as exported",
        f"- **Target (held out):** a mean absolute error of at most {TARGET.mae:g} and a root mean square error"
        f" of at most {TARGET.rmse:g} Ω/sq per roll",
        f"- **Result:** {'meets its target' if f.passed else 'misses its target'}",
        f"- **Levels chosen on the fitting half:** base pressure above {f.pressure_level:g} mbar, roughness"
        f" above {f.roughness_level:g} nm",
        f"- **Residual spread (fitting half):** {f.residual_sd:.2f} Ω/sq",
        "",
        "## The model",
        "",
        "sheet resistance (Ω/sq) =",
        "",
        "| Term | Coefficient |",
        "|---|--:|",
        f"| constant | {c['base']:.3f} |",
        f"| zone 2 below the recipe's {RECIPE_ZONE2:g} °C (per K) | {c['zone2_below']:.3f} |",
        f"| base pressure above {f.pressure_level:g} mbar (per mbar) | {c['base_pressure']:.3f} |",
        f"| foil roughness above {f.roughness_level:g} nm (per nm) | {c['roughness']:.3f} |",
        "",
        "## Errors",
        "",
        "| Rolls | Count | Mean absolute error | Root mean square error | R² | Bias | Meets target |",
        "|---|--:|--:|--:|--:|--:|---|",
        _row("October to March (fitted on)", f.fitting),
        _row("April to September (held out)", f.held_out),
        *(_row(f"{asset}, held out", e) for asset, e in f.by_reactor.items()),
        "",
    ]
    return "\n".join(lines)


def as_json(f: Fit) -> dict[str, Any]:
    def e(x: Errors) -> dict[str, Any]:
        return {"rolls": x.shots, "mae": round(x.mae, 3), "rmse": round(x.rmse, 3), "r2": round(x.r2, 4)}

    return {
        "pressure_level": f.pressure_level,
        "roughness_level": f.roughness_level,
        "coefficients": f.coefficients,
        "residual_sd": f.residual_sd,
        "target": {"mae": TARGET.mae, "rmse": TARGET.rmse},
        "fitting": e(f.fitting),
        "held_out": e(f.held_out),
        "passed": f.passed,
    }


# The sweep's settable parameter: zone 2's temperature, the one term an engineer sets. SOP-CVD-01 gives
# the recipe, 1,035 °C, and no band around it, so the limit is the recipe itself.
LIMITS = {"zone2_temp": Limit(RECIPE_ZONE2, RECIPE_ZONE2)}
WORST = 5  # the held-out runs the model expected the highest sheet resistance from


def states(data: Sequence[Roll]) -> list[sweeps.State]:
    """The held-out half's median state, then its runs the model expected the worst from."""
    split = SPLIT.timestamp()
    runs: dict[tuple[float, str], Roll] = {}
    for s in data:
        if s.at >= split:
            runs.setdefault((s.at, s.asset), s)

    def values(s: Roll) -> dict[str, float]:
        return {"zone2_temp": s.zone2, "base_pressure": s.base_pressure, "roughness": s.roughness}

    held = list(runs.values())
    median = {k: statistics.median(values(s)[k] for s in held) for k in ("zone2_temp", "base_pressure", "roughness")}
    model = GrapheneSheetResistance()
    expected = sorted(held, key=lambda s: -(model.run({}, values(s))["sheet_resistance"][0] or 0.0))
    out = [sweeps.State("the half's median", median)]
    for s in expected[:WORST]:
        when = datetime.fromtimestamp(s.at, ZONE).isoformat(timespec="minutes")
        out.append(sweeps.State(f"{s.asset} run grown {when}", values(s)))
    return out


def sweep_report(data: Sequence[Roll]) -> str:
    model = GrapheneSheetResistance()
    rows = sweeps.run(model, "sheet_resistance", LIMITS, states(data), 11)
    return sweeps.report(
        "sheet resistance of the film",
        DATA,
        model,
        "sheet_resistance",
        "Ω/sq",
        LIMITS,
        "SOP-CVD-01's recipe; it gives no band",
        rows,
        {"zone2_temp": ".1f", "base_pressure": ".4f", "roughness": ".1f"},
    )


def files(f: Fit, data: Sequence[Roll] = ()) -> dict[str, str]:
    """The report and the fit; with the rolls, the sweeps over the model when it meets its target."""
    made = {"report.md": report(f), "fit.json": json.dumps(as_json(f), indent=2) + "\n"}
    if f.passed and data:
        made["sweeps.md"] = sweep_report(data)
    return made


def write(data: Path, f: Fit) -> None:
    out = data / "process-model"
    out.mkdir(exist_ok=True)
    for name, text in files(f, rolls(data)).items():
        (out / name).write_text(text)


def run() -> Fit:
    return fit(rolls())
