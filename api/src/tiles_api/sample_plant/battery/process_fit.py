"""The process model for recommendations on the battery plant (T13.02, T11.01's method): a cell's
self-discharge (its K-value), the plant's largest scrap (EOL-K, baseline.md), fitted to the cell
tables (`generated/tables/cells-*.csv.gz`, one row per cell with its genealogy) and judged on cells it
never saw.

The terms are what the plant's SOPs name as raising self-discharge: burrs on the slit edges, which
can pierce the separator above about 10 µm (SOP-EL-04), the anode's overhang off nominal (SOP-AS-01),
and the electrodes' moisture (SOP-DR-01). The burr and overhang levels are chosen on the fitting
half from a grid, by the least squared error. Only cells tested at the end of the line count (graded
A, B or NG); a cell scrapped before it, or still ageing at the year's end, has no K-value.

The target is the die-casting model's rule on SOP-QA-01's grades: a mean absolute error of at most a
third of the width of grade B's band (0.20 to 0.25 mV a day), and a root mean square error of at most
half of it, set before the fit ran. `tiles-sample-plant fit battery` writes the report and the fit to
data/sample-plants/battery/process-model/; with a model that misses its target there is nothing to
register or sweep, and the report says so.
"""

import json
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import datetime
from pathlib import Path
from typing import Any

from tiles_api.sample_plant import process_fit as pf
from tiles_api.sample_plant.battery import generate
from tiles_api.sample_plant.battery import simulate as sim
from tiles_api.sample_plant.battery.plant import ZONE
from tiles_api.sample_plant.process_fit import Errors, Target

NAME = "cell-self-discharge"  # the model, as the command reports it
RECORDS = "cells"
SPLIT = datetime(2026, 4, 1, tzinfo=ZONE)
BURR_LEVELS = (8.0, 9.0, 10.0, 11.0, 12.0)  # µm
OVERHANG_LEVELS = (0.1, 0.2, 0.3, 0.4)  # mm
TERMS = ("base", "cathode_burr", "anode_burr", "overhang", "cathode_moisture", "anode_moisture")
# SOP-QA-01: grade B's K-value band is 0.20 to 0.25 mV a day; a third and a half of its width.
TARGET = Target(0.016, 0.025)
DATA = "simulated: the battery sample plant (Kestrel Energy, Varnhem), a made-up year, not a real plant's"


@dataclass(frozen=True)
class Cell:
    at: float  # stacked
    asset: str  # its stacker
    cathode_burr: float
    anode_burr: float
    overhang: float
    cathode_moisture: float
    anode_moisture: float
    k_value: float


def cells(year: sim.Year | None = None) -> list[Cell]:
    """Every cell tested at the end of the line, as the cell tables hold it, in the order stacked
    (of `year`, the plant's simulated again without one)."""
    year = year or sim.Plant(lambda *a: None).run()
    out: list[Cell] = []
    for c in year.cells:
        r = generate.cell_row(c)
        if r["grade"] not in ("A", "B", "NG"):
            continue
        out.append(
            Cell(
                c.stacked,
                r["stacker"],
                r["cathode_burr"],
                r["anode_burr"],
                r["overhang"],
                r["cathode_moisture"],
                r["anode_moisture"],
                r["k_value"],
            )
        )
    out.sort(key=lambda s: (s.at, s.asset))
    return out


def terms(s: Cell, burr_level: float, overhang_level: float) -> list[float]:
    """The cell's terms, in TERMS' order."""
    return [
        1.0,
        max(0.0, s.cathode_burr - burr_level),
        max(0.0, s.anode_burr - burr_level),
        max(0.0, s.overhang - overhang_level),
        s.cathode_moisture,
        s.anode_moisture,
    ]


def k_value(s: Cell) -> float:
    return s.k_value


@dataclass(frozen=True)
class Fit:
    burr_level: float
    overhang_level: float
    coefficients: dict[str, float]  # by term, rounded as a model would carry them
    residual_sd: float  # on the fitting half
    fitting: Errors
    held_out: Errors
    by_stacker: dict[str, Errors]  # held out

    @property
    def passed(self) -> bool:
        return self.held_out.meets(TARGET)


def fit(data: Sequence[Cell]) -> Fit:
    """Chooses the levels and the coefficients on the cells before SPLIT; judges them after."""
    split = SPLIT.timestamp()
    train = [s for s in data if s.at < split]
    test = [s for s in data if s.at >= split]
    (b, o), coef = pf.choose(train, lambda s, lv: terms(s, *lv), k_value, (BURR_LEVELS, OVERHANG_LEVELS))
    rounded = [round(c, 6) for c in coef]

    def judged(on: Sequence[Cell]) -> Errors:
        return pf.errors(rounded, lambda s: terms(s, b, o), k_value, on)

    on_train = judged(train)
    stackers = sorted({s.asset for s in test})
    return Fit(
        b,
        o,
        dict(zip(TERMS, rounded, strict=True)),
        round(on_train.rmse, 6),
        on_train,
        judged(test),
        {a: judged([s for s in test if s.asset == a]) for a in stackers},
    )


def _row(name: str, e: Errors) -> str:
    return pf.row(name, e, TARGET)


def report(f: Fit) -> str:
    c = f.coefficients
    lines = [
        "# Process model: self-discharge of the cells",
        "",
        "Made by `tiles-sample-plant fit battery` (`sample_plant/battery/process_fit.py`) from the cell",
        "tables: fitted on the cells stacked from October to March, judged on those from April to September.",
        "",
        f"- **Data:** {DATA}",
        f"- **Target (held out):** a mean absolute error of at most {TARGET.mae} and a root mean square error"
        f" of at most {TARGET.rmse} mV a day per cell",
        f"- **Result:** {'meets its target' if f.passed else 'misses its target'}",
        f"- **Levels chosen on the fitting half:** burrs above {f.burr_level:g} µm, overhang above"
        f" {f.overhang_level:g} mm",
        f"- **Residual spread (fitting half):** {f.residual_sd:.4f} mV a day",
        "",
        "## The model",
        "",
        "K-value (mV a day) =",
        "",
        "| Term | Coefficient |",
        "|---|--:|",
        f"| constant | {c['base']:.6f} |",
        f"| cathode burr above {f.burr_level:g} µm (per µm) | {c['cathode_burr']:.6f} |",
        f"| anode burr above {f.burr_level:g} µm (per µm) | {c['anode_burr']:.6f} |",
        f"| overhang above {f.overhang_level:g} mm (per mm) | {c['overhang']:.6f} |",
        f"| cathode moisture (per ppm) | {c['cathode_moisture']:.6f} |",
        f"| anode moisture (per ppm) | {c['anode_moisture']:.6f} |",
        "",
        "## Errors",
        "",
        "| Cells | Count | Mean absolute error | Root mean square error | R² | Bias | Meets target |",
        "|---|--:|--:|--:|--:|--:|---|",
        _row("October to March (fitted on)", f.fitting),
        _row("April to September (held out)", f.held_out),
        *(_row(f"{asset}, held out", e) for asset, e in f.by_stacker.items()),
        "",
    ]
    if not f.passed:
        lines += [
            "## What it means",
            "",
            "The model misses its target, so it is not registered and no recommendation sweeps it",
            "(docs/process-model.md#battery-and-graphene).",
            "",
        ]
    return "\n".join(lines)


def as_json(f: Fit) -> dict[str, Any]:
    def e(x: Errors) -> dict[str, Any]:
        return {"cells": x.shots, "mae": round(x.mae, 6), "rmse": round(x.rmse, 6), "r2": round(x.r2, 4)}

    return {
        "burr_level": f.burr_level,
        "overhang_level": f.overhang_level,
        "coefficients": f.coefficients,
        "residual_sd": f.residual_sd,
        "target": {"mae": TARGET.mae, "rmse": TARGET.rmse},
        "fitting": e(f.fitting),
        "held_out": e(f.held_out),
        "passed": f.passed,
    }


def files(f: Fit) -> dict[str, str]:
    return {"report.md": report(f), "fit.json": json.dumps(as_json(f), indent=2) + "\n"}


def write(data: Path, f: Fit) -> None:
    out = data / "process-model"
    out.mkdir(exist_ok=True)
    for name, text in files(f).items():
        (out / name).write_text(text)


def run() -> Fit:
    return fit(cells())
