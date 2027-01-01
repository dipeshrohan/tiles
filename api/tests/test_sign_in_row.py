"""What reading a person's row promises on every request, and that it makes nobody wait (#691).

Each request finds its person's row (`identity.ensure_user`) before anything else. What that decides
comes from the row as it is then, never from one remembered:

- an identity known in one organisation is refused in another, and the row stays as it was;
- a person an admin or SCIM made is linked by their email, and someone who signs in through another
  issuer moves to it; never to another identity of the same issuer (`test_auth`, `test_scim`,
  `test_org_sign_in`);
- a new name or email in the token is kept at once, unless the email is another person's now;
- a deactivated or deleted person is refused from the next request on, and so is someone whose
  organisation's provider is removed or enforced (`test_org_sign_in`);
- two first sign-ins at the same moment make one person;
- confirming a provider is in the audit log once;
- a role an admin changes counts from the next request on.

The row is written only when there is something to write, and no request waits for another's."""

import threading
import time
from collections.abc import Callable, Iterator
from concurrent.futures import Future, ThreadPoolExecutor
from contextlib import contextmanager
from typing import Any

import psycopg
import pytest
from fastapi.testclient import TestClient
from test_auth import ISSUER, bearer, make_client, prod, site, token  # noqa: F401 - prod and site are fixtures
from test_org_sign_in import PROVIDER, acme_admin, lee_in_entra
from test_scim import entra_user, patch, scim  # noqa: F401 - scim is a fixture

DEV = {"X-Tiles-User": "ana@example.com"}
ANSWERS_WITHIN = 10  # seconds; a request that waits for the held one never answers


@pytest.fixture(params=["provider", "development"])
def person(request: pytest.FixtureRequest, database_url: str) -> Iterator[tuple[TestClient, dict[str, str]]]:
    """An API and one person's headers, with each of the two sign-ins."""
    if request.param == "provider":
        with make_client(database_url) as client:
            yield client, bearer(token())
    else:
        with make_client(database_url, env="test", issuer=None) as client:
            yield client, DEV


def sql(database_url: str, query: str, *args: Any) -> list[tuple[Any, ...]]:
    with psycopg.connect(database_url) as conn:
        cur = conn.execute(query, args)
        return cur.fetchall() if cur.description else []


def waiting(database_url: str) -> int:
    """How many of the API's statements wait for a lock."""
    return int(
        sql(
            database_url,
            "SELECT count(*) FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'",
        )[0][0]
    )


@contextmanager
def held_open(
    database_url: str, table: str, send: Callable[[], Any], answer: int = 200
) -> Iterator[ThreadPoolExecutor]:
    """Sends a request that stays open: it has its person, and waits for `table`, which is locked
    until the block ends. Then the request must give its `answer`."""
    with ThreadPoolExecutor(4) as pool:
        with psycopg.connect(database_url) as lock:
            lock.execute(f"LOCK TABLE {table} IN ACCESS EXCLUSIVE MODE")
            slow = pool.submit(send)
            until = time.monotonic() + ANSWERS_WITHIN
            while not waiting(database_url):
                assert time.monotonic() < until and not slow.done(), "the slow request isn't waiting"
                time.sleep(0.02)
            try:
                yield pool
                assert not slow.done()
            finally:
                lock.rollback()
        assert status(slow) == answer


def status(answer: "Future[Any]") -> int:
    return int(answer.result(ANSWERS_WITHIN).status_code)


# --- what the row decides ---------------------------------------------------------------------


def test_an_identity_of_another_organisation_is_refused_and_its_row_stays(
    prod: TestClient,  # noqa: F811 - a fixture
    database_url: str,
    site: str,  # noqa: F811 - a fixture
) -> None:
    assert prod.get(f"/sites/{site}/me", headers=bearer(token())).status_code == 200
    everything = "SELECT email, name, org_id, last_seen_at FROM users"
    before = sql(database_url, everything)
    moved = bearer(token(tiles_org="acme", name="Someone else", email="other@example.com"))
    refused = prod.get("/sites", headers=moved)
    assert (refused.status_code, refused.json()["code"]) == (403, "sign_in.other_organisation")
    assert sql(database_url, everything) == before


def test_a_new_name_or_email_is_kept_at_once(
    prod: TestClient,  # noqa: F811 - a fixture
    database_url: str,
    site: str,  # noqa: F811 - a fixture
) -> None:
    def me(**claims: Any) -> tuple[str, str]:
        body = prod.get(f"/sites/{site}/me", headers=bearer(token(**claims))).json()
        kept = sql(database_url, "SELECT name, email FROM users WHERE oidc_subject = 'user-1'")
        assert kept == [(body["name"], body["email"])]
        return body["name"], body["email"]

    assert me() == ("Ana Lopez", "ana@example.com")
    assert me() == ("Ana Lopez", "ana@example.com")  # seen a moment ago
    assert me(name="Ana Lopez-Ruiz") == ("Ana Lopez-Ruiz", "ana@example.com")
    assert me(name="Ana Lopez-Ruiz", email="ana.ruiz@example.com") == ("Ana Lopez-Ruiz", "ana.ruiz@example.com")
    # An email that is another person's stays theirs; the name is still kept.
    assert prod.get("/sites", headers=bearer(token(sub="bo", email="bo@example.com", name="Bo"))).status_code == 200
    assert me(name="Ana", email="bo@example.com") == ("Ana", "ana.ruiz@example.com")
    assert sql(database_url, "SELECT name FROM users WHERE email = 'bo@example.com'") == [("Bo",)]


@pytest.mark.parametrize("change", ["active = false", "active = false, deleted_at = now()"])
def test_a_deactivated_or_deleted_person_is_refused_at_once(
    person: tuple[TestClient, dict[str, str]],
    database_url: str,
    site: str,  # noqa: F811 - a fixture
    change: str,
) -> None:
    client, me = person
    for _ in range(2):  # seen a moment ago
        assert client.get(f"/sites/{site}/me", headers=me).status_code == 200
    seen = sql(database_url, "SELECT last_seen_at FROM users")
    sql(database_url, f"UPDATE users SET {change}")  # noqa: S608 - from the parameters above
    refused = client.get(f"/sites/{site}/me", headers=me)
    assert (refused.status_code, refused.json()["code"]) == (403, "account.deactivated")
    assert sql(database_url, "SELECT last_seen_at FROM users") == seen
    sql(database_url, "UPDATE users SET active = true, deleted_at = NULL")
    assert client.get(f"/sites/{site}/me", headers=me).status_code == 200


def test_a_role_an_admin_changes_counts_at_once(
    person: tuple[TestClient, dict[str, str]],
    database_url: str,
    site: str,  # noqa: F811 - a fixture
) -> None:
    client, me = person
    assert client.get(f"/sites/{site}/me", headers=me).status_code == 200
    for role in ("viewer", "admin", "engineer"):
        sql(database_url, "UPDATE site_members SET role = %s", role)
        assert client.get(f"/sites/{site}/me", headers=me).json()["role"] == role
    sql(database_url, "UPDATE users SET org_admin = true")
    assert client.get(f"/sites/{site}/me", headers=me).json()["role"] == "admin"


def test_the_development_identity_never_renames_a_person(
    database_url: str,
    site: str,  # noqa: F811 - a fixture
) -> None:
    with make_client(database_url, env="test", issuer=None) as dev:
        dev.get(f"/sites/{site}/me", headers=DEV)
        sql(database_url, "UPDATE users SET name = 'Ana Lopez', last_seen_at = now() - interval '1 day'")
        assert dev.get(f"/sites/{site}/me", headers=DEV).json()["name"] == "Ana Lopez"
    assert sql(database_url, "SELECT name, last_seen_at > now() - interval '1 minute' FROM users") == [
        ("Ana Lopez", True)
    ]


@pytest.mark.parametrize("made_before", [False, True])
def test_first_sign_ins_at_the_same_moment_make_one_person_and_all_answer(
    person: tuple[TestClient, dict[str, str]],
    database_url: str,
    site: str,  # noqa: F811 - a fixture
    made_before: bool,
) -> None:
    """A page sends several requests at once, so a person's first sign-in may be several."""
    client, me = person
    paths = ["/sites", f"/sites/{site}/me"] * 2
    for _ in range(10):  # the moment is short: several chances to meet in it
        sql(database_url, "TRUNCATE users CASCADE")
        if made_before:
            made = "INSERT INTO users (org_id, email, name) SELECT org_id, 'ana@example.com', 'Ana' FROM sites"
            sql(database_url, made)
        start = threading.Barrier(len(paths))

        def first(path: str, start: threading.Barrier = start) -> int:
            start.wait()
            return client.get(path, headers=me).status_code

        with ThreadPoolExecutor(len(paths)) as pool:
            assert list(pool.map(first, paths)) == [200] * len(paths)
        assert sql(database_url, "SELECT email FROM users") == [("ana@example.com",)]
        assert sql(database_url, "SELECT count(*) FROM site_members") == [(1,)]


def test_confirming_a_provider_is_in_the_audit_log_once(
    prod: TestClient,  # noqa: F811 - a fixture
    database_url: str,
    site: str,  # noqa: F811 - a fixture
) -> None:
    confirmed = (
        "SELECT a.actor_name, a.actor_id = u.id FROM audit_log a LEFT JOIN users u ON u.email = 'lee@acme.example'"
        " WHERE a.org_id = u.org_id AND a.action = 'org.identity_provider.confirm'"
    )
    assert prod.put("/org/identity-provider", headers=acme_admin(), json=PROVIDER).status_code == 200
    assert sql(database_url, confirmed) == []
    for _ in range(3):
        assert prod.get("/sites", headers=lee_in_entra()).status_code == 200
    assert sql(database_url, confirmed) == [("Lee Park", True)]


def test_changes_to_an_organisations_sign_in_are_made_one_at_a_time(
    prod: TestClient,  # noqa: F811 - a fixture
    database_url: str,
    site: str,  # noqa: F811 - a fixture
) -> None:
    """While an admin's new provider is being saved, the one it replaces is neither confirmed nor
    enforced: what follows is decided on what was saved."""
    other = {**PROVIDER, "issuer": "https://login.microsoftonline.com/6f1d0a59-0000-4000-8000-000000000009/v2.0"}

    def save(body: dict[str, Any], headers: dict[str, str]) -> Any:
        return prod.put("/org/identity-provider", headers=headers, json=body)

    kept = "SELECT issuer, verified_at IS NOT NULL, enforced FROM org_identity_providers"
    assert save(PROVIDER, acme_admin()).status_code == 200
    with held_open(database_url, "audit_log", lambda: save(other, acme_admin())) as pool:
        confirm = pool.submit(prod.get, "/sites", headers=lee_in_entra())
        time.sleep(0.5)
    assert status(confirm) == 401
    assert sql(database_url, kept) == [(other["issuer"], False, False)]

    assert save(PROVIDER, acme_admin()).status_code == 200
    assert prod.get("/sites", headers=lee_in_entra()).status_code == 200  # confirmed
    lee = lee_in_entra(roles=["tiles-admin"])
    with held_open(
        database_url, "audit_log", lambda: save(other, acme_admin(sub="jo", email="jo@acme.example"))
    ) as pool:
        enforce = pool.submit(save, {**PROVIDER, "enforced": True}, lee)
        time.sleep(0.5)
    assert status(enforce) in (401, 409)
    assert sql(database_url, kept) == [(other["issuer"], False, False)]


def test_a_person_scim_renames_keeps_their_sign_in(
    scim: tuple[TestClient, dict[str, str]],  # noqa: F811 - a fixture
    database_url: str,
) -> None:
    c, auth = scim
    uid = c.post("/scim/v2/Users", headers=auth, json=entra_user()).json()["id"]
    mia = {"sub": "mia", "tiles_org": "acme", "name": "Mia Chen"}
    assert c.get("/sites", headers=bearer(token(**mia, email="mia@acme.example"))).status_code == 200
    rename = patch({"op": "Replace", "path": "displayName", "value": "Mia Berg"})
    assert c.patch(f"/scim/v2/Users/{uid}", headers=auth, json=rename).json()["displayName"] == "Mia Berg"
    # The token's name counts while they use it: an old token brings the old name back, a new one the new.
    who = "SELECT id::text, name FROM users WHERE oidc_subject = 'mia'"
    assert c.get("/sites", headers=bearer(token(**mia, email="mia@acme.example"))).status_code == 200
    assert sql(database_url, who) == [(uid, "Mia Chen")]
    renamed = bearer(token(**{**mia, "name": "Mia Berg"}, email="mia@acme.example"))
    assert c.get("/sites", headers=renamed).status_code == 200
    assert sql(database_url, who) == [(uid, "Mia Berg")]


@pytest.mark.parametrize("first", ["the visit", "the deletion"])
def test_a_first_visit_while_scim_deletes_the_person_leaves_no_membership(
    scim: tuple[TestClient, dict[str, str]],  # noqa: F811 - a fixture
    database_url: str,
    first: str,
) -> None:
    """Someone deleted and made again later starts with no role on any site."""
    c, auth = scim
    uid = c.post("/scim/v2/Users", headers=auth, json=entra_user()).json()["id"]
    mia = bearer(token(sub="mia", email="mia@acme.example", tiles_org="acme"))
    assert c.get("/sites", headers=mia).status_code == 200
    with psycopg.connect(database_url) as conn:
        made = "INSERT INTO sites (org_id, slug, name) SELECT org_id, 'works', 'Works' FROM users WHERE id = %s"
        ((plant,),) = conn.execute(made + " RETURNING id", [uid]).fetchall()

    def visit() -> Any:
        return c.get(f"/sites/{plant}/signals", headers=mia)

    def delete() -> Any:
        return c.delete(f"/scim/v2/Users/{uid}", headers=auth)

    if first == "the visit":
        with held_open(database_url, "signals", visit) as pool:
            other = pool.submit(delete)
            time.sleep(0.5)
        assert status(other) == 204
    else:
        with held_open(database_url, "audit_log", delete, 204) as pool:
            other = pool.submit(visit)
            time.sleep(0.5)
        assert status(other) == 403
    assert sql(database_url, "SELECT count(*) FROM site_members WHERE user_id = %s", uid) == [(0,)]
    assert visit().status_code == 403


# --- nobody waits -----------------------------------------------------------------------------


@pytest.mark.parametrize("seen", ["now()", "now() - interval '1 hour'"])
def test_a_slow_request_holds_up_none_of_the_same_persons(
    person: tuple[TestClient, dict[str, str]],
    database_url: str,
    site: str,  # noqa: F811 - a fixture
    seen: str,
) -> None:
    client, me = person
    assert client.get(f"/sites/{site}/me", headers=me).status_code == 200
    sql(database_url, f"UPDATE users SET last_seen_at = {seen}")  # noqa: S608 - from the parameters above
    with held_open(database_url, "signals", lambda: client.get(f"/sites/{site}/signals", headers=me)) as pool:
        assert status(pool.submit(client.get, f"/sites/{site}/me", headers=me)) == 200
        assert status(pool.submit(client.get, "/sites", headers=me)) == 200
        # A write, which refers to the person's row.
        view = {"name": "Mine", "page": "signals", "query": {"q": "press"}}
        assert status(pool.submit(client.post, f"/sites/{site}/views", headers=me, json=view)) == 201


def test_a_new_name_waits_for_no_request_and_is_kept_by_the_next(
    prod: TestClient,  # noqa: F811 - a fixture
    database_url: str,
    site: str,  # noqa: F811 - a fixture
) -> None:
    assert prod.get(f"/sites/{site}/me", headers=bearer(token())).status_code == 200
    sql(database_url, "UPDATE users SET last_seen_at = NULL")  # the slow request writes the row, and holds it
    old, renamed = bearer(token()), bearer(token(name="Ana Ruiz"))
    with held_open(database_url, "signals", lambda: prod.get(f"/sites/{site}/signals", headers=old)) as pool:
        assert status(pool.submit(prod.get, f"/sites/{site}/me", headers=renamed)) == 200
    assert prod.get(f"/sites/{site}/me", headers=renamed).json()["name"] == "Ana Ruiz"
    assert sql(database_url, "SELECT name FROM users") == [("Ana Ruiz",)]


def test_a_slow_request_holds_up_no_colleague(
    prod: TestClient,  # noqa: F811 - a fixture
    database_url: str,
    site: str,  # noqa: F811 - a fixture
) -> None:
    """The organisation's row: read by its pages and by the list of sites, and written by neither."""
    assert prod.get("/sites", headers=acme_admin()).status_code == 200
    colleague = bearer(token(sub="mia", email="mia@acme.example", tiles_org="acme"))
    assert prod.get("/sites", headers=colleague).status_code == 200
    with held_open(database_url, "scim_tokens", lambda: prod.get("/org/scim-tokens", headers=acme_admin())) as pool:
        assert status(pool.submit(prod.get, "/sites", headers=colleague)) == 200


def test_last_seen_is_written_at_most_once_a_minute_and_right_to_the_minute(
    person: tuple[TestClient, dict[str, str]],
    database_url: str,
    site: str,  # noqa: F811 - a fixture
) -> None:
    client, me = person

    def after(ago: str) -> tuple[Any, Any]:
        """When the person was last seen, before and after a request `ago` later."""
        [(was,)] = sql(database_url, "UPDATE users SET last_seen_at = now() - %s::interval RETURNING last_seen_at", ago)
        assert client.get(f"/sites/{site}/me", headers=me).status_code == 200
        return was, sql(database_url, "SELECT last_seen_at FROM users")[0][0]

    client.get(f"/sites/{site}/me", headers=me)
    client.get(f"/sites/{site}/me", headers=me)
    assert sql(database_url, "SELECT last_seen_at > now() - interval '1 minute' FROM users") == [(True,)]
    was, now = after("50 seconds")
    assert now == was
    was, now = after("61 seconds")
    assert (now - was).total_seconds() >= 61
