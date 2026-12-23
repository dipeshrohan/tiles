"""The one-command demo (`docker compose --profile demo`, sample_plant/demo.py): the die-casting plant
loaded through the API into a site of its own, the demo user its admin, once."""

import csv
import gzip
import json
import shutil
from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from pathlib import Path

import psycopg
import pytest
from fastapi.testclient import TestClient

from tiles_api.main import create_app
from tiles_api.sample_plant import DATA, demo, failure_backtest, load
from tiles_api.sample_plant.load import _Reply
from tiles_api.seed import seed
from tiles_api.settings import Settings

ROOT = DATA / "die-casting"
ADMIN = {"X-Tiles-User": "admin@example.com"}  # an organisation admin (as Keycloak's tiles-admin may)
DEMO = {"X-Tiles-User": "demo@example.com"}
TABLE = "X-ray results DC-01 2026-05"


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
    tables (one before the demo's window, March to May 2026, one in it with a shot just after it)
    and a historian file with readings either side of its start and end (Kesselbach time)."""
    root = at / "plant"
    shutil.copytree(ROOT, root, ignore=shutil.ignore_patterns("generated"))
    manifest = json.loads((root / "manifest.json").read_text())
    old, new = "generated/quality/dc01-2025-10.csv.gz", "generated/quality/dc01-2026-05.csv.gz"
    manifest["tables"] = {p: manifest["tables"][p] for p in (old, new)}
    (root / "manifest.json").write_text(json.dumps(manifest))
    head = ["shot_id", "time", "asset", "product", "defect", "result", "porosity"]
    gz(root / old, [head, ["S1", "2025-10-01T04:00:00.000Z", "DC-01", "TH-410", "", "OK", "0.4"]])
    gz(
        root / new,
        [
            head,
            ["S2", "2026-05-10T04:00:00.000Z", "DC-01", "TH-410", "pore", "NOK", "1.9"],
            ["S3", "2026-05-31T21:59:59.000Z", "DC-01", "TH-410", "", "OK", "0.4"],  # 31 May, 23:59:59
            ["S4", "2026-05-31T22:00:00.000Z", "DC-01", "TH-410", "", "OK", "0.5"],  # 1 June: after it
        ],
    )
    gz(
        root / "generated" / "historian" / "2026-03" / "line1-dc05.csv.gz",
        [
            ["timestamp", "tag", "value", "quality"],
            ["2026-02-28T22:59:59.000Z", "dc05.cycle_time", "58.0", "Good"],  # 28 February, 23:59:59
            ["2026-02-28T23:00:00.000Z", "dc05.cycle_time", "58.1", "Good"],  # 1 March
            ["2026-05-31T22:00:00.000Z", "dc05.cycle_time", "58.2", "Good"],  # 1 June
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
    # The window, March to May: one table, without its shot from June; one historian reading of three.
    assert "Loading 2026-03 to 2026-05, moved on by 27 weeks" in said
    tables = api.get(f"/sites/{site}/datasets", headers=DEMO).json()
    assert [(d["name"], d["row_count"]) for d in tables] == [(TABLE, 2)]
    assert len(api.get(f"/sites/{site}/documents", headers=DEMO).json()) == len(list((root / "documents").glob("*.md")))
    # The MES's events up to the window's end: none after it, so none after today once moved on.
    until = datetime.fromisoformat("2026-06-01T00:00:00+02:00")
    events = [e for e in load.event_readings(root) if datetime.fromisoformat(e[1].replace("Z", "+00:00")) < until]
    assert 0 < len(events) < 56_075
    stored = len({(tag, at) for tag, at, _ in events})  # the API keeps one reading a signal and time
    imports = api.get(f"/sites/{site}/imports", headers=DEMO).json()
    assert sorted((i["name"], i["stored"]) for i in imports) == [
        ("MES stops and scrap (sample plant)", stored),
        ("historian export (sample plant)", 1),
        ("maintenance system export (sample plant)", 1897),
    ]
    # The maintenance history up to the window's end, moved on with the rest.
    jobs = api.get(f"/sites/{site}/maintenance-jobs", params={"limit": 1}, headers=DEMO).json()
    assert jobs["total"] == 1897
    assert datetime.fromisoformat(jobs["jobs"][0]["reported_at"]) < until + timedelta(weeks=27)
    # Planned stops stay the whole year, moved on by the same weeks: the window's end is last week.
    stops = api.get(
        f"/sites/{site}/planned-stops",
        params={"since": "2026-11-01T00:00:00Z", "until": "2026-12-11T00:00:00Z"},
        headers=DEMO,
    ).json()["stops"]
    assert stops, "the window wasn't moved on to end last week"
    assert said[-2].startswith("Data quality: ") and said[-1] == "The plant is loaded"

    # Run again: the same site, nothing loaded twice.
    again: list[str] = []

    def no_files() -> Path:
        raise AssertionError("files copied or simulated for a plant the site has")

    assert demo.run(api, ADMIN, DEMO, "die-casting", root, no_files, say=again.append) == site
    assert again[-1] == "The plant is loaded already"
    assert len(api.get(f"/sites/{site}/imports", headers=DEMO).json()) == len(imports)


def test_a_window_keeps_readings_from_its_start_to_before_its_end() -> None:
    since = datetime.fromisoformat("2026-03-01T00:00:00+01:00")
    until = datetime.fromisoformat("2026-06-01T00:00:00+02:00")
    keep = load.since_filter(since, until)
    assert keep is not None and load.since_filter(None) is None
    assert not keep("t", "2026-02-28T22:59:59.999Z") and keep("t", "2026-02-28T23:00:00.000Z")
    assert keep("t", "2026-05-31T21:59:59.999Z") and not keep("t", "2026-05-31T22:00:00.000Z")
    only_since = load.since_filter(since)
    assert only_since is not None and only_since("t", "2026-09-30T12:00:00.000Z")


def test_the_demo_loads_the_busiest_window_and_its_tables_come_from_the_manifest() -> None:
    # backtests/windows.json (tiles-sample-plant backtest die-casting; test_sample_die_casting checks
    # it is current): March to May 2026 has the most stops warned of first, and warnings in its last
    # 30 days, which the pages' default window shows once it ends last week.
    measured = json.loads((ROOT / "backtests" / "windows.json").read_text())
    since, until = demo.window(ROOT)
    assert (since.isoformat(), until.isoformat()) == ("2026-03-01T00:00:00+01:00", "2026-06-01T00:00:00+02:00")
    chosen = next(w for w in measured["windows"] if w["from"] == measured["chosen"])
    assert chosen["warned_first"] == max(w["warned_first"] for w in measured["windows"])
    assert chosen["warnings_last_days"] >= 1
    names = demo.window_tables(ROOT, since, until)
    assert len(names) == 4 * 3 and all(n[-7:] in ("2026-03", "2026-04", "2026-05") for n in names)


def test_the_busiest_window_is_the_most_warned_of_then_the_most_warnings_then_the_latest() -> None:
    def w(start: str, warned: int, warnings: int) -> dict[str, object]:
        return {"from": start, "warned_first": warned, "warnings": warnings}

    assert failure_backtest.busiest([w("2026-01", 2, 9), w("2026-02", 3, 1)])["from"] == "2026-02"
    assert failure_backtest.busiest([w("2026-01", 3, 2), w("2026-02", 3, 1)])["from"] == "2026-01"
    assert failure_backtest.busiest([w("2026-01", 3, 2), w("2026-02", 3, 2)])["from"] == "2026-02"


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


class Fake:
    """The few API calls `loaded` and `make_admin` make, answered from memory."""

    def __init__(self, datasets: list[str] | None = None, role: str = "engineer") -> None:
        self.datasets = datasets or []
        self.role = role
        self.puts: list[tuple[str, object]] = []

    def get(self, url: str, **_kw: object) -> _Reply:
        if url.endswith("/datasets"):
            return _Reply(200, json.dumps([{"name": n} for n in self.datasets]).encode())
        assert url.endswith("/me"), url
        me = {"user_id": "u1", "email": "demo@example.com", "site_role": self.role}
        return _Reply(200, json.dumps(me).encode())

    def put(self, url: str, **kw: object) -> _Reply:
        self.puts.append((url, kw.get("json")))
        self.role = "admin"
        return _Reply(200, b"{}")


def test_the_site_is_loaded_only_when_it_has_every_table_of_the_window() -> None:
    # A load that stopped part of the way through the tables isn't loaded: the next run finishes it.
    names = sorted(demo.window_tables(ROOT, *demo.window(ROOT)))
    assert len(names) == 12
    assert demo.loaded(Fake(names), "s", DEMO, ROOT)
    assert demo.loaded(Fake([*names, "X-ray results DC-01 2025-10", "Someone's own table"]), "s", DEMO, ROOT)
    assert not demo.loaded(Fake(names[:-1]), "s", DEMO, ROOT)
    assert not demo.loaded(Fake(names[:1]), "s", DEMO, ROOT)
    assert not demo.loaded(Fake([]), "s", DEMO, ROOT)


def test_the_demo_user_is_made_an_admin_once() -> None:
    engineer = Fake(role="engineer")
    assert demo.make_admin(engineer, "s", ADMIN, DEMO) == "demo@example.com"
    assert engineer.puts == [("/sites/s/members/u1", {"role": "admin"})]
    admin = Fake(role="admin")
    demo.make_admin(admin, "s", ADMIN, DEMO)
    assert admin.puts == []
