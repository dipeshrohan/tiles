"""When two ways of writing a unit mean the same one (T2.11).

Units are stored as they were written, by a person or by the tag's source ("degC", "m3/h"), and never
converted. `same_unit` is only for comparing, so that the data-quality check and the tag suggestions don't
trip over spelling: a short table of spellings, and never two units of different size (bar and mbar, mW and
MW).
"""

import re
import unicodedata

# Spellings of one unit, as `_key` leaves them (no spaces or dots, lower case, ³ as 3): first the one kept.
SPELLINGS = (
    ("°c", "degc", "c", "celsius"),
    ("°f", "degf", "fahrenheit"),
    ("%", "percent", "pct"),
    ("%rh", "rh%", "%rf"),
    ("rpm", "1/min", "r/min", "rev/min", "u/min", "min-1"),
    ("m3/h", "m3/hr"),
    ("l/min", "lpm", "ltr/min"),
    ("km/h", "km/hr", "kmh", "kph"),
    ("s", "sec", "secs", "seconds"),
    ("min", "mins", "minutes"),
    ("h", "hr", "hrs", "hours"),
    ("μm", "um", "micron", "microns"),
    ("μs/cm", "us/cm"),
    ("Nm", "n-m", "newtonmetre", "newtonmeter"),
    ("a", "amp", "amps"),
    ("v", "volt", "volts"),
    ("kg", "kgs"),
)
KEYS = {s: names[0] for names in SPELLINGS for s in names}
# Case usually means nothing (Bar, BAR), except where it makes another unit: Nm and nm, mS and ms, mM and mm…
CASED = {"nm", "ms", "ns", "mm", "pa", "s", "g", "k", "t"}
# …and in the prefix: m is a thousandth, M a million.
MILLI_OR_MEGA = re.compile(r"m(w|pa|n|v|a|j|hz|bar|g|s|l|ω|ohm)")


def _key(unit: str) -> str:
    text = re.sub(r"[\s·⋅*]", "", unicodedata.normalize("NFKC", unit).replace("\u2212", "-"))
    text = re.sub(r"(?<=[^\W\d])\.(?=[^\W\d]|$)", "", text)  # N.m; not 0.1 mm
    folded = text.casefold()
    if folded in CASED:
        folded = text
    elif text.startswith("M") and MILLI_OR_MEGA.match(folded):
        folded = "M" + folded[1:]
    return KEYS.get(folded, folded)


def same_unit(a: str, b: str) -> bool:
    """Whether two texts name the same unit: letter for letter, or spelled another way (degC and °C)."""
    return _key(a) == _key(b)
