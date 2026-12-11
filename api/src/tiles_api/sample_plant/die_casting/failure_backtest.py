"""The failure-mode models' backtests (T8.02 to T8.04) on the die-casting plant's year.

Each model runs as a binding would (models/runner.py): its inputs joined on the first one's
clock, the others' latest reading at most `align_s` before, cut into hourly windows; the window
output a detector watches is replayed through the backtest (backtest.py) with each setting, on
each pilot cell, and scored against that cell's unplanned stops of the mode's code in the MES's
export (what a partner hands over, with its errors). The setting is chosen on October to March
and then judged on the whole year and, apart, on April to September, which it never saw.

The method is the plants' shared one (`sample_plant/failure_backtest.py`); this module is die
casting's plans: the three modes chosen in docs/failure-modes.md, on the four pilot cells.

The readings are the simulation's, with the historian's quirks: the same numbers as
generated/historian, without needing those files. `tiles-sample-plant backtest die-casting`
writes the reports to data/sample-plants/die-casting/backtests/; the plant's test checks they
are current and each model's verdict (docs/failure-modes.md).

The verdict follows the few-events rule (T13.01, backtest.verdict): the stops are pooled across the
pilot cells, like machines (die casters, kind `die-caster` in the plant model, on one failure mode's
code), and a period with fewer than 5 of them is "not judged". The model's verdict is the year's; a
held-out half with 5 stops or more that misses makes it miss, and one with fewer is shown, not judged.
"""

from array import array
from collections.abc import Sequence
from datetime import datetime
from pathlib import Path

from tiles_api.detection import Config
from tiles_api.models.failure_modes import AccumulatorCharge, DieCooling, FurnaceHeater
from tiles_api.models.registry import Model
from tiles_api.sample_plant import failure_backtest as fb
from tiles_api.sample_plant.die_casting import calendar as cal
from tiles_api.sample_plant.die_casting import generate
from tiles_api.sample_plant.die_casting import simulate as sim
from tiles_api.sample_plant.die_casting.plant import PILOT, ZONE, Cell
from tiles_api.sample_plant.failure_backtest import (
    HORIZON,
    LIMIT,
    RELATIVE,
    RESULT,
    WINDOW_S,
    Machine,
    Plan,
    Pooled,
    Readings,
    Result,
    Site,
    Target,
    best,
    bindings,
    files,
    join,
    pooled,
    report,
    summary,
    windows,
    write,
)

SPLIT = datetime(2026, 4, 1, tzinfo=ZONE)  # chosen on what came before, judged on what came after
# The MES's older names for a code (README: Known gaps): hydraulic faults were HYD until December.
OLD_CODES = {"DT-HYD": ("HYD",)}
SITE = Site(ZONE, SPLIT, "October to March", "April to September", OLD_CODES)


def machine(c: Cell) -> Machine:
    """A pilot cell, its tags made with {k} (dcNN) and {n} (NN)."""
    return Machine(c.asset, c.key, (("k", c.key), ("n", f"{c.number:02d}")))


CELLS = tuple(machine(c) for c in PILOT)


def plan(
    key: str,
    model: Model,
    code: str,
    inputs: tuple[str, ...],
    output: str,
    target: Target,
    title: str,
    settings: Sequence[Config] = RELATIVE,
) -> Plan:
    return Plan(
        key, model, code, inputs, 300, output, target, title, SITE, CELLS, "die casters", "cell", tuple(settings)
    )


PLANS = (
    plan(
        "accumulator-charge",
        AccumulatorCharge(),
        "DT-HYD",
        ("{k}.pressure_buildup_time", "{k}.accumulator_pressure"),
        "sag",
        Target(0.7, 0.05, 12),
        "Shot accumulator charge",
    ),
    plan(
        "furnace-heater",
        FurnaceHeater(),
        "DT-FUR",
        ("hf{n}.heater_power", "hf{n}.bath_temp", "{k}.cycle_time"),
        "heater_excess",
        Target(0.7, 0.05, 48),
        "Holding furnace heater",
    ),
    plan(
        "die-cooling",
        DieCooling(),
        "DT-DIE",
        ("{k}.die_temp_moving", "{k}.die_temp_fixed", "{k}.cooling_flow_moving"),
        "over_limit",
        Target(0.7, 0.05, 48),
        "Die cooling, moving half",
        LIMIT,
    ),
)


def tags_for(plan: Plan, cell: Cell) -> list[str]:
    return fb.tags_for(plan, machine(cell))


def readings(wanted: set[str], cells: Sequence[Cell] = PILOT) -> Readings:
    """The cells' readings of `wanted` tags for the year, as the historian holds them."""
    shifts = cal.shifts()
    working = sim.Working(cal.working_intervals(shifts))
    site = sim.site_series(working, shifts)
    mf = sim.melting_stops(working)
    out: Readings = {t: (array("d"), array("d")) for t in wanted}

    def reading(tag: str, t: float, value: float | str) -> None:
        if tag not in wanted or not isinstance(value, float | int):
            return
        v = generate.quirk(tag, t, float(value))
        if v is not None:
            out[tag][0].append(t)
            out[tag][1].append(v)

    for c in cells:
        sim.CellSim(c, working, shifts, site, mf, reading, lambda *a: None, None, None).run()
    return out


def run(plan: Plan, source: Readings, data: Path) -> Result:
    return fb.run(plan, source, data)


def all_results(data: Path) -> list[Result]:
    return fb.all_results(PLANS, readings, data)


__all__ = [
    "HORIZON",
    "LIMIT",
    "PLANS",
    "RELATIVE",
    "RESULT",
    "SPLIT",
    "WINDOW_S",
    "Plan",
    "Pooled",
    "Result",
    "Target",
    "all_results",
    "best",
    "bindings",
    "files",
    "join",
    "pooled",
    "readings",
    "report",
    "run",
    "summary",
    "tags_for",
    "windows",
    "write",
]
