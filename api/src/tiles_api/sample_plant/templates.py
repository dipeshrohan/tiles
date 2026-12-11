"""Detector templates re-run on a sample plant's year (T13.02, T7.02's method).

A template is keyed on the kind of machine (the plant model's `kind`), the measure and the unit of the
signal it watches, and names the downtime codes it should warn of. Applied as the API applies it
(`api_detector_templates.py`): on every machine of that kind in the plant model, the Signal node it
watches (`watched`, by measure and unit), the tag's latest readings, as many as the settings allow,
replayed with each setting and scored against that machine's unplanned stops of the codes by its
asset (the MES's export, with the codes' older names); the best setting is the machine's detector.

T7.02 tunes each machine on its own stops, so one machine is never judged on its own. Here the
machines' detectors are also pooled, like machines on one failure mode, and judged by the few-events
rule (T13.01) against the failure-mode backtest's target for the same code: 5 stops or more, else
"not judged". The settings are chosen on the history they are scored on, as T7.02 chooses them, so
the pooled verdict is in-sample: the failure-mode backtests (`backtests/`) are the held-out check.

Each plant's templates are its failure-mode plans (`<plant>/failure_backtest.py`): the same machines'
kind, the same signal's measure and unit, the same code. `tiles-sample-plant templates <plant>`
writes data/sample-plants/<plant>/templates/.
"""

import json
from collections.abc import Callable, Sequence
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from tiles_api import backtest, coverage
from tiles_api.api_detector_templates import _same, watched
from tiles_api.backtest import MIN_EVENTS, Event, Outcome
from tiles_api.detection import Config, Direction
from tiles_api.ontology import Graph
from tiles_api.quality import duration
from tiles_api.sample_plant import failure_backtest as fb
from tiles_api.sample_plant.failure_backtest import Plan, Pooled, Readings, Target

# T7.02's default grid (api_detector_templates.Grid), in the plan's direction.
WINDOW, K, PERSIST = (200,), (3.0, 4.0, 5.0), (3,)


@dataclass(frozen=True)
class Template:
    name: str
    machine_kind: str
    measure: str
    unit: str
    codes: tuple[str, ...]
    direction: Direction
    target: Target
    title: str

    @property
    def settings(self) -> list[Config]:
        return backtest.settings(WINDOW, K, PERSIST, (self.direction,))


@dataclass
class Machine:
    asset: str
    tag: str | None  # None: no signal of the measure and unit
    readings: int
    outcome: Outcome | None  # the setting chosen, scored; None: nothing to replay


@dataclass
class Applied:
    template: Template
    machines: list[Machine]

    @property
    def pooled(self) -> Pooled:
        """Each machine's own detector, pooled (their settings may differ)."""
        outs = [m.outcome for m in self.machines if m.outcome is not None]
        return Pooled(outs[0].config if outs else self.template.settings[0], outs)


def graph(data: Path) -> Graph:
    plant = json.loads((data / "plant" / "ontology.json").read_text())
    return {
        "nodes": {n["id"]: n for n in plant["nodes"]},
        "edges": {e["id"]: e for e in plant["edges"]},
    }


def template(plan: Plan, g: Graph) -> Template:
    """The template a failure-mode plan stands for: its machines' kind, its signal's measure and unit."""
    first = plan.machines[0]
    tag = fb.tags_for(plan, first)[0]
    node = next(n for n in g["nodes"].values() if n["type"] == "Signal" and n["props"].get("tag") == tag)
    asset = next(m for m in g["nodes"] if g["nodes"][m]["type"] == "Machine" and coverage.asset_of(g, m) == first.asset)
    direction: Direction = plan.settings[0].direction
    return Template(
        plan.key,
        str(g["nodes"][asset]["props"]["kind"]),
        str(node["props"]["measure"]),
        str(node["props"]["unit"]),
        (plan.code, *plan.site.old_codes.get(plan.code, ())),
        direction,
        plan.target,
        plan.title,
    )


def apply(t: Template, g: Graph, source: Readings, stops: Callable[[str, tuple[str, ...]], list[Event]]) -> Applied:
    index = coverage.Index(g)
    machines = sorted(
        (m for m, n in g["nodes"].items() if n["type"] == "Machine" and _same(n["props"].get("kind"), t.machine_kind)),
        key=lambda m: coverage.asset_of(g, m),
    )
    configs = t.settings
    most = backtest.max_readings(configs)
    out: list[Machine] = []
    for m in machines:
        asset = coverage.asset_of(g, m)
        node = watched(g, index, m, t.measure, t.unit)
        tag = None if node is None else str(g["nodes"][node]["props"].get("tag"))
        if tag is None or tag not in source or not source[tag][0]:
            out.append(Machine(asset, tag, 0, None))
            continue
        ts, vs = source[tag]
        ts, vs = ts[-most:], vs[-most:]  # its latest readings, as many as the settings allow
        at = [datetime.fromtimestamp(x, UTC) for x in ts]
        events = stops(asset, t.codes)
        outcomes = backtest.replay(at, list(vs), events, configs, fb.HORIZON)
        scored = any(o.events for o in outcomes)
        # With no stop to score against, each setting's first value, as T7.02 does.
        chosen = backtest.ranked(outcomes)[0] if scored else outcomes[0]
        out.append(Machine(asset, tag, len(ts), chosen))
    return Applied(t, out)


def verdict(a: Applied) -> str:
    """The pooled verdict, as the command prints it."""
    return fb.RESULT[a.pooled.verdict(a.template.target)]


def _row(m: Machine) -> str:
    o = m.outcome
    if m.tag is None:
        return f"| {m.asset} | - | - | - | no signal of the measure in this unit | - | - |"
    if o is None:
        return f"| {m.asset} | `{m.tag}` | 0 | - | no readings | - | - |"
    stops = len(o.events)
    recall = backtest.recall_text(o.caught, stops) if stops else "-"
    return (
        f"| {m.asset} | `{m.tag}` | {m.readings:,} | {backtest.setting(o.config)} | {recall} |"
        f" {o.false_per_day or 0:.3f} | {stops} |"
    )


def report(a: Applied, data: str) -> str:
    t, p = a.template, a.pooled
    v = p.verdict(t.target)
    shown = {
        "beats": "beats its target",
        "misses": "misses its target",
        "not judged": f"not judged: {p.events} of {MIN_EVENTS} stops",
    }[v]
    lines = [
        f"# Detector template: {t.title}",
        "",
        f"- **Data:** {data}",
        f"- **Template:** `{t.name}`: machines of kind `{t.machine_kind}`, the signal measuring `{t.measure}`"
        f" in {t.unit}, warning of {', '.join(f'`{c}`' for c in t.codes)}",
        f"- **Settings tried:** window {WINDOW[0]}, k {', '.join(f'{k:g}' for k in K)}, persist {PERSIST[0]},"
        f" {t.direction} (T7.02's grid), each machine's best on its own history",
        f"- **Warning horizon:** {duration(fb.HORIZON.total_seconds())} before a stop",
        f"- **Target (the failure-mode backtest's):** recall at least {t.target.recall:.0%}, at most"
        f" {t.target.false_per_day} false warnings a day per machine, a median warning time of at least"
        f" {duration(t.target.warning_hours * 3600)}",
        f"- **Pooled over the machines:** recall {backtest.recall_text(p.caught, p.events)},"
        f" {p.false_per_day:.3f} false a day, median warning time {duration(p.median_hours * 3600)}: {shown}"
        " (in-sample: each setting was chosen on the history it is scored on)",
        "",
        "| Machine | Tag | Readings | Setting chosen | Recall | False per day | Stops |",
        "|---|---|--:|---|--:|--:|--:|",
        *(_row(m) for m in a.machines),
        "",
    ]
    return "\n".join(lines)


def summary(applied: Sequence[Applied]) -> dict[str, Any]:
    out: dict[str, Any] = {}
    for a in applied:
        t, p = a.template, a.pooled
        out[t.name] = {
            "machine_kind": t.machine_kind,
            "measure": t.measure,
            "unit": t.unit,
            "codes": list(t.codes),
            "machines": {
                m.asset: None
                if m.outcome is None
                else {"tag": m.tag, "setting": m.outcome.config.as_json(), "stops": len(m.outcome.events)}
                for m in a.machines
            },
            "stops": p.events,
            "recall": p.recall,
            "recall_interval": None if p.interval is None else [round(x, 4) for x in p.interval],
            "verdict": p.verdict(t.target),
        }
    return out


def files(applied: Sequence[Applied], data: str) -> dict[str, str]:
    made = {f"{a.template.name}.md": report(a, data) for a in applied}
    made["summary.json"] = json.dumps(summary(applied), indent=2) + "\n"
    return made


def write(root: Path, made: dict[str, str]) -> None:
    out = root / "templates"
    out.mkdir(exist_ok=True)
    for name, text in made.items():
        (out / name).write_text(text)


def tags(ts: Sequence[Template], g: Graph) -> set[str]:
    """The tags the templates watch, on every machine of their kinds."""
    index = coverage.Index(g)
    wanted: set[str] = set()
    for t in ts:
        for m, n in g["nodes"].items():
            if n["type"] == "Machine" and _same(n["props"].get("kind"), t.machine_kind):
                node = watched(g, index, m, t.measure, t.unit)
                if node is not None:
                    wanted.add(str(g["nodes"][node]["props"].get("tag")))
    return wanted


def run(plans: Sequence[Plan], readings: Callable[[set[str]], Readings], root: Path) -> list[Applied]:
    """Every plan's template applied to the plant's year."""
    g = graph(root)
    ts = [template(p, g) for p in plans]
    wanted = tags(ts, g)
    source = readings(wanted)
    old = plans[0].site.old_codes if plans else {}

    def stops(asset: str, codes: tuple[str, ...]) -> list[Event]:
        return [e for c in codes[:1] for e in fb.mes_events(root, asset, c, old)]

    return [apply(t, g, source, stops) for t in ts]


__all__ = ["Applied", "Template", "apply", "files", "run", "write"]
