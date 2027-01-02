"""Each machine's history, its condition and what makes it differ from its twins, and what that does to its readings.

Invented for a plant that grew: until 2017 the site coated and packed tablets pressed elsewhere (the 2012 machines),
then lines 1 and 2 came, lines 4, 5, 7 and 8 in 2020, lines 3, 6 and 9 in 2023. A machine older than its type's life
was replaced. The same tag always gets the same history. `traits.txt` holds what is particular about a machine and
which readings it moves.

`own_range` places a machine's normal range inside its type's, by the sensor's rule in `types/*.txt`:

- wear: where the machine stands between new and due for overhaul (`wear-`: falls with wear)
- load: how hard it works, filter: its clean pressure drop and when it is changed, held: a value a controller holds,
  with the instrument's own offset, range: a level or charge with its own switching points, place: where it stands
- same: on or off, counts of one or none, states: the same on every machine, on purpose
- design: not from here; from the product, the room or the load (`duty.py`)"""

import re
import zlib
from dataclasses import dataclass
from functools import cache
from pathlib import Path

ROOT = Path(__file__).resolve().parent
START = 2025 + 9 / 12  # October 2025: the year begins
LINE_YEAR = {1: 2017, 2: 2017, 3: 2023, 4: 2020, 5: 2020, 6: 2023, 7: 2020, 8: 2020, 9: 2023}
PAN_YEAR = {1: 2012, 2: 2012, 3: 2020, 4: 2020, 5: 2023}
PACK_YEAR = {1: 2012, 2: 2012, 3: 2012, 4: 2012, 5: 2020, 6: 2020, 7: 2020, 8: 2023, 9: 2023}
PHASES = ((0.45, 2012), (0.65, 2017), (0.85, 2020), (1.0, 2023))


@dataclass(frozen=True)
class History:
    built: int
    site_since: int
    overhauled: str  # YYYY-MM
    wear: float  # 0 new or just overhauled, 1 due
    condition: str
    differs: str
    strength: float
    effects: tuple[tuple[str, str, float], ...]  # key, * or +, number


def chance(*what: object) -> float:
    """0 to 1, always the same for the same words."""
    return zlib.crc32("/".join(map(str, what)).encode()) % 100_003 / 100_003


@cache
def traits() -> dict[str, list[tuple[str, tuple[tuple[str, str, float], ...]]]]:
    out: dict[str, list[tuple[str, tuple[tuple[str, str, float], ...]]]] = {}
    for n, line in enumerate((ROOT / "traits.txt").read_text().splitlines(), 1):
        if not line.strip() or line.startswith("#"):
            continue
        code, text, moves = (x.strip() for x in line.split("|"))
        effects = []
        for move in moves.split(";"):
            found = re.fullmatch(r"(\w+)([*+-])(\d+(?:\.\d+)?)", move.strip())
            if not found:
                raise SystemExit(f"traits.txt:{n}: {move}")
            key, sign, value = found[1], found[2], float(found[3])
            effects.append((key, "*", value) if sign == "*" else (key, "+", -value if sign == "-" else value))
        out.setdefault(code, []).append((text, tuple(effects)))
    return out


def phase(machine: str, index: int, count: int) -> int:
    if re.match(r"L\d-", machine):
        return LINE_YEAR[int(machine[1])]
    if re.match(r"P\d-", machine):
        return PACK_YEAR[int(machine[1])]
    if machine.startswith("PR-"):
        return PACK_YEAR[int(machine[-1])]
    if re.match(r"(CP|CS|TH)-", machine):
        return PAN_YEAR[int(machine[-1])]
    number = int(machine.split("-")[-1]) if machine.split("-")[-1].isdigit() else 0
    if machine.startswith(("DC-", "PH-")) and number <= 9:
        return LINE_YEAR[number]
    if machine.startswith("AHU-"):  # rooms.py: a unit for each line, coating room and packing room
        return LINE_YEAR.get(number - 1) or PAN_YEAR.get(number - 10) or PACK_YEAR.get(number - 20) or 2012
    if machine.startswith("EM-"):  # balances.py: lines, packing lines and pans first
        return LINE_YEAR.get(number) or PACK_YEAR.get(number - 9) or PAN_YEAR.get(number - 18) or 2012
    return next(y for share, y in PHASES if (index + 0.5) / count <= share)


def history(machine: str, code: str, index: int, count: int, life: float, overhaul: float) -> History:
    since = built = phase(machine, index, count)
    while START - built > life:  # replaced, a year or two around its life's end
        built += max(1, round(life + chance(machine, "late") * 2 - 1))
    built = min(built, 2025)
    age = max(START - built, 0.2)
    gone = min(overhaul * (0.05 + 0.9 * chance(machine, "overhaul")), age)
    at = START - gone
    wear = min(1.0, 0.55 * gone / overhaul + 0.3 * min(age / life, 1) + 0.2 * chance(machine, "wear"))
    known = traits().get(code, [])
    text, effects, strength = "", (), 1.0
    if known:
        text, effects = known[index % len(known)]
        turn = index // len(known)
        if turn:
            strength = 0.45 + 1.0 * chance(machine, "strength")
    return History(
        built,
        since,
        f"{int(at)}-{int(at % 1 * 12) + 1:02}",
        round(wear, 2),
        "good" if wear < 0.35 else "fair" if wear < 0.7 else "worn",
        text,
        strength,
        effects,
    )


def told(h: History) -> str:
    """What is particular to the machine, in numbers."""
    return "; ".join(
        f"{key} {(value - 1) * h.strength * 100:+.1f} %" if how == "*" else f"{key} {value * h.strength:+.3g}"
        for key, how, value in h.effects
    )


def moved(h: History, key: str, low: float, high: float) -> tuple[float, float]:
    """A range after what is particular to the machine."""
    for name, how, value in h.effects:
        if name != key:
            continue
        if how == "*":
            k = 1 + (value - 1) * h.strength
            low, high = (low * k, high * k) if low >= 0 else (low * k if low < 0 else low, high * k)
        else:
            low, high = low + value * h.strength, high + value * h.strength
    return low, high


def own_range(rule: str, machine: str, key: str, h: History, low: float, high: float) -> tuple[float, float]:
    w, c = high - low, chance(machine, key)
    even = low < 0 < high and abs(low + high) < 0.25 * w  # a deviation around zero
    idle = low == 0  # 0 is the machine standing or the tank empty: only the top is the machine's own
    down = rule == "wear-"
    wear = 1 - h.wear if down else h.wear
    wear = min(1.0, max(0.0, wear + 0.16 * (c - 0.5)))  # each part wears in its own way
    if rule == "same" or w == 0:
        return low, high
    if even:
        k = 0.6 + 0.4 * wear if rule == "wear" else 0.82 + 0.18 * c
        return low * k, high * k
    if rule.startswith("wear"):
        if idle:
            return 0.0, high * (0.5 + 0.5 * wear)
        mid = low + w * (0.14 + 0.72 * wear)
        return max(low, mid - 0.14 * w), min(high, mid + 0.14 * w)
    if rule == "load":
        if idle:
            return 0.0, high * (0.75 + 0.25 * c)
        mid = low + w * (0.34 + 0.32 * c)
        return max(low, mid - 0.34 * w), min(high, mid + 0.34 * w)
    if rule == "cycle":  # from rest, or from cold, to what the controller holds: the top is reached each time
        if low > 0 and high > 50 * low:  # a rinse: from the dirty water down to the clean
            return low * (1 + c), high * (0.9 + 0.1 * chance(machine, key, "top"))
        return (0.0 if idle else low + 0.05 * w * c), high * (1 - 0.01 * chance(machine, key, "top"))
    if rule == "filter":
        return low + 0.35 * w * c, high - 0.25 * w * chance(machine, key, "change")
    if rule == "range":
        return (low if idle else low + 0.08 * w * c), high - 0.08 * w * chance(machine, key, "top")
    if idle:
        return 0.0, high * (0.9 + 0.1 * c)
    shift = (0.24 if rule == "place" else 0.16) * (c - 0.5) * w
    edge = 0.12 if rule == "place" else 0.08
    return low + edge * w + shift, high - edge * w + shift
