"""Every sample plant is found, tested and listed: its package, its folder and README under
data/sample-plants/, its test file, and a part of CI's Sample plants job that runs it."""

import re
from pathlib import Path

import pytest
import sample_parts

from tiles_api import sample_plant

ROOT = Path(__file__).resolve().parents[2]


def test_the_plants_are_the_packages_with_a_generator() -> None:
    assert {"die-casting", "battery", "graphene", "biologics"} <= sample_plant.PLANTS.keys()
    for name in sample_plant.PLANTS:
        assert callable(sample_plant.plant(name).generate), name


def test_backtests_templates_and_fits_are_found_by_their_modules() -> None:
    modelled = {"die-casting", "battery", "graphene"}
    assert modelled <= set(sample_plant.BACKTESTED) and modelled <= set(sample_plant.FITTED)
    assert set(sample_plant.BACKTESTED) - set(sample_plant.TEMPLATED) == {"die-casting"}
    for name in sample_plant.PLANTS:
        package = Path(str(sample_plant.plant(name).__file__)).parent
        assert (name in sample_plant.BACKTESTED) == (package / "failure_backtest.py").exists(), name
        assert (name in sample_plant.FITTED) == (package / "process_fit.py").exists(), name


def test_each_plant_has_its_folder_its_tests_and_its_place_in_the_list() -> None:
    folders = {p.parent.name for p in sample_plant.DATA.glob("*/manifest.json")}
    assert folders == sample_plant.PLANTS.keys()
    listed = (sample_plant.DATA / "README.md").read_text(encoding="utf-8")
    for name in sample_plant.PLANTS:
        assert f"]({name}/README.md)" in listed, f"data/sample-plants/README.md doesn't list {name}"
        assert (sample_plant.DATA / name / "README.md").exists(), name
        assert f"tests/test_sample_{name.replace('-', '_')}.py" in sample_parts.files(), f"{name} has no tests"


def test_ci_runs_every_sample_plant_test_in_one_of_its_parts() -> None:
    ci = (ROOT / ".github" / "workflows" / "ci.yml").read_text(encoding="utf-8")
    job = ci.split("\n  sample-plant-parts:\n", 1)[1].split("\n  sample-plants:\n", 1)[0]
    found = re.search(r"^        part: \[([\d, ]+)\]$", job, re.MULTILINE)
    assert found, "the parts of CI's Sample plants job"
    parts = [int(n) for n in found[1].split(",")]
    assert parts == list(range(1, len(parts) + 1))  # `strategy.job-total` is how many there are
    run = [f for n in parts for f in sample_parts.part(n, len(parts))]
    assert sorted(run) == sample_parts.files() and run
    assert "sample_parts.py ${{ matrix.part }} ${{ strategy.job-total }}" in job
    # What the API job leaves out is what these parts run.
    assert "--ignore-glob='tests/test_sample_*.py'" in ci


def test_a_part_outside_the_parts_is_refused() -> None:
    with pytest.raises(ValueError, match="part 7 of 6"):
        sample_parts.part(7, 6)
    assert sample_parts.part(2, 3, ["a", "b", "c", "d", "e"]) == ["b", "e"]


def test_a_part_without_a_file_is_refused() -> None:
    with pytest.raises(ValueError, match="part 3 of 3 has no test files"):
        sample_parts.part(3, 3, ["a", "b"])
