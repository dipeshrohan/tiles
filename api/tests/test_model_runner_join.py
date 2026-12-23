"""How the model runner reads its inputs joined on time (#608): the rows it always gave, without a
search of the whole history for each reading."""

import random
from collections import Counter
from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from typing import Any

import psycopg
import pytest
from psycopg import sql
from psycopg.rows import dict_row, tuple_row
from test_agents import api, site  # noqa: F401 - fixtures
from test_onboarding import scans_of_readings

from tiles_api import readings
from tiles_api.models import runner
from tiles_api.models.plunger import PlungerFriction
from tiles_api.store import UNSCOPED, Conn

T0 = datetime(2026, 9, 1, 6, 0, tzinfo=UTC)
Reading = tuple[float, float | str]  # seconds after T0, and the value (text: no number to join)
Row = tuple[Any, ...]


def at(seconds: float) -> datetime:
    return T0 + timedelta(seconds=seconds)


@pytest.fixture
def conn(database_url: str, site: str) -> Iterator[Conn]:  # noqa: F811
    """As a job connects; what a test stores is rolled back."""
    with psycopg.connect(database_url, row_factory=dict_row, options=UNSCOPED) as c:
        yield c
        c.rollback()


def signal(conn: Conn, tag: str, readings: list[Reading]) -> str:
    row = conn.execute(
        "INSERT INTO signals (site_id, tag, source) SELECT id, %s, 'manual' FROM sites WHERE slug = 'plant-1'"
        " RETURNING id",
        [tag],
    ).fetchone()
    assert row
    conn.execute(
        "INSERT INTO samples (signal_id, at, value, value_text)"
        " SELECT %s, * FROM unnest(%s::timestamptz[], %s::float8[], %s::text[])",
        [
            row["id"],
            [at(s) for s, _ in readings],
            [None if isinstance(v, str) else v for _, v in readings],
            [v if isinstance(v, str) else None for _, v in readings],
        ],
    )
    return str(row["id"])


def looked_up(
    conn: Conn, inputs: dict[str, str], after: datetime | None, limit: int, align_s: float = 0
) -> list[tuple[Any, ...]]:
    """The read before #608, a lookup of each other signal per reading: slow, and what the rows are
    held to."""
    signals = [sig for sig in inputs.values() if sig != runner.TIME]
    joins = []
    for i, sig in enumerate(signals[1:], 1):
        a = sql.Identifier(f"s{i}")
        if align_s > 0:
            joins.append(
                sql.SQL(
                    "JOIN LATERAL (SELECT value FROM site_samples x WHERE x.signal_id = {sig} AND x.value IS NOT NULL"
                    " AND x.at <= s0.at AND x.at >= s0.at - make_interval(secs => {align})"
                    " ORDER BY x.at DESC LIMIT 1) {a} ON true"
                ).format(sig=sql.Literal(sig), align=sql.Literal(align_s), a=a)
            )
        else:
            joins.append(
                sql.SQL(
                    "JOIN site_samples {a} ON {a}.signal_id = {sig} AND {a}.at = s0.at AND {a}.value IS NOT NULL"
                ).format(a=a, sig=sql.Literal(sig))
            )
    columns = sql.SQL(", ").join(sql.SQL("{}.value").format(sql.Identifier(f"s{i}")) for i in range(len(signals)))
    since = sql.SQL("AND s0.at > %s") if after is not None else sql.SQL("")
    query = sql.SQL(
        "SELECT s0.at, {columns} FROM site_samples s0 {joins} WHERE s0.signal_id = %s AND s0.value IS NOT NULL {since} "
        "ORDER BY s0.at LIMIT %s"
    ).format(columns=columns, joins=sql.SQL(" ").join(joins), since=since)
    params: list[Any] = [signals[0], *([after] if after is not None else []), limit]
    return list(conn.cursor(row_factory=tuple_row).execute(query, params))


def test_each_reading_takes_the_latest_of_the_others_within_the_alignment(conn: Conn) -> None:
    first = signal(conn, "j.first", [(s, s) for s in (0, 10, 20, 30, 40, 50)] + [(60, "off"), (70, 70)])
    other = signal(
        conn,
        "j.other",
        [
            (5, 1.0),  # exactly 5 s before 10: taken
            (14.999999, 2.0),  # a microsecond too old for 20
            (28, 3.0),
            (30, 4.0),  # at the same instant: the latest, not the one before
            (38, 5.0),
            (39, "fault"),  # no number: the one before it stands
            (50.000001, 6.0),  # after 50
            (69, 7.0),
            (70.5, 8.0),
        ],
    )
    inputs = {"t": runner.TIME, "a": first, "b": other}
    aligned = [(at(10), 10.0, 1.0), (at(30), 30.0, 4.0), (at(40), 40.0, 5.0), (at(70), 70.0, 7.0)]
    assert runner._read(conn, inputs, None, 100, 5) == aligned
    assert runner._read(conn, inputs, None, 4, 5) == aligned
    assert runner._read(conn, inputs, None, 2, 5) == aligned[:2]
    assert runner._read(conn, inputs, at(10), 2, 5) == aligned[1:3]  # after a time, not from it
    assert runner._read(conn, inputs, at(70), 2, 5) == []
    assert runner._read(conn, inputs, None, 100, 0) == [(at(30), 30.0, 4.0)]
    assert runner._read(conn, {"a": first}, at(20), 2, 5) == [(at(30), 30.0), (at(40), 40.0)]


def test_a_part_of_a_microsecond_is_rounded_as_the_database_rounds_it(conn: Conn) -> None:
    inputs = {"a": signal(conn, "u.first", [(10, 1.0)]), "b": signal(conn, "u.other", [(9.999998, 2.0)])}
    for align, rows in ((1.4e-6, []), (1.6e-6, [(at(10), 1.0, 2.0)])):
        assert runner._read(conn, inputs, None, 10, align) == looked_up(conn, inputs, None, 10, align) == rows


def test_a_read_is_planned_for_its_own_times_however_often_it_runs(conn: Conn) -> None:
    """psycopg prepares a statement run six times, and PostgreSQL may then plan it once for any
    times: a plan that looks into every chunk."""
    readings: list[Reading] = [(s, s) for s in range(20)]
    inputs = {"a": signal(conn, "p.first", readings), "b": signal(conn, "p.other", readings)}
    for _ in range(12):
        assert len(runner._read(conn, inputs, at(0), 100, 1)) == 19
    kept = [r["statement"] for r in conn.execute("SELECT statement FROM pg_prepared_statements")]
    assert not [s for s in kept if "site_samples" in s]


@pytest.mark.parametrize("zone", ["Europe/Berlin", "Europe/London"])
@pytest.mark.parametrize("change", [datetime(2026, 3, 29, 1, tzinfo=UTC), datetime(2026, 10, 25, 1, tzinfo=UTC)])
def test_the_alignment_is_the_same_where_the_databases_clock_changes(conn: Conn, zone: str, change: datetime) -> None:
    """Both clocks change at 01:00 UTC. In March 2 minutes look like 62 there, and a reading in time
    would be lost; in October 61 minutes look like 1, and one far too old would be taken."""
    c = (change - T0).total_seconds()
    first = signal(conn, "z.first", [(c + s, s) for s in (60, 1860, 5400)])
    other = signal(conn, "z.other", [(c - 1800, 1.0), (c - 60, 2.0), (c + 5399, 3.0)])
    lone = signal(conn, "z.lone", [(c - 1800, 4.0)])  # 61 minutes before the reading at 1860 s
    conn.execute(sql.SQL("SET LOCAL TIME ZONE {}").format(sql.Literal(zone)))

    def read(second: str, after: datetime | None = None) -> list[Row]:
        rows = runner._read(conn, {"a": first, "b": second}, after, 10, 120)
        return [(t.astimezone(UTC), *rest) for t, *rest in rows]

    assert read(other) == [(at(c + 60), 60.0, 2.0), (at(c + 5400), 5400.0, 3.0)]
    assert read(lone) == []
    assert read(other, at(c + 60)) == [(at(c + 5400), 5400.0, 3.0)]


def random_readings(rng: random.Random, spans: list[int]) -> list[Reading]:
    """Readings on a half-second grid, so signals often meet; some a microsecond off it, some text;
    whole spans left out."""
    seconds: set[float] = set()
    for span in spans:
        if rng.random() < 0.3:
            continue  # nothing for days
        for i in range(60):
            if rng.random() < rng.choice((0.2, 0.9)):
                seconds.add(span + i / 2 + rng.choice((0, 0, 0, 1e-6, -1e-6)))
    return [(s, "text" if rng.random() < 0.1 else round(rng.uniform(-5, 5), 3)) for s in sorted(seconds)]


def test_the_rows_are_those_a_lookup_per_reading_gives(conn: Conn) -> None:
    """On random histories: gaps, readings missing, some without a number, at one instant and a
    microsecond apart, in batches of every size and from any point on."""
    rng = random.Random(608)  # noqa: S311 - not for security
    seen: Counter[str] = Counter()
    for trial in range(40):
        spans = sorted(rng.sample([0, 40, 86_400, 9 * 86_400, 120 * 86_400], 3))
        ids = [signal(conn, f"r{trial}.{i}", random_readings(rng, spans)) for i in range(rng.randint(1, 4))]
        if rng.random() < 0.2:
            ids.append(rng.choice(ids))  # one signal feeding two inputs
        inputs = {f"in{i}": sig for i, sig in enumerate(ids)}
        if rng.random() < 0.5:
            inputs = {"t": runner.TIME, **inputs}
        for _ in range(6):
            align = rng.choice((0, 0, 4e-7, 1e-6, 0.5, 0.5000004, 1.25, 30, 3600))
            limit = rng.choice((1, 2, 7, 40, 1000))
            after = rng.choice((None, at(rng.choice(spans) + rng.randint(0, 60) / 2)))
            want = looked_up(conn, inputs, after, limit, align)
            assert runner._read(conn, inputs, after, limit, align) == want, (trial, align, limit, after)
            seen["joined" if len(ids) > 1 and want else "none" if not want else "one signal"] += 1
            seen["full batch"] += len(want) == limit
            seen["exact"] += align == 0 and len(ids) > 1 and bool(want)
    assert all(seen[k] >= 10 for k in ("joined", "none", "one signal", "full batch", "exact")), seen


def test_a_batch_passes_over_a_stretch_without_a_match(conn: Conn) -> None:
    """The limit counts joined rows: pages of the first signal with none don't end the read."""
    first = signal(conn, "g.first", [(s, s) for s in range(200)])
    other = signal(conn, "g.other", [(s, -s) for s in (0, 1, 2, 150, 151, 152, 153)])
    got = runner._read(conn, {"a": first, "b": other}, None, 5, 0.5)
    assert got == [(at(s), float(s), float(-s)) for s in (0, 1, 2, 150, 151)]


def binding(conn: Conn, inputs: dict[str, str], tag: str, **changes: Any) -> dict[str, Any]:
    outputs = {port: signal(conn, f"{tag}.{port}", []) for port in ("force", "friction")}
    return {
        "inputs": {"t": runner.TIME, **inputs},
        "outputs": outputs,
        "params": {},
        "window_kind": "fixed",
        "window_s": 10.0,
        "align_s": 2.0,
        "done_until": None,
    } | changes


def written(conn: Conn, b: dict[str, Any]) -> dict[str, list[tuple[datetime, float]]]:
    return {
        port: [
            (r["at"], r["value"])
            for r in conn.execute("SELECT at, value FROM samples WHERE signal_id = %s ORDER BY at", [sig])
        ]
        for port, sig in b["outputs"].items()
    }


def test_small_batches_and_interrupted_runs_write_what_one_run_does(
    conn: Conn, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Windows either side of a long stretch where pm is silent: whatever the batch, each window
    runs once, and a run stopped at its batch limit goes on from there."""
    rng = random.Random(1)  # noqa: S311 - not for security
    shots = [s for s in range(1200) if s % 10 < 8]
    v = signal(conn, "w.v", [(s, 0.2 + rng.random() / 10) for s in shots])
    ph = signal(conn, "w.ph", [(s - rng.random(), 50 + rng.random()) for s in shots])
    pm = signal(conn, "w.pm", [(s - rng.random(), 40 + rng.random()) for s in shots if not 200 <= s < 900])
    inputs = {"v": v, "ph": ph, "pm": pm}
    now = at(86_400)

    whole = binding(conn, inputs, "whole")
    once = runner.run_binding(conn, whole, PlungerFriction(), now)
    assert (once.windows, once.failed, once.error, once.caught_up) == (50, 0, None, True)
    assert once.done_until == at(1197)

    monkeypatch.setattr(runner, "MAX_ROWS", 25)  # two or three windows, and far less than the stretch
    small = binding(conn, inputs, "small")
    many = runner.run_binding(conn, small, PlungerFriction(), now)
    assert (many.windows, many.done_until, many.error, many.caught_up) == (50, at(1197), None, True)
    assert written(conn, small) == written(conn, whole)

    cut = binding(conn, inputs, "cut")
    windows = 0
    for _ in range(50):
        result = runner.run_binding(conn, cut, PlungerFriction(), now, batches=1)
        windows += result.windows
        assert result.windows and result.done_until != cut["done_until"]  # each run moves on
        cut["done_until"] = result.done_until
        if result.caught_up:
            break
    assert result.caught_up and windows == 50
    assert written(conn, cut) == written(conn, whole)


def test_runs_stopped_at_the_batch_limit_go_on_where_their_cut_rows_ended(
    conn: Conn, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Every other window lacks pm, so a batch takes several pages and the last one's rows are cut
    at the limit: the rows cut off are read by the next batch, or the next run."""
    seconds = [s for s in range(1200) if s % 10 < 8]
    v = signal(conn, "c.v", [(s, 0.2 + s / 10_000) for s in seconds])
    ph = signal(conn, "c.ph", [(s - 0.5, 50 + s / 100) for s in seconds])
    pm = signal(conn, "c.pm", [(s - 0.4, 40 + s / 100) for s in seconds if s // 10 % 2 == 0])
    inputs = {"v": v, "ph": ph, "pm": pm}
    whole = binding(conn, inputs, "c-whole", align_s=1.0)
    assert runner.run_binding(conn, whole, PlungerFriction(), at(86_400)).windows == 60

    monkeypatch.setattr(runner, "MAX_ROWS", 25)
    pages = [seconds[i : i + 25] for i in (0, 25)]
    joined = [sum(s // 10 % 2 == 0 for s in page) for page in pages]
    assert joined[0] < 25 < sum(joined)  # the first batch's second page is cut
    stopped = binding(conn, inputs, "c-stopped", align_s=1.0)
    runs = []
    for _ in range(60):
        result = runner.run_binding(conn, stopped, PlungerFriction(), at(86_400), batches=2)
        runs.append(result.windows)
        stopped["done_until"] = result.done_until
        if result.caught_up:
            break
    assert result.caught_up and sum(runs) == 60 and len(runs) >= 8
    assert written(conn, stopped) == written(conn, whole)


def test_a_late_reading_is_read_only_after_the_last_window_run(conn: Conn) -> None:
    first = signal(conn, "l.v", [(s, 0.2) for s in range(30)])
    other = signal(conn, "l.p", [(s, 50.0) for s in range(30) if s not in (5, 25)])
    b = binding(conn, {"v": first, "ph": other, "pm": other}, "late", align_s=0.5)
    done = runner.run_binding(conn, b, PlungerFriction(), now=at(25)).done_until
    assert done == at(19)  # [20, 30) isn't over
    conn.execute(
        "INSERT INTO samples (signal_id, at, value) VALUES (%s, %s, 60), (%s, %s, 60)",
        [other, at(5), other, at(25)],
    )
    rows = runner._read(conn, b["inputs"], done, 100, 0.5)
    assert [r[0] for r in rows] == [at(s) for s in range(20, 30)]
    assert rows[5] == (at(25), 0.2, 60.0, 60.0)


class Spy:
    """The statements that read the readings, and how many rows each gave back."""

    def __init__(self, monkeypatch: pytest.MonkeyPatch) -> None:
        self.seen: list[tuple[Any, Any]] = []
        self.rows: list[int] = []
        execute = psycopg.Cursor.execute

        def spy(cur: psycopg.Cursor[Any], query: Any, params: Any = None, **kw: Any) -> Any:
            out = execute(cur, query, params, **kw)
            text = query if isinstance(query, str) else query.as_string(cur)
            if "site_samples" in text:
                self.seen.append((text, params))
                self.rows.append(cur.rowcount)
            return out

        monkeypatch.setattr(psycopg.Cursor, "execute", spy)


def test_each_day_of_readings_is_read_once_however_many_readings_look_for_a_match(
    conn: Conn, monkeypatch: pytest.MonkeyPatch
) -> None:
    """#608: a lookup per reading searched every daily chunk: 30 days of 100 readings read the chunks
    over 90,000 times. Counted from the plans, so the machine's speed doesn't matter."""
    days, each = 30, 100
    times = [d * 86_400 + i * 60 for d in range(days) for i in range(each)]
    ids = [signal(conn, f"n.{i}", [(t - i, t) for t in times]) for i in range(3)]
    inputs = {f"in{i}": sig for i, sig in enumerate(ids)}
    chunks = len(conn.execute("SELECT show_chunks('samples')").fetchall())
    assert chunks >= days

    def scans(after: datetime | None, limit: int, want: int) -> int:
        with monkeypatch.context() as m:
            spy = Spy(m)
            assert len(runner._read(conn, inputs, after, limit, 30)) == want
        total = 0
        for query, params in spy.seen:
            row = conn.execute("EXPLAIN (ANALYZE, FORMAT JSON) " + query, params).fetchone()
            assert row
            total += scans_of_readings(row["QUERY PLAN"])
        return total

    assert (
        0 < scans(None, 100_000, days * each) <= len(ids) * (chunks + 1) + 2
    )  # and the first reading, looked for twice
    # A run that goes on from the day before the last touches the last days alone.
    assert 0 < scans(at((days - 2) * 86_400 + each * 60), 100_000, each) <= 4 * 3
    # And a full batch in the middle doesn't read the rest of the history to find where it ends.
    assert 0 < scans(at(0), each, each) <= 9 + 2 * 3


def test_a_page_of_a_slow_signal_doesnt_read_the_rest_of_the_history(
    conn: Conn, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A page that takes longer than a week to fill is looked for in stretches twice as long each
    time: 4 readings a day, 34 a page, over 100 days."""
    start = -200 * 86_400  # the whole of it before today
    slow = signal(conn, "s.slow", [(start + i * 21_600, i) for i in range(400)])
    with monkeypatch.context() as m:
        spy = Spy(m)
        page = readings.page(conn, slow, at(start), 34)
    assert [v for _, v in page] == [float(i) for i in range(1, 35)]
    total = 0
    for query, params in spy.seen:
        row = conn.execute("EXPLAIN (ANALYZE, FORMAT JSON) " + query, params).fetchone()
        assert row
        total += scans_of_readings(row["QUERY PLAN"])
    assert 0 < total <= 7 + 14 + 4, f"{total} reads of the days' chunks for a page of 9 days"


def test_a_page_has_the_readings_on_either_side_of_a_stretchs_end(conn: Conn) -> None:
    """The stretches meet: the last reading of one and the first after it are both in the page, once."""
    start, week = 0.0, 7 * 86_400
    ends = [start + week, start + 3 * week]  # a week, then two more
    seconds = [end + s for end in ends for s in (-1, -1e-6, 0, 1e-6, 1, 30)]
    slow = signal(conn, "b.slow", [(start, 0), *((s, i) for i, s in enumerate(seconds))])
    for limit in (len(seconds), 100):
        assert readings.page(conn, slow, at(start), limit) == [(at(s), float(i)) for i, s in enumerate(seconds)]


def test_pages_miss_nothing_over_a_long_gap_or_after_today(conn: Conn) -> None:
    days = [-900, -899, -892, -880, *range(-860, -800, 3), -30, -1, 0, 5000, 5001]
    ids = signal(conn, "e.gaps", [(d * 86_400, d) for d in days])
    for limit in (1, 3, 100):
        got: list[tuple[datetime, float]] = []
        while page := readings.page(conn, ids, got[-1][0] if got else None, limit):
            got += page
        assert got == [(at(d * 86_400), float(d)) for d in days], limit


def test_a_signal_much_denser_than_the_first_gives_back_one_reading_for_each_of_its(
    conn: Conn, monkeypatch: pytest.MonkeyPatch
) -> None:
    """What the runner holds is bounded by the batch, not by the other signals' rate."""
    first = signal(conn, "d.first", [(s, s) for s in range(100, 1000, 100)])
    dense = signal(conn, "d.dense", [(i / 10, i) for i in range(10_000)])
    spy = Spy(monkeypatch)
    rows = runner._read(conn, {"a": first, "b": dense}, None, 1000, 5)
    assert rows == [(at(s), float(s), s * 10.0) for s in range(100, 1000, 100)]
    assert max(spy.rows) == 9 and sum(spy.rows) == 2 + 9 + 9  # the first reading (twice), then each signal
