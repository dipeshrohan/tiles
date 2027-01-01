"""Turning an authenticated principal into a Tiles user with a role on a site.

Organisations and users are created on first sign-in. A user's first visit to
a site makes them a member with the role their token grants (viewer unless it
carries tiles-engineer or tiles-admin); after that the stored membership is
what counts, so admins can change it (T1.17). A user deactivated or deleted
(through SCIM, T5.05) can't sign in, and an organisation that enforces its own
identity provider takes no other sign-in.

Every request does this first, in the transaction that lasts as long as it does, so what it writes
here stays locked until it ends. It therefore only reads, unless there is something to write: a
request of someone's that takes long must hold up neither their others nor their colleagues' (#691).
What is decided here comes from the rows as they are now, never from one remembered.
"""

import contextlib
import uuid
from dataclasses import dataclass

import psycopg

from tiles_api import audit
from tiles_api.auth import INVALID_TOKEN, Principal
from tiles_api.errors import Problem
from tiles_api.store import TAKEN, Conn, at_end, one


@dataclass(frozen=True)
class User:
    id: uuid.UUID
    name: str
    email: str
    role: str


# How long `users.last_seen_at` may lag behind: it is written at most this often.
LAST_SEEN_EVERY = "1 minute"


def ensure_org(conn: Conn, slug: str) -> uuid.UUID:
    known = conn.execute("SELECT id FROM orgs WHERE slug = %s", [slug]).fetchone()
    if known:
        known_id: uuid.UUID = known["id"]
        return known_id
    name = slug.replace("-", " ").title()
    row = one(
        conn.execute(
            "INSERT INTO orgs (slug, name) VALUES (%s, %s) ON CONFLICT (slug) DO UPDATE SET slug = EXCLUDED.slug"
            " RETURNING id",
            [slug, name],
        ).fetchone()
    )
    org_id: uuid.UUID = row["id"]
    return org_id


PROVIDER = (
    "SELECT p.issuer, p.enforced, p.verified_at, u.email AS confirmer FROM org_identity_providers p"
    " LEFT JOIN users u ON u.id = p.saved_by WHERE p.org_id = %s"
)


def lock_org(conn: Conn, org_id: uuid.UUID) -> None:
    """Changes to an organisation one at a time: for what checks the organisation, then writes it
    (its admins' changes, confirming its provider). Reading the organisation never waits for it."""
    conn.execute("SELECT 1 FROM orgs WHERE id = %s FOR NO KEY UPDATE", [org_id])


def ensure_user(conn: Conn, p: Principal, org_id: uuid.UUID) -> dict[str, object]:
    """The user `p` is in the organisation, created or linked on first sign-in; 403 when they may
    not sign in (deactivated, or not through the organisation's enforced provider). The
    organisation's provider is read here on every request, so removing it, or enforcing it, takes
    effect at once on every API process; a pending one is confirmed by its first sign-in, which
    only the admin who saved it can make."""
    provider = conn.execute(PROVIDER, [org_id]).fetchone()
    if p.org_provider and provider is not None and provider["verified_at"] is None:
        # About to confirm it: what is confirmed is the provider as no one can change it meanwhile.
        lock_org(conn, org_id)
        provider = conn.execute(PROVIDER, [org_id]).fetchone()
    confirming = False
    if p.org_provider:
        if provider is None or provider["issuer"] != p.issuer:
            raise Problem(
                401, "sign_in.provider_removed", "Your organisation no longer signs in this way", headers=INVALID_TOKEN
            )
        if provider["verified_at"] is None:
            if p.email != provider["confirmer"]:
                raise Problem(403, "sign_in.not_confirmed", "Your organisation's sign-in isn't confirmed yet")
            confirming = True
    elif p.subject and provider is not None and provider["enforced"]:
        raise Problem(403, "sign_in.use_own_provider", "Your organisation signs in through its own identity provider")
    user = _ensure_user(conn, p, org_id)
    if not user["active"] or user["deleted_at"] is not None:
        raise _deactivated()
    if confirming:
        _confirm(conn, org_id, user)
    return user


def _deactivated() -> Problem:
    return Problem(
        403, "account.deactivated", "Your account has been deactivated; ask your organisation's administrator"
    )


def _confirm(conn: Conn, org_id: uuid.UUID, user: dict[str, object]) -> None:
    """The organisation's pending provider works, signed in through by the admin who saved it."""
    try:
        with conn.transaction():
            conn.execute(
                "UPDATE org_identity_providers SET verified_at = now() WHERE org_id = %s AND verified_at IS NULL",
                [org_id],
            )
    except psycopg.errors.UniqueViolation as e:
        raise Problem(409, "sign_in.provider_taken", "Another organisation has confirmed this provider") from e
    audit.record_org(
        conn,
        org_id=org_id,
        actor_id=user["id"],
        actor_name=str(user["name"]),
        action="org.identity_provider.confirm",
        entity_type="org_identity_provider",
        entity_id=str(org_id),
    )


# A user, and whether they were last seen longer than LAST_SEEN_EVERY ago (or never).
USER = (
    "SELECT id, name, email, org_admin, org_id, active, deleted_at,"
    f" (last_seen_at > now() - interval '{LAST_SEEN_EVERY}') IS NOT TRUE AS seen_long_ago"
)


def _refresh(conn: Conn, row: dict[str, object], name: str, email: str) -> dict[str, object]:
    """The user's row with this name and email, written only if they are new or the user was last
    seen long ago, and then last in the request (`at_end`): a slow request holds nothing of theirs
    that SCIM, or another of their requests, would wait for. Someone who may not sign in is left as
    they are."""
    if not row["active"] or row["deleted_at"] is not None:
        return row
    renamed = name != row["name"]
    if renamed or row["seen_long_ago"]:
        at_end(conn, lambda: _seen(conn, row, name if renamed else None))
    if email != row["email"]:
        at_end(conn, lambda: _move(conn, row, email))
    return {**row, "name": name, "email": email}


def _seen(conn: Conn, row: dict[str, object], name: str | None) -> None:
    """Keeps when a user was last seen, and their token's new name. Left for their next request while
    another transaction writes the row; not done if they may no longer sign in, and no new name if
    SCIM has changed it since the row was read."""
    conn.execute(
        "UPDATE users SET name = CASE WHEN name = %s THEN coalesce(%s, name) ELSE name END, last_seen_at = now()"
        " WHERE id = (SELECT id FROM users WHERE id = %s AND active AND deleted_at IS NULL"
        " FOR NO KEY UPDATE SKIP LOCKED)",
        [row["name"], name, row["id"]],
    )


def _move(conn: Conn, row: dict[str, object], email: str) -> None:
    """Gives a user their token's new email. Left for their next request while another transaction writes
    the row, or someone signs in for the first time with this email; not done if SCIM has changed their
    email, or given this one to someone else, since the row was read."""
    with contextlib.suppress(*TAKEN), conn.transaction():
        conn.execute(
            "UPDATE users SET email = %s WHERE id ="
            " (SELECT id FROM users WHERE id = %s AND email = %s AND active AND deleted_at IS NULL"
            " AND pg_try_advisory_xact_lock(hashtextextended(%s, 0)) FOR NO KEY UPDATE SKIP LOCKED)",
            [email, row["id"], row["email"], _email_key(row["org_id"], email)],
        )


# A user of the organisation with this email, whom this issuer's identity may become.
LINKABLE = "org_id = %s AND email = %s AND (oidc_subject IS NULL OR oidc_issuer IS DISTINCT FROM %s)"


def _link(conn: Conn, p: Principal, row: dict[str, object]) -> None:
    """Makes this user the one this identity signs in as. Last in the request, as the rest of what is
    written of a person (`_refresh`), so that a slow first sign-in holds up no deactivation. Unlike the
    rest it is never left for later: until it is written, another identity could be taken for them. So it
    waits for who is writing the row (never for a request, which at most refers to it), and is made even
    if they were switched off or given another email meanwhile. The name stays if SCIM changed it."""
    conn.execute(
        "UPDATE users SET oidc_issuer = %s, oidc_subject = %s, last_seen_at = now(),"
        " name = CASE WHEN name = %s THEN %s ELSE name END WHERE id = %s",
        [p.issuer, p.subject, row["name"], p.name, row["id"]],
    )


def _email_key(org_id: object, email: str) -> str:
    return f"sign-in:{org_id} {email}"


def lock_email(conn: Conn, org_id: uuid.UUID, email: str) -> None:
    """Until the transaction ends, nobody else signs in for the first time with this email, or is renamed
    to it by SCIM. Taken before any row, so that whoever waits for it holds nothing others need."""
    conn.execute("SELECT pg_advisory_xact_lock(hashtextextended(%s, 0))", [_email_key(org_id, email)])


def _known(conn: Conn, p: Principal, org_id: uuid.UUID) -> dict[str, object] | None:
    """The user this identity-provider subject is, with the token's name and email (unless the email
    is another user's now: SCIM may have renamed them, and given it to someone else)."""
    row = conn.execute(
        f"{USER}, CASE WHEN EXISTS"  # noqa: S608 - constants
        " (SELECT 1 FROM users o WHERE o.org_id = users.org_id AND o.email = %s AND o.id <> users.id)"
        " THEN email ELSE %s END AS new_email FROM users WHERE oidc_issuer = %s AND oidc_subject = %s",
        [p.email, p.email, p.issuer, p.subject],
    ).fetchone()
    if row is None:
        return None
    if row["org_id"] != org_id:
        # Policy: an identity belongs to one organisation; moving it is an admin task.
        raise Problem(403, "sign_in.other_organisation", "Your sign-in belongs to another organisation")
    return _refresh(conn, row, p.name, row["new_email"])


def _ensure_user(conn: Conn, p: Principal, org_id: uuid.UUID) -> dict[str, object]:
    if p.subject:
        known = _known(conn, p, org_id)
        if known:
            return known
        linkable = f"{USER} FROM users WHERE {LINKABLE}"
        row = conn.execute(linkable, [org_id, p.email, p.issuer]).fetchone()
        if row and (not row["active"] or row["deleted_at"] is not None):
            raise _deactivated()  # at once, also while their first sign-in still runs
        # Their first sign-in here. Two of their requests may be the first at once (a page sends
        # several): one makes the user, and the other waits for it, then finds them known.
        conn.execute("SELECT pg_advisory_xact_lock(hashtextextended(%s, 0))", [f"sign-in:{p.issuer} {p.subject}"])
        known = _known(conn, p, org_id)
        if known:
            return known
        # A user created before sign-in (same email, no subject yet: by an admin or SCIM): link
        # them. A user bound to another issuer moves too: to the organisation's own provider from
        # this deployment's (before the organisation had one), and back if it is removed. Never
        # to another identity of the same issuer: one with the same email waits here, then sees them
        # linked.
        lock_email(conn, org_id, p.email)
        row = conn.execute(linkable, [org_id, p.email, p.issuer]).fetchone()
        if row:
            # One first sign-in per person too: SCIM may give them a new email while it runs, and someone
            # else may sign in with that one. They wait here, then no longer find a user to link.
            conn.execute("SELECT pg_advisory_xact_lock(hashtextextended(%s, 0))", [f"sign-in:{row['id']}"])
            row = conn.execute(f"{linkable} AND id = %s", [org_id, p.email, p.issuer, row["id"]]).fetchone()
        if row:
            person = row
            at_end(conn, lambda: _link(conn, p, person))
            return {**row, "name": p.name}
        row = conn.execute(
            "INSERT INTO users (org_id, email, name, oidc_issuer, oidc_subject) VALUES (%s, %s, %s, %s, %s)"
            " ON CONFLICT (org_id, email) WHERE email IS NOT NULL DO NOTHING"
            " RETURNING id, name, email, org_admin, org_id, active, deleted_at",
            [org_id, p.email, p.name, p.issuer, p.subject],
        ).fetchone()
        if row is None:
            # The email belongs to a user bound to a different sign-in: never hand it over.
            raise Problem(409, "sign_in.email_taken", "This email already belongs to another sign-in")
        return row
    # The dev identity (never in production) acts as whoever owns the email, and never renames them.
    row = conn.execute(f"{USER} FROM users WHERE org_id = %s AND email = %s", [org_id, p.email]).fetchone()
    if row:
        return _refresh(conn, row, row["name"], row["email"])
    return one(
        conn.execute(
            "INSERT INTO users (org_id, email, name) VALUES (%s, %s, %s)"
            " ON CONFLICT (org_id, email) WHERE email IS NOT NULL DO UPDATE SET last_seen_at = now()"
            " RETURNING id, name, email, org_admin, org_id, active, deleted_at",
            [org_id, p.email, p.name],
        ).fetchone()
    )


def resolve_user(conn: Conn, p: Principal, site_id: uuid.UUID, org_id: uuid.UUID, org_slug: str) -> User:
    """The requesting user and their role on `site_id`."""
    if p.org is not None and p.org != org_slug:
        raise Problem(403, "site.other_organisation", "This site belongs to another organisation")
    user = ensure_user(conn, p, org_id)
    member = conn.execute(
        "SELECT role FROM site_members WHERE site_id = %s AND user_id = %s", [site_id, user["id"]]
    ).fetchone()
    joined = str(member["role"]) if member else join(conn, site_id, user["id"], p.role)
    role = "admin" if user["org_admin"] else joined
    return User(id=user["id"], name=str(user["name"]), email=str(user["email"]), role=role)  # type: ignore[arg-type]


def join(conn: Conn, site_id: uuid.UUID, user_id: object, role: str) -> str:
    """Makes a user a member of a site (the transaction is scoped to it) and returns their role there:
    the one they have, if another request made them a member a moment ago. The only place that adds a
    membership: SCIM ends a deleted person's, and no request may give them a new one, which would count
    again if they were provisioned anew."""
    # Their row first, kept until the request ends: a deletion under way is waited for, and one that
    # comes later waits, then ends this membership too (`scim.delete_user` takes the same row first).
    if not conn.execute("SELECT 1 FROM users WHERE id = %s AND deleted_at IS NULL FOR KEY SHARE", [user_id]).fetchone():
        raise _deactivated()
    conn.execute(
        "INSERT INTO site_members (site_id, user_id, role) VALUES (%s, %s, %s) ON CONFLICT DO NOTHING",
        [site_id, user_id, role],
    )
    member = conn.execute(
        "SELECT role FROM site_members WHERE site_id = %s AND user_id = %s", [site_id, user_id]
    ).fetchone()
    return str(one(member)["role"])
