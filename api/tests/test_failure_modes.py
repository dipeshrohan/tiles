"""Die casting's failure-mode models (T8.02 to T8.04): the same numbers as the browser's twins,
what each reads from its failure, and the backtest's join and windows (the runner's)."""

import json
import math
from array import array
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

import pytest

from tiles_api.backtest import Event, EventOutcome, Outcome, wilson
from tiles_api.models.failure_modes import AccumulatorCharge, DieCooling, FurnaceHeater
from tiles_api.models.registry import Model, evaluate, registry
from tiles_api.sample_plant.die_casting import failure_backtest as fb
from tiles_api.sample_plant.die_casting.plant import PILOT
from tiles_api.sample_plant.die_casting.plant import ontology as plant_ontology

FIXTURE = Path(__file__).parents[2] / "test" / "fixtures" / "failure-models.json"
WINDOWS: list[dict[str, Any]] = json.loads(FIXTURE.read_text())["windows"]
MODELS: dict[str, Model] = {"accumulator": AccumulatorCharge(), "furnace": FurnaceHeater(), "cooling": DieCooling()}
CASES = [(i, name) for i, w in enumerate(WINDOWS) for name in MODELS if name in w]


def same(a: list[float | None], b: list[float | None]) -> bool:
    return len(a) == len(b) and all(
        (x is None and y is None)
        or (x is not None and y is not None and math.isclose(x, y, rel_tol=1e-12, abs_tol=1e-12))
        for x, y in zip(a, b, strict=True)
    )


@pytest.mark.parametrize(("i", "name"), CASES, ids=[f"{n}-{i}" for i, n in CASES])
def test_each_model_gives_the_browser_twins_numbers(i: int, name: str) -> None:
    case = WINDOWS[i][name]
    out = evaluate(MODELS[name], case["inputs"])
    assert set(out) == set(case["outputs"])
    for port, values in case["outputs"].items():
        assert same(out[port], values), port  # js/lib/failure-models.ts made them


def test_the_models_are_registered_as_virtual_sensors_for_die_casting() -> None:
    for key in ("accumulator-charge", "furnace-heater", "die-cooling"):
        spec = registry.get(key).spec
        assert (spec.version, spec.kind, spec.domain) == ("1.0.0", "virtual-sensor", "die casting")


def test_the_accumulator_charge_follows_the_gas_and_orifice_laws() -> None:
    out = evaluate(AccumulatorCharge(), {"buildup": [24.0, 40.0], "pressure": [160.0, 110.0]})
    ratio = 0.7**1.4
    assert out["precharge"] == [160 * ratio, 110 * ratio]
    assert out["expected_buildup"][0] == 24  # the rated accumulator: as rated
    e = 24 * math.sqrt(100 / 50)
    assert out["expected_buildup"][1] == pytest.approx(e)  # half the pressure over the load: √2 slower
    assert out["excess_buildup"] == [0, pytest.approx(40 - e)]
    # A larger fill compresses the gas more: the same charged pressure is a lower precharge.
    more = evaluate(AccumulatorCharge(), {"buildup": [24.0], "pressure": [160.0]}, {"fill": 0.5})
    assert more["precharge"][0] is not None and more["precharge"][0] < out["precharge"][0]  # type: ignore[operator]


def test_the_furnace_heater_leaves_out_a_waiting_cell_and_explains_the_bath() -> None:
    out = evaluate(
        FurnaceHeater(), {"power": [48.0, 48.0, 60.0], "bath": [690.0, 680.0, 690.0], "cycle": [90.0, 90.0, 900.0]}
    )
    assert out["demand"] == [48, pytest.approx(48 - 3.4), None]  # a cooler bath needs less
    assert out["excess"] == [0, pytest.approx(3.4), None]
    assert out["bath_deficit"] == [5.0]  # the median of 0 and 10


def test_die_cooling_gives_its_blockage_beyond_the_limit() -> None:
    clean = evaluate(DieCooling(), {"die_temp": [240.0], "fixed_temp": [236.0], "flow": [42.0]})
    assert clean["flow_loss"] == [0] and clean["half_gap"] == [0] and clean["over_limit"] == [0]
    blocked = evaluate(DieCooling(), {"die_temp": [270.0], "fixed_temp": [236.0], "flow": [21.0]})
    assert blocked["blockage"] == [0.5] and blocked["over_limit"] == [pytest.approx(0.3)]
    assert blocked["heat_transfer"] == [pytest.approx(0.5**0.8)]
    assert blocked["hot_half"] == [30]


def series(points: list[tuple[float, float]]) -> tuple[array[float], array[float]]:
    return array("d", [t for t, _ in points]), array("d", [v for _, v in points])


def test_the_join_takes_each_inputs_latest_reading_within_the_alignment_as_the_runner_does() -> None:
    shots = series([(100, 1), (400, 2), (1000, 3)])
    grid = series([(0, 10), (300, 20), (600, 30)])
    times, columns = fb.join([shots, grid], 300)
    # 100: the grid's 0; 400: its 300; 1000: its last was 600, more than 300 s before: left out.
    assert times == [100, 400] and columns == [[1, 2], [10, 20]]
    assert fb.join([series([(5, 1)]), grid], 300) == ([5.0], [[1.0], [10.0]])
    assert fb.join([series([(-1, 1)]), grid], 300) == ([], [[], []])  # nothing yet


def test_windows_are_hourly_and_written_at_their_last_reading() -> None:
    plan = fb.PLANS[2]
    hour = 3600
    times = [0.0, 1800.0, hour + 60.0]
    columns = [[240.0, 240.0, 260.0], [236.0, 236.0, 236.0], [42.0, 42.0, 21.0]]
    at, values = fb.windows(plan, times, columns)
    assert at == [datetime.fromtimestamp(1800, UTC), datetime.fromtimestamp(hour + 60, UTC)]
    assert values == [0, pytest.approx(0.3)]


def test_pooled_scores_add_up_over_the_cells() -> None:
    t0 = datetime(2026, 1, 1, tzinfo=UTC)
    at = [t0 + timedelta(hours=h) for h in range(300)]
    flat = [0.0] * 300
    rising = [0.0] * 200 + [1.0] * 100
    config = fb.LIMIT[0]
    stop = Event(t0 + timedelta(hours=250), "DT-DIE")
    got = fb.pooled([config], {"a": (at, rising), "b": (at, flat)}, {"a": [stop], "b": []}, None, None)[0]
    assert (got.events, got.caught, got.false) == (1, 1, 0)
    assert got.median_hours == pytest.approx(250 - 200 - (config.persist - 1))


def _pooled(caught: int, missed: int, false: int = 0) -> fb.Pooled:
    """The pilot cells over 100 days, the first with `caught` stops warned of a day ahead and `missed`
    not, the others with none."""
    t0 = datetime(2026, 1, 1, tzinfo=UTC)
    stops = [Event(t0 + timedelta(days=i + 1), "DT-HYD") for i in range(caught + missed)]
    events = [EventOutcome(e, e.at - timedelta(days=1) if i < caught else None) for i, e in enumerate(stops)]
    first = Outcome(fb.RELATIVE[0], [], caught, false, 0, events, 100.0)
    rest = [Outcome(fb.RELATIVE[0], [], 0, 0, 0, [], 100.0) for _ in PILOT[1:]]  # the other cells
    return fb.Pooled(fb.RELATIVE[0], [first, *rest])


def test_a_model_is_judged_only_on_five_stops_pooled_over_its_cells() -> None:
    # T13.01: 4 of 4 meets the target's numbers, but 4 stops are too few to say it beats it.
    target = fb.Target(0.7, 0.05, 12)
    four, five, missing = _pooled(4, 0), _pooled(5, 0), _pooled(2, 3)
    assert four.meets(target) and four.verdict(target) == "not judged"
    assert five.verdict(target) == "beats"
    assert missing.verdict(target) == "misses"  # 40% of 5
    assert _pooled(1, 0).verdict(target) == "not judged"  # few stops judge a miss no more than a hit
    assert _pooled(0, 4).verdict(target) == "not judged"
    assert four.interval == pytest.approx((0.5101, 1.0), abs=1e-4)  # the interval is shown either way


def test_a_models_verdict_is_its_years_unless_a_judged_held_out_half_misses() -> None:
    plan = fb.PLANS[0]  # recall at least 70%, a median warning time of at least 12 h

    def result(year: fb.Pooled, held: fb.Pooled) -> fb.Result:
        return fb.Result(plan, fb.RELATIVE[0], year, year, held, 0)

    assert result(_pooled(6, 0), _pooled(2, 0)).verdict == "beats"  # the held-out half isn't judged
    assert result(_pooled(9, 1), _pooled(2, 3)).verdict == "misses"  # judged on 5 stops, it misses
    assert result(_pooled(4, 0), _pooled(4, 0)).verdict == "not judged"
    assert result(_pooled(3, 3), _pooled(1, 1)).verdict == "misses"
    assert not result(_pooled(4, 0), _pooled(4, 0)).passed
    # Only a model that beats its target is bound (the user, 2026-12-11: "Unbind until judged").
    assert fb.bindings([result(_pooled(4, 0), _pooled(1, 0)), result(_pooled(9, 1), _pooled(2, 3))]) == []
    bound = fb.bindings([result(_pooled(6, 0), _pooled(2, 0))])
    assert [b["detector"]["asset"] for b in bound] == [c.asset for c in PILOT]
    text = fb.report(result(_pooled(4, 0), _pooled(1, 0)))
    assert (
        "- **Result:** not judged: 4 stops in the year, fewer than 5, recall 100.0% (4/4, 95% CI 51.0% to 100.0%)"
        in text
    )
    assert "| not judged (4 of 5 stops) |" in text


def test_an_earlier_year_is_judged_with_the_year_and_can_make_a_model_miss() -> None:
    # T8.03 (the user, 2026-12-21): the history decides, both years' stops pooled, unless a held-out
    # period judged on its own misses; the earlier year is one, as no setting was chosen on it.
    plan = fb.PLANS[0]

    def result(year: fb.Pooled, earlier: fb.Pooled, held: fb.Pooled | None = None) -> fb.Result:
        return fb.Result(plan, fb.RELATIVE[0], year, year, held or _pooled(1, 0), 0, earlier=earlier)

    both = result(_pooled(4, 0), _pooled(3, 0))
    assert (both.history.events, both.history.caught, both.verdict) == (7, 7, "beats")
    assert result(_pooled(2, 0), _pooled(2, 0)).verdict == "not judged"  # 4 in both years
    assert result(_pooled(11, 0), _pooled(3, 2)).verdict == "misses"  # 14 of 16, but 3 of 5 held out
    assert result(_pooled(11, 0), _pooled(3, 1)).verdict == "beats"  # 3 of 4 isn't judged on its own
    assert result(_pooled(11, 0), _pooled(5, 0), _pooled(2, 3)).verdict == "misses"  # the half still counts
    assert result(_pooled(1, 4), _pooled(4, 0)).verdict == "misses"  # 5 of 9
    assert [b["detector"]["asset"] for b in fb.bindings([both])] == [c.asset for c in PILOT]
    text = fb.report(both)
    assert "- **Result:** beats its target on 7 stops in the two years, recall 100.0% (7/7," in text
    assert "| October 2024 to September 2025: the earlier year (held out) | 100.0% (3/3," in text
    s = fb.summary([both])[plan.key]
    assert (s["stops"], s["periods"]["year"]["stops"], s["periods"]["earlier"]["stops"]) == (7, 4, 3)


def test_the_wilson_interval_ends_exactly_at_0_and_1() -> None:
    # At n/n and 0/n one end is exactly 1 or 0; the formula alone can give 1.0000000000000002.
    for n in range(1, 301):
        assert (wilson(n, n) or (0.0, 0.0))[1] == 1.0, n
        assert (wilson(0, n) or (1.0, 1.0))[0] == 0.0, n


def test_the_pilot_cells_pooled_are_like_machines() -> None:
    # T13.01: stops are pooled across like machines, the same kind of machine on one failure mode.
    # failure_backtest pools PILOT's cells: each must be a die caster in the plant model.
    nodes, _ = plant_ontology()
    props = [n["props"] for n in nodes if n["type"] == "Machine"]
    kinds = {p["asset"]: p.get("kind") for p in props if isinstance(p, dict) and "asset" in p}
    assert {c.asset: kinds.get(c.asset) for c in PILOT} == {c.asset: "die-caster" for c in PILOT}
