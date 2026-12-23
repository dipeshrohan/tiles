"""Times read from the database are UTC, whatever its time zone (#629): Python takes two times of one
zone apart by their clock, so where that clock changes, an hour would be lost or gained."""

import json
from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from typing import Any

import psycopg
import pytest
from fastapi.testclient import TestClient
from psycopg import sql
from test_agents import ENG, api, site  # noqa: F401 - fixtures
from test_model_runner_join import T0, binding, signal, written

from tiles_api import copilot_tools, evaluation, performance, store
from tiles_api.models import runner
from tiles_api.models.plunger import PlungerFriction
from tiles_api.settings import Settings
from tiles_api.store import Conn

MARCH = datetime(2026, 3, 29, 1, tzinfo=UTC)  # Berlin's clock goes from 02:00 to 03:00
OCTOBER = datetime(2026, 10, 25, 1, tzinfo=UTC)  # and from 03:00 back to 02:00


@pytest.fixture(params=["UTC", "Europe/Berlin"])
def settings(request: pytest.FixtureRequest, database_url: str) -> Iterator[Settings]:
    """The database in each time zone, as a server set up on a plant's clock gives it."""
    name = sql.Identifier(database_url.rsplit("/", 1)[1])
    with psycopg.connect(database_url, autocommit=True) as c:
        c.execute(sql.SQL("ALTER DATABASE {} SET timezone TO {}").format(name, request.param))
    with psycopg.connect(database_url) as c:  # the default it now has
        row = c.execute("SHOW timezone").fetchone()
        assert row and row[0] == request.param
    yield Settings(_env_file=None, env="test", database_url=database_url)
    with psycopg.connect(database_url, autocommit=True) as c:
        c.execute(sql.SQL("ALTER DATABASE {} RESET timezone").format(name))


@pytest.fixture
def job(settings: Settings, site: str) -> Iterator[Conn]:  # noqa: F811
    """A job's connection; the tests store as the login it was given, and are rolled back."""
    with store.connect_job(settings) as c:
        c.execute("RESET ROLE")
        yield c
        c.rollback()


def test_every_connection_gives_times_in_utc(settings: Settings, monkeypatch: pytest.MonkeyPatch) -> None:
    pool = store.open_pool(settings, 1)
    try:
        with pool.connection() as pooled, store.connect_job(settings) as job:
            for c in (pooled, job):
                row = c.execute("SELECT %s::timestamptz AS at, now() AS now", [MARCH]).fetchone()
                assert row and (row["at"].isoformat(), row["now"].utcoffset()) == (MARCH.isoformat(), timedelta(0))
                c.rollback()  # not only for the first transaction
                row = c.execute("SHOW timezone").fetchone()
                assert row and row["TimeZone"] == "UTC"
    finally:
        pool.close()
    monkeypatch.setenv("PGTZ", "Europe/Berlin")  # the client's own setting, over the server's
    with store.connect_job(settings) as job:
        row = job.execute("SHOW timezone").fetchone()
        assert row and row["TimeZone"] == "UTC"


def test_the_evaluations_tools_read_times_in_utc(
    settings: Settings,
    api: TestClient,  # noqa: F811
    site: str,  # noqa: F811
    database_url: str,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The copilot's evaluation opens its own connections, for the tools the questions are asked with."""
    assert api.get(f"/sites/{site}/me", headers=ENG).status_code == 200  # joins the site
    opened: list[Any] = []

    def tools_for(open_ctx: Any, **_: Any) -> list[Any]:
        with open_ctx() as ctx:
            opened.append(ctx.conn.execute("SHOW timezone").fetchone()["TimeZone"])
        return []

    monkeypatch.setattr(copilot_tools, "tools_for", tools_for)
    never: Any = None  # no case is asked
    evaluation.run(never, None, database_url, [], on=evaluation.OnSite(site, ENG["X-Tiles-User"]))
    assert opened == ["UTC"]


def shots(change: datetime, starts: list[int]) -> list[float]:
    """Seconds after T0 of shots of 20 readings, one a second, begun so long from the change."""
    return [(change - T0).total_seconds() + start + i for start in starts for i in range(20)]


@pytest.mark.parametrize("change", [MARCH, OCTOBER])
@pytest.mark.parametrize("kind", ["gap", "fixed"])
def test_windows_are_cut_the_same_where_the_databases_clock_changes(job: Conn, change: datetime, kind: str) -> None:
    """In March a pause of a second looks like an hour and one there, and cut a window in two; in October
    one of 61 minutes looked like one minute, and joined two."""
    seconds = shots(change, [-3700, -10, 3650])  # the second shot runs through the change
    v = signal(job, "z.v", [(s, 0.2 + i / 1000) for i, s in enumerate(seconds)])
    p = signal(job, "z.p", [(s, 60.0) for s in seconds])
    b = binding(job, {"v": v, "ph": p, "pm": p}, "z", window_kind=kind, window_s=300.0, align_s=0)
    result = runner.run_binding(job, b, PlungerFriction(), change + timedelta(days=1))
    # Fixed windows are of the clock's own five minutes, so the change starts one.
    ends = [seconds[19], *([seconds[29]] if kind == "fixed" else []), seconds[39], seconds[59]]
    assert (result.windows, result.failed) == (len(ends), 0)
    assert [t for t, _ in written(job, b)["friction"]] == [T0 + timedelta(seconds=s) for s in ends]


@pytest.mark.parametrize("change", [MARCH, OCTOBER])
def test_a_window_waits_as_long_where_the_databases_clock_changes(job: Conn, change: datetime) -> None:
    seconds = shots(change, [-60])
    v = signal(job, "c.v", [(s, 0.2 + i / 1000) for i, s in enumerate(seconds)])
    b = binding(job, {"v": v, "ph": v, "pm": v}, "c", window_kind="gap", window_s=600.0, align_s=0)
    last = T0 + timedelta(seconds=seconds[-1])
    for waited, windows in ((599, 0), (601, 1)):
        now = job.execute("SELECT %s::timestamptz AS now", [last + timedelta(seconds=waited)]).fetchone()
        assert now
        assert runner.run_binding(job, dict(b), PlungerFriction(), now["now"]).windows == windows


@pytest.mark.parametrize("change", [MARCH, OCTOBER])
def test_warning_times_are_the_same_where_the_databases_clock_changes(
    job: Conn,
    site: str,  # noqa: F811
    change: datetime,
) -> None:
    """One of the other places that take times apart: a stop 40 minutes after its warning."""
    c = (change - T0).total_seconds()
    sig = signal(job, "p.sig", [(c - 7200, 1.0), (c + 7200, 1.0)])
    stop = signal(job, "p.stop", [(c + 1200, 7.0)])
    job.execute("UPDATE signals SET event_kind = 'downtime', asset = 'DC-01' WHERE id = %s", [stop])
    config: dict[str, Any] = {"window": 20, "k": 4, "persist": 2, "direction": "both", "cooldown": 3, "flat_spread": 1}
    detector = job.execute(
        "INSERT INTO detectors (site_id, name, signal_id, asset, config, done_until)"
        " VALUES (%s, 'p', %s, 'DC-01', %s::jsonb, %s) RETURNING id",
        [site, sig, json.dumps(config), change + timedelta(hours=2)],
    ).fetchone()
    assert detector
    warned = change - timedelta(minutes=20)
    job.execute(
        "INSERT INTO warnings (site_id, detector_id, signal_id, started_at, last_at, side, peak, baseline, threshold,"
        " readings) VALUES (%s, %s, %s, %s, %s, 'above', 9, 1, 5, 3)",
        [site, detector["id"], sig, warned, warned],
    )
    span = (change - timedelta(hours=2), change + timedelta(hours=2))
    report = performance.report(job, site, *span, timedelta(hours=1), [])  # type: ignore[arg-type]
    assert [e["warning_seconds"] for e in report["events"]] == [40 * 60]
