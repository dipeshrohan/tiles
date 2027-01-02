"""Option D: one reading a minute from every sensor, and the sensor's own rate at the moments where seconds matter.

Which moments, for which machines and sensors, is the list below; how often refills, dryer cells, keys, binder batches
and rolls happen comes from the balances (`duty.events`), the running hours from `design.py`. How often a line stops,
spikes or trips, and how long to record around it, is assumed. A moment starts from something the plant's own controls
see (a valve, a start, an alarm limit, a trip), as event recorders do: a recording that began because a fault was coming
would give the fault away. The quick readings are counted on top of the minute ones, and moments that overlap are
counted twice, so the sum is a little high. Writes `storage-mix.csv`.

Run: python3 storage_mix.py"""

import csv
from collections.abc import Iterator
from dataclasses import dataclass
from pathlib import Path

import balances
import design
import duty

ROOT = Path(__file__).parent
LOAD_S, DB_BYTES, FILE_BYTES, LOOSE_BYTES = 21_200, 13, 4, 148  # load-measurement.md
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
)
PACK_TYPES = ("BLI", "CRT", "CKW", "SER", "BND", "CPK", "CNP")


@dataclass(frozen=True)
class Moment:
    name: str
    types: tuple[str, ...]
    keys: tuple[str, ...]  # none: every sensor of the machine read more often than each minute
    times: str  # how often a year: an event of duty.py, or a rule in `count`
    seconds: int
    why: str


MOMENTS = (
    Moment(
        "a feeder is refilled",
        ("LIW",),
        ("flow", "weight", "level", "speed", "drive", "factor", "mode", "dev"),
        "refill",
        60,
        "the refill takes 5 to 12 s, and the flow is off for a while after it",
    ),
    Moment(
        "a receiver fills and empties",
        ("RFL",),
        ("vacuum", "level", "valve"),
        "refill",
        60,
        "the same refill, from the other side",
    ),
    Moment(
        "a dryer cell fills",
        ("FBD",),
        ("inlet_flow", "outlet_temp", "cell", "temp_1", "temp_2", "temp_3", "temp_4", "temp_5", "temp_6"),
        "cell",
        30,
        "filling takes 110 to 150 s; the first half minute shows a cell that is slow or blocked",
    ),
    Moment(
        "a key drops into the mill",
        ("DGM", "EXP"),
        ("speed", "current", "dryer_p"),
        "key",
        30,
        "the mill's load rises and falls within seconds",
    ),
    Moment(
        "the press's force leaves its limits", ("TPR",), (), "spike", 60, "a spike lasts one or a few turns, 1 to 5 s"
    ),
    Moment(
        "a line starts from standing",
        LINE_TYPES,
        (),
        "start",
        1200,
        "20 minutes until the blend and the forces are steady",
    ),
    Moment(
        "a line stops and goes on",
        LINE_TYPES,
        (),
        "short",
        300,
        "which machine stopped first, and the minutes to steady running",
    ),
    Moment("a coating load starts and ends", ("COA",), (), "load", 900, "heating up, the first spray, cooling down"),
    Moment("a packing line stops and goes on", PACK_TYPES, (), "pack", 90, "which machine stopped first"),
    Moment("film or foil is changed", ("BLI",), (), "roll", 300, "tension and sealing after the splice"),
    Moment("a compressor loads or unloads", ("ACP",), (), "swing", 60, "pressures and temperatures change over"),
    Moment("a wash ends", ("IBW", "PWM", "WIP", "PNW"), (), "wash", 300, "the rinse passes its limit within minutes"),
    Moment(
        "an alarm limit is passed or a machine trips",
        ("*",),
        (),
        "fault",
        2400,
        "30 minutes kept from before, 10 after",
    ),
)


def count(machine: str, code: str, times: str) -> float:
    """How often a year. What isn't from duty.py is assumed."""
    line = int(machine[1]) if machine[0] == "L" and machine[1].isdigit() else 0
    hours = design.line_running_hours(line) if line else 0.0
    match times:
        case "start":
            return hours * LONG_STARTS
        case "short":
            return hours * SHORT_STOPS
        case "spike":
            return hours * 0.5  # one each two hours
        case "load":
            return 2797 / len(design.PANS) * 2  # capacity.csv: coating loads a year; the start and the end
        case "pack":
            return design.PACK_HOURS * 0.35 * 4  # four stops an hour of running
        case "swing":
            return 8760 * 2.0
        case "wash":
            return {"IBW": balances.WASHES * 336 / 3, "PWM": 2200, "WIP": 1600, "PNW": 330}[code]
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
            "why": m.why,
        }


def sizes(n: float) -> str:
    return (
        f"{n / 1e9:.1f} bn rows, files {n * FILE_BYTES / 1e9:.0f} GB, database {n * DB_BYTES / 1e9:.0f} GB, "
        f"load {n / LOAD_S / 3600:.0f} h ({n / LOAD_S / 86400:.1f} days)"
    )


def main() -> None:
    import json

    out = list(rows())
    with (ROOT / "storage-mix.csv").open("w", newline="") as f:
        w = csv.DictWriter(f, out[0], lineterminator="\n")
        w.writeheader()
        w.writerows(out)
    totals = json.loads((ROOT / "totals.json").read_text())
    extra = sum(float(r["readings_a_year"]) for r in out)
    c = totals["readings_a_year_at_most_one_a_minute"]
    print("A", sizes(totals["readings_a_year_at_own_rate"]))
    print("C", sizes(c))
    print("D", sizes(c + extra), f"; quick readings {extra / 1e9:.2f} bn")


if __name__ == "__main__":
    main()
