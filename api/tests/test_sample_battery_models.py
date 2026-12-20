"""The battery plant's failure-mode backtests, detector templates and process fit (T13.02): the
reports in data/sample-plants/battery/ are what the commands make, every verdict follows the
few-events rule (T13.01), and only a model that beats its target is bound, and goes live when the
plant is loaded."""

import json
from datetime import datetime, timedelta
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from test_agents import ENG, api, site  # noqa: F401 - api and site are fixtures

from tiles_api.sample_plant import common, templates
from tiles_api.sample_plant import failure_backtest as fb
from tiles_api.sample_plant.battery import failure_backtest, process_fit
from tiles_api.sample_plant.battery import simulate as sim
from tiles_api.sample_plant.battery.plant import ZONE
from tiles_api.sample_plant.load import Loader

DATA = Path(__file__).resolve().parents[2] / "data" / "sample-plants" / "battery"

# The verdicts, by T13.01's rule: stops pooled over like machines in the MES's export.
VERDICTS = {
    "stacker-tension": ("beats", 10),
    "slitter-blade": ("misses", 7),  # warned of every stop, but a median of 3.4 h ahead: 12 h needed
    "slot-die": ("not judged", 4),
    "formation-contacts": ("not judged", 3),
    "dryer-fan": ("not judged", 2),
    "welding-horn": ("not judged", 2),
    "calender-bearing": ("not judged", 1),
    "dosing-pump": ("not judged", 1),
    "desiccant-wheel": ("not judged", 1),
}


TEMPLATES = {
    "stacker-tension": ("misses", 6),
    "slitter-blade": ("misses", 8),
    "slot-die": ("not judged", 3),
    "formation-contacts": ("not judged", 3),
    "dryer-fan": ("not judged", 2),
    "welding-horn": ("not judged", 1),
    "calender-bearing": ("not judged", 1),
    "dosing-pump": ("not judged", 1),
    # The wheel's pressure is the dehumidifier DH-01's, not the dry room's, on their shared PLC (#540).
    "desiccant-wheel": ("not judged", 0),
}


@pytest.fixture(scope="module")
def year() -> tuple[sim.Year, fb.Readings]:
    """The year simulated once, with the readings the backtests and the templates need."""
    g = templates.graph(DATA)
    wanted = {t for p in failure_backtest.PLANS for m in p.machines for t in fb.tags_for(p, m)}
    wanted |= templates.tags([templates.template(p, g) for p in failure_backtest.PLANS], g)
    return failure_backtest.year_and_readings(wanted)


def test_the_failure_mode_backtests_follow_the_few_events_rule_and_their_reports_are_current(
    year: tuple[sim.Year, fb.Readings],
) -> None:
    source = year[1]
    results = fb.all_results(failure_backtest.PLANS, lambda wanted: source, DATA)
    assert {r.plan.key: (r.verdict, r.year.events) for r in results} == VERDICTS, {
        r.plan.key: fb.report(r) for r in results
    }
    for r in results:  # every verdict says it is simulated and shows its interval
        text = fb.report(r)
        assert "- **Data:** simulated: " in text and "95% CI" in text
    made = fb.files(results)
    stale = [n for n, text in made.items() if (DATA / "backtests" / n).read_text() != text]
    assert stale == [], "run `uv run tiles-sample-plant backtest battery` and commit its backtests/"
    assert sorted(p.name for p in (DATA / "backtests").iterdir()) == sorted(made)


def test_only_the_models_that_beat_their_target_are_bound() -> None:
    summary = json.loads((DATA / "backtests" / "summary.json").read_text())
    bound = json.loads((DATA / "backtests" / "bindings.json").read_text())
    assert {b["plan"] for b in bound} == {k for k, s in summary.items() if s["verdict"] == "beats"}
    assert [b["name"] for b in bound] == ["st01-stacker-tension", "st02-stacker-tension"]
    # One model watches several modes: each binding names its plan, which its verdict is keyed by.
    assert {b["model"] for b in bound} == {"signal-median"}


def test_the_templates_are_keyed_on_kind_measure_and_unit_and_their_reports_are_current(
    year: tuple[sim.Year, fb.Readings],
) -> None:
    source = year[1]
    applied = templates.run(failure_backtest.PLANS, lambda wanted: source, DATA)
    by = {a.template.name: a for a in applied}
    stackers = by["stacker-tension"]
    assert (stackers.template.machine_kind, stackers.template.measure, stackers.template.unit) == (
        "stacker",
        "tension",
        "N",
    )
    # The stackers share the assembly PLC: each watches its own tension.
    assert [(m.asset, m.tag) for m in stackers.machines] == [
        ("ST-01", "st01.separator_tension"),
        ("ST-02", "st02.separator_tension"),
    ]
    # Judged pooled, by the rule. On each reading of a unit (T7.02's way), the stackers' and slitters'
    # detectors warn too late or too seldom: the backtests' hourly medians beat them.
    assert {a.template.name: (a.pooled.verdict(a.template.target), a.pooled.events) for a in applied} == TEMPLATES
    made = templates.files(applied, failure_backtest.SITE.data or "")
    stale = [n for n, text in made.items() if (DATA / "templates" / n).read_text() != text]
    assert stale == [], "run `uv run tiles-sample-plant templates battery` and commit its templates/"


def test_the_process_model_misses_its_target_and_is_not_registered(year: tuple[sim.Year, fb.Readings]) -> None:
    from tiles_api.models.registry import registry

    fitted = process_fit.fit(process_fit.cells(year[0]))
    assert not fitted.passed  # a few micro-shorts make the K-value's error: R² near 0
    assert fitted.held_out.rmse > process_fit.TARGET.rmse
    stale = [n for n, text in process_fit.files(fitted).items() if (DATA / "process-model" / n).read_text() != text]
    assert stale == [], "run `uv run tiles-sample-plant fit battery` and commit its process-model/"
    assert all(m.spec.key != "cell-self-discharge" for m in registry.all())


def test_a_model_that_beats_its_target_goes_live_and_its_warning_reaches_the_inbox(
    api: TestClient,  # noqa: F811
    site: str,  # noqa: F811
    year: tuple[sim.Year, fb.Readings],
) -> None:
    # ST-01's tension from April to its stop on 21 May, loaded into a site: the loader binds what
    # bindings.json says it can (ST-01's stacker tension), runs it and its detector, and the warning is
    # in the inbox before the stop, as in the backtest.
    tag = "st01.separator_tension"
    start, stop = datetime(2026, 4, 1, tzinfo=ZONE), datetime(2026, 5, 21, 18, 8, tzinfo=ZONE)
    ts, vs = year[1][tag]
    loader = Loader(api, site, ENG)
    loader.readings(
        "ST-01's tension",
        ((tag, common.iso(t), v) for t, v in zip(ts, vs, strict=True) if start.timestamp() <= t < stop.timestamp()),
    )
    assert loader.failure_models(DATA) == 1
    bound = api.get(f"/sites/{site}/model-bindings", headers=ENG).json()
    assert [(b["name"], b["model"]) for b in bound] == [("st01-stacker-tension", "signal-median")]
    detectors = api.get(f"/sites/{site}/detectors", headers=ENG).json()
    assert [(d["name"], d["asset"]) for d in detectors] == [("st01-stacker-tension", "ST-01")]
    warnings = api.get(f"/sites/{site}/warnings", headers=ENG).json()
    started = [datetime.fromisoformat(w["started_at"]) for w in warnings]
    assert any(stop - timedelta(days=14) < s <= stop for s in started), started
    assert loader.failure_models(DATA) == 0  # loaded again: nothing bound twice
