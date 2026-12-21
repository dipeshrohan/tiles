"""Agentic ingestion (T2.11) on the four sample plants: at least 70% of the suggestions right on each one."""

import pytest
from suggestion_score import BAR, PLANTS, SCENARIOS, Plant, unseen


@pytest.mark.parametrize("flat", [False, True], ids=["dotted", "flat"])
@pytest.mark.parametrize("scenario", SCENARIOS)
@pytest.mark.parametrize("name", PLANTS)
def test_at_least_70_percent_of_the_suggestions_are_right(name: str, scenario: str, flat: bool) -> None:
    plant = Plant(name, flat=flat)
    score = plant.score(scenario)
    assert score.total == len(plant.tags) > 0  # every tag asked about is counted, once
    assert score.share >= BAR, [f"{s.tag}: {why}" for why, s in score.misses]


@pytest.mark.parametrize("flat", [False, True], ids=["dotted", "flat"])
@pytest.mark.parametrize("name", PLANTS)
def test_the_queue_offers_each_plants_readings_and_no_event_stream(name: str, flat: bool) -> None:
    plant = Plant(name, flat=flat)
    assert {s["tag"] for s in plant.tags} == plant.readings == set(plant.answer)


def test_a_wrong_or_unfinished_suggestion_is_not_counted_as_right() -> None:
    plant = Plant("battery")
    held = [s for s in plant.tags if s["tag"] == "ctc1.web_speed"]
    (s,) = plant.ask(plant.graph(without=["ctc1.web_speed"]), held, [])
    assert plant.problem(s, "create") is None
    assert plant.problem(s, "link") == "a create, not a link"
    add, emits = s.ops
    s.ops = [add]
    assert plant.problem(s, "create") == "no PLC, not PLC Cathode line"
    s.ops = [add, {**emits, "edge": {**emits["edge"], "from": "plc-other"}}]
    assert plant.problem(s, "create") == "wrong PLC, not PLC Cathode line"
    s.ops = [{**add, "node": {**add["node"], "props": {"unit": "m/s"}}}, emits]
    assert plant.problem(s, "create") == "wrong unit, not m/min"


def test_a_plant_in_another_naming_style_is_held_to_the_bar_too() -> None:
    readings, events = unseen()
    assert readings.share >= BAR, [f"{s.tag}: {why}" for why, s in readings.misses]
    assert events.misses == []
