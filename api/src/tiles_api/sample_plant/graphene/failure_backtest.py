"""The failure-mode backtests on the graphene plant's year (T13.02, the method of T8.02 to T8.04).

The modes are the MES's downtime codes that name a failing part (mes/reason-codes.csv) whose signal
plant/tags.csv or an SOP names, with the direction and the action the SOP gives: no physics model
of them exists yet (T15.02 to T15.04 build the first three), so each detector watches its signal's
hourly median (`signal-median`). The stops are pooled over the machines of one kind (the plant
model's `kind`) that the code applies to (docs/failure-modes-graphene.md):

| Code | Machines (kind) | Signal | SOP |
| --- | --- | --- | --- |
| DT-VAC | CVD-01 to CVD-04 (cvd-reactor) | `oxygen`, wear limit 10 ppm | SOP-CVD-02 |
| DT-LAM | TL-01, TL-02 (transfer-line) | `roll_temp_spread`, limit 6 °C | SOP-TR-01 |
| DT-HTR | CVD-01 to CVD-04 (cvd-reactor) | `heater_power`, wear limit 27 kW | SOP-CVD-01 |
| DT-EPL | EP-01 (electropolishing-line) | `current_ripple`, limit 6 % | SOP-EP-01 |
| DT-PMP | CVD-01 to CVD-04 (cvd-reactor) | `pump_current`, limit 13 A | SOP-CVD-02 |
| DT-EXH (`SCRB` before 2 February) | SC-01 (scrubber), once | `differential_pressure`, 14 mbar | SOP-EHS-01 |
| DT-ETC | TL-01, TL-02 (transfer-line) | `etch_flow`, falling below 150 L/min | SOP-TR-02 |

The scrubber's trip is logged on SC-01 and on every reactor it stopped; baseline.md counts it once, on
SC-01, and so does this. DT-MFC has no signal: a drifting methane controller reads its set point
(SOP-CVD-03, README: Known gaps), so it is counted, not predicted. The rectifier's ripple was logged as
`ep01.ripple_pct` until 1 December (README: Known gaps); its readings are joined under its new name,
as a partner mapping the export would. The readings are the historian's, as `generated/historian`
holds them (the simulation re-run through the export's quirks, generate.Quirks), without needing those
files. `tiles-sample-plant backtest graphene` writes the reports to
data/sample-plants/graphene/backtests/.
"""

from datetime import datetime
from pathlib import Path

from tiles_api.models.signal import SignalMedian
from tiles_api.sample_plant import failure_backtest as fb
from tiles_api.sample_plant.failure_backtest import FALLING, RELATIVE, Machine, Plan, Readings, Result, Site, Target
from tiles_api.sample_plant.graphene import generate
from tiles_api.sample_plant.graphene import simulate as sim
from tiles_api.sample_plant.graphene.plant import ZONE

SITE = Site(
    ZONE,
    datetime(2026, 4, 1, tzinfo=ZONE),
    "October to March",
    "April to September",
    {"DT-EXH": ("SCRB",)},  # README, Known gaps: the scrubber's stops were SCRB until 2 February 2026
    "simulated: the graphene sample plant (Sorrel Carbon, Ashcombe), a made-up year, not a real plant's",
)
# 12 hours where the SOP's action is a check at the next stop, two days where it needs a part and a
# planned stop (an element, a pump, a laminator roll, a rectifier, the scrubber's packing).
AT_THE_NEXT_STOP = Target(0.7, 0.05, 12)
PLANNED = Target(0.7, 0.05, 48)


def machine(asset: str) -> Machine:
    """A machine by its asset; its tags start with its key (CVD-01: cvd01)."""
    key = asset.lower().replace("-", "")
    return Machine(asset, key, (("k", key),))


def plan(
    key: str,
    code: str,
    signal: str,
    machines: tuple[Machine, ...],
    like: str,
    target: Target,
    title: str,
    falls: bool,
    explain: bool = False,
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
        explain=explain,
    )


REACTORS = tuple(machine(f"CVD-0{n}") for n in range(1, 5))
LINES = (machine("TL-01"), machine("TL-02"))

PLANS = (
    plan(
        "seal-leak",
        "DT-VAC",
        "oxygen",
        REACTORS,
        "CVD reactors",
        AT_THE_NEXT_STOP,
        "Tube seal leak",
        falls=False,
        explain=True,
    ),
    plan(
        "laminator-roll",
        "DT-LAM",
        "roll_temp_spread",
        LINES,
        "transfer lines",
        PLANNED,
        "Laminator roll",
        falls=False,
        explain=True,
    ),
    plan("heater-element", "DT-HTR", "heater_power", REACTORS, "CVD reactors", PLANNED, "Heater element", falls=False),
    plan(
        "rectifier",
        "DT-EPL",
        "current_ripple",
        (machine("EP-01"),),
        "electropolishing lines",
        PLANNED,
        "Electropolishing rectifier",
        falls=False,
    ),
    plan("vacuum-pump", "DT-PMP", "pump_current", REACTORS, "CVD reactors", PLANNED, "Vacuum pump", falls=False),
    plan(
        "scrubber-packing",
        "DT-EXH",
        "differential_pressure",
        (machine("SC-01"),),
        "scrubbers",
        PLANNED,
        "Exhaust scrubber packing",
        falls=False,
    ),
    plan(
        "etch-circulation",
        "DT-ETC",
        "etch_flow",
        LINES,
        "transfer lines",
        AT_THE_NEXT_STOP,
        "Etchant circulation",
        falls=True,
    ),
)


def readings(wanted: set[str]) -> Readings:
    """The year's readings of `wanted` tags, as the historian holds them, each tag in time order."""
    return year_and_readings(wanted)[1]


def year_and_readings(wanted: set[str]) -> tuple[sim.Year, Readings]:
    """The simulated year and its readings of `wanted` tags (a renamed tag's under its new name)."""
    out, add = fb.collect(wanted)
    quirks = generate.Quirks()
    renamed = {generate.RENAMED[1]: generate.RENAMED[0]}

    def write(stream: str, tag: str, t: float, value: float) -> None:
        got = quirks(stream, tag, t, float(value))
        if got is not None:
            add(renamed.get(got[0], got[0]), got[1], got[2])

    year = sim.Plant(write).run()
    return year, fb.ordered(out)


def all_results(data: Path) -> list[Result]:
    return fb.all_results(PLANS, readings, data)
