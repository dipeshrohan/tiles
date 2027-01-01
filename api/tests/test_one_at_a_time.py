"""One person's changes at the same moment (two tabs, a button pressed twice) are made one after the
other (#691).

Every request used to lock its person's row until it ended, so what one person did was always in
order. It no longer does: an endpoint that reads rows and then writes them keeps its own order, with
`ctx.one_at_a_time` for a person's own rows and a row lock for the site's. Here each such change is
held open just before its audit entry while the same person sends another: both must be decided, and
audited, as if sent in turn."""

import json
import uuid
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from typing import Any

import psycopg
import pytest
from fastapi.testclient import TestClient
from test_auth import bearer, prod, site, token  # noqa: F401 - prod and site are fixtures
from test_sign_in_row import held_open, sql, status, until_waiting

from tiles_api.api_views import MAX_VIEWS

ANA = {"realm_access": {"roles": ["tiles-admin"]}}
PREFS = {
    "theme": "dark",
    "density": "compact",
    "language": "de",
    "numbers": "auto",
    "time_zone": "site",
    "motion": "system",
    "shortcuts": True,
    "start": None,
}
CARDS = ["warnings", "reviews"]


class Ana:
    """One person on a site, and the database they change."""

    def __init__(self, client: TestClient, database_url: str, site: str) -> None:  # noqa: F811
        self.client, self.db, self.site = client, database_url, site
        assert self.call("GET", "/me").json()["role"] == "admin"
        self.id = str(sql(database_url, "SELECT id FROM users")[0][0])

    def call(self, method: str, path: str, body: Any = None) -> Any:
        kwargs = {} if body is None else {"json": body}
        return self.client.request(method, f"/sites/{self.site}{path}", headers=bearer(token(**ANA)), **kwargs)

    def made(self, query: str, *args: Any) -> str:
        """Runs an INSERT … RETURNING (the site's id first) and returns what it made."""
        return str(sql(self.db, query, self.site, *args)[0][0])

    def at_once(self, first: Callable[[], Any], second: Callable[[], Any], answer: int = 200) -> Any:
        """Sends `second` while `first` is about to write its audit entry; returns what it answers."""
        self.since = sql(self.db, "SELECT coalesce(max(id), 0) FROM audit_log")[0][0]
        with held_open(self.db, "audit_log", first, answer) as pool:
            other = pool.submit(second)
            until_waiting(self.db, 2)
        return other.result(10)

    def audited(self) -> list[tuple[str, Any, Any]]:
        return sql(self.db, "SELECT action, before, after FROM audit_log WHERE id > %s ORDER BY id", self.since)


@pytest.fixture
def ana(prod: TestClient, database_url: str, site: str) -> Ana:  # noqa: F811 - fixtures
    return Ana(prod, database_url, site)


def signal(ana: Ana, tag: str = "press.force") -> str:
    return ana.made(
        "INSERT INTO signals (site_id, tag, source) VALUES (%s, %s, 'import:x')"
        " ON CONFLICT (site_id, tag) DO UPDATE SET tag = EXCLUDED.tag RETURNING id",
        tag,
    )


# --- a person's own rows ----------------------------------------------------------------------


@pytest.mark.parametrize(
    ("path", "first", "second", "key"),
    [
        ("/me/preferences", PREFS, {**PREFS, "theme": "light"}, "theme"),
        ("/me/home", {"cards": CARDS}, {"cards": CARDS[:1]}, "cards"),
        (
            "/notifications/preferences",
            {"on_raised": True, "on_assigned": True},
            {"on_raised": False, "on_assigned": True},
            "on_raised",
        ),
    ],
)
def test_the_second_change_replaces_the_first(
    ana: Ana, path: str, first: dict[str, Any], second: dict[str, Any], key: str
) -> None:
    other = ana.at_once(lambda: ana.call("PUT", path, first), lambda: ana.call("PUT", path, second))
    assert other.status_code == 200, other.text
    [(_, _, one_after), (_, two_before, two_after)] = ana.audited()
    assert (one_after[key], two_before[key], two_after[key]) == (first[key], first[key], second[key])


def test_a_home_reset_while_it_is_changed_is_reset(ana: Ana) -> None:
    other = ana.at_once(lambda: ana.call("PUT", "/me/home", {"cards": CARDS}), lambda: ana.call("DELETE", "/me/home"))
    assert other.status_code == 204
    assert [b and b["cards"] for _, b, _ in ana.audited()][1:] == [CARDS]
    assert ana.call("GET", "/me/home").json()["cards"] is None


def test_the_limit_of_saved_views_holds(ana: Ana) -> None:
    sql(
        ana.db,
        "INSERT INTO saved_views (site_id, owner_id, page, name, query)"
        " SELECT %s, %s, 'signals', 'View ' || n, '{}' FROM generate_series(1, %s) n",
        ana.site,
        ana.id,
        MAX_VIEWS - 1,
    )

    def save(name: str) -> Any:
        return ana.call("POST", "/views", {"name": name, "page": "signals", "query": {"q": "press"}})

    other = ana.at_once(lambda: save("The last"), lambda: save("One more"), 201)
    assert (other.status_code, other.json()["code"]) == (409, "view.too_many")


def test_two_views_given_one_name_at_once(ana: Ana) -> None:
    def save(name: str) -> str:
        body = {"name": name, "page": "signals", "query": {"q": "press"}}
        return str(ana.call("POST", "/views", body).json()["id"])

    one, two = save("One"), save("Two")
    other = ana.at_once(
        lambda: ana.call("PATCH", f"/views/{one}", {"name": "Mine"}),
        lambda: ana.call("PATCH", f"/views/{two}", {"name": "Mine"}),
    )
    assert (other.status_code, other.json()["code"]) == (409, "view.name_taken")


def test_a_view_is_deleted_once(ana: Ana) -> None:
    view = ana.call("POST", "/views", {"name": "Mine", "page": "signals", "query": {"q": "press"}}).json()["id"]

    def delete() -> Any:
        return ana.call("DELETE", f"/views/{view}")

    assert ana.at_once(delete, delete, 204).status_code == 404
    assert [a for a, *_ in ana.audited()] == ["view.delete"]


def test_a_view_deleted_while_it_is_changed_was_as_changed(ana: Ana) -> None:
    view = ana.call("POST", "/views", {"name": "Mine", "page": "signals", "query": {"q": "press"}}).json()["id"]
    other = ana.at_once(
        lambda: ana.call("PATCH", f"/views/{view}", {"name": "Ours"}), lambda: ana.call("DELETE", f"/views/{view}")
    )
    assert other.status_code == 204
    assert [(a, before["name"]) for a, before, _ in ana.audited()] == [("view.update", "Mine"), ("view.delete", "Ours")]


def test_marking_the_inbox_read_in_two_orders_at_once(ana: Ana) -> None:
    for n in range(3):
        ana.made(
            "INSERT INTO imports (site_id, name, created_by, created_at) VALUES (%s, %s, %s, now() - interval '1 day')"
            " RETURNING id",
            f"file-{n}.csv",
            ana.id,
        )
    keys = [i["key"] for i in ana.call("GET", "/inbox").json()["items"]]
    assert len(keys) == 3

    def read(order: list[str]) -> Any:
        return ana.call("POST", "/inbox/read", {"keys": order})

    with ThreadPoolExecutor(2) as pool:
        with psycopg.connect(ana.db) as conn:  # the middle one is being marked: each has its first, and waits
            conn.execute(
                "INSERT INTO inbox_reads (site_id, user_id, key) VALUES (%s, %s, %s)", [ana.site, ana.id, keys[1]]
            )
            answers = [pool.submit(read, order) for order in (keys, keys[::-1])]
            until_waiting(ana.db, 2)
            conn.rollback()
        assert [status(a) for a in answers] == [200, 200]
    assert ana.call("GET", "/inbox").json()["unread"] == 0


def test_an_answer_rated_while_its_conversation_is_deleted(ana: Ana) -> None:
    talk = ana.made("INSERT INTO conversations (site_id, user_id) VALUES (%s, %s) RETURNING id", ana.id)
    text = json.dumps([{"type": "text", "text": "DC-01 is worn."}])
    sql(ana.db, "INSERT INTO conversation_messages VALUES (%s, 0, 'assistant', %s::jsonb)", talk, text)
    other = ana.at_once(
        lambda: ana.call("DELETE", f"/copilot/conversations/{talk}"),
        lambda: ana.call("PUT", f"/copilot/conversations/{talk}/messages/0/feedback", {"rating": "up"}),
        204,
    )
    assert (other.status_code, other.json()["code"]) == (404, "conversation.not_found")


def test_a_sessions_share_of_ux_events_holds(ana: Ana) -> None:
    sql(ana.db, "UPDATE orgs SET ux_analytics = true")
    session = uuid.uuid4().hex

    def send() -> Any:
        events = [{"kind": "page", "name": "home"}] * 50
        return ana.call("POST", "/ux-events", {"session": session, "events": events})

    try:
        for _ in range(11):
            assert send().json() == {"stored": 50}
        with ThreadPoolExecutor(2) as pool:
            with psycopg.connect(ana.db) as conn:
                conn.execute("LOCK TABLE ux_events IN SHARE MODE")  # read, and not written
                answers = [pool.submit(send) for _ in range(2)]
                until_waiting(ana.db, 2)
                conn.rollback()
            assert sorted(a.result(10).json()["stored"] for a in answers) == [0, 50]
    finally:
        sql(ana.db, "UPDATE orgs SET ux_analytics = false")


# --- the site's rows --------------------------------------------------------------------------


def app(ana: Ana) -> str:
    query = (
        "INSERT INTO apps (site_id, number, name, template, template_version, config, created_by)"
        " VALUES (%s, 1, 'Wear', 'wear-check', 1, '{}', 'Ana') RETURNING number"
    )
    return f"/apps/{ana.made(query)}"


def document(ana: Ana) -> str:
    query = (
        "INSERT INTO documents (site_id, number, title, filename, content_type, pages, size, sha256, content,"
        " uploaded_by) VALUES (%s, 1, 'SOP', 'sop.txt', 'text/plain', 1, 1, 'x', 'x', 'Ana') RETURNING number"
    )
    return f"/documents/{ana.made(query)}"


def template(ana: Ana) -> str:
    query = (
        "INSERT INTO detector_templates (site_id, name, machine_kind, measure, grid, horizon_s, lateness_s)"
        " VALUES (%s, 't', 'press', 'force', '{}', 60, 60) RETURNING id"
    )
    return f"/detector-templates/{ana.made(query)}"


def detector(ana: Ana) -> str:
    query = "INSERT INTO detectors (site_id, signal_id, name, config) VALUES (%s, %s, %s, '{}') RETURNING id"
    return f"/detectors/{ana.made(query, signal(ana), uuid.uuid4().hex)}"


def model(ana: Ana) -> str:
    return str(
        sql(
            ana.db,
            "INSERT INTO models (org_id, key, version, name) SELECT org_id, 'm', '1.0.0', 'M'"
            " FROM sites WHERE id = %s ON CONFLICT (org_id, key, version) DO UPDATE SET name = 'M' RETURNING id",
            ana.site,
        )[0][0]
    )


def binding(ana: Ana) -> str:
    query = (
        "INSERT INTO model_bindings (site_id, name, model_id, inputs, outputs, window_kind, window_s)"
        " VALUES (%s, %s, %s, '{}', '{}', 'gap', 1) RETURNING id"
    )
    return f"/model-bindings/{ana.made(query, uuid.uuid4().hex, model(ana))}"


@pytest.mark.parametrize(
    ("thing", "answers"),
    [(app, (204, 404)), (document, (204, 404)), (template, (204, 404)), (detector, (204, 204)), (binding, (204, 204))],
)
def test_what_is_removed_or_stopped_twice_at_once_is_so_once(
    ana: Ana, thing: Callable[[Ana], str], answers: tuple[int, int]
) -> None:
    path = thing(ana)
    other = ana.at_once(lambda: ana.call("DELETE", path), lambda: ana.call("DELETE", path), answers[0])
    assert other.status_code == answers[1], other.text
    assert len(ana.audited()) == 1


@pytest.mark.parametrize("thing", [detector, binding])
def test_nothing_runs_once_it_is_stopped(ana: Ana, thing: Callable[[Ana], str]) -> None:
    path = thing(ana)
    other = ana.at_once(lambda: ana.call("DELETE", path), lambda: ana.call("POST", f"{path}/run"), 204)
    assert other.status_code == 409, other.text


def test_each_change_to_a_detector_replaces_the_last(ana: Ana) -> None:
    path = detector(ana)
    other = ana.at_once(
        lambda: ana.call("PATCH", path, {"asset": "DC-01"}), lambda: ana.call("PATCH", path, {"asset": "DC-02"})
    )
    assert other.status_code == 200, other.text
    assert [b["asset"] for _, b, _ in ana.audited()] == [None, "DC-01"]


def test_each_change_to_an_app_replaces_the_last(ana: Ana) -> None:
    config = {"signal": signal(ana)}
    made = ana.call("POST", "/apps", {"name": "Wear", "template": "wear-check", "config": config})
    assert made.status_code == 201, made.text
    path = f"/apps/{made.json()['number']}"

    def rename(name: str) -> Any:
        return ana.call("PUT", path, {"name": name, "config": config})

    assert ana.at_once(lambda: rename("One"), lambda: rename("Two")).status_code == 200
    assert [b["name"] for _, b, _ in ana.audited()] == ["Wear", "One"]


def test_a_sweep_is_cancelled_once(ana: Ana) -> None:
    sweep = ana.made(
        "INSERT INTO sweeps (site_id, model_id, model_key, version, params, x, cache_key, total, created_by)"
        """ VALUES (%s, %s, 'm', '1.0.0', '{}', '{"param": "a", "from": 0, "to": 1, "steps": 2}', 'k', 2, 'Ana')"""
        " RETURNING id",
        model(ana),
    )

    def cancel() -> Any:
        return ana.call("POST", f"/sweeps/{sweep}/cancel")

    assert ana.at_once(cancel, cancel).status_code == 409
    assert len(ana.audited()) == 1


def test_each_change_to_when_work_orders_are_drafted_replaces_the_last(ana: Ana) -> None:
    def put(days: int) -> Any:
        return ana.call("PUT", "/work-orders/policy", {"lead_days": days})

    assert ana.at_once(lambda: put(7), lambda: put(14)).status_code == 200
    assert [b["lead_days"] for _, b, _ in ana.audited()] == [None, 7]


def test_a_model_bound_twice_at_once_is_told_the_name_is_taken(ana: Ana) -> None:
    inputs = {"t": "@time", **{port: signal(ana, f"dc1.{port}") for port in ("v", "ph", "pm")}}
    body = {"name": "dc1", "model": "plunger-friction", "inputs": inputs, "window": {"kind": "gap", "seconds": 2}}

    def bind() -> Any:
        return ana.call("POST", "/model-bindings", body)

    other = ana.at_once(bind, bind, 201)
    assert (other.status_code, other.json()["code"]) == (409, "model_binding.name_taken")


def test_the_same_readings_imported_in_two_orders_at_once(ana: Ana) -> None:
    press = signal(ana)
    times = [f"2026-05-01T06:00:0{n}+00:00" for n in range(3)]
    runs = [ana.call("POST", "/imports", {"name": f"{n}.csv"}).json()["id"] for n in range(2)]

    def send(run: str, order: list[str]) -> Any:
        samples = [{"signal": "press.force", "at": at, "value": 1.0} for at in order]
        return ana.call("POST", f"/imports/{run}/samples", {"samples": samples})

    with ThreadPoolExecutor(2) as pool:
        with psycopg.connect(ana.db) as conn:  # the middle one is being stored: each has its first, and waits
            conn.execute("INSERT INTO samples (signal_id, at, value) VALUES (%s, %s, 1)", [press, times[1]])
            answers = [pool.submit(send, runs[0], times), pool.submit(send, runs[1], times[::-1])]
            until_waiting(ana.db, 2)
            conn.rollback()
        assert [status(a) for a in answers] == [200, 200]
    assert sql(ana.db, "SELECT count(*) FROM samples WHERE signal_id = %s", press) == [(3,)]


TAGS = ["press.a", "press.b", "press.c"]


def opposed(ana: Ana, held: str, *requests: Callable[[], Any]) -> None:
    """Sends requests that lock the same rows in opposite orders, while the middle row is held: each
    has its first by then, and waits. All must answer."""
    with ThreadPoolExecutor(len(requests)) as pool:
        with psycopg.connect(ana.db) as conn:
            conn.execute(held)
            answers = [pool.submit(r) for r in requests]
            until_waiting(ana.db, len(requests))
            conn.rollback()
        assert [status(a) for a in answers] == [200] * len(requests)


def readings(ana: Ana, tags: list[str]) -> Callable[[], Any]:
    run = ana.call("POST", "/imports", {"name": "a.csv"}).json()["id"]
    # A time of its own: readings an earlier test stored would be skipped, and wait for nothing.
    [(at,)] = sql(ana.db, "SELECT coalesce(max(at), '2026-05-01T06:00Z') + interval '1 minute' FROM samples")
    samples = [{"signal": tag, "at": at.isoformat(), "value": 1.0} for tag in tags]
    return lambda: ana.call("POST", f"/imports/{run}/samples", {"samples": samples})


MIDDLE = "SELECT 1 FROM signals WHERE tag = 'press.b' FOR UPDATE"


def test_signals_checked_while_their_readings_are_imported(ana: Ana) -> None:
    for tag in TAGS:
        signal(ana, tag)
    opposed(ana, MIDDLE, readings(ana, TAGS[::-1]), lambda: ana.call("POST", "/signals/quality", {}))


def test_units_of_one_file_while_anothers_readings_are_imported(ana: Ana) -> None:
    for tag in TAGS:
        signal(ana, tag)
    run = ana.call("POST", "/imports", {"name": "b.csv"}).json()["id"]
    units = {"units": dict.fromkeys(TAGS, "bar")}
    opposed(ana, MIDDLE, readings(ana, TAGS[::-1]), lambda: ana.call("POST", f"/imports/{run}/units", units))


def test_the_same_past_jobs_imported_in_two_orders_at_once(ana: Ana) -> None:
    def send(coded: list[str], plain: str) -> Callable[[], Any]:
        run = ana.call("POST", "/imports", {"name": "jobs.csv", "kind": "maintenance"}).json()["id"]
        job = {"type": "repair", "asset": "DC-01", "reported_at": "2026-05-01T06:00:00+00:00"}
        # Jobs with the same fields are stored together: those with a code first, in one statement.
        jobs = [{**job, "work_order": n, "code": "E1"} for n in coded] + [{**job, "work_order": plain}]
        return lambda: ana.call("POST", f"/imports/{run}/maintenance-jobs", {"jobs": jobs})

    first, second = send(["1", "3"], "2"), send(["2", "3"], "1")
    assert first().status_code == 200
    opposed(ana, "SELECT 1 FROM maintenance_jobs WHERE work_order = '3' FOR UPDATE", first, second)


def test_each_change_to_the_sites_settings_replaces_the_last(ana: Ana) -> None:
    def put(path: str, body: dict[str, Any]) -> Callable[[], Any]:
        return lambda: ana.call("PUT", path, body)

    codes = "/planned-codes"
    assert ana.at_once(put(codes, {"codes": ["PM"]}), put(codes, {"codes": ["SETUP"]})).status_code == 200
    assert [b["codes"] for _, b, _ in ana.audited()] == [[], ["PM"]]
    teams = "/notifications/teams"
    assert ana.at_once(put(teams, {"on_raised": False}), put(teams, {"on_raised": True})).status_code == 200
    assert [b["on_raised"] for _, b, _ in ana.audited()] == [True, False]
    limit = "/recommendation-limits/die-porosity/speed_set"
    assert ana.at_once(put(limit, {"min": 1, "max": 2}), put(limit, {"min": 1, "max": 3})).status_code == 200
    assert [b and b["max"] for _, b, _ in ana.audited()] == [None, 2]
