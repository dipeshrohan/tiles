"""The tablets plant's register (#702) is what its sources make, and its checks find only the faults planted in it."""

import subprocess
import sys
from pathlib import Path

import pytest

REGISTER = Path(__file__).resolve().parents[2] / "data" / "sample-plants" / "tablets" / "register"


@pytest.mark.parametrize("script", [["build.py", "--check"], ["checks.py"], ["storage_mix.py", "--check"]])
def test_register(script: list[str]) -> None:
    done = subprocess.run(  # noqa: S603
        [sys.executable, *script], cwd=REGISTER, capture_output=True, text=True, timeout=600
    )
    assert done.returncode == 0, (done.stdout + done.stderr)[-4000:]
