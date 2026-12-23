"""A signal's readings a batch at a time, oldest first, for the jobs that work through a history (the
model runner, T3.03, and the detectors, T3.04), without reading the rest of it for each batch
(#608, #628).

Through the `site_samples` view (row security) the database reads every reading a query may give
before it applies its limit. So a batch is looked for close by first, then in stretches each twice as
long.
"""

from collections.abc import Callable
from datetime import UTC, datetime, timedelta
from typing import Any, LiteralString

from psycopg import sql
from psycopg.rows import tuple_row

from tiles_api.store import Conn, one

NEAR = timedelta(days=7)  # how far past the last reading the next batch is looked for first

Bounds = list[tuple[LiteralString, datetime]]  # what `at` must be, e.g. ("<=", a time)


def page(
    conn: Conn, signal: str, after: datetime | None, limit: int, until: datetime | None = None
) -> list[tuple[datetime, float]]:
    """The signal's next `limit` readings (those with a number) after `after`, up to `until`."""

    def read(bounds: Bounds, limit: int) -> list[tuple[Any, ...]]:
        query = sql.SQL(
            "SELECT at, value FROM site_samples WHERE signal_id = %s AND value IS NOT NULL {} ORDER BY at LIMIT %s"
        ).format(within(sql.Identifier("at"), bounds))
        return fetch(conn, query, [signal, limit])

    return [(at, value) for at, value in in_stretches(conn, signal, after, limit, read, until)]


def in_stretches(
    conn: Conn,
    signal: str,
    after: datetime | None,
    limit: int,
    read: Callable[[Bounds, int], list[tuple[Any, ...]]],
    until: datetime | None = None,
) -> list[tuple[Any, ...]]:
    """The next `limit` rows after `after`, up to `until`, of what `read` gives within bounds (in
    time order, at most as many as it is told): a row per reading of `signal`, or per some of them."""
    if after is None:
        first = _first(conn, signal)
        if first is None:
            return []
        after = first - timedelta(microseconds=1)  # the database's times are whole microseconds
    last: Bounds = [("<=", until)] if until is not None else []
    # Past today there is little left: the last read goes to the end.
    now = datetime.now(UTC)
    end = now if until is None else min(now, until)
    rows: list[tuple[Any, ...]] = []
    span = NEAR
    while end - after > span and len(rows) < limit:
        to = after + span
        rows += read([(">", after), ("<=", to)], limit - len(rows))
        after, span = to, span * 2
    if len(rows) < limit:
        rows += read([(">", after), *last], limit - len(rows))
    return rows


def _first(conn: Conn, signal: str) -> datetime | None:
    """The signal's first reading. Any one of them, found without looking for the earliest, bounds the
    search: the database starts with the oldest chunk, so it is near the first, but needn't be."""
    query = sql.SQL("SELECT {} FROM site_samples WHERE signal_id = %s AND value IS NOT NULL {} {}")
    at, limit = sql.Identifier("at"), sql.SQL("LIMIT 1")
    some = fetch(conn, query.format(at, sql.SQL(""), limit), [signal])
    if not some:
        return None
    earliest = query.format(sql.SQL("min(at)"), within(at, [("<=", some[0][0])]), sql.SQL(""))
    first: datetime = one(next(iter(fetch(conn, earliest, [signal])), None))[0]
    return first


def within(at: sql.Composable, bounds: Bounds) -> sql.Composed:
    """The bounds as conditions on `at`, written into the query (literals): nothing for a bound that
    is missing, so the planner skips the chunks outside."""
    return sql.SQL(" ").join(sql.SQL("AND {} {} {}").format(at, sql.SQL(op), sql.Literal(t)) for op, t in bounds)


def fetch(conn: Conn, query: sql.Composed, params: list[Any]) -> list[tuple[Any, ...]]:
    # Plain tuples, whatever the connection's rows; never prepared: a plan made for any times couldn't
    # skip the other chunks.
    return list(conn.cursor(row_factory=tuple_row).execute(query, params, prepare=False))
