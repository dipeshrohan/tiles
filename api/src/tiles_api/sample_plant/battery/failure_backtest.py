"""The failure-mode backtests on the battery plant's year (T13.02, the method of T8.02 to T8.04).

The modes are the MES's downtime codes that name a wearing part (mes/reason-codes.csv) whose signal
plant/tags.csv or an SOP names, with the direction and the action the SOP gives: no physics model
of them exists yet, so each detector watches its signal's hourly median (`signal-median`). The
stops are pooled over the machines of one kind (the plant model's `kind`) that the code applies to
(docs/failure-modes-battery.md):

| Code | Machines (kind) | Signal | SOP |
| --- | --- | --- | --- |
| DT-STK | ST-01, ST-02 (stacker) | `separator_tension`, falling below 7 N | SOP-AS-01 |
| DT-BLD | SL-C1, SL-A1 (slitter) | `burr_height`, wear limit 12 µm | SOP-EL-04 |
| DT-DIE (`SLOT` until 15 January) | CT-C1, CT-A1 (coater) | `coating_weight_cv`, wear limit 2.5 % | SOP-EL-01 |
| DT-FRM | FM-01 to FM-04 (formation rack) | `contact_resistance`, 6 mΩ | SOP-FA-01 |
| DT-DRY | CT-C1, CT-A1 (coater) | `dryer_fan_current`, above 17 A | SOP-EL-02 |
| DT-WLD | UW-01 (ultrasonic welder) | `weld_energy`, limit 900 J | SOP-AS-02 |
| DT-CAL | CL-C1, CL-A1 (calender) | `bearing_vibration`, limit 7.1 mm/s | SOP-EL-03 |
| DT-FIL | EF-01 (electrolyte filler) | `fill_weight`, falling below 240 g | SOP-AS-03 |
| DT-DRM | DR-01 (dry room), counted once there | `dh01.wheel_dp`, limit 380 Pa | SOP-DR-01 |

The dry room's stop is logged on DR-01 and on every assembly machine it stops; baseline.md counts it
once, on DR-01, and so does this. The readings are the historian's, as `generated/historian` holds
them (the simulation re-run through the export's quirks, generate.quirk), without needing those
files. `tiles-sample-plant backtest battery` writes the reports to
data/sample-plants/battery/backtests/.
"""

from datetime import datetime
from pathlib import Path

from tiles_api.models.signal import SignalMedian
from tiles_api.sample_plant import failure_backtest as fb
from tiles_api.sample_plant.battery import generate
from tiles_api.sample_plant.battery import simulate as sim
from tiles_api.sample_plant.battery.plant import ZONE
from tiles_api.sample_plant.failure_backtest import FALLING, RELATIVE, Machine, Plan, Readings, Result, Site, Target

SITE = Site(
    ZONE,
    datetime(2026, 4, 1, tzinfo=ZONE),
    "October to March",
    "April to September",
    {"DT-DIE": ("SLOT",)},  # README, Known gaps: die cleaning was SLOT until 15 January 2026
    "simulated: the battery sample plant (Kestrel Energy, Varnhem), a made-up year, not a real plant's",
)
# 12 hours where the SOP's action is a check or a change at the next stop, two days where it needs a
# part and a planned stop (a bearing, a pump rebuilt).
AT_THE_NEXT_STOP = Target(0.7, 0.05, 12)
PLANNED = Target(0.7, 0.05, 48)


def machine(asset: str, tags: str | None = None) -> Machine:
    """A machine by its asset; its tags start with its own key (SL-A1: sla1) unless `tags` says."""
    key = asset.lower().replace("-", "")
    return Machine(asset, key, (("k", tags or key),))


def plan(
    key: str, code: str, signal: str, machines: tuple[Machine, ...], like: str, target: Target, title: str, falls: bool
) -> Plan:
    return Plan(
        key,
        SignalMedian(),
        code,
        (f"{{k}}.{signal}",),
        300,
        "median",
        target,
        title,
        SITE,
        machines,
        like,
        settings=tuple(FALLING if falls else RELATIVE),
    )


STACKERS = (machine("ST-01"), machine("ST-02"))
SLITTERS = (machine("SL-C1"), machine("SL-A1"))
COATERS = (machine("CT-C1"), machine("CT-A1"))
RACKS = tuple(machine(f"FM-0{n}") for n in range(1, 5))

PLANS = (
    plan(
        "stacker-tension",
        "DT-STK",
        "separator_tension",
        STACKERS,
        "stackers",
        AT_THE_NEXT_STOP,
        "Stacker separator tension",
        falls=True,
    ),
    plan(
        "slitter-blade", "DT-BLD", "burr_height", SLITTERS, "slitters", AT_THE_NEXT_STOP, "Slitter blades", falls=False
    ),
    plan("slot-die", "DT-DIE", "coating_weight_cv", COATERS, "coaters", AT_THE_NEXT_STOP, "Slot die lips", falls=False),
    plan(
        "formation-contacts",
        "DT-FRM",
        "contact_resistance",
        RACKS,
        "formation racks",
        AT_THE_NEXT_STOP,
        "Formation rack contacts",
        falls=False,
    ),
    plan("dryer-fan", "DT-DRY", "dryer_fan_current", COATERS, "coaters", PLANNED, "Dryer fan", falls=False),
    plan(
        "welding-horn",
        "DT-WLD",
        "weld_energy",
        (machine("UW-01"),),
        "ultrasonic welders",
        AT_THE_NEXT_STOP,
        "Welding horn",
        falls=False,
    ),
    plan(
        "calender-bearing",
        "DT-CAL",
        "bearing_vibration",
        (machine("CL-C1"), machine("CL-A1")),
        "calenders",
        PLANNED,
        "Calender roll bearings",
        falls=False,
    ),
    plan(
        "dosing-pump",
        "DT-FIL",
        "fill_weight",
        (machine("EF-01"),),
        "electrolyte fillers",
        PLANNED,
        "Electrolyte dosing pump",
        falls=True,
    ),
    plan(
        "desiccant-wheel",
        "DT-DRM",
        "wheel_dp",
        (machine("DR-01", "dh01"),),
        "dry rooms",
        AT_THE_NEXT_STOP,
        "Dry room desiccant wheel",
        falls=False,
    ),
)


def readings(wanted: set[str]) -> Readings:
    """The year's readings of `wanted` tags, as the historian holds them, each tag in time order."""
    return year_and_readings(wanted)[1]


def year_and_readings(wanted: set[str]) -> tuple[sim.Year, Readings]:
    """The simulated year (its cells for the process fit) and its readings of `wanted` tags."""
    out, add = fb.collect(wanted)

    def write(stream: str, tag: str, t: float, value: float) -> None:
        if tag in wanted:
            got = generate.quirk(stream, tag, t, float(value))
            if got is not None:
                add(tag, got[0], got[1])

    year = sim.Plant(write).run()
    return year, fb.ordered(out)


def all_results(data: Path) -> list[Result]:
    return fb.all_results(PLANS, readings, data)
