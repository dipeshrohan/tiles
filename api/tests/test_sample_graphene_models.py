"""The graphene plant's failure-mode backtests, detector templates, process fit and sweeps (T13.02):
the reports in data/sample-plants/graphene/ are what the commands make, every verdict follows the
few-events rule (T13.01), only a model that beats its target is bound and goes live when the plant
is loaded, and the registry's process model carries the fit's numbers."""

import json
from datetime import datetime, timedelta
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from test_agents import ENG, api, site  # noqa: F401 - api and site are fixtures

from tiles_api.models import process
from tiles_api.sample_plant import common, sweeps, templates
from tiles_api.sample_plant import failure_backtest as fb
from tiles_api.sample_plant.graphene import failure_backtest, process_fit
from tiles_api.sample_plant.graphene.plant import ZONE
from tiles_api.sample_plant.load import Loader

DATA = Path(__file__).resolve().parents[2] / "data" / "sample-plants" / "graphene"

# The verdicts, by T13.01's rule: stops pooled over like machines in the MES's export.
VERDICTS = {
    "seal-leak": ("beats", 8),
    "laminator-roll": ("beats", 6),
    "heater-element": ("not judged", 4),
    "rectifier": ("not judged", 3),
    "vacuum-pump": ("not judged", 2),
    "scrubber-packing": ("not judged", 2),
    "etch-circulation": ("not judged", 1),
}
TEMPLATES = {
    "seal-leak": ("beats", 8),
    "laminator-roll": ("misses", 6),
    "heater-element": ("not judged", 4),
    "rectifier": ("not judged", 3),
    "vacuum-pump": ("not judged", 2),
    "scrubber-packing": ("not judged", 2),
    "etch-circulation": ("not judged", 1),
}


@pytest.fixture(scope="module")
def source() -> fb.Readings:
    """The year simulated once, with the readings the backtests and the templates need."""
    g = templates.graph(DATA)
    wanted = {t for p in failure_backtest.PLANS for m in p.machines for t in fb.tags_for(p, m)}
    wanted |= templates.tags([templates.template(p, g) for p in failure_backtest.PLANS], g)
    return failure_backtest.readings(wanted)


def test_the_failure_mode_backtests_follow_the_few_events_rule_and_their_reports_are_current(
    source: fb.Readings,
) -> None:
    results = fb.all_results(failure_backtest.PLANS, lambda wanted: source, DATA)
    assert {r.plan.key: (r.verdict, r.year.events) for r in results} == VERDICTS, {
        r.plan.key: fb.report(r) for r in results
    }
    for r in results:
        text = fb.report(r)
        assert "- **Data:** simulated: " in text and "95% CI" in text
    # The seal leak's warnings come up to 13.8 days ahead, near the 14-day horizon. Its report shows they
    # precede the leaks: scored with a 7-day horizon (the setting and target unchanged) every leak is
    # still warned of, and every warning matching no leak comes 15 to 32 days before its reactor's next.
    by = {r.plan.key: r for r in results}
    leak = by["seal-leak"]
    week = fb.shorter(leak)
    assert (week.caught, week.events, week.verdict(leak.plan.target)) == (8, 8, "beats")
    text = fb.report(leak)
    assert "12 of the year's 29 warnings have no stop" in text and "none in the year" not in text
    assert fb.shorter(by["laminator-roll"]).verdict(by["laminator-roll"].plan.target) == "beats"
    assert all("## Each stop's warnings" not in fb.report(r) for r in results if not r.plan.explain)
    made = fb.files(results)
    stale = [n for n, text in made.items() if (DATA / "backtests" / n).read_text() != text]
    assert stale == [], "run `uv run tiles-sample-plant backtest graphene` and commit its backtests/"
    assert sorted(p.name for p in (DATA / "backtests").iterdir()) == sorted(made)


def test_the_renamed_ripple_is_read_under_its_new_name_all_year(source: fb.Readings) -> None:
    ts = source["ep01.current_ripple"][0]
    assert ts[0] < datetime(2025, 10, 2, tzinfo=ZONE).timestamp()  # from the year's start, not 1 December


def test_only_the_models_that_beat_their_target_are_bound() -> None:
    summary = json.loads((DATA / "backtests" / "summary.json").read_text())
    bound = json.loads((DATA / "backtests" / "bindings.json").read_text())
    assert {b["plan"] for b in bound} == {k for k, s in summary.items() if s["verdict"] == "beats"}
    assert {b["plan"] for b in bound} == {"seal-leak", "laminator-roll"}
    assert len(bound) == 6  # four reactors, two transfer lines


def test_the_templates_are_judged_pooled_and_their_reports_are_current(source: fb.Readings) -> None:
    applied = templates.run(failure_backtest.PLANS, lambda wanted: source, DATA)
    assert {a.template.name: (a.pooled.verdict(a.template.target), a.pooled.events) for a in applied} == TEMPLATES
    leak = next(a for a in applied if a.template.name == "seal-leak")
    assert (leak.template.machine_kind, leak.template.measure, leak.template.unit) == ("cvd-reactor", "content", "ppm")
    # CVD-05, being commissioned, has no relationships (README: Known gaps): no signal to watch.
    assert [(m.asset, m.tag) for m in leak.machines][-1] == ("CVD-05", None)
    made = templates.files(applied, failure_backtest.SITE.data or "")
    stale = [n for n, text in made.items() if (DATA / "templates" / n).read_text() != text]
    assert stale == [], "run `uv run tiles-sample-plant templates graphene` and commit its templates/"


def test_the_process_model_meets_its_target_and_the_registry_carries_its_fit() -> None:
    rolls = process_fit.rolls()
    fitted = process_fit.fit(rolls)
    assert fitted.passed, process_fit.report(fitted)
    assert all(e.meets(process_fit.TARGET) for e in fitted.by_reactor.values())  # on every reactor too
    stale = [
        n for n, text in process_fit.files(fitted, rolls).items() if (DATA / "process-model" / n).read_text() != text
    ]
    assert stale == [], "run `uv run tiles-sample-plant fit graphene` and commit its process-model/"
    kept = json.loads((DATA / "process-model" / "fit.json").read_text())
    assert kept["coefficients"] == process.GRAPHENE_COEFFICIENTS
    assert (
        kept["pressure_level"],
        kept["roughness_level"],
        kept["residual_sd"],
    ) == (process.GRAPHENE_PRESSURE_LEVEL, process.GRAPHENE_ROUGHNESS_LEVEL, process.GRAPHENE_RESIDUAL_SD)
    assert process.GRAPHENE_RECIPE_ZONE2 == process_fit.RECIPE_ZONE2


def test_a_sweep_proposes_the_recipe_only_where_the_furnace_ran_cool() -> None:
    rows = sweeps.run(
        process.GrapheneSheetResistance(),
        "sheet_resistance",
        process_fit.LIMITS,
        process_fit.states(process_fit.rolls()),
        11,
    )
    for r in rows:
        if r.state.values["zone2_temp"] < process_fit.RECIPE_ZONE2:
            assert r.proposal == {"zone2_temp": 1035.0} and r.proposed is not None and r.proposed < r.now
        else:
            assert r.proposal is None  # nothing inside the limits does better


def test_a_model_that_beats_its_target_goes_live_and_its_warning_reaches_the_inbox(
    api: TestClient,  # noqa: F811
    site: str,  # noqa: F811
    source: fb.Readings,
) -> None:
    # CVD-02's oxygen from June to its leak on 29 July: the loader binds what bindings.json says it
    # can (CVD-02's seal leak), runs it and its detector, and the warning is in the inbox before the
    # stop, as in the backtest.
    tag = "cvd02.oxygen"
    start, stop = datetime(2026, 6, 1, tzinfo=ZONE), datetime(2026, 7, 29, 6, 59, tzinfo=ZONE)
    ts, vs = source[tag]
    loader = Loader(api, site, ENG)
    loader.readings(
        "CVD-02's oxygen",
        ((tag, common.iso(t), v) for t, v in zip(ts, vs, strict=True) if start.timestamp() <= t < stop.timestamp()),
    )
    assert loader.failure_models(DATA) == 1
    bound = api.get(f"/sites/{site}/model-bindings", headers=ENG).json()
    assert [(b["name"], b["model"]) for b in bound] == [("cvd02-seal-leak", "signal-median")]
    warnings = api.get(f"/sites/{site}/warnings", headers=ENG).json()
    started = [datetime.fromisoformat(w["started_at"]) for w in warnings]
    assert any(stop - timedelta(days=14) < s <= stop for s in started), started
    assert loader.failure_models(DATA) == 0
