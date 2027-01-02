"""The parts CI's Sample plants job runs side by side: the sample plants' test files, each of which
simulates a year, dealt out in turn.

python tests/sample_parts.py <part> <of>    # the part's files, from api/
"""

import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent


def files() -> list[str]:
    """Every sample plant test file (what the API job leaves out: `tests/test_sample_*.py`)."""
    return sorted(f"tests/{p.name}" for p in HERE.glob("test_sample_*.py"))


def part(number: int, of: int, names: list[str] | None = None) -> list[str]:
    """Part `number` (from 1) of `of`. Neighbours in the list, a plant's own tests and its models',
    say, go to different parts."""
    if not 1 <= number <= of:
        raise ValueError(f"part {number} of {of}")
    dealt = (files() if names is None else names)[number - 1 :: of]
    if not dealt:  # pytest without a file would run the whole suite
        raise ValueError(f"part {number} of {of} has no test files")
    return dealt


if __name__ == "__main__":
    print("\n".join(part(int(sys.argv[1]), int(sys.argv[2]))))
