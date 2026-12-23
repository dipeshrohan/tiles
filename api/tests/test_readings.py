"""How the detectors and the model runner read a history a batch at a time (#628): what the reads
before gave, without reading the rest of the history for each batch."""

import json
import random
import uuid
from collections import Counter
from datetime import UTC, datetime
from typing import Any

import pytest
from psycopg import sql
from psycopg.rows import tuple_row
from test_agents import api, site  # noqa: F401 - fixtures
from test_model_runner_join import T0, Reading, Spy, at, binding, conn, looked_up, signal, written  # noqa: F401
from test_onboarding import scans_of_readings

from tiles_api import detector_job, readings
from tiles_api.models import runner
from tiles_api.models.plunger import PlungerFriction
from tiles_api.store import Conn

DAY = 86_400
NOW = (datetime.now(UTC) - T0).total_seconds() // 1  # in the tests' seconds


def read_before(
    conn: Conn,  # noqa: F811
    signal: str,
    after: datetime | None,
    limit: int,
    until: datetime | None = None,
) -> list[tuple[datetime, float]]:
    """The read before #628: one query, whose limit applies once the rest of the history is read."""
    since = sql.SQL("AND at > {}").format(after) if after is not None else sql.SQL("")
    upto = sql.SQL("AND at <= {}").format(until) if until is not None else sql.SQL("")
    query = sql.SQL(
        "SELECT at, value FROM site_samples WHERE signal_id = {} AND value IS NOT NULL {} {} ORDER BY at LIMIT {}"
    ).format(signal, since, upto, limit)
    return list(conn.cursor(row_factory=tuple_row).execute(query))


def test_a_page_is_what_one_query_gives(conn: Conn) -> None:  # noqa: F811
    """On random histories: from the start or any reading on, up to any time or none, over gaps longer
    than the stretches, readings without a number and readings after today."""
    rng = random.Random(628)  # noqa: S311 - not for security
    seen: Counter[str] = Counter()
    for trial in range(25):
        days = sorted(rng.sample([-900, -893, -880, -400, -30, -8, -7, -1, 0, 1, 40], rng.randint(0, 7)))
        spots = [
            NOW + d * DAY + rng.choice((0, 1e-6, 1, 3600)) + i * 60 for d in days for i in range(rng.randint(1, 9))
        ]
        history: list[Reading] = [(s, "text" if rng.random() < 0.2 else s) for s in sorted(set(spots))]
        sig = signal(conn, f"p{trial}", history)
        ends = [at(s + d) for s in [*spots, NOW] for d in (0, -1e-6, 7 * DAY, 21 * DAY)]
        for _ in range(12):
            after, until = None if rng.random() < 0.3 else rng.choice(ends), rng.choice([None, *ends])
            limit = rng.choice((1, 2, 5, 100))
            want = read_before(conn, sig, after, limit, until)
            assert readings.page(conn, sig, after, limit, until) == want, (trial, after, limit, until)
            seen["none" if not want else "full" if len(want) == limit else "short"] += 1
            seen["from the start"] += after is None and bool(want)
            seen["after today"] += bool(want) and want[-1][0] > datetime.now(UTC)
    assert all(seen[k] >= 10 for k in ("none", "full", "short", "from the start", "after today")), seen


def test_the_first_reading_is_found_whichever_the_database_gives_first(
    conn: Conn,  # noqa: F811
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    sig = signal(conn, "f.sig", [(NOW - d * DAY, d) for d in (90, 60, 30, 1)])
    fetch = readings.fetch

    def last_first(conn: Conn, query: sql.Composed, params: list[Any]) -> list[tuple[Any, ...]]:
        text = query.as_string(conn)
        if text.rstrip().endswith("LIMIT 1") and "ORDER BY" not in text:
            query = sql.Composed([sql.SQL(text.replace("LIMIT 1", "ORDER BY at DESC LIMIT 1"))])
        return fetch(conn, query, params)

    monkeypatch.setattr(readings, "fetch", last_first)
    assert [v for _, v in readings.page(conn, sig, None, 3)] == [90, 60, 30]


def today(conn: Conn) -> float:  # noqa: F811
    """The transaction's time, which the job goes by, in whole seconds of the tests' time: NOW is when
    this file was loaded, minutes before when the whole suite runs."""
    row = conn.execute("SELECT now() AS now").fetchone()
    assert row
    return float((row["now"] - T0).total_seconds() // 1)


def detector(conn: Conn, sig: str, name: str, lateness_s: float = 300) -> uuid.UUID:  # noqa: F811
    config = {"window": 20, "k": 4, "persist": 2, "direction": "both", "cooldown": 3, "flat_spread": 0.1}
    row = conn.execute(
        "INSERT INTO detectors (site_id, name, signal_id, config, lateness_s)"
        " SELECT site_id, %s, id, %s::jsonb, %s FROM signals WHERE id = %s RETURNING id",
        [name, json.dumps(config), lateness_s, sig],
    ).fetchone()
    assert row
    found: uuid.UUID = row["id"]
    return found


def kept(conn: Conn, detector_id: uuid.UUID) -> tuple[Any, ...]:  # noqa: F811
    """What a detector's runs leave: its warnings, and the state the next run starts from."""
    warnings = conn.execute(
        "SELECT started_at, last_at, ended_at, side, peak, baseline, threshold, readings FROM warnings"
        " WHERE detector_id = %s ORDER BY started_at",
        [detector_id],
    ).fetchall()
    state = conn.execute(
        "SELECT state, done_until, last_readings FROM detectors WHERE id = %s", [detector_id]
    ).fetchone()
    assert state
    return [tuple(w.values()) for w in warnings], *state.values()


def test_detectors_raise_and_keep_what_they_did_with_the_read_before(
    conn: Conn,  # noqa: F811
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Over gaps, runs stopped at their limit, a warning open between runs, readings that arrive late
    (before and after where the runs got to), some too recent and some after today."""
    now = today(conn)
    rng = random.Random(3)  # noqa: S311 - not for security
    history: list[Reading] = []
    for day in (-700, -699, -650, -649, -300, -20, -13, -6, -1, 0, 2):
        for i in range(60):
            bump = 9 if 25 <= i < 40 or i > 57 else 0
            history.append((now + day * DAY + (i - 59) * 60, round(5 + rng.random() + bump, 3)))
    late = [history.pop(i) for i in (640, 500, 130, 60)]  # each arrives after the second run
    sig = signal(conn, "d.sig", history)
    monkeypatch.setattr(detector_job, "batch_size", lambda window: 25)
    page = readings.page
    outcomes: dict[str, list[Any]] = {}
    for name, read in (("before", read_before), ("now", page)):
        conn.execute("SAVEPOINT one")
        monkeypatch.setattr(readings, "page", read)
        d = detector(conn, sig, name)
        runs = []
        for n in range(20):
            result = detector_job.run(conn, d, batches=3)
            runs.append((result, kept(conn, d)))
            if n == 1:
                for s, v in late:
                    conn.execute("INSERT INTO samples (signal_id, at, value) VALUES (%s, %s, %s)", [sig, at(s), v])
            if result.caught_up:
                break
        outcomes[name] = runs
        conn.execute("ROLLBACK TO one")
    assert outcomes["now"] == outcomes["before"]
    last, (warnings, state, done_until, _) = outcomes["now"][-1]
    assert last.caught_up and len(outcomes["now"]) >= 8
    assert len(warnings) >= 8 and any(run[1][1]["open"] for run in outcomes["now"][:-1])
    assert state["baseline"] and at(now - 400) < done_until <= at(now - 299)  # the recent ones wait


def test_a_run_ending_on_a_full_batch_says_whether_more_is_left(
    conn: Conn,  # noqa: F811
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    now = today(conn)
    history: list[Reading] = [(now - 400 * DAY + i, 1.0) for i in range(20)]
    sig = signal(conn, "e.sig", [*history, (now - 2 * DAY, 1.0), (now, 1.0)])
    monkeypatch.setattr(detector_job, "batch_size", lambda window: 10)
    d = detector(conn, sig, "e")
    assert [(r.readings, r.caught_up) for r in (detector_job.run(conn, d, batches=2) for _ in range(3))] == [
        (20, False),  # the one 398 days later is left
        (1, True),
        (0, True),  # the one of now waits
    ]


def scans(conn: Conn, spy: Spy) -> int:  # noqa: F811
    total = 0
    for query, params in spy.seen:
        row = conn.execute("EXPLAIN (ANALYZE, FORMAT JSON) " + query, params).fetchone()
        assert row
        total += scans_of_readings(row["QUERY PLAN"])
    return total


def test_a_detectors_batch_doesnt_read_the_rest_of_the_history(
    conn: Conn,  # noqa: F811
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """#628: a year has a chunk a day, and each batch read every one after it. Counted from the plans,
    so the machine's speed doesn't matter: the first batch, one that goes on, and the run's last look
    at whether more is left."""
    days, each = 120, 20
    start = NOW - (days + 5) * DAY
    sig = signal(conn, "c.sig", [(start + d * DAY + i * 60, i) for d in range(days) for i in range(each)])
    monkeypatch.setattr(detector_job, "batch_size", lambda window: each)
    d = detector(conn, sig, "c")
    for n in (1, 2, 3):
        with monkeypatch.context() as m:
            spy = Spy(m)
            assert detector_job.run(conn, d, batches=1).readings == each
        # A week's chunks (8 days), the first reading (twice, once), and the look for more.
        assert 0 < scans(conn, spy) <= 8 + 2 * 2 + 2, n


def test_an_exact_join_goes_on_without_reading_the_rest_of_any_signal(
    conn: Conn,  # noqa: F811
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The model runner's read without an alignment: a stretch of each signal, the first as well as
    those joined to it."""
    days, each = 60, 20
    start = NOW - (days + 5) * DAY
    times: list[float] = [start + d * DAY + i * 60 for d in range(days) for i in range(each)]
    inputs = {f"in{i}": signal(conn, f"x.{i}", [(t, t + i) for t in times]) for i in range(3)}
    for after in (None, at(times[each * 30])):
        with monkeypatch.context() as m:
            spy = Spy(m)
            rows = runner._read(conn, inputs, after, each)
        assert rows == looked_up(conn, inputs, after, each) and len(rows) == each
        # Of each query: a week's chunks (8 days), or those up to the first reading.
        tables = [chunks_of(conn, q, p) for q, p in spy.seen]
        assert all(len(t) <= 9 for t in tables), (after, [len(t) for t in tables])


def chunks_of(conn: Conn, query: str, params: Any) -> set[str]:  # noqa: F811
    """The chunks a query looked into."""
    row = conn.execute("EXPLAIN (ANALYZE, FORMAT JSON) " + query, params).fetchone()
    assert row
    found: set[str] = set()

    def walk(node: Any) -> None:
        if isinstance(node, list):
            for n in node:
                walk(n)
        elif isinstance(node, dict):
            if str(node.get("Relation Name", "")).startswith("_hyper_") and node.get("Actual Loops", 0):
                found.add(node["Relation Name"])
            walk(list(node.values()))

    walk(row["QUERY PLAN"])
    return found


def test_exact_windows_are_those_of_the_read_before(
    conn: Conn,  # noqa: F811
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Derived readings and where the runs got to, with runs stopped at their batch limit, gaps of
    weeks, stretches without a match, late readings and readings after today."""
    shots = [
        NOW + day * DAY + n * 30 + s for day in (-200, -199, -120, -9, -2, 0, 3) for n in range(8) for s in range(9)
    ]
    v = signal(conn, "w.v", [(s, 0.2 + i % 7 / 100) for i, s in enumerate(shots)])
    ph = signal(conn, "w.ph", [(s, 50 + i % 5) for i, s in enumerate(shots)])
    pm = signal(conn, "w.pm", [(s, 40 + i % 3) for i, s in enumerate(shots) if not 100 <= i < 180 and i != 400])
    monkeypatch.setattr(runner, "MAX_ROWS", 25)
    outcomes: dict[str, Any] = {}
    read = runner._read
    for name, reader in (("before", looked_up), ("now", read)):
        conn.execute("SAVEPOINT one")
        monkeypatch.setattr(runner, "_read", reader)
        b = binding(conn, {"v": v, "ph": ph, "pm": pm}, "w", window_kind="gap", window_s=5.0, align_s=0)
        runs = []
        for n in range(40):
            result = runner.run_binding(conn, b, PlungerFriction(), at(NOW), batches=2)
            runs.append(result)
            b["done_until"] = result.done_until
            if n == 1:
                conn.execute(
                    "INSERT INTO samples (signal_id, at, value) VALUES (%s, %s, 41), (%s, %s, 41)",
                    [pm, at(shots[101]), pm, at(shots[400])],
                )
            if result.caught_up:
                break
        outcomes[name] = (runs, written(conn, b))
        conn.execute("ROLLBACK TO one")
    assert outcomes["now"] == outcomes["before"]
    runs, out = outcomes["now"]
    assert runs[-1].caught_up and len(runs) >= 6 and sum(r.windows for r in runs) >= 40
    assert len(out["friction"]) >= 40 and out["friction"][-1][0] > at(NOW)
