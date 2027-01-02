"""Builds the tablet factory's equipment and sensor register: `python3 build.py [--check]`.

Reads `types/*.txt` (each machine type and its sensors), `machines.txt` (the machines of each type) and
`sources/*.csv` (what was read, where), refuses a claim its sources don't bear, and writes `equipment.csv`,
`sensors.csv` and `totals.json`. Nothing here simulates anything. Standard library only."""

import csv
import io
import json
import re
import sys
from collections import Counter
from pathlib import Path

import balances
import design

ROOT = Path(__file__).resolve().parent
PREFIX = {
    "tab-hvac-water": "H", "utilities": "U", "tab-lab": "L", "tab-packaging": "P", "tab-granulation": "G",
    "tab-compression": "C", "tab-capacity": "V", "tab-continuous": "K", "tab-extra": "E",
}  # fmt: skip
BASIS = {"S": "stated", "D": "derived", "A": "assumed", "-": ""}
YEAR_S = 365 * 86400  # October 2025 to September 2026


def sources() -> dict[str, dict[str, str]]:
    out = {}
    for path in sorted((ROOT / "sources").glob("*.csv")):
        for i, row in enumerate(csv.DictReader(path.open()), 1):
            out[f"{PREFIX[path.stem]}{i}"] = row
    return out


def numbers(row: dict[str, str]) -> set[float]:
    """The numbers a source row gives: its columns, and those in the quoted words."""
    text = " ".join(
        row.get(k) or ""
        for k in ("normal_low", "normal_high", "limit_low", "limit_high", "read_interval_s", "value_low", "value_high")
    )
    quote = (row["what_source_says"]).replace("−", "-").replace("–", " ").replace(",", "")
    return {abs(float(x)) for x in re.findall(r"\d+(?:\.\d+)?", text + " " + quote)}


def pair(text: str) -> tuple[str, str]:
    low, high = text.split("..")
    return low.strip(), high.strip()


def types() -> dict[str, dict]:
    out: dict[str, dict] = {}
    current: dict = {}
    for path in sorted((ROOT / "types").glob("*.txt")):
        for n, line in enumerate(path.read_text().splitlines(), 1):
            where = f"{path.name}:{n}"
            if not line.strip() or line.startswith("#"):
                continue
            if line.startswith("@"):
                code, name, step = (x.strip() for x in line[1:].split("|"))
                if code in out:
                    raise SystemExit(f"{where}: {code} twice")
                current = out[code] = {"name": name, "step": step, "sensors": []}
                continue
            parts = [x.strip() for x in line.split("|")]
            if len(parts) != 9:
                raise SystemExit(f"{where}: {len(parts)} fields, not 9")
            key, what, unit, normal, limits, rate, basis, src, note = parts
            if len(basis) != 3 or set(basis) - set(BASIS):
                raise SystemExit(f"{where}: basis {basis}")
            if any(s["key"] == key for s in current["sensors"]):
                raise SystemExit(f"{where}: {key} twice")
            current["sensors"].append(
                {"where": where, "key": key, "what": what, "unit": unit, "normal": pair(normal), "limits": pair(limits),
                 "rate": rate, "basis": basis, "sources": [s for s in src.split(",") if s], "note": note}
            )  # fmt: skip
    return out


def problems(kinds: dict[str, dict], src: dict[str, dict[str, str]]) -> list[str]:
    """Claims that their sources don't bear."""
    out = []
    for kind in kinds.values():
        for s in kind["sensors"]:
            for ref in s["sources"]:
                if ref not in src:
                    out.append(f"{s['where']}: no source {ref}")
            cited = [src[r] for r in s["sources"] if r in src]
            # A number the source row itself worked out can only be "derived" here.
            found = set().union(*(numbers(r) for r in cited if r["confidence"] != "derived"))
            for part, values, basis in zip(
                ("normal", "limits", "rate"), (s["normal"], s["limits"], (s["rate"], "")), s["basis"], strict=True
            ):
                given = [v for v in values if v]
                if basis in "SD" and not cited:
                    out.append(f"{s['where']}: {part} {BASIS[basis]} without a source")
                if basis == "-" and given and not (part == "normal") and given != [""]:
                    out.append(f"{s['where']}: {part} given without a basis")
                if basis != "-" and not given:
                    out.append(f"{s['where']}: {part} has a basis and no value")
                if basis == "S":
                    for v in given:
                        if re.fullmatch(r"-?\d+(\.\d+)?", v) and abs(float(v)) not in found:
                            out.append(f"{s['where']}: {part} {v} isn't in {','.join(s['sources'])}")
            low, high = s["normal"]
            if low and high and float(low) > float(high):
                out.append(f"{s['where']}: normal range upside down")
            for v, lim, sign in ((low, s["limits"][0], 1), (high, s["limits"][1], -1)):
                if v and lim and sign * (float(v) - float(lim)) < 0:
                    out.append(f"{s['where']}: normal {v} is past the limit {lim}")
    return out


def expand(pattern: str) -> list[str]:
    """`L{1-2}-FD{1-6}`: L1-FD1 to L2-FD6."""
    found = re.search(r"\{(\d+)-(\d+)\}", pattern)
    if not found:
        return [pattern]
    low, high = found.groups()
    return [
        tag
        for n in range(int(low), int(high) + 1)
        for tag in expand(pattern[: found.start()] + str(n).zfill(len(low)) + pattern[found.end() :])
    ]


def own_range(machine: str, key: str) -> tuple[str, str] | None:
    """A feeder's own flow, from the medicines' formulas (`design.py`)."""
    found = re.fullmatch(r"L(\d)-FD(\d)", machine)
    if not found or key not in ("flow", "setpoint"):
        return None
    line, n = int(found[1]), int(found[2]) - 1
    route, feeders = ("direct", design.DIRECT) if line <= 2 else ("wet", design.WET)
    kg = design.flows(route, feeders[n])
    return f"{min(kg) * 0.97:.4g}", f"{max(kg) * 1.03:.4g}"


def machines(kinds: dict[str, dict]) -> tuple[list[dict[str, str]], dict[str, float]]:
    """The machines, and how often each thing that is recorded per event happens (a year, per machine)."""
    out, events = [], {}
    for n, line in enumerate((ROOT / "machines.txt").read_text().splitlines(), 1):
        if not line.strip() or line.startswith("#"):
            continue
        parts = [x.strip() for x in line.split("|")]
        if parts[0] == "event":  # event | TYPE | what | times a year per machine | why
            events[f"{parts[1]}:{parts[2]}"] = float(parts[3])
            continue
        code, names, place, why = parts
        if code not in kinds:
            raise SystemExit(f"machines.txt:{n}: no type {code}")
        for entry in names.split(";"):
            pattern, _, label = entry.strip().partition("=")
            for tag in expand(pattern):
                out.append({"machine": tag, "type": code, "what": label.strip() or kinds[code]["name"],
                            "step": kinds[code]["step"], "place": place, "why_this_many": why})  # fmt: skip
    return out, events


def csv_text(rows: list[dict]) -> str:
    buffer = io.StringIO()
    writer = csv.DictWriter(buffer, list(rows[0]), lineterminator="\n")
    writer.writeheader()
    writer.writerows(rows)
    return buffer.getvalue()


def build() -> dict[str, str]:
    src, kinds = sources(), types()
    found = problems(kinds, src)
    plant, events = machines(kinds)
    tags = Counter(m["machine"] for m in plant)
    found += [f"machines.txt: {t} twice" for t, c in tags.items() if c > 1]
    found += [f"types: {code} has no machine" for code in kinds if code not in {m["type"] for m in plant}]
    sensors, basis, rows, by_rate = [], Counter(), Counter(), Counter()
    for m in plant:
        for s in kinds[m["type"]]["sensors"]:
            own = own_range(m["machine"], s["key"])
            normal, basis3 = (own, "D" + s["basis"][1:]) if own else (s["normal"], s["basis"])
            if s["rate"].startswith("e:"):
                key = f"{m['type']}:{s['rate'][2:]}"
                if key not in events:
                    found.append(f"{s['where']}: how often {key} happens isn't given")
                n = round(events.get(key, 0))
                minute = n
                every = f"each {s['rate'][2:]}"
            else:
                n, minute, every = YEAR_S // int(s["rate"]), YEAR_S // max(60, int(s["rate"])), s["rate"]
            rows["own_rate"] += n
            by_rate[every if not every.startswith("each") else "event"] += n
            rows["a_minute_at_most"] += minute
            rows[f"sensors_{'event' if every.startswith('each') else every + '_s'}"] += 1
            for part, b in zip(("normal", "limits", "rate"), basis3, strict=True):
                if b != "-":
                    basis[part, BASIS[b]] += 1
            sensors.append(
                {"tag": f"{m['machine'].lower().replace('-', '')}.{s['key']}", "machine": m["machine"],
                 "step": m["step"], "what": s["what"], "unit": s["unit"],
                 "normal_low": normal[0], "normal_high": normal[1],
                 "limit_low": s["limits"][0], "limit_high": s["limits"][1], "read_every_s": every,
                 "normal_basis": BASIS[basis3[0]], "limits_basis": BASIS[basis3[1]],
                 "rate_basis": BASIS[basis3[2]], "sources": " ".join(s["sources"]),
                 "readings_a_year": n, "note": s["note"]}
            )  # fmt: skip
    if found:
        raise SystemExit("\n".join(found))
    kinds_basis: Counter = Counter()
    for k in kinds.values():
        for s in k["sensors"]:
            for part, b in zip(("normal", "limits", "rate"), s["basis"], strict=True):
                if b != "-":
                    kinds_basis[part, BASIS[b]] += 1
    share = lambda c, part: {  # noqa: E731
        b: round(c[part, b] / (sum(v for (p, _), v in c.items() if p == part) or 1), 3)
        for b in ("stated", "derived", "assumed")
    }
    totals = {
        "machines": len(plant), "machine_types": len(kinds), "sensors": len(sensors),
        "sensor_definitions": sum(len(k["sensors"]) for k in kinds.values()),
        "sensors_with_a_source": sum(bool(s["sources"]) for s in sensors),
        "sources": len(src), "source_pages": len({r["url"] for r in src.values()}),
        "readings_a_year_at_own_rate": rows["own_rate"],
        "readings_a_year_by_read_rate_s": dict(by_rate.most_common()),
        "readings_a_year_at_most_one_a_minute": rows["a_minute_at_most"],
        "sensors_by_rate": {k[8:]: v for k, v in sorted(rows.items()) if k.startswith("sensors_")},
        "basis_of_each_sensor": {p: share(basis, p) for p in ("normal", "limits", "rate")},
        "basis_of_each_sensor_definition": {p: share(kinds_basis, p) for p in ("normal", "limits", "rate")},
        "machines_by_step": dict(sorted(Counter(m["step"] for m in plant).items())),
        "sensors_by_step": dict(sorted(Counter(s["step"] for s in sensors).items())),
    }  # fmt: skip
    return {
        "balances.csv": csv_text(balances.balances()),
        "capacity.csv": csv_text(design.capacity()),
        "equipment.csv": csv_text(plant),
        "sensors.csv": csv_text(sensors),
        "totals.json": json.dumps(totals, indent=2) + "\n",
    }


def main() -> None:
    stale = []
    for name, text in build().items():
        path = ROOT / name
        if "--check" in sys.argv:
            if not path.exists() or path.read_text() != text:
                stale.append(name)
        else:
            path.write_text(text)
    if stale:
        raise SystemExit(f"stale: {', '.join(stale)}; run python3 build.py")
    print((ROOT / "totals.json").read_text())


if __name__ == "__main__":
    main()
