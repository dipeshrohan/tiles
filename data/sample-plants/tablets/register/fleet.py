"""Each machine's history, its condition and what makes it differ from its twins, and what that does to its readings.

Invented for a plant that grew: until 2017 the site coated and packed tablets pressed elsewhere (the 2012 machines),
then lines 1 and 2 came, lines 4, 5, 7 and 8 in 2020, lines 3, 6 and 9 in 2023. A machine older than its type's life
was replaced. The same tag always gets the same history. `traits.txt` holds what is particular about a machine and
which readings it moves.

`own_range` places a machine's normal range inside its type's, by the sensor's rule in `types/*.txt`:

- wear: where the machine stands between new and due for overhaul (`wear-`: falls with wear)
- held: a controller holds it at the machine's own set value, set when it was started up (assumed); the more worn the
  machine, the further the value wanders
- load: how hard it works beside its twins (`work.py`), where that differs; else its own, assumed
- filter: its pressure drop when clean, by its flow, and where people change it
- range: a level or charge with its own switching points; place: where it stands, who and what is
  around it
- setting: from rest to a value people set on the machine; cycle: from rest or cold to what its controller holds
- same: on or off, counts of one or none, states: the same on every machine, on purpose
- work: not from here; a motor's current, from the power its machine draws (`work.py`)
- design: not from here; from the product, the room or the load (`duty.py`), then `wander`: two machines that make the
  same thing keep the same set points, yet neither holds its value in quite the same place, nor as closely (assumed)"""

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
MOTORS = ("current", "fan_current", "pump_current", "main_current", "comp_current", "process_current", "return_fan")
PHASES = ((0.45, 2012), (0.65, 2017), (0.85, 2020), (1.0, 2023))


# Machines and rooms that came out like a twin by chance (`checks.py`), and how often they were drawn again.
AGAIN: dict[str, int] = {
    "BF-04": 2,
    "DT-02": 5,
    "FS-02": 1,
    "L7-NIR": 1,
    "L7-VP1": 1,
    "L8-DV2": 1,
    "L9-DDS": 1,
    "L9-IPT": 1,
    "P2-CV2": 1,
    "P2-CV3": 2,
    "PH-09": 1,
    "RM-31": 1,
    "RM-41": 2,
    "RM-42": 1,
    "RM-45": 1,
    "RM-46": 1,
    "RM-49": 1,
    "RM-51": 1,
    "VS-10": 1,
    "VS-33": 1,
}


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
    again = AGAIN.get(str(what[0]), 0)
    words = "/".join(map(str, (*what, again) if again else what))
    return zlib.crc32(words.encode()) % 100_003 / 100_003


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


def pull(machine: str, code: str, index: int) -> float:
    """What a machine's traits do to the power it draws, from what they do to its motors' current."""
    known = traits().get(code, [])
    if not known:
        return 1.0
    strength = 1.0 if index < len(known) else 0.45 + 1.0 * chance(machine, "strength")
    found = [1 + (v - 1) * strength for key, how, v in known[index % len(known)][1] if how == "*" and key in MOTORS]
    return sum(found) / len(found) if found else 1.0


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


def wander(machine: str, key: str, h: History, low: float, high: float) -> tuple[float, float]:
    """A designed range as this machine keeps it: its middle up to a fifth of the width to either side, by its
    instrument and how it was set up; its width 0.8 to 1.4 times the design's, more with wear (assumed)."""
    middle = (low + high) / 2
    if low < 0 < high and abs(low + high) < 1e-6 * (high - low):  # a deviation stays around zero
        side = 0.0
    else:
        side = 0.4 * (chance(machine, key, "side") - 0.5) * (high - low)
    half = (high - low) / 2 * (0.8 + 0.4 * h.wear + 0.2 * chance(machine, key, "width"))
    least = middle + side - half
    return (max(least, 0.6 * low) if low > 0 else least), middle + side + half


def own_range(
    rule: str, machine: str, key: str, h: History, low: float, high: float, busy: float | None = None
) -> tuple[float, float]:
    """A machine's own part of its type's range, by what sets the value.

    `busy` is how hard it works, 0 for the least of its twins and 1 for the most (work.py), where that differs."""
    w, c, top = high - low, chance(machine, key), chance(machine, key, "top")
    even = low < 0 < high and abs(low + high) < 0.25 * w  # a deviation around zero
    idle = low == 0  # 0 is the machine standing or the tank empty: only the top is the machine's own
    wear = 1 - h.wear if rule == "wear-" else h.wear
    wear = min(1.0, max(0.0, wear + 0.16 * (c - 0.5)))  # each part wears in its own way
    loose = 0.35 + 0.4 * wear + 0.15 * top  # a worn valve, seal or sensor lets a value wander further
    work = c if busy is None else min(1.0, max(0.0, 0.7 * busy + 0.3 * c))
    if rule == "same" or w == 0:
        return low, high
    if even:
        k = 0.5 + 0.5 * wear
        return low * k, high * k
    if rule.startswith("wear"):
        if idle:
            return 0.0, high * (0.5 + 0.5 * wear)
        mid = low + w * (0.14 + 0.72 * wear)
        return max(low, mid - 0.14 * w), min(high, mid + 0.14 * w)
    if rule == "setting":  # from rest to a value people set on the machine itself
        return (0.0 if idle else low + 0.15 * w * c), high * (0.7 + 0.3 * top)
    if rule == "cycle":  # from rest, or from cold, to what the controller holds: the top is reached each time
        if low > 0 and high > 50 * low:  # a rinse: from the dirty water down to the clean
            return low * (1 + c), high * (0.6 + 0.4 * top)
        return (0.0 if idle else low + 0.15 * w * c), high * (1 - 0.01 * top)
    if rule == "filter":  # from what it drops when clean, by its flow, to where people change it
        return low + 0.35 * w * work, high - 0.25 * w * top
    if rule == "range":  # where it is filled, emptied or changed: each has its own switches and habits
        return (low if idle else low + 0.25 * w * c), high - 0.35 * w * top
    if rule == "place":  # an office's wireless point serves thirty people, a store's two
        loose = 0.3 + 0.5 * top
        c = c if not idle else 0.0
        return low + (1 - loose) * w * c, (high * (0.2 + 0.8 * top) if idle else low + ((1 - loose) * c + loose) * w)
    if idle:
        return 0.0, high * (0.5 + 0.5 * work)
    # Held by a controller at the machine's own set value, or moved by its load.
    low += (1 - loose) * w * work
    return low, low + loose * w
