"""Option B's share: how many of a sensor's readings are kept when only changes are stored.

Makes one day of every sensor definition in `types/` at its own rate, from a shape (running and stopped, slow
wandering, noise), stores a reading when it differs from the last one stored by more than the deadband or after
10 minutes, and writes the share kept to `storage-share.csv`. Needs numpy. This measures the shapes planned here,
not a real plant: the shapes and the noise are assumed, except the quick signals' noise (4 % of the normal range
from one reading to the next), which is the middle of a real press's two force signals (3.7 and 9.0 %) and its
ejection force (0.7 %) in the published data of `sources/tab-compression.csv`.

Run: python3 storage_share.py"""

import csv
import re
import zlib
from pathlib import Path

import build
import design
import numpy as np

ROOT = Path(__file__).parent
DAY = 86_400
# shape: noise (sd, share of the normal range), its time constant s, wandering (sd), its time constant s
SHAPES = {
    "quick": (0.04, 5, 0.10, 1800),
    "process": (0.01, 20, 0.15, 1800),
    "slow": (0.005, 120, 0.15, 14400),
    "cycle": (0.005, 20, 0.0, 1),
    "setting": (0.0, 1, 0.0, 1),
}
QUICK = re.compile(r"force|torque|vibration|flow|current|speed of|weight|particle|ejection|load\b|power")
SLOW = re.compile(r"room|ambient|outdoor|store|level|humidity|filter|hours|salt|oil|bearing|winding|water temp")
SETTING = re.compile(
    r"asked for|open\b|closed|running|on$|step|speed|valve open|position|count|number|stage|state|cell being"
)
LOOP = re.compile(r"pump [AB] speed|^screw speed$")  # a speed that a flow controller keeps changing
CYCLE = re.compile(r"hopper|receiver|product temperature, cell")  # filled and emptied every few minutes
# The share of the year each step's machines run, from design.py with a little for setting up; the rest run all day.
LINE = sum(design.line_running_hours(n) for n in design.LINES) / len(design.LINES) * 1.15 / 8760
WORKS = {f"{s:02}": LINE for s in range(8, 14)} | {"14": 0.45, "15": 0.5} | {str(s): 0.35 for s in range(16, 23)}


def wander(rng: np.random.Generator, n: int, sd: float, tau: float) -> np.ndarray:
    """A first-order autoregressive series (n samples, time constant tau in samples)."""
    a = np.exp(-1 / max(tau, 1e-9))
    e = rng.normal(0, sd * np.sqrt(1 - a * a), n)
    out = np.empty(n)
    last = rng.normal(0, sd)
    for i, x in enumerate(e.tolist()):
        last = a * last + x
        out[i] = last
    return out


def kept(v: np.ndarray, band: float, gap: int) -> int:
    count, held, at = 1, v[0], 0
    for i, x in enumerate(v.tolist()):
        if abs(x - held) > band or i - at >= gap:
            count, held, at = count + 1, x, i
    return count


def shape(what: str, unit: str) -> str:
    if unit == "0/1":
        return "setting"
    if CYCLE.search(what):
        return "cycle"
    if LOOP.search(what):
        return "process"
    if SETTING.search(what):
        return "setting"
    if QUICK.search(what):
        return "quick"
    return "slow" if SLOW.search(what) else "process"


def day(s: dict, kind: str, works: float, factor: float, rng: np.random.Generator) -> np.ndarray:
    """A day's values, scaled so that the normal range is 0 to 1."""
    n = DAY // int(s["rate"])
    noise, t1, drift, t2 = SHAPES[kind]
    step = int(s["rate"])
    v = 0.5 + wander(rng, n, noise * factor, t1 / step) + wander(rng, n, drift, t2 / step)
    if kind == "setting":
        v = np.repeat(rng.choice([0.4, 0.5, 0.6], 24), n // 24 + 1)[:n].astype(float)
    if kind == "cycle":
        v += np.arange(n) * step % 600 / 600 * 0.8 - 0.4  # every 10 minutes (assumed)
    if works < 1:  # runs of about 2 h, standing between them with the instrument's noise alone
        runs = np.zeros(n, bool)
        at, on = 0, rng.random() < works
        while at < n:
            long = max(1, int(rng.exponential(7200 * (works if on else 1 - works) * 2) / step))
            runs[at : at + long] = on
            at, on = at + long, not on
        still = wander(rng, n, noise * factor * 0.2, t1 / step)
        v = np.where(runs, v, still)
    return np.round(v, 3)  # a transmitter's resolution: a thousandth of the range (assumed)


def main() -> None:
    kinds = build.types()
    with (ROOT / "sensors.csv").open() as f:
        rows = list(csv.DictReader(f))
    machines = {r["machine"]: r["type"] for r in csv.DictReader((ROOT / "equipment.csv").open())}
    many: dict[tuple[str, str], int] = {}
    for r in rows:
        key = (machines[r["machine"]], r["tag"].split(".")[-1])
        many[key] = many.get(key, 0) + 1
    events = sum(float(r["readings_a_year"]) for r in rows if not r["read_every_s"].isdigit())
    bands, factors = (0.0, 0.005, 0.01, 0.02), (0.5, 1.0, 2.0)
    total: dict[str, float] = {}
    got: dict[tuple[str, float, float], float] = {}
    for code, k in kinds.items():
        works = WORKS.get(k["step"][:2], 1.0)
        for s in k["sensors"]:
            if not str(s["rate"]).isdigit() or int(s["rate"]) > 600:
                if str(s["rate"]).isdigit():
                    events += many.get((code, s["key"]), 0) * 365 * DAY / int(s["rate"])
                continue
            kind = shape(s["what"], s["unit"])
            year = many.get((code, s["key"]), 0) * 365 * DAY / int(s["rate"])
            rate = int(s["rate"])
            name = f"{kind}, {'1 and 2 s' if rate < 10 else '10 s' if rate == 10 else '60 s and slower'}"
            total[name] = total.get(name, 0) + year
            for factor in factors:
                rng = np.random.default_rng(zlib.crc32(f"{code}.{s['key']}".encode()))
                v = day(s, kind, works, factor, rng)
                for band in bands:
                    share = kept(v, band, 600 // int(s["rate"])) / len(v)
                    got[name, factor, band] = got.get((name, factor, band), 0) + share * year
    out = ["shape and rate,noise,deadband_percent,readings_a_year_read,readings_a_year_kept,share"]
    for factor in factors:
        for band in bands:
            for name in sorted(total):
                g = got[name, factor, band]
                out.append(f'"{name}",x{factor:g},{band * 100:g},{total[name]:.0f},{g:.0f},{g / total[name]:.3f}')
            g = sum(got[name, factor, band] for name in total) + events
            t = sum(total.values()) + events
            out.append(
                f'"all, events and slower readings kept whole",x{factor:g},{band * 100:g},{t:.0f},{g:.0f},{g / t:.3f}'
            )
    (ROOT / "storage-share.csv").write_text("\n".join(out) + "\n")


if __name__ == "__main__":
    main()
