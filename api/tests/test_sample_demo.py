"""The one-command demo (`docker compose --profile demo`, sample_plant/demo.py): the die-casting plant
loaded through the API into a site of its own, the demo user its admin, once."""

import csv
import gzip
import json
import shutil
from collections.abc import Iterator
from datetime import UTC, datetime
from pathlib import Path

import psycopg
import pytest
from fastapi.testclient import TestClient

from tiles_api.main import create_app
from tiles_api.sample_plant import DATA, demo, load
from tiles_api.seed import seed
from tiles_api.settings import Settings

ROOT = DATA / "die-casting"
ADMIN = {"X-Tiles-User": "admin@example.com"}  # an organisation admin (as Keycloak's tiles-admin may)
DEMO = {"X-Tiles-User": "demo@example.com"}
TABLE = "X-ray results DC-01 2026-09"


@pytest.fixture(scope="module")
def api(database_url: str) -> Iterator[TestClient]:
    seeded = seed(Settings(_env_file=None, database_url=database_url))
    with TestClient(create_app(Settings(_env_file=None, env="test", database_url=database_url))) as client:
        client.get(f"/sites/{seeded}/me", headers=ADMIN)  # the admin's user, in the organisation
        with psycopg.connect(database_url) as conn:
            conn.execute("UPDATE users SET org_admin = true WHERE email = 'admin@example.com'")
        yield client


def gz(path: Path, rows: list[list[str]]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with gzip.open(path, "wt", encoding="utf-8", newline="") as f:
        csv.writer(f).writerows(rows)


def plant(at: Path) -> Path:
    """The plant's committed files, with a few stand-in large files under generated/: two batch
    tables (one before the demo's three months, one in them, with a shot from before them) and a
    historian file with a reading either side of their start (1 July 2026, Kesselbach time)."""
    root = at / "plant"
    shutil.copytree(ROOT, root, ignore=shutil.ignore_patterns("generated"))
    manifest = json.loads((root / "manifest.json").read_text())
    old, new = "generated/quality/dc01-2025-10.csv.gz", "generated/quality/dc01-2026-09.csv.gz"
    manifest["tables"] = {p: manifest["tables"][p] for p in (old, new)}
    (root / "manifest.json").write_text(json.dumps(manifest))
    head = ["shot_id", "time", "asset", "product", "defect", "result", "porosity"]
    gz(root / old, [head, ["S1", "2025-10-01T04:00:00.000Z", "DC-01", "TH-410", "", "OK", "0.4"]])
    gz(
        root / new,
        [
            head,
            ["S2", "2026-06-30T21:59:59.000Z", "DC-01", "TH-410", "", "OK", "0.5"],  # 30 June, 23:59:59
            ["S3", "2026-09-01T04:00:00.000Z", "DC-01", "TH-410", "", "OK", "0.4"],
            ["S4", "2026-09-01T04:01:00.000Z", "DC-01", "TH-410", "pore", "NOK", "1.9"],
        ],
    )
    gz(
        root / "generated" / "historian" / "2026-06" / "line1-dc05.csv.gz",
        [
            ["timestamp", "tag", "value", "quality"],
            ["2026-06-30T21:55:00.000Z", "dc05.cycle_time", "58.0", "Good"],
            ["2026-06-30T22:00:00.000Z", "dc05.cycle_time", "58.1", "Good"],
        ],
    )
    return root


def test_the_demo_sets_up_its_site_and_loads_the_plant_once(api: TestClient, tmp_path: Path) -> None:
    root = plant(tmp_path)
    said: list[str] = []
    site = demo.run(
        api, ADMIN, DEMO, "die-casting", root, lambda: root, now=datetime(2026, 12, 11, tzinfo=UTC), say=said.append
    )

    sites = {s["slug"]: s for s in api.get("/sites", headers=DEMO).json()}
    assert sites["aldermoor-kesselbach"]["id"] == site
    assert sites["aldermoor-kesselbach"]["timezone"] == "Europe/Berlin"
    assert min(sites) == "aldermoor-kesselbach"  # the app opens the first site: this one
    me = api.get(f"/sites/{site}/me", headers=DEMO).json()
    assert (me["email"], me["site_role"]) == ("demo@example.com", "admin")
    # The last three months: one table, without its shot from June; one historian reading of two.
    tables = api.get(f"/sites/{site}/datasets", headers=DEMO).json()
    assert [(d["name"], d["row_count"]) for d in tables] == [(TABLE, 2)]
    assert len(api.get(f"/sites/{site}/documents", headers=DEMO).json()) == len(list((root / "documents").glob("*.md")))
    imports = api.get(f"/sites/{site}/imports", headers=DEMO).json()
    assert sorted((i["name"], i["stored"]) for i in imports) == [
        ("MES stops and scrap (sample plant)", 56_075),
        ("historian export (sample plant)", 1),
    ]
    # Moved on by whole weeks to end in the week before "now".
    stops = api.get(
        f"/sites/{site}/planned-stops",
        params={"since": "2026-11-01T00:00:00Z", "until": "2026-12-11T00:00:00Z"},
        headers=DEMO,
    ).json()["stops"]
    assert stops, "the year wasn't moved on to end last week"
    assert said[-2].startswith("Data quality: ") and said[-1] == "The plant is loaded"

    # Run again: the same site, nothing loaded twice.
    again: list[str] = []

    def no_files() -> Path:
        raise AssertionError("files copied or simulated for a plant the site has")

    assert demo.run(api, ADMIN, DEMO, "die-casting", root, no_files, say=again.append) == site
    assert again[-1] == "The plant is loaded already"
    assert len(api.get(f"/sites/{site}/imports", headers=DEMO).json()) == len(imports)


def test_the_last_months_of_a_year() -> None:
    end = datetime.fromisoformat("2026-10-01T00:00:00+02:00")
    assert load.months_before(end, 3) == datetime.fromisoformat("2026-07-01T00:00:00+02:00")
    assert load.months_before(end, 10) == datetime.fromisoformat("2025-12-01T00:00:00+02:00")
    keep = load.since_filter(load.months_before(end, 3))
    assert keep is not None and load.since_filter(None) is None
    assert not keep("t", "2026-06-30T21:59:59.999Z") and keep("t", "2026-06-30T22:00:00.000Z")


def test_the_tables_of_the_last_three_months_come_from_the_manifest_alone() -> None:
    since = load.months_before(load.year_end(ROOT), demo.MONTHS)
    names = demo.window_tables(ROOT, since)
    assert len(names) == 4 * 3 and all(n[-7:] in ("2026-07", "2026-08", "2026-09") for n in names)


def test_the_plant_files_are_copied_and_simulated_only_when_missing(tmp_path: Path) -> None:
    source = tmp_path / "source"
    (source / "documents").mkdir(parents=True)
    (source / "manifest.json").write_text("{}")
    made: list[Path] = []

    def generate(out: Path) -> None:
        made.append(out)
        (out / "generated" / "historian").mkdir(parents=True)

    work = tmp_path / "work"
    assert demo.prepare(source, work, generate) == work
    assert (work / "manifest.json").exists() and made == [work]
    demo.prepare(source, work, generate)  # a second run: neither copied nor simulated again
    assert made == [work]
    # Large files already beside the plant's (generated on the host) are used as they are.
    (source / "generated" / "historian").mkdir(parents=True)
    other = tmp_path / "other"
    demo.prepare(source, other, generate)
    assert made == [work] and (other / "generated" / "historian").is_dir()
