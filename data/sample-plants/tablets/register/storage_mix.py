"""How readings are kept (the user, 2027-01-02): one a minute while all is quiet, and the sensor's own rate while
something happens: a start, a stop, a refill, a fault.

Which moments, for which machines and sensors, is the list below; how often refills, dryer cells, keys, binder batches
and rolls happen comes from the balances (`duty.events`), the running hours from `design.py`. How often a line stops,
spikes or trips, and how long to record around it, is assumed. A moment starts from something the plant's own controls
see (a valve, a start, an alarm limit, a trip), as event recorders do: a recording that began because a fault was coming
would give the fault away. The quick readings are counted on top of the minute ones, and moments that overlap are
counted twice, so the sum is a little high. Writes `storage-mix.csv`, and `events.csv`: for every type of machine what
counts as an event, what starts the recording, and which sensors are in it.

Run: python3 storage_mix.py [--check]"""

import csv
import io
import sys
from collections.abc import Iterator
from dataclasses import dataclass
from functools import cache
from pathlib import Path

import balances
import design
import duty

ROOT = Path(__file__).parent
LOAD_S, DB_BYTES, FILE_BYTES, LOOSE_BYTES = 21_200, 13, 4, 148  # load-measurement.md
PACK_STARTS = 2 * 5 * 48  # from standing: a lot change and a shift without a crew, each working day (assumed)
AIR_STARTS = 1 / 12  # an hour a compressor is on (assumed)
SHORT_STOPS = 1 / 4  # an hour of running, each line (assumed)
LONG_STARTS = 1 / 12  # starts from standing, an hour of running (assumed)
LINE_TYPES = (
    "LIW",
    "RFL",
    "BLC",
    "LDS",
    "TSG",
    "WGT",
    "FBD",
    "DAH",
    "DGM",
    "NIM",
    "DLM",
    "NIR",
    "LNC",
    "TPR",
    "MDT",
    "SHP",
    "DIV",
    "DDS",
    "VPL",
    "EXP",
    "EXD",
    "WPS",
    "DVT",
)
PACK_TYPES = ("BLI", "CRT", "CKW", "SER", "BND", "CPK", "CNP", "PCV")


@dataclass(frozen=True)
class Moment:
    name: str
    types: tuple[str, ...]
    keys: tuple[str, ...]  # none: every sensor of the machine read more often than each minute
    times: str  # how often a year: an event of duty.py, or a rule in `count`
    seconds: int
    why: str
    begins: str  # what the plant's own controls see


MOMENTS = (
    Moment(
        "a feeder is refilled",
        ("LIW",),
        ("flow", "weight", "level", "speed", "drive", "factor", "mode", "dev"),
        "refill",
        60,
        "the refill takes 5 to 12 s, and the flow is off for a while after it",
        "the feeder's refill valve opens",
    ),
    Moment(
        "a receiver fills and empties",
        ("RFL",),
        ("vacuum", "level", "valve"),
        "refill",
        60,
        "the same refill, from the other side",
        "the receiver's discharge valve moves",
    ),
    Moment(
        "a dryer cell fills",
        ("FBD",),
        ("inlet_flow", "outlet_temp", "cell", "temp_1", "temp_2", "temp_3", "temp_4", "temp_5", "temp_6"),
        "cell",
        30,
        "filling takes 110 to 150 s; the first half minute shows a cell that is slow or blocked",
        "the dryer turns to its next cell",
    ),
    Moment(
        "a key drops into the mill",
        ("DGM", "EXP"),
        ("speed", "current", "dryer_p"),
        "key",
        30,
        "the mill's load rises and falls within seconds",
        "the dryer's discharge valve opens",
    ),
    Moment(
        "the press's force leaves its limits",
        ("TPR",),
        (),
        "spike",
        60,
        "a spike lasts one or a few turns, 1 to 5 s",
        "the force of a station passes its limit",
    ),
    Moment(
        "a line starts from standing",
        LINE_TYPES,
        (),
        "start",
        1200,
        "20 minutes until the blend and the forces are steady",
        "the line controller goes from stopped to start-up",
    ),
    Moment(
        "a line stops, for minutes or for good",
        LINE_TYPES,
        (),
        "short",
        300,
        "which machine stopped first, and the minutes to steady running",
        "any machine of the line stops, or the line controller leaves steady",
    ),
    Moment(
        "a coating load starts and ends",
        ("COA",),
        (),
        "load",
        900,
        "heating up, the first spray, cooling down",
        "the pan's recipe starts, or ends",
    ),
    Moment(
        "a packing line stops, for minutes or for good",
        PACK_TYPES,
        (),
        "pack",
        90,
        "which machine stopped first",
        "a machine of the packing line stops",
    ),
    Moment(
        "film or foil is changed",
        ("BLI",),
        (),
        "roll",
        300,
        "tension and sealing after the splice",
        "the splice sensor sees a new reel",
    ),
    Moment(
        "a packing line starts from standing",
        PACK_TYPES,
        (),
        "pack start",
        600,
        "10 minutes until the plates are hot and the line is at speed",
        "the blister machine's drive is switched on",
    ),
    Moment(
        "an inspection machine stops, for minutes or for good",
        ("VIS",),
        (),
        "inspect",
        90,
        "the feed runs dry or a track blocks",
        "the sorter's feeder stops",
    ),
    Moment(
        "an inspection machine starts from standing",
        ("VIS",),
        (),
        "inspect start",
        600,
        "until the rejects are steady",
        "the sorter's drive is switched on",
    ),
    Moment(
        "a pallet is built",
        ("PAL",),
        (),
        "pallet",
        120,
        "the last layer and the change of pallet",
        "the pallet is full",
    ),
    Moment(
        "a compressor loads or unloads",
        ("ACP",),
        (),
        "swing",
        60,
        "pressures and temperatures change over",
        "its inlet valve opens or closes",
    ),
    Moment(
        "a compressor starts or stops",
        ("ACP",),
        (),
        "air start",
        600,
        "until oil and stages are warm",
        "its motor is switched on or off",
    ),
    Moment(
        "a compressor changes over, at the receiver",
        ("ARC",),
        (),
        "swing",
        60,
        "how far the pressure falls before the next one takes over",
        "an inlet valve of any compressor moves",
    ),
    Moment(
        "a wash starts, or ends",
        ("IBW", "PWM", "WIP", "PNW"),
        (),
        "wash",
        300,
        "the pump and the heat come up; the rinse passes its limit within minutes",
        "the washer's recipe starts, or comes to its last rinse",
    ),
    Moment(
        "an alarm limit is passed or a machine trips",
        ("*",),
        (),
        "fault",
        2400,
        "30 minutes kept from before, 10 after",
        "an alarm limit is passed, or a drive trips",
    ),
)


@cache
def hours() -> dict[str, tuple[float, float]]:
    with (ROOT / "machine-work.csv").open() as f:
        return {r["machine"]: (float(r["hours_working"]), float(r["hours_waiting"])) for r in csv.DictReader(f)}


def working(machine: str) -> float:
    return hours()[machine][0]


def on(machine: str) -> float:
    return sum(hours()[machine])


def count(machine: str, code: str, times: str) -> float:
    """How often a year. What isn't from duty.py is assumed."""
    line = int(machine[1]) if machine[0] == "L" and machine[1].isdigit() else 0
    hours = design.line_running_hours(line) if line else 0.0
    match times:
        case "start":
            return hours * LONG_STARTS
        case "short":
            return hours * (SHORT_STOPS + LONG_STARTS)
        case "spike":
            return hours * 0.5  # one each two hours
        case "load":
            return 2797 / len(design.PANS) * 2  # capacity.csv: coating loads a year; the start and the end
        case "pack":
            return design.PACK_HOURS * 0.35 * 4 + PACK_STARTS  # four stops an hour of running
        case "pack start":
            return PACK_STARTS
        case "inspect":
            return working(machine) * 4 + PACK_STARTS  # as often as a packing line (assumed)
        case "inspect start":
            return PACK_STARTS
        case "pallet":
            return 6945.0  # machines.txt: 13,889 pallets by 2
        case "swing":
            return 2 * (
                on(machine) if code == "ACP" else sum(on(f"AC-{n:02}") for n in (1, 2, 3))
            )  # two an hour (assumed)
        case "air start":
            return on(machine) * AIR_STARTS
        case "wash":
            return 2 * {"IBW": balances.WASHES * 336 / 3, "PWM": 2200, "WIP": 1600, "PNW": 330}[code]
        case "fault":
            return 24.0  # two a month for each machine, false ones included
        case "key":
            return duty.events(machine.split("-")[0] + "-DGM", "key")
        case _:
            return duty.events(machine, times)


def rows() -> Iterator[dict[str, str]]:
    with (ROOT / "equipment.csv").open() as f:
        types = {r["machine"]: r["type"] for r in csv.DictReader(f)}
    quick: dict[str, list[tuple[str, int]]] = {}
    with (ROOT / "sensors.csv").open() as f:
        sensors = list(csv.DictReader(f))
    for s in sensors:
        if s["read_every_s"].isdigit() and int(s["read_every_s"]) < 60:
            quick.setdefault(s["machine"], []).append((s["tag"].split(".")[1], int(s["read_every_s"])))
    for m in MOMENTS:
        machines = [t for t in quick if m.types == ("*",) or types[t] in m.types]
        n = of = machines_in = times = 0.0
        for machine in machines:
            picked = [(k, r) for k, r in quick[machine] if not m.keys or k in m.keys]
            if not picked:
                continue
            often = count(machine, types[machine], m.times)
            machines_in += 1
            of += len(picked)
            times += often
            n += sum(often * m.seconds / rate for _, rate in picked)
        yield {
            "moment": m.name,
            "machines": f"{machines_in:.0f}",
            "sensors": f"{of:.0f}",
            "times_a_year_each_machine": f"{times / machines_in:.0f}",
            "seconds_recorded": str(m.seconds),
            "readings_a_year": f"{n:.0f}",
            "starts_when": m.begins,
            "why": m.why,
        }


def recorded() -> Iterator[dict[str, str]]:
    """For every type: its events, and what its sensors do then."""
    with (ROOT / "equipment.csv").open() as f:
        machines = list(csv.DictReader(f))
    types = {r["machine"]: r["type"] for r in machines}
    first = {r["type"]: r["machine"] for r in reversed(machines)}
    of: dict[str, list[tuple[str, str]]] = {}
    with (ROOT / "sensors.csv").open() as f:
        for s in csv.DictReader(f):
            if first[types[s["machine"]]] == s["machine"]:
                of.setdefault(types[s["machine"]], []).append((s["tag"].split(".")[1], s["read_every_s"]))
    for code in first:
        quick = [(k, int(x)) for k, x in of.get(code, []) if x.isdigit() and int(x) < 60]
        slow = sum(x.isdigit() and int(x) >= 60 for _, x in of.get(code, []))
        base = {"type": code, "sensors_of_one": str(len(of.get(code, []))), "read_each_minute_or_slower": str(slow)}
        if not quick:
            what = "nothing more is recorded: each sensor reads once a minute, slower, or once an event"
            yield base | {"event": "start, stop or fault", "starts_when": "", "seconds_recorded": "", "sensors": what}
            continue
        for m in MOMENTS:
            picked = [(k, x) for k, x in quick if not m.keys or k in m.keys]
            if (m.types == ("*",) or code in m.types) and picked:
                yield base | {
                    "event": m.name,
                    "starts_when": m.begins,
                    "seconds_recorded": str(m.seconds),
                    "sensors": " ".join(f"{k}:{x}s" for k, x in picked),
                }


def write(name: str, out: list[dict[str, str]]) -> None:
    f = io.StringIO()
    w = csv.DictWriter(f, out[0], lineterminator="\n")
    w.writeheader()
    w.writerows(out)
    if "--check" in sys.argv:
        if (ROOT / name).read_text() != f.getvalue():
            sys.exit(f"{name} is stale: run python3 storage_mix.py")
    else:
        (ROOT / name).write_text(f.getvalue())


def sizes(n: float) -> str:
    return (
        f"{n / 1e9:.1f} bn rows, files {n * FILE_BYTES / 1e9:.0f} GB, database {n * DB_BYTES / 1e9:.0f} GB, "
        f"load {n / LOAD_S / 3600:.0f} h ({n / LOAD_S / 86400:.1f} days)"
    )


def main() -> None:
    import json

    out = list(rows())
    write("storage-mix.csv", out)
    write("events.csv", list(recorded()))
    totals = json.loads((ROOT / "totals.json").read_text())
    extra = sum(float(r["readings_a_year"]) for r in out)
    c = totals["readings_a_year_at_most_one_a_minute"]
    print("A", sizes(totals["readings_a_year_at_own_rate"]))
    print("C", sizes(c))
    print("D", sizes(c + extra), f"; quick readings {extra / 1e9:.2f} bn")


if __name__ == "__main__":
    main()
