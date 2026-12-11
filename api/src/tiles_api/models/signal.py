"""A signal's window median (T13.02): what a detector watches for a failure mode that has no
physics model yet, as on the battery and graphene sample plants, whose failure-mode backtests watch
the signal each mode shows in (`sample_plant/<plant>/failure_backtest.py`). A binding runs it on
hourly windows, so the detector sees one steady value an hour however often the signal is read: a
reading a minute while a coater runs, a burr height per slit roll, a tension per cell.

It has no parameters and no browser twin: the browser never runs it.
"""

import statistics
from collections.abc import Mapping, Sequence
from typing import ClassVar

from tiles_api.models.registry import ModelSpec, Port, register


@register
class SignalMedian:
    spec: ClassVar[ModelSpec] = ModelSpec(
        key="signal-median",
        version="1.0.0",
        name="Signal median",
        kind="virtual-sensor",
        description=(
            "The window's median of one signal, for a detector to watch where a failure mode shows in a "
            "signal and no physics model of it exists yet."
        ),
        inputs=(Port("signal", "", "the signal the failure mode shows in"),),
        outputs=(Port("median", "", "the window's median of the signal", per="window"),),
    )

    def run(self, inputs: Mapping[str, Sequence[float]], params: Mapping[str, float]) -> dict[str, list[float | None]]:
        values = inputs["signal"]
        return {"median": [statistics.median(values) if values else None]}
