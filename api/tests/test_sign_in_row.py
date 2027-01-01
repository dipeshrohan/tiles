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
- nobody SCIM deletes keeps, or is given, a membership;
- a role an admin changes counts from the next request on.

The row is written only when there is something to write, and no request waits for another's. What
else the row's lock kept in order, a person's own changes, is in `test_one_at_a_time`."""

import threading
import time
from collections.abc import Callable, Iterator
from concurrent.futures import Future, ThreadPoolExecutor
from contextlib import contextmanager
from dataclasses import replace
from typing import Any

import psycopg
import pytest
from fastapi.testclient import TestClient
from test_auth import ISSUER, bearer, make_client, prod, site, token  # noqa: F401 - prod and site are fixtures
from test_org_sign_in import PROVIDER, acme_admin, entra, lee_in_entra
from test_scim import entra_user, patch, scim  # noqa: F401 - scim is a fixture

from tiles_api import auth, identity, store
from tiles_api.errors import Problem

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
    """How many of the API's statements wait for a lock, and not just for the moment SCIM gives one before
    it switches someone off first (`scim._lock_switched_off`)."""
    return int(
        sql(
            database_url,
            "SELECT count(*) FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'"
            " AND clock_timestamp() - query_start > interval '50 ms'",
        )[0][0]
    )


def until_waiting(database_url: str, n: int) -> None:
    """Returns once `n` of the API's statements wait for a lock."""
    until = time.monotonic() + ANSWERS_WITHIN
    while waiting(database_url) < n:
        assert time.monotonic() < until, f"{waiting(database_url)} statements wait, not {n}"
        time.sleep(0.02)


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
            until_waiting(database_url, 1)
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


@pytest.mark.parametrize("change", ["active = false", "deleted_at = now()", "active = false, deleted_at = now()"])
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


def test_an_organisations_admin_does_what_a_sites_admin_does(
    person: tuple[TestClient, dict[str, str]],
    database_url: str,
    site: str,  # noqa: F811 - a fixture
) -> None:
    client, me = person
    assert client.get(f"/sites/{site}/me", headers=me).status_code == 200
    sql(database_url, "UPDATE site_members SET role = 'viewer'")
    assert client.get(f"/sites/{site}/audit", headers=me).status_code == 403
    sql(database_url, "UPDATE users SET org_admin = true")
    assert client.get(f"/sites/{site}/audit", headers=me).status_code == 200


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


def test_only_who_saved_a_provider_confirms_it_wherever_it_is_checked(
    prod: TestClient,  # noqa: F811 - a fixture
    database_url: str,
    site: str,  # noqa: F811 - a fixture
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    beta = acme_admin(sub="kim", email="kim@beta.example", tiles_org="beta")
    for admin in (beta, acme_admin()):  # beta claims acme's tenant, and did so first
        assert prod.put("/org/identity-provider", headers=admin, json=PROVIDER).status_code == 200
    kept = (
        "SELECT p.verified_at FROM org_identity_providers p JOIN orgs o ON o.id = p.org_id"
        " WHERE o.slug = 'acme' OR p.verified_at IS NOT NULL"
    )
    # As the token is read: it goes to the organisation whose admin it names, and to none otherwise.
    other = entra().popitem()[1].removeprefix("Bearer ")
    lee = lee_in_entra().popitem()[1].removeprefix("Bearer ")
    verifiers = prod.app.state.verifiers  # type: ignore[attr-defined]
    who = verifiers.principal(lee)
    assert who.org == "acme"
    with pytest.raises(Problem) as refused:
        verifiers.principal(other)
    assert refused.value.code == "auth.issuer_not_accepted"
    # And once more on what was verified, whatever was read before.
    with monkeypatch.context() as m, pytest.raises(Problem) as refused:
        read = auth.email_from_claims
        said = iter(["lee@acme.example"])
        m.setattr(auth, "email_from_claims", lambda claims: next(said, None) or read(claims))
        verifiers.principal(other)
    assert refused.value.code == "auth.issuer_not_accepted"
    # As the user is found: someone else, had the token been let through.
    with store.transaction(store.side_pool(prod.app.state)) as conn:  # type: ignore[attr-defined]
        org = conn.execute("SELECT id FROM orgs WHERE slug = 'acme'").fetchone()
        assert org
        with pytest.raises(Problem) as refused:
            identity.ensure_user(conn, replace(who, email="mia@acme.example", subject="mia"), org["id"])
        assert refused.value.code == "sign_in.not_confirmed"
    assert sql(database_url, kept) == [(None,)]
    # Once confirmed, it stays as it was confirmed.
    assert prod.get("/sites", headers=lee_in_entra()).status_code == 200
    confirmed = sql(database_url, kept)
    assert confirmed != [(None,)]
    with store.transaction(store.side_pool(prod.app.state)) as conn:  # type: ignore[attr-defined]
        user = conn.execute("SELECT id, name FROM users WHERE email = 'lee@acme.example'").fetchone()
        assert user
        identity._confirm(conn, org["id"], user)
    assert sql(database_url, kept) == confirmed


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
        until_waiting(database_url, 2)
    assert status(confirm) == 401
    assert sql(database_url, kept) == [(other["issuer"], False, False)]

    assert save(PROVIDER, acme_admin()).status_code == 200
    assert prod.get("/sites", headers=lee_in_entra()).status_code == 200  # confirmed
    lee = lee_in_entra(roles=["tiles-admin"])
    with held_open(
        database_url, "audit_log", lambda: save(other, acme_admin(sub="jo", email="jo@acme.example"))
    ) as pool:
        enforce = pool.submit(save, {**PROVIDER, "enforced": True}, lee)
        until_waiting(database_url, 2)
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
            until_waiting(database_url, 2)
        assert status(other) == 204
    else:
        with held_open(database_url, "audit_log", delete, 204) as pool:
            other = pool.submit(visit)
            until_waiting(database_url, 2)
        assert status(other) == 403
    assert sql(database_url, "SELECT count(*) FROM site_members WHERE user_id = %s", uid) == [(0,)]
    assert visit().status_code == 403


@pytest.mark.parametrize("first", ["the new site", "the deletion"])
def test_a_new_site_while_scim_deletes_its_maker_leaves_no_membership(
    scim: tuple[TestClient, dict[str, str]],  # noqa: F811 - a fixture
    database_url: str,
    first: str,
) -> None:
    c, auth = scim
    uid = c.post("/scim/v2/Users", headers=auth, json=entra_user()).json()["id"]
    mia = bearer(token(sub="mia", email="mia@acme.example", tiles_org="acme", roles=["tiles-admin"]))
    assert c.get("/sites", headers=mia).status_code == 200

    def create() -> Any:
        return c.post("/sites", headers=mia, json={"name": "Works", "slug": "works", "timezone": "Europe/Berlin"})

    def delete() -> Any:
        return c.delete(f"/scim/v2/Users/{uid}", headers=auth)

    if first == "the new site":
        with held_open(database_url, "audit_log", create, 201) as pool:
            other = pool.submit(delete)
            until_waiting(database_url, 2)
        assert status(other) == 204
    else:
        with held_open(database_url, "audit_log", delete, 204) as pool:
            other = pool.submit(create)
            until_waiting(database_url, 2)
        assert status(other) == 403
    assert sql(database_url, "SELECT count(*) FROM site_members WHERE user_id = %s", uid) == [(0,)]


def test_two_first_visits_while_scim_deletes_the_person_all_answer(
    scim: tuple[TestClient, dict[str, str]],  # noqa: F811 - a fixture
    database_url: str,
) -> None:
    c, auth = scim
    with psycopg.connect(database_url) as conn:
        made = "INSERT INTO sites (org_id, slug, name) SELECT id, 'works', 'Works' FROM orgs WHERE slug = 'acme'"
        ((plant,),) = conn.execute(made + " RETURNING id").fetchall()
    for n in range(5):  # who goes on first once the first visit ends is up to the database
        email = f"mia{n}@acme.example"
        uid = c.post("/scim/v2/Users", headers=auth, json=entra_user(email, externalId=f"mia-{n}")).json()["id"]
        mia = bearer(token(sub=f"mia-{n}", email=email, tiles_org="acme"))
        assert c.get("/sites", headers=mia).status_code == 200
        view = {"name": "Mine", "page": "signals", "query": {"q": "press"}}

        def first(who: dict[str, str] = mia) -> Any:
            return c.get(f"/sites/{plant}/signals", headers=who)

        with held_open(database_url, "signals", first) as pool:
            second = pool.submit(c.post, f"/sites/{plant}/views", headers=mia, json=view)
            until_waiting(database_url, 2)
            deleted = pool.submit(c.delete, f"/scim/v2/Users/{uid}", headers=auth)
            until_waiting(database_url, 3)
        assert (status(second), status(deleted)) == (201, 204)
        assert sql(database_url, "SELECT count(*) FROM site_members WHERE user_id = %s", uid) == [(0,)]


@pytest.mark.parametrize("new", [{}, {"name": "Ana Ruiz"}, {"email": "ana.ruiz@example.com"}])
def test_a_person_deactivated_while_a_request_of_theirs_runs_stays_as_scim_left_them(
    prod: TestClient,  # noqa: F811 - a fixture
    database_url: str,
    site: str,  # noqa: F811 - a fixture
    new: dict[str, str],
) -> None:
    assert prod.get(f"/sites/{site}/me", headers=bearer(token())).status_code == 200
    sql(database_url, "UPDATE users SET last_seen_at = NULL")
    me = bearer(token(**new))
    with held_open(database_url, "signals", lambda: prod.get(f"/sites/{site}/signals", headers=me)):
        sql(database_url, "SET lock_timeout = '5s'; UPDATE users SET active = false")
    refused = prod.get(f"/sites/{site}/me", headers=me)
    assert (refused.status_code, refused.json()["code"]) == (403, "account.deactivated")
    assert sql(database_url, "SELECT name, email, last_seen_at FROM users") == [("Ana Lopez", "ana@example.com", None)]


def test_two_people_given_one_new_email_at_once_both_answer_and_one_has_it(
    prod: TestClient,  # noqa: F811 - a fixture
    database_url: str,
    site: str,  # noqa: F811 - a fixture
) -> None:
    people = [{"sub": "ana", "email": "ana@example.com"}, {"sub": "bo", "email": "bo@example.com"}]
    for p in people:
        assert prod.get(f"/sites/{site}/me", headers=bearer(token(**p))).status_code == 200
    ana, bo = (bearer(token(**{**p, "email": "shared@example.com"})) for p in people)
    with held_open(database_url, "signals", lambda: prod.get(f"/sites/{site}/signals", headers=ana)) as pool:
        other = pool.submit(prod.get, f"/sites/{site}/signals", headers=bo)
        until_waiting(database_url, 2)
    assert status(other) == 200
    emails = [e for (e,) in sql(database_url, "SELECT email FROM users ORDER BY email")]
    assert emails in (["ana@example.com", "shared@example.com"], ["bo@example.com", "shared@example.com"])


def test_an_email_scim_changes_meanwhile_stays(
    scim: tuple[TestClient, dict[str, str]],  # noqa: F811 - a fixture
    database_url: str,
) -> None:
    """A slow request writes its token's new email last: not over what SCIM said since."""
    c, auth = scim
    uid = c.post("/scim/v2/Users", headers=auth, json=entra_user()).json()["id"]
    mia = {"sub": "mia", "tiles_org": "acme", "name": "Mia Chen"}
    assert c.get("/sites", headers=bearer(token(**mia, email="mia@acme.example"))).status_code == 200
    moved = bearer(token(**mia, email="mia.chen@acme.example"))
    rename = patch({"op": "Replace", "path": "userName", "value": "mia.berg@acme.example"})
    with held_open(database_url, "sites", lambda: c.get("/sites", headers=moved)) as pool:
        assert status(pool.submit(c.patch, f"/scim/v2/Users/{uid}", headers=auth, json=rename)) == 200
    assert sql(database_url, "SELECT email FROM users WHERE id = %s", uid) == [("mia.berg@acme.example",)]


def test_a_name_scim_changes_meanwhile_stays(
    scim: tuple[TestClient, dict[str, str]],  # noqa: F811 - a fixture
    database_url: str,
) -> None:
    c, auth = scim
    uid = c.post("/scim/v2/Users", headers=auth, json=entra_user()).json()["id"]
    mia = {"sub": "mia", "tiles_org": "acme", "email": "mia@acme.example"}
    assert c.get("/sites", headers=bearer(token(**mia, name="Mia Chen"))).status_code == 200
    renamed = bearer(token(**mia, name="Mia"))
    change = patch({"op": "Replace", "path": "displayName", "value": "Mia Berg"})
    with held_open(database_url, "sites", lambda: c.get("/sites", headers=renamed)) as pool:
        assert status(pool.submit(c.patch, f"/scim/v2/Users/{uid}", headers=auth, json=change)) == 200
    assert sql(database_url, "SELECT name FROM users WHERE id = %s", uid) == [("Mia Berg",)]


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


@pytest.mark.parametrize("new", [{}, {"name": "Mia"}, {"email": "mia.chen@acme.example"}])
def test_a_slow_request_holds_up_no_deactivation(
    scim: tuple[TestClient, dict[str, str]],  # noqa: F811 - a fixture
    database_url: str,
    new: dict[str, str],
) -> None:
    """Whatever it has to write of the person: when they were last seen, a new name or a new email."""
    c, auth = scim
    uid = c.post("/scim/v2/Users", headers=auth, json=entra_user()).json()["id"]
    mia = {"sub": "mia", "tiles_org": "acme", "name": "Mia Chen", "email": "mia@acme.example"}
    assert c.get("/sites", headers=bearer(token(**mia))).status_code == 200
    sql(database_url, "UPDATE users SET last_seen_at = NULL WHERE id = %s", uid)
    me = bearer(token(**{**mia, **new}))
    off = patch({"op": "Replace", "path": "active", "value": False})
    with held_open(database_url, "sites", lambda: c.get("/sites", headers=me)) as pool:
        assert status(pool.submit(c.patch, f"/scim/v2/Users/{uid}", headers=auth, json=off)) == 200
    assert sql(database_url, "SELECT name, active FROM users WHERE id = %s", uid) == [("Mia Chen", False)]


def test_a_slow_first_sign_in_holds_up_no_deactivation(
    scim: tuple[TestClient, dict[str, str]],  # noqa: F811 - a fixture
    database_url: str,
) -> None:
    """Someone SCIM made signs in for the first time: their sign-in is kept last, so they can be switched
    off meanwhile; the request that runs finishes, and the next is refused. Who they are is kept."""
    c, auth = scim
    uid = c.post("/scim/v2/Users", headers=auth, json=entra_user()).json()["id"]
    me = bearer(token(sub="mia", tiles_org="acme", email="mia@acme.example", name="Mia"))
    off = patch({"op": "Replace", "path": "active", "value": False})
    with held_open(database_url, "sites", lambda: c.get("/sites", headers=me)) as pool:
        assert status(pool.submit(c.patch, f"/scim/v2/Users/{uid}", headers=auth, json=off)) == 200
    assert sql(database_url, "SELECT oidc_subject, active FROM users WHERE id = %s", uid) == [("mia", False)]
    assert c.get("/sites", headers=me).status_code == 403


def test_someone_switched_off_during_their_first_sign_in_is_refused_at_once(
    scim: tuple[TestClient, dict[str, str]],  # noqa: F811 - a fixture
    database_url: str,
) -> None:
    c, auth = scim
    uid = c.post("/scim/v2/Users", headers=auth, json=entra_user()).json()["id"]
    me = bearer(token(sub="mia", tiles_org="acme", email="mia@acme.example", name="Mia"))
    with held_open(database_url, "sites", lambda: c.get("/sites", headers=me)) as pool:
        assert status(pool.submit(c.patch, f"/scim/v2/Users/{uid}", headers=auth, json=OFF)) == 200
        assert status(pool.submit(c.get, "/sites", headers=me)) == 403


def test_two_identities_with_one_email_at_once_never_share_a_person(
    scim: tuple[TestClient, dict[str, str]],  # noqa: F811 - a fixture
    database_url: str,
) -> None:
    c, auth = scim
    c.post("/scim/v2/Users", headers=auth, json=entra_user())
    one, two = (bearer(token(sub=sub, tiles_org="acme", email="mia@acme.example")) for sub in ("mia", "max"))
    with held_open(database_url, "sites", lambda: c.get("/sites", headers=one)) as pool:
        other = pool.submit(c.get, "/sites", headers=two)
        until_waiting(database_url, 2)
    assert (status(other), other.result().json()["code"]) == (409, "sign_in.email_taken")


# What a switching off waits for, held by another transaction.
HOLDS = {
    "deleted": "SELECT 1 FROM users WHERE id = %(id)s FOR KEY SHARE",  # a row that refers to them
    "deleted with a role": "SELECT 1 FROM site_members WHERE user_id = %(id)s FOR UPDATE",  # an admin changes it
    # Someone signs in with that email for the first time.
    "deactivated and renamed": "SELECT pg_advisory_xact_lock("
    "hashtextextended('sign-in:' || org_id || ' gone@acme.example', 0)) FROM users WHERE id = %(id)s",
}


@pytest.mark.parametrize("change", HOLDS)
def test_someone_switched_off_while_a_change_of_theirs_runs_is_refused_at_once(
    scim: tuple[TestClient, dict[str, str]],  # noqa: F811 - a fixture
    database_url: str,
    change: str,
) -> None:
    """A deletion waits for a running change that refers to the person, and a new email for a first sign-in
    with it. What they ask meanwhile is refused all the same, and what runs is done."""
    c, auth = scim
    uid = c.post("/scim/v2/Users", headers=auth, json=entra_user()).json()["id"]
    mia = bearer(token(sub="mia", email="mia@acme.example", tiles_org="acme"))
    with psycopg.connect(database_url) as conn:
        made = "INSERT INTO sites (org_id, slug, name) SELECT id, 'works', 'Works' FROM orgs WHERE slug = 'acme'"
        ((plant,),) = conn.execute(made + " RETURNING id").fetchall()
    assert c.get(f"/sites/{plant}/me", headers=mia).status_code == 200

    def switch_off() -> Any:
        if change.startswith("deleted"):
            return c.delete(f"/scim/v2/Users/{uid}", headers=auth)
        ops: list[dict[str, Any]] = [
            {"op": "Replace", "path": "active", "value": False},
            {"op": "Replace", "path": "userName", "value": "gone@acme.example"},
        ]
        return c.patch(f"/scim/v2/Users/{uid}", headers=auth, json=patch(*ops))

    with ThreadPoolExecutor(1) as alone, psycopg.connect(database_url) as running:
        running.execute(HOLDS[change], {"id": uid})
        off = alone.submit(switch_off)
        until_waiting(database_url, 1)
        refused = c.get(f"/sites/{plant}/me", headers=mia)
        assert (refused.status_code, refused.json()["code"]) == (403, "account.deactivated")
        assert not off.done()
        running.rollback()
        assert status(off) in (200, 204)
    gone = sql(database_url, "SELECT email, active, deleted_at IS NOT NULL FROM users WHERE id = %s", uid)
    assert gone == [
        ("mia@acme.example", False, True) if change.startswith("deleted") else ("gone@acme.example", False, False)
    ]
    log = sql(
        database_url,
        "SELECT action, before->>'active', after->>'active' FROM audit_log WHERE entity_id = %s ORDER BY id DESC"
        " LIMIT 2",
        uid,
    )
    last = (
        ("scim.user.delete", "false", None) if change.startswith("deleted") else ("scim.user.update", "false", "false")
    )
    assert log == [last, ("scim.user.update", "true", "false")]


@pytest.mark.parametrize("same", ["email", "sign-in"])
def test_an_email_and_a_sign_in_are_one_persons_however_close_the_requests(
    prod: TestClient,  # noqa: F811 - a fixture
    database_url: str,
    site: str,  # noqa: F811 - a fixture
    same: str,
) -> None:
    """Two requests at the same moment never give two people one email, or one identity."""
    for n in range(10):  # the moment is short: several chances to meet in it
        one = {"sub": f"one-{n}", "email": f"one-{n}@example.com"}
        two = {**one, "sub": f"two-{n}"} if same == "email" else {**one, "email": f"two-{n}@example.com"}
        start = threading.Barrier(2)

        def sign_in(who: dict[str, str], start: threading.Barrier = start) -> int:
            start.wait()
            return prod.get("/sites", headers=bearer(token(**who))).status_code

        with ThreadPoolExecutor(2) as pool:
            answers = sorted(pool.map(sign_in, (one, two)))
        assert answers == ([200, 409] if same == "email" else [200, 200])
        people = "SELECT count(*) FROM users WHERE email LIKE %s OR oidc_subject LIKE %s"
        assert sql(database_url, people, f"%-{n}@example.com", f"%-{n}") == [(1,)]


@pytest.mark.parametrize("same", ["email", "sign-in"])
def test_the_database_itself_refuses_a_second_person_with_an_email_or_a_sign_in(
    database_url: str,
    site: str,  # noqa: F811 - a fixture
    same: str,
) -> None:
    """Whatever the API's locks miss: the second of two transactions waits for the first, then is refused."""
    insert = (
        "INSERT INTO users (org_id, email, name, oidc_issuer, oidc_subject) SELECT org_id, %s, 'X', 'https://idp', %s"
        " FROM sites LIMIT 1"
    )
    two = ("one@example.com", "two") if same == "email" else ("two@example.com", "one")
    with ThreadPoolExecutor(1) as pool, psycopg.connect(database_url) as first:
        first.execute(insert, ["one@example.com", "one"])
        second = pool.submit(sql, database_url, insert, *two)
        until_waiting(database_url, 1)
        first.commit()
        with pytest.raises(psycopg.errors.UniqueViolation):
            second.result(ANSWERS_WITHIN)
    assert sql(database_url, "SELECT count(*) FROM users WHERE name = 'X'") == [(1,)]


def made(c: TestClient, auth: dict[str, str], database_url: str) -> tuple[str, str, dict[str, str]]:
    """Mia, made by SCIM and signed in: her ID, her organisation's site and her headers."""
    uid = c.post("/scim/v2/Users", headers=auth, json=entra_user()).json()["id"]
    insert = "INSERT INTO sites (org_id, slug, name) SELECT id, 'works', 'Works' FROM orgs WHERE slug = 'acme'"
    [(plant,)] = sql(database_url, insert + " RETURNING id")
    mia = bearer(token(sub="mia", email="mia@acme.example", tiles_org="acme"))
    assert c.get(f"/sites/{plant}/me", headers=mia).status_code == 200
    return uid, str(plant), mia


OFF = patch({"op": "Replace", "path": "active", "value": False})
ON = patch({"op": "Replace", "path": "active", "value": True})


@pytest.mark.parametrize("name", ["userName", "displayName"])
def test_someone_renamed_while_a_change_of_theirs_runs_is_switched_off_at_once(
    scim: tuple[TestClient, dict[str, str]],  # noqa: F811 - a fixture
    database_url: str,
    name: str,
) -> None:
    """Every call of the provider carries one token: neither the rename nor what follows it waits for a
    request of the person's that refers to their row, as a first visit to a site or a saved view does."""
    c, auth = scim
    uid, plant, mia = made(c, auth, database_url)
    sql(database_url, "DELETE FROM site_members")
    rename = patch({"op": "Replace", "path": name, "value": "mia.berg@acme.example"})
    with held_open(database_url, "signals", lambda: c.get(f"/sites/{plant}/signals", headers=mia)) as pool:
        renamed = pool.submit(c.patch, f"/scim/v2/Users/{uid}", headers=auth, json=rename)
        time.sleep(0.5)
        assert status(pool.submit(c.get, "/scim/v2/Users", headers=auth)) == 200
        assert status(pool.submit(c.patch, f"/scim/v2/Users/{uid}", headers=auth, json=OFF)) == 200
        assert c.get(f"/sites/{plant}/me", headers=mia).status_code == 403
        assert status(renamed) == 200
    assert sql(database_url, "SELECT active FROM users WHERE id = %s", uid) == [(False,)]


@pytest.mark.parametrize("call", ["a rename", "a new person"])
def test_a_scim_call_that_waits_holds_up_no_other(
    scim: tuple[TestClient, dict[str, str]],  # noqa: F811 - a fixture
    database_url: str,
    call: str,
) -> None:
    """Someone signs in for the first time, slowly. A call about their email waits; the provider's others,
    with the same token, don't: Mia is switched off at once, and stays so once the rename is made."""
    c, auth = scim
    uid, plant, mia = made(c, auth, database_url)
    new = "max@acme.example"

    def waits() -> Any:
        if call == "a rename":
            change = patch({"op": "Replace", "path": "userName", "value": new})
            return c.patch(f"/scim/v2/Users/{uid}", headers=auth, json=change)
        return c.post("/scim/v2/Users", headers=auth, json=entra_user(new, externalId="max"))

    with ThreadPoolExecutor(2) as pool, psycopg.connect(database_url) as running:
        [(org,)] = running.execute("SELECT org_id FROM users WHERE id = %s", [uid]).fetchall()
        insert = "INSERT INTO users (org_id, email, name) VALUES (%s, %s, 'Max')"
        running.execute("SELECT pg_advisory_xact_lock(hashtextextended(%s, 0))", [f"sign-in:{org} {new}"])
        running.execute(insert, [org, new])
        other = pool.submit(waits)
        until_waiting(database_url, 1)
        assert status(pool.submit(c.get, "/scim/v2/Users", headers=auth)) == 200
        assert status(pool.submit(c.patch, f"/scim/v2/Users/{uid}", headers=auth, json=OFF)) == 200
        assert c.get(f"/sites/{plant}/me", headers=mia).status_code == 403
        # Nor an admin who revokes the token.
        tokens = c.get("/org/scim-tokens", headers=acme_admin()).json()
        revoked = pool.submit(c.delete, f"/org/scim-tokens/{tokens[0]['id']}", headers=acme_admin())
        assert status(revoked) == 204
        assert not other.done()
        running.rollback()
        assert status(other) == (200 if call == "a rename" else 201)
    email = new if call == "a rename" else "mia@acme.example"
    assert sql(database_url, "SELECT email, active FROM users WHERE id = %s", uid) == [(email, False)]
    assert c.get(f"/sites/{plant}/me", headers=mia).status_code == 403


def test_a_change_of_theirs_holds_up_no_new_email(
    scim: tuple[TestClient, dict[str, str]],  # noqa: F811 - a fixture
    database_url: str,
) -> None:
    c, auth = scim
    uid, _, _ = made(c, auth, database_url)
    both = patch(
        {"op": "Replace", "path": "active", "value": False},
        {"op": "Replace", "path": "userName", "value": "mia.berg@acme.example"},
    )
    with ThreadPoolExecutor(1) as pool, psycopg.connect(database_url) as running:
        running.execute("SELECT 1 FROM users WHERE id = %s FOR KEY SHARE", [uid])  # as a row that refers to them
        try:
            assert status(pool.submit(c.patch, f"/scim/v2/Users/{uid}", headers=auth, json=both)) == 200
        finally:
            running.rollback()
    log = (
        "SELECT before->>'active', after->>'active' FROM audit_log WHERE entity_id = %s AND action = 'scim.user.update'"
    )
    assert sql(database_url, log, uid) == [("true", "false")]


@pytest.mark.parametrize("between", [None, ON])
def test_someone_deleted_twice_at_once_is_deleted_once(
    scim: tuple[TestClient, dict[str, str]],  # noqa: F811 - a fixture
    database_url: str,
    between: Any,
) -> None:
    """A provider sends a deletion again that takes long. The second finds no one; the log has one
    deletion, of the person as they were then."""
    c, auth = scim
    uid, _, _ = made(c, auth, database_url)
    with ThreadPoolExecutor(2) as pool, psycopg.connect(database_url) as running:
        running.execute("SELECT 1 FROM users WHERE id = %s FOR KEY SHARE", [uid])
        both = []
        for n in (1, 2):
            both.append(pool.submit(c.delete, f"/scim/v2/Users/{uid}", headers=auth))
            until_waiting(database_url, n)
        if between:
            assert c.patch(f"/scim/v2/Users/{uid}", headers=auth, json=between).status_code == 200
        running.rollback()
        assert sorted(map(status, both)) == [204, 404]
    log = "SELECT before->>'active' FROM audit_log WHERE entity_id = %s AND action = 'scim.user.delete'"
    assert sql(database_url, log, uid) == [("true" if between else "false",)]


@pytest.mark.parametrize("before", ["nobody", "deleted"])
def test_someone_scim_makes_twice_at_once_is_made_once(
    scim: tuple[TestClient, dict[str, str]],  # noqa: F811 - a fixture
    database_url: str,
    before: str,
) -> None:
    c, auth = scim
    if before == "deleted":
        uid = c.post("/scim/v2/Users", headers=auth, json=entra_user()).json()["id"]
        assert c.delete(f"/scim/v2/Users/{uid}", headers=auth).status_code == 204
    log = "SELECT count(*) FROM audit_log WHERE action = 'scim.user.create'"
    [(already,)] = sql(database_url, log)

    def make() -> Any:
        return c.post("/scim/v2/Users", headers=auth, json=entra_user())

    with held_open(database_url, "audit_log", make, 201) as pool:
        again = pool.submit(make)
        until_waiting(database_url, 2)
    assert status(again) == 409
    assert sql(database_url, log) == [(already + 1,)]


def test_a_scim_token_being_changed_holds_up_no_call(
    scim: tuple[TestClient, dict[str, str]],  # noqa: F811 - a fixture
    database_url: str,
) -> None:
    c, auth = scim
    with ThreadPoolExecutor(1) as pool, psycopg.connect(database_url) as conn:
        conn.execute("SELECT 1 FROM scim_tokens FOR UPDATE")
        try:
            assert status(pool.submit(c.get, "/scim/v2/Users", headers=auth)) == 200
        finally:
            conn.rollback()


@pytest.mark.parametrize("given", ["an email", "an external ID", "a token's email"])
def test_two_people_given_what_is_each_others_at_once_are_answered(
    scim: tuple[TestClient, dict[str, str]],  # noqa: F811 - a fixture
    database_url: str,
    given: str,
) -> None:
    """Each waits for the other to let go of theirs, which the database ends: a conflict, not an error."""
    c, auth = scim
    uid, _, _ = made(c, auth, database_url)
    c.post("/scim/v2/Users", headers=auth, json=entra_user("max@acme.example", externalId="max"))
    column, mias, maxs = "email", "mia@acme.example", "max@acme.example"
    if given == "an external ID":
        [(mias,)] = sql(database_url, "SELECT external_id FROM users WHERE id = %s", uid)
        column, maxs = "external_id", "max"

    def give() -> Any:
        if given == "a token's email":
            return c.get("/sites", headers=bearer(token(sub="mia", email=maxs, tiles_org="acme")))
        change = patch({"op": "Replace", "path": "userName" if column == "email" else "externalId", "value": maxs})
        return c.patch(f"/scim/v2/Users/{uid}", headers=auth, json=change)

    update = f"UPDATE users SET {column} = %s WHERE {column} = %s"  # noqa: S608 - from the lines above
    if given == "a token's email":  # free as her request starts, so that it has a new email to write
        sql(database_url, update, "elsewhere@acme.example", maxs)
    with ThreadPoolExecutor(1) as pool, psycopg.connect(database_url) as other:
        if given == "a token's email":
            other.execute(update, [maxs, "elsewhere@acme.example"])
        else:
            other.execute(update, [f"new-{maxs}", maxs])
        answer = pool.submit(give)
        until_waiting(database_url, 1)
        with pytest.raises(psycopg.errors.UniqueViolation):  # once her change is undone, hers is taken
            other.execute(update, [mias, maxs if given == "a token's email" else f"new-{maxs}"])
        assert status(answer) == (200 if given == "a token's email" else 409)
        other.rollback()
    assert sql(database_url, f"SELECT {column} FROM users WHERE id = %s", uid) == [(mias,)]  # noqa: S608 - as above


def test_two_scim_changes_to_one_person_at_once_are_both_made(
    scim: tuple[TestClient, dict[str, str]],  # noqa: F811 - a fixture
    database_url: str,
) -> None:
    """Each is audited with what the other left."""
    c, auth = scim
    uid, _, _ = made(c, auth, database_url)

    def change(path: str, value: Any) -> Any:
        body = patch({"op": "Replace", "path": path, "value": value})
        return c.patch(f"/scim/v2/Users/{uid}", headers=auth, json=body)

    with held_open(database_url, "audit_log", lambda: change("displayName", "Mia Berg")) as pool:
        other = pool.submit(change, "externalId", "other")
        until_waiting(database_url, 2)
    assert status(other) == 200
    assert sql(database_url, "SELECT name, external_id FROM users WHERE id = %s", uid) == [("Mia Berg", "other")]
    log = "SELECT before->>'name', after->>'name' FROM audit_log WHERE entity_id = %s AND action = 'scim.user.update'"
    assert sql(database_url, log + " ORDER BY id DESC LIMIT 1", uid) == [("Mia Berg", "Mia Berg")]


@pytest.mark.parametrize("busy", ["NO KEY UPDATE", "KEY SHARE"])
def test_a_first_sign_in_is_kept_even_while_the_person_is_in_use(
    scim: tuple[TestClient, dict[str, str]],  # noqa: F811 - a fixture
    database_url: str,
    busy: str,
) -> None:
    """Another identity with their email is never taken for them: the sign-in is certain once it answered.
    It waits for who writes the row, not for a request that refers to it."""
    c, auth = scim
    uid = c.post("/scim/v2/Users", headers=auth, json=entra_user()).json()["id"]
    one, two = (bearer(token(sub=sub, tiles_org="acme", email="mia@acme.example")) for sub in ("mia", "max"))
    with ThreadPoolExecutor(1) as pool, psycopg.connect(database_url) as conn:
        conn.execute(f"SELECT 1 FROM users WHERE id = %s FOR {busy}", [uid])  # noqa: S608
        first = pool.submit(c.get, "/sites", headers=one)
        try:
            if busy == "KEY SHARE":
                assert status(first) == 200
            else:
                until_waiting(database_url, 1)
        finally:
            conn.rollback()
        assert status(first) == 200
    assert sql(database_url, "SELECT oidc_subject FROM users WHERE id = %s", uid) == [("mia",)]
    refused = c.get("/sites", headers=two)
    assert (refused.status_code, refused.json()["code"]) == (409, "sign_in.email_taken")


def test_someone_given_a_new_email_during_their_first_sign_in_stays_one_person(
    scim: tuple[TestClient, dict[str, str]],  # noqa: F811 - a fixture
    database_url: str,
) -> None:
    c, auth = scim
    uid = c.post("/scim/v2/Users", headers=auth, json=entra_user()).json()["id"]
    one = bearer(token(sub="mia", tiles_org="acme", email="mia@acme.example", name="Mia"))
    two = bearer(token(sub="max", tiles_org="acme", email="mia.berg@acme.example"))
    rename = patch(
        {"op": "Replace", "path": "userName", "value": "mia.berg@acme.example"},
        {"op": "Replace", "path": "displayName", "value": "Mia Berg"},
    )
    with held_open(database_url, "sites", lambda: c.get("/sites", headers=one)) as pool:
        assert status(pool.submit(c.patch, f"/scim/v2/Users/{uid}", headers=auth, json=rename)) == 200
        other = pool.submit(c.get, "/sites", headers=two)
        until_waiting(database_url, 2)
    assert (status(other), other.result().json()["code"]) == (409, "sign_in.email_taken")
    kept = sql(database_url, "SELECT oidc_subject, email, name FROM users WHERE id = %s", uid)
    assert kept == [("mia", "mia.berg@acme.example", "Mia Berg")]


def test_a_new_email_someone_first_signs_in_with_holds_up_nothing(
    prod: TestClient,  # noqa: F811 - a fixture
    database_url: str,
    site: str,  # noqa: F811 - a fixture
) -> None:
    """Left for the next request: the person's row isn't held while that sign-in runs."""
    assert prod.get(f"/sites/{site}/me", headers=bearer(token())).status_code == 200
    bo = bearer(token(sub="bo", email="bo@example.com"))
    with held_open(database_url, "signals", lambda: prod.get(f"/sites/{site}/signals", headers=bo)) as pool:
        moved = bearer(token(email="bo@example.com"))
        assert status(pool.submit(prod.get, f"/sites/{site}/me", headers=moved)) == 200
    assert sql(database_url, "SELECT email FROM users WHERE oidc_subject = 'user-1'") == [("ana@example.com",)]


@pytest.mark.parametrize("new", [{"name": "Ana Ruiz"}, {"email": "ana.ruiz@example.com"}])
def test_what_is_written_last_waits_for_nobody_either(
    prod: TestClient,  # noqa: F811 - a fixture
    database_url: str,
    site: str,  # noqa: F811 - a fixture
    new: dict[str, str],
) -> None:
    """While another transaction uses the person's row, a new name or email is left for the next request."""
    assert prod.get(f"/sites/{site}/me", headers=bearer(token())).status_code == 200
    me = bearer(token(**new))
    kept = f"SELECT {next(iter(new))} FROM users"  # noqa: S608 - from the parameters above
    with ThreadPoolExecutor(1) as pool, psycopg.connect(database_url) as conn:
        conn.execute("SELECT 1 FROM users FOR NO KEY UPDATE")
        answer = pool.submit(prod.get, f"/sites/{site}/me", headers=me)
        try:
            assert status(answer) == 200
        finally:
            conn.rollback()
    assert sql(database_url, kept) != [tuple(new.values())]
    assert prod.get(f"/sites/{site}/me", headers=me).status_code == 200
    assert sql(database_url, kept) == [tuple(new.values())]


def test_a_new_name_waits_for_no_request_and_is_kept_by_the_next(
    prod: TestClient,  # noqa: F811 - a fixture
    database_url: str,
    site: str,  # noqa: F811 - a fixture
) -> None:
    assert prod.get(f"/sites/{site}/me", headers=bearer(token())).status_code == 200
    sql(database_url, "UPDATE users SET last_seen_at = NULL")  # the slow request writes the row, last
    old, renamed = bearer(token()), bearer(token(name="Ana Ruiz"))
    with held_open(database_url, "signals", lambda: prod.get(f"/sites/{site}/signals", headers=old)) as pool:
        assert status(pool.submit(prod.get, f"/sites/{site}/me", headers=renamed)) == 200
    assert prod.get(f"/sites/{site}/me", headers=renamed).json()["name"] == "Ana Ruiz"
    assert sql(database_url, "SELECT name FROM users") == [("Ana Ruiz",)]


def test_a_new_email_and_a_change_to_the_site_at_once_both_answer(
    prod: TestClient,  # noqa: F811 - a fixture
    database_url: str,
    site: str,  # noqa: F811 - a fixture
) -> None:
    """One request has the site's row and adds a row that refers to the person; the other has a new
    email to write, and wants the site's row."""
    for _ in range(2):  # seen a moment ago: the first request has nothing of theirs to write
        assert prod.get(f"/sites/{site}/me", headers=bearer(token())).status_code == 200

    def stage(headers: dict[str, str], node: str) -> Any:
        op = {"kind": "addNode", "node": {"id": node, "type": "Machine", "label": node, "props": {}}}
        return prod.post(f"/sites/{site}/ontology/staged", headers=headers, json=op)

    moved = bearer(token(email="ana.ruiz@example.com"))
    with held_open(database_url, "ontology_nodes", lambda: stage(bearer(token()), "m-new-1"), 201) as pool:
        other = pool.submit(stage, moved, "m-new-2")
        until_waiting(database_url, 2)
    assert status(other) == 201
    assert prod.get(f"/sites/{site}/me", headers=moved).status_code == 200
    assert sql(database_url, "SELECT email FROM users") == [("ana.ruiz@example.com",)]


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


def test_what_an_admin_reads_slowly_holds_up_no_other_admin(
    prod: TestClient,  # noqa: F811 - a fixture
    database_url: str,
    site: str,  # noqa: F811 - a fixture
) -> None:
    """Changes to an organisation are made one at a time; reading it waits for none."""
    jo = acme_admin(sub="jo", email="jo@acme.example")
    for admin in (acme_admin(), jo):
        assert prod.get("/sites", headers=admin).status_code == 200
    with held_open(database_url, "scim_tokens", lambda: prod.get("/org/scim-tokens", headers=acme_admin())) as pool:
        assert status(pool.submit(prod.get, "/org/identity-provider", headers=jo)) == 200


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
