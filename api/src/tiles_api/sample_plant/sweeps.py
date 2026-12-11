"""Recommendation sweeps on a sample plant's history (T13.02, T11.02's method).

A recommendation sweeps a design model's settable parameters, within an engineer's limits, over the
line's state (`recommend.sweep`). Here the state is taken from the held-out half of the plant's own
history, as a recommendation would have found it then: the half's median state, and the states the
model expected the worst from. Each row says what the sweep would have proposed and what the model
expects of it, or that nothing inside the limits does better. A sweep has no stops to count, so it
gives no verdict: the model it sweeps was judged by its fit (`process-model/report.md`), and only a
model that meets its target is swept.
"""

from collections.abc import Mapping, Sequence
from dataclasses import dataclass

from tiles_api import recommend
from tiles_api.models.registry import Model
from tiles_api.recommend import Limit, NoBetter


@dataclass(frozen=True)
class State:
    label: str  # where it was found, e.g. a run's id
    values: dict[str, float]


@dataclass(frozen=True)
class Row:
    state: State
    now: float
    proposal: dict[str, float] | None  # None: nothing inside the limits does better
    proposed: float | None


def run(model: Model, objective: str, limits: Mapping[str, Limit], states: Sequence[State], steps: int) -> list[Row]:
    rows = []
    for s in states:
        try:
            got = recommend.sweep(model, s.values, limits, objective, steps)
        except NoBetter as e:
            rows.append(Row(s, e.now, None, None))
            continue
        now, after = got.now[objective], got.proposed[objective]
        if now is None or after is None:  # recommend.sweep refuses a model with no objective at a state
            raise ValueError(f"{model.spec.key} gives no {objective} at {s.label}")
        rows.append(Row(s, now, got.proposal, after))
    return rows


def report(
    title: str,
    data: str,
    model: Model,
    objective: str,
    unit: str,
    limits: Mapping[str, Limit],
    why: str,
    rows: Sequence[Row],
    fmt: Mapping[str, str],
) -> str:
    """The sweeps as Markdown; `fmt` gives each parameter's format (".1f")."""
    spec = model.spec
    names = list(fmt)

    def value(p: str, v: float) -> str:
        return f"{v:{fmt[p]}}"

    lines = [
        f"# Recommendation sweeps: {title}",
        "",
        f"- **Data:** {data}",
        f"- **Model:** `{spec.key}` {spec.version}, lowering `{objective}` ({unit})",
        "- **Settable:** "
        + ", ".join(f"`{p}` from {value(p, lim.min)} to {value(p, lim.max)}" for p, lim in limits.items())
        + f" ({why})",
        "- **States:** from April to September, the half the model was judged on",
        "",
        "| State | " + " | ".join(f"`{p}`" for p in names) + f" | Now ({unit}) | Proposal | Expected ({unit}) |",
        "|---|" + "--:|" * len(names) + "--:|---|--:|",
    ]
    for r in rows:
        proposal = (
            "no better inside the limits"
            if r.proposal is None
            else ", ".join(f"`{p}` {value(p, v)}" for p, v in r.proposal.items())
        )
        after = "-" if r.proposed is None else f"{r.proposed:.1f}"
        cells = " | ".join(value(p, r.state.values[p]) for p in names)
        lines.append(f"| {r.state.label} | {cells} | {r.now:.1f} | {proposal} | {after} |")
    return "\n".join(lines) + "\n"
