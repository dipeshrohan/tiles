"""Failure-mode backtests on a sample plant's year (T8.02 to T8.04's method, T13.02 on each plant).

Each plan runs a model as a binding would (models/runner.py): its inputs joined on the first one's
clock, the others' latest reading at most `align_s` before, cut into hourly windows; the window
output a detector watches is replayed through the backtest (backtest.py) with each setting, on
each machine the plan watches, and scored against that machine's unplanned stops of the mode's code
in the MES's export (what a partner hands over, with its errors, and the code's older names). The
setting is chosen on the months before the plant's split and then judged on the whole year and,
apart, on the months after it, which it never saw.

The verdict follows the few-events rule (T13.01, backtest.verdict): the stops are pooled across the
plan's machines, like machines (one kind of machine in the plant model, on one failure mode's code),
and a period with fewer than 5 of them is "not judged". The model's verdict is the year's; a held-out
half with 5 stops or more that misses makes it miss, and one with fewer is shown, not judged.
A plant whose history goes back further (`Earlier`, die casting's) judges both years: the history
decides, on the stops of both, unless a held-out period judged on its own misses (the year's second
half, or the earlier year, which no setting was chosen on). Each year is replayed on its own.

Each plant gives its plans and the historian's readings (`readings`): its own module
(`sample_plant/<plant>/failure_backtest.py`) says which modes, signals and machines, chosen from
its own files. `tiles-sample-plant backtest <plant>` writes the reports to
data/sample-plants/<plant>/backtests/; each plant's test checks they are current and each verdict.
"""

import bisect
import csv
import io
import json
import statistics
from array import array
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any
from zoneinfo import ZoneInfo

from tiles_api import backtest
from tiles_api.backtest import MIN_EVENTS, Event, Outcome, Verdict
from tiles_api.detection import Config
from tiles_api.models import runner
from tiles_api.models.registry import Model, evaluate
from tiles_api.quality import duration, percent

WINDOW_S = 3600.0  # hourly windows
# A warning counts for a stop up to two weeks after it: a machine stopped over Christmas (two weeks)
# fails soon after it restarts, and wear builds over weeks of work.
HORIZON = timedelta(days=14)
# The detector's settings tried: against the window's own recent level, or (a flat baseline of 0, so
# `flat_spread` is the spread) against a model's limit.
RELATIVE = backtest.settings(window=(120, 240), k=(3.0, 4.0, 5.0), persist=(2, 3, 4), cooldown=(0, 24))
LIMIT = backtest.settings(window=(120,), k=(1.0, 2.0, 5.0), persist=(2, 3, 4), cooldown=(0, 24), flat_spread=(0.01,))
# A signal that falls as its part wears: the same settings, watching for readings below.
FALLING = backtest.settings(
    window=(120, 240), k=(3.0, 4.0, 5.0), persist=(2, 3, 4), direction=("below",), cooldown=(0, 24)
)

Readings = dict[str, tuple[array[float], array[float]]]


@dataclass(frozen=True)
class Target:
    recall: float  # at least
    false_per_day: float  # at most, per machine
    warning_hours: float  # the median warning time, at least


@dataclass(frozen=True)
class Machine:
    """A machine a plan watches: its asset (as the MES names it), the key its bindings are named by,
    and the fields its tags are made with."""

    asset: str
    key: str
    fields: tuple[tuple[str, str], ...]

    def tag(self, pattern: str) -> str:
        return pattern.format(**dict(self.fields))


@dataclass(frozen=True)
class Site:
    """What the reports of one plant share."""

    zone: ZoneInfo
    split: datetime  # chosen on what came before, judged on what came after
    chosen_on: str  # the months before the split, as the reports name them
    held_out: str  # and after it
    old_codes: Mapping[str, tuple[str, ...]] = field(default_factory=dict)  # the MES's older names of a code
    # A line on where the data comes from, for a plant whose results must say they are simulated.
    data: str | None = None
    earlier: str | None = None  # the months of the year before, when the history has it (`Earlier`)


@dataclass(frozen=True)
class Plan:
    key: str
    model: Model
    code: str
    inputs: tuple[str, ...]  # tags made with each machine's fields, in the model's input order
    align_s: float
    output: str  # the window output a detector watches
    target: Target
    title: str
    site: Site
    machines: tuple[Machine, ...]
    like: str  # the like machines pooled, as the report names them ("die casters")
    unit: str = "machine"  # what the report calls each machine ("cell")
    settings: tuple[Config, ...] = tuple(RELATIVE)
    # The report also lists each stop's warnings, the warnings that match no stop and the same
    # warnings scored with a shorter horizon (`SHORTER`): for a verdict whose warnings come long ahead.
    explain: bool = False


# The horizon an explained report scores the same warnings with too, to show whether they are counted
# because they fall inside the 14 days or because they come before the stops.
SHORTER = timedelta(days=7)


def tags_for(plan: Plan, machine: Machine) -> list[str]:
    return [machine.tag(t) for t in plan.inputs]


def join(series: Sequence[tuple[array[float], array[float]]], align_s: float) -> tuple[list[float], list[list[float]]]:
    """The inputs joined as the runner joins them: on the first series' clock, each other series'
    latest reading at most `align_s` seconds before (a time without one for every input is left out)."""
    times: list[float] = []
    columns: list[list[float]] = [[] for _ in series]
    first_t, first_v = series[0]
    for t, v in zip(first_t, first_v, strict=True):
        row = [v]
        for other_t, other_v in series[1:]:
            i = bisect.bisect_right(other_t, t) - 1
            if i < 0 or other_t[i] < t - align_s:
                break
            row.append(other_v[i])
        else:
            times.append(t)
            for col, x in zip(columns, row, strict=True):
                col.append(x)
    return times, columns


def windows(plan: Plan, times: list[float], columns: list[list[float]]) -> tuple[list[datetime], list[float]]:
    """The model's window output, at each window's last reading, as the runner writes it."""
    stamps = [datetime.fromtimestamp(t, UTC) for t in times]
    names = [p.name for p in plan.model.spec.inputs]
    at: list[datetime] = []
    values: list[float] = []
    for a, b in runner.cut(stamps, "fixed", WINDOW_S):
        out = evaluate(plan.model, {n: col[a:b] for n, col in zip(names, columns, strict=True)})
        v = out[plan.output][0]
        if v is not None:
            at.append(stamps[b - 1])
            values.append(v)
    return at, values


def mes_events(data: Path, asset: str, code: str, old_codes: Mapping[str, tuple[str, ...]]) -> list[Event]:
    """The machine's unplanned stops of `code` (or its older names) in the MES's export."""
    with (data / "mes" / "stops.csv").open(newline="") as f:
        return events_of(list(csv.DictReader(f)), asset, code, old_codes)


def events_of(
    rows: Sequence[Mapping[str, str]], asset: str, code: str, old_codes: Mapping[str, tuple[str, ...]]
) -> list[Event]:
    """The machine's unplanned stops of `code` (or its older names) among an export's rows."""
    codes = (code, *old_codes.get(code, ()))
    return [
        Event(datetime.fromisoformat(r["start"]), code)
        for r in rows
        if r["asset"] == asset and r["code"] in codes and r["planned"] == "no"
    ]


@dataclass
class Pooled:
    """Outcomes of one setting over the machines, as one detector each."""

    config: Config
    outcomes: list[Outcome]

    @property
    def events(self) -> int:
        return sum(len(o.events) for o in self.outcomes)

    @property
    def caught(self) -> int:
        return sum(o.caught for o in self.outcomes)

    @property
    def recall(self) -> float | None:
        return self.caught / self.events if self.events else None

    @property
    def warnings(self) -> int:
        return sum(len(o.alerts) for o in self.outcomes)

    @property
    def false(self) -> int:
        return sum(o.false_warnings for o in self.outcomes)

    @property
    def false_per_day(self) -> float:
        days = sum(o.days for o in self.outcomes)
        return self.false / days if days else 0.0

    @property
    def warning_hours(self) -> list[float]:
        return [
            e.warning_time.total_seconds() / 3600 for o in self.outcomes for e in o.events if e.warning_time is not None
        ]

    @property
    def median_hours(self) -> float:
        h = self.warning_hours
        return statistics.median(h) if h else 0.0

    @property
    def interval(self) -> tuple[float, float] | None:
        """The recall's 95% Wilson interval."""
        return backtest.wilson(self.caught, self.events)

    def meets(self, t: Target) -> bool:
        """The numbers against the target, however few the stops: see `verdict`."""
        return (
            (self.recall or 0) >= t.recall
            and self.false_per_day <= t.false_per_day
            and self.median_hours >= t.warning_hours
        )

    def verdict(self, t: Target) -> Verdict:
        """Beats or misses the target on 5 stops or more pooled over the machines, else not judged."""
        return backtest.verdict(self.events, self.meets(t))


def pooled(
    configs: Sequence[Config],
    series: dict[str, tuple[list[datetime], list[float]]],
    events: dict[str, list[Event]],
    start: datetime | None,
    end: datetime | None,
) -> list[Pooled]:
    """Each setting replayed on each machine's windows between `start` and `end`."""
    per: dict[Config, list[Outcome]] = {c: [] for c in configs}
    for asset, (at, values) in series.items():
        lo = 0 if start is None else bisect.bisect_left(at, start)
        hi = len(at) if end is None else bisect.bisect_left(at, end)
        for o in backtest.replay(at[lo:hi], values[lo:hi], events[asset], configs, HORIZON):
            per[o.config].append(o)
    return [Pooled(c, os) for c, os in per.items()]


def best(results: list[Pooled]) -> Pooled:
    """Most stops warned of, then fewest false warnings per day, then the longest warning time."""
    return min(results, key=lambda p: (-(p.recall or 0), p.false_per_day, -p.median_hours))


@dataclass(frozen=True)
class Earlier:
    """The year before the plant's year, for the backtests only: its readings and its MES stops
    (the export's rows, by column)."""

    readings: Readings
    stops: Sequence[Mapping[str, str]]


@dataclass
class Result:
    plan: Plan
    chosen: Config
    tuning: Pooled
    year: Pooled
    held_out: Pooled
    windows: int
    # Each machine's window outputs, by asset: what an explained report scores again.
    series: dict[str, tuple[list[datetime], list[float]]] = field(default_factory=dict)
    earlier: Pooled | None = None  # the year before, when the history has it: held out too
    earlier_stops: Sequence[Mapping[str, str]] = ()  # and its MES export's rows

    @property
    def history(self) -> Pooled:
        """The whole history: the year, and the year before when the plant has it, each replayed on
        its own and their stops pooled."""
        if self.earlier is None:
            return self.year
        return Pooled(self.chosen, [*self.earlier.outcomes, *self.year.outcomes])

    @property
    def verdict(self) -> Verdict:
        """The history's verdict, unless a held-out period judged on its own misses."""
        t = self.plan.target
        held = [self.held_out, *([self.earlier] if self.earlier else [])]
        if self.history.verdict(t) == "beats" and any(p.verdict(t) == "misses" for p in held):
            return "misses"
        return self.history.verdict(t)

    @property
    def passed(self) -> bool:
        return self.verdict == "beats"


def outputs(plan: Plan, source: Readings) -> dict[str, tuple[list[datetime], list[float]]]:
    """Each machine's window outputs, by asset."""
    return {m.asset: windows(plan, *join([source[t] for t in tags_for(plan, m)], plan.align_s)) for m in plan.machines}


def run(plan: Plan, source: Readings, data: Path, earlier: Earlier | None = None) -> Result:
    series = outputs(plan, source)
    events = {m.asset: mes_events(data, m.asset, plan.code, plan.site.old_codes) for m in plan.machines}
    split = plan.site.split
    tuning = best(pooled(plan.settings, series, events, None, split))
    chosen = tuning.config
    year = pooled([chosen], series, events, None, None)[0]
    # The held-out half is scored on the year's replay: its baseline carries on from the half before.
    held = Pooled(
        chosen,
        [
            backtest.score(chosen, o.alerts, events[m.asset], HORIZON, split, _last(series[m.asset][0], split))
            for o, m in zip(year.outcomes, plan.machines, strict=True)
        ],
    )
    count = sum(len(v[0]) for v in series.values())
    before = None
    if earlier is not None:
        # Judged with the setting the year's first half chose: no setting is ever chosen on it.
        past = outputs(plan, earlier.readings)
        stops = {m.asset: events_of(earlier.stops, m.asset, plan.code, plan.site.old_codes) for m in plan.machines}
        before = pooled([chosen], past, stops, None, None)[0]
        count += sum(len(v[0]) for v in past.values())
    logged = () if earlier is None else earlier.stops
    return Result(plan, chosen, tuning, year, held, count, series, before, logged)


def _last(at: list[datetime], split: datetime) -> datetime:
    """The held-out half's end: the machine's last window (the split itself when it has none)."""
    return at[-1] if at else split


def _row(name: str, p: Pooled, t: Target) -> str:
    h = p.warning_hours
    spread = (
        "-"
        if not h
        else f"{duration(statistics.median(h) * 3600)} ({duration(min(h) * 3600)} to {duration(max(h) * 3600)})"
    )
    recall = backtest.recall_text(p.caught, p.events)
    v = p.verdict(t)
    shown = {"beats": "beats", "misses": "**misses**", "not judged": f"not judged ({p.events} of {MIN_EVENTS} stops)"}[
        v
    ]
    return f"| {name} | {recall} | {p.warnings} | {p.false_per_day:.3f} | {spread} | {shown} |"


def _stops(n: int) -> str:
    return "1 stop" if n == 1 else f"{n} stops"


RESULT = {"beats": "beats its target", "misses": "misses its target", "not judged": "not judged"}


def report(r: Result) -> str:
    p, t, site = r.plan, r.plan.target, r.plan.site
    spec = p.model.spec
    whole = r.history
    over = "in the year" if r.earlier is None else "in the two years"
    lines = [
        f"# Backtest: {p.title}",
        "",
        *([f"- **Data:** {site.data}"] if site.data else []),
        f"- **Model:** `{spec.key}` {spec.version}, window output `{p.output}`, hourly windows",
        f"- **Inputs:** {', '.join(f'`{i}`' for i in p.inputs)} (joined within {duration(p.align_s)})",
        f"- **Events:** the MES's unplanned `{p.code}` stops"
        + "".join(f" (and `{old}`, its older name)" for old in site.old_codes.get(p.code, ()))
        + f" on {', '.join(m.asset for m in p.machines)}",
        f"- **Warning horizon:** {duration(HORIZON.total_seconds())} before a stop",
        f"- **Setting:** {backtest.setting(r.chosen)}, chosen on {site.chosen_on} from {len(p.settings)}",
        f"- **Target:** recall at least {percent(t.recall)}, at most {t.false_per_day} false warnings a day"
        f" per {p.unit}, a median warning time of at least {duration(t.warning_hours * 3600)}",
        f"- **Windows:** {r.windows:,}",
        f"- **Judged on:** at least {MIN_EVENTS} stops pooled over the {p.unit}s, like machines ({p.like}, one"
        " failure mode); a period with fewer is not judged",
        f"- **Result:** {RESULT[r.verdict]}"
        + (
            f": {_stops(whole.events)} {over}, fewer than {MIN_EVENTS}"
            if r.verdict == "not judged"
            else f" on {_stops(whole.events)} {over}"
        )
        + f", recall {backtest.recall_text(whole.caught, whole.events)}",
        "",
        "| Period | Recall | Warnings | False per day | Warning time (median, min to max) | Verdict |",
        "|---|--:|--:|--:|---|---|",
        _row(f"{site.chosen_on} (chosen on)", r.tuning, t),
        _row(f"{site.held_out} (held out)", r.held_out, t),
        _row("The year", r.year, t),
    ]
    if r.earlier is not None:
        lines += [
            _row(f"{site.earlier}: the earlier year (held out)", r.earlier, t),
            _row("Both years", whole, t),
        ]
        lines += _stop_rows(r, r.earlier, "Stops in the earlier year")
    lines += _stop_rows(r, r.year, "Stops in the year")
    if p.explain:
        lines += explanation(r)
    return "\n".join(lines) + "\n"


def _stop_rows(r: Result, shown: Pooled, title: str) -> list[str]:
    """Each stop of a period, and whether it was warned of."""
    p, site = r.plan, r.plan.site
    lines = [
        "",
        f"## {title}",
        "",
        f"| {p.unit.capitalize()} | Stop | Warned | Warning time |",
        "|---|---|---|--:|",
    ]
    for o, m in zip(shown.outcomes, p.machines, strict=True):
        for e in o.events:
            wt = e.warning_time
            when = e.event.at.astimezone(site.zone).isoformat(timespec="minutes")
            warned = "yes" if wt is not None else "**no**"
            lines.append(f"| {m.asset} | {when} | {warned} | {'-' if wt is None else duration(wt.total_seconds())} |")
    return lines


def shorter(r: Result, horizon: timedelta = SHORTER) -> Pooled:
    """The year's warnings, as the chosen setting raised them, scored with a shorter horizon."""
    outs = []
    for o, m in zip(r.year.outcomes, r.plan.machines, strict=True):
        at = r.series[m.asset][0]
        if len(at) <= r.chosen.window:
            outs.append(o)  # nothing judged on this machine
            continue
        events = [e.event for e in o.events]
        outs.append(backtest.score(r.chosen, o.alerts, events, horizon, at[r.chosen.window], at[-1]))
    return Pooled(r.chosen, outs)


def _next(nxt: datetime | None, t: datetime, when: Callable[[datetime], str]) -> str:
    return "none in the year" if nxt is None else f"{when(nxt)}, {duration((nxt - t).total_seconds())} later"


def explanation(r: Result) -> list[str]:
    """Each stop's first and last warning in the horizon, the warnings that match no stop, and the
    verdict the same warnings would have with SHORTER's horizon (the target unchanged)."""
    p, zone = r.plan, r.plan.site.zone

    def when(t: datetime) -> str:
        return t.astimezone(zone).isoformat(timespec="minutes")

    days = int(SHORTER.total_seconds() // 86400)
    lines = [
        "",
        "## Each stop's warnings",
        "",
        f"Every warning started in the {duration(HORIZON.total_seconds())} before the stop: the first is the one"
        " counted, the last is the nearest to the stop.",
        "",
        f"| {p.unit.capitalize()} | Stop | Warnings | First (ahead) | Last (ahead) |",
        "|---|---|--:|---|---|",
    ]
    unmatched: list[tuple[str, datetime, datetime | None]] = []
    for o, m in zip(r.year.outcomes, p.machines, strict=True):
        stops = sorted(e.event.at for e in o.events)
        for e in o.events:
            before = [a.started_at for a in o.alerts if e.event.at - HORIZON < a.started_at <= e.event.at]
            if not before:
                lines.append(f"| {m.asset} | {when(e.event.at)} | 0 | - | - |")
                continue
            first, last = min(before), max(before)
            ahead = (e.event.at - first).total_seconds(), (e.event.at - last).total_seconds()
            lines.append(
                f"| {m.asset} | {when(e.event.at)} | {len(before)} | {when(first)} ({duration(ahead[0])})"
                f" | {when(last)} ({duration(ahead[1])}) |"
            )
        for a in o.alerts:
            if not any(a.started_at <= t < a.started_at + HORIZON for t in stops):
                after = next((t for t in stops if t > a.started_at), None)
                unmatched.append((m.asset, a.started_at, after))
    lines += [
        "",
        "## Warnings that match no stop",
        "",
        f"{len(unmatched)} of the year's {r.year.warnings} warnings have no stop in the"
        f" {duration(HORIZON.total_seconds())} after them.",
    ]
    if unmatched:
        lines += [
            "",
            f"| {p.unit.capitalize()} | Warning | The machine's next stop |",
            "|---|---|---|",
            *(f"| {asset} | {when(t)} | {_next(nxt, t, when)} |" for asset, t, nxt in unmatched),
        ]
    short = shorter(r)
    year_verdict, short_verdict = RESULT[r.year.verdict(p.target)], RESULT[short.verdict(p.target)]
    lines += [
        "",
        f"## The same warnings with a {days}-day horizon",
        "",
        f"The setting and the target unchanged; a warning counts for a stop only in the"
        f" {duration(SHORTER.total_seconds())} before it, instead of {duration(HORIZON.total_seconds())}. The"
        f" verdict stays the year's, on {duration(HORIZON.total_seconds())}.",
        "",
        "| Horizon | Recall | False per day | Warning time (median) | Against the target |",
        "|---|--:|--:|---|---|",
        f"| {duration(HORIZON.total_seconds())} | {backtest.recall_text(r.year.caught, r.year.events)}"
        f" | {r.year.false_per_day:.3f} | {duration(r.year.median_hours * 3600)} | {year_verdict} |",
        f"| {duration(SHORTER.total_seconds())} | {backtest.recall_text(short.caught, short.events)}"
        f" | {short.false_per_day:.3f} | {duration(short.median_hours * 3600)} | {short_verdict} |",
    ]
    return lines


def summary(results: Sequence[Result]) -> dict[str, Any]:
    """Each plan's chosen setting and its history (the year, with the year before when the plant has
    it, which `periods` then tells apart): backtests/summary.json."""
    out: dict[str, Any] = {}
    for r in results:
        out[r.plan.key] = {
            "version": r.plan.model.spec.version,
            "output": r.plan.output,
            "code": r.plan.code,
            "setting": r.chosen.as_json(),
            **_figures(r.history),
            "held_out_recall": r.held_out.recall,
            "held_out_stops": r.held_out.events,
            "held_out_verdict": r.held_out.verdict(r.plan.target),
            "verdict": r.verdict,
            "passed": r.passed,
        }
        if r.earlier is not None:
            t = r.plan.target
            out[r.plan.key]["periods"] = {
                "year": {**_figures(r.year), "verdict": r.year.verdict(t)},
                "earlier": {**_figures(r.earlier), "verdict": r.earlier.verdict(t)},
            }
    return out


def _figures(p: Pooled) -> dict[str, Any]:
    return {
        "recall": p.recall,
        "recall_interval": None if p.interval is None else [round(x, 4) for x in p.interval],
        "stops": p.events,
        "false_per_day": round(p.false_per_day, 4),
        "median_warning_hours": round(p.median_hours, 2),
    }


def bindings(results: Sequence[Result]) -> list[dict[str, Any]]:
    """What goes live (T8.05): each model that beats its target (T13.01: a model not judged or
    missing stays unbound until a backtest on 5 stops or more says it beats it), bound on each
    machine as its backtest ran it, and a detector on the window output it watched, with the setting
    chosen. backtests/bindings.json, which the loader binds on a site (`Loader.failure_models`). A
    plan whose key isn't its model's (one model watching several modes) names its plan, which is
    what `summary.json` keys its verdict by."""
    out = []
    for r in results:
        if r.verdict != "beats":
            continue
        spec = r.plan.model.spec
        for m in r.plan.machines:
            name = f"{m.key}-{r.plan.key}"
            out.append(
                {
                    "name": name,
                    **({"plan": r.plan.key} if r.plan.key != spec.key else {}),
                    "model": spec.key,
                    "version": spec.version,
                    "inputs": dict(zip((p.name for p in spec.inputs), tags_for(r.plan, m), strict=True)),
                    "window": {"kind": "fixed", "seconds": WINDOW_S},
                    "align_seconds": r.plan.align_s,
                    "detector": {"signal": f"{name}.{r.plan.output}", "asset": m.asset, **r.chosen.as_json()},
                }
            )
    return out


WINDOW_MONTHS = 3  # the demo's window of readings (sample_plant/demo.py)
LAST_DAYS = 30  # the pages' default window, which a demo window's last days fill


def periods(results: Sequence[Result], data: Path, months: int = WINDOW_MONTHS) -> list[dict[str, Any]]:
    """Each window of `months` calendar months in the plant's year (on its clock), as a load of that
    window's readings would see it: the models that go live (bindings.json's, those that beat their
    target) replayed from the window's start, so their detectors warm up there as on a site loaded
    with it. For each: its warnings, those that start in its last `LAST_DAYS` days, the MES's
    unplanned stops (every asset and code), the models' own stops and those of them warned of first
    (within the backtest's horizon, each stop once however many warnings preceded it)."""
    live = [r for r in results if r.verdict == "beats"]
    zone = results[0].plan.site.zone
    start, end = _year(data)
    first = datetime(start.astimezone(zone).year, start.astimezone(zone).month, 1, tzinfo=zone)
    with (data / "mes" / "stops.csv").open(encoding="utf-8") as f:
        stops = [datetime.fromisoformat(r["start"]) for r in csv.DictReader(f) if r["planned"] != "yes"]
    out = []
    a = first
    while (b := _months_on(a, months)) <= end:
        warnings = recent = mode_stops = 0
        warned: set[tuple[str, datetime]] = set()
        for r in live:
            events = {
                m.asset: [e for e in mes_events(data, m.asset, r.plan.code, r.plan.site.old_codes) if a <= e.at < b]
                for m in r.plan.machines
            }
            p = pooled([r.chosen], r.series, events, a, b)[0]
            warnings += p.warnings
            mode_stops += p.events
            for m, o in zip(r.plan.machines, p.outcomes, strict=True):
                recent += sum(w.started_at >= b - timedelta(days=LAST_DAYS) for w in o.alerts)
                warned |= {(m.asset, e.event.at) for e in o.events if e.warned_at is not None}
        out.append(
            {
                "from": a.isoformat(),
                "to": b.isoformat(),
                "warnings": warnings,
                "warnings_last_days": recent,
                "unplanned_stops": sum(a <= t < b for t in stops),
                "model_stops": mode_stops,
                "warned_first": len(warned),
            }
        )
        a = _months_on(a, 1)
    return out


def busiest(rows: Sequence[Mapping[str, Any]]) -> Mapping[str, Any]:
    """The window with the most of the models' stops warned of first, then the most warnings, then
    the latest (the closest to the year's end, so the least of the year after it)."""
    return max(rows, key=lambda w: (w["warned_first"], w["warnings"], w["from"]))


def _months_on(at: datetime, months: int) -> datetime:
    month = at.year * 12 + at.month - 1 + months
    return at.replace(year=month // 12, month=month % 12 + 1)


def _year(data: Path) -> tuple[datetime, datetime]:
    manifest = json.loads((data / "manifest.json").read_text())
    return datetime.fromisoformat(manifest["from"]), datetime.fromisoformat(manifest["to"])


def window_file(results: Sequence[Result], data: Path) -> str:
    """backtests/windows.json: each window and the one the demo loads (`busiest`)."""
    rows = periods(results, data)
    return json.dumps({"months": WINDOW_MONTHS, "chosen": busiest(rows)["from"], "windows": rows}, indent=2) + "\n"


def files(results: Sequence[Result]) -> dict[str, str]:
    """The backtests' files by name: a report per plan, the summary, the bindings and, when the
    history has it, the earlier year's MES export (its stops are what its verdicts count)."""
    made = {f"{r.plan.key}.md": report(r) for r in results}
    made["summary.json"] = json.dumps(summary(results), indent=2) + "\n"
    made["bindings.json"] = json.dumps(bindings(results), indent=2) + "\n"
    logged = next((r.earlier_stops for r in results if r.earlier_stops), ())
    if logged:
        text = io.StringIO()
        w = csv.DictWriter(text, list(logged[0]), lineterminator="\n")
        w.writeheader()
        w.writerows(logged)
        made["earlier-stops.csv"] = text.getvalue()
    return made


def write(data: Path, results: Sequence[Result]) -> None:
    out = data / "backtests"
    out.mkdir(exist_ok=True)
    for name, text in files(results).items():
        (out / name).write_text(text)


def all_results(
    plans: Sequence[Plan],
    readings: Callable[[set[str]], Readings],
    data: Path,
    earlier: Callable[[set[str]], Earlier] | None = None,
) -> list[Result]:
    """Every plan run on the historian's readings of the tags they need, and on the year before's
    when the plant has it."""
    wanted = {t for p in plans for m in p.machines for t in tags_for(p, m)}
    source = readings(wanted)
    before = None if earlier is None else earlier(wanted)
    return [run(p, source, data, before) for p in plans]


def collect(wanted: set[str]) -> tuple[Readings, Callable[[str, float, float], None]]:
    """An empty store of `wanted` tags' readings, and what adds one (the historian's tag, time and
    value); `ordered` puts each tag's readings in time order afterwards."""
    out: Readings = {t: (array("d"), array("d")) for t in wanted}

    def add(tag: str, t: float, value: float) -> None:
        if tag in out:
            out[tag][0].append(t)
            out[tag][1].append(value)

    return out, add


def ordered(source: Readings) -> Readings:
    """Each tag's readings in time order (a simulation writes some a unit at a time, some a day at a
    time), keeping the order of readings at the same time."""
    out: Readings = {}
    for tag, (ts, vs) in source.items():
        if all(ts[i] <= ts[i + 1] for i in range(len(ts) - 1)):
            out[tag] = (ts, vs)
            continue
        order = sorted(range(len(ts)), key=ts.__getitem__)
        out[tag] = (array("d", (ts[i] for i in order)), array("d", (vs[i] for i in order)))
    return out
