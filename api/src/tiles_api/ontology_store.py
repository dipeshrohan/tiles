"""Ontology persistence: the working graph, staged ops and commit history.

Every write takes a row lock on the site, so commits and reverts on one site
are serialised and `seq` stays gapless. Validation is the pure logic in
tiles_api.ontology, which the browser shares via the parity fixtures.
"""

import uuid
from datetime import UTC, datetime
from typing import Any

from psycopg.types.json import Jsonb

from tiles_api import ontology as o
from tiles_api.identity import User
from tiles_api.store import Conn, one


class NotFound(LookupError):
    pass


class ReviewRequired(o.OntologyError):
    """The site requires a review: changes go through a change request (T2.12)."""


def iso(ts: datetime) -> str:
    """The browser's Date.toISOString() format: UTC, milliseconds, Z."""
    return ts.astimezone(UTC).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def lock_site(conn: Conn, site_id: uuid.UUID) -> bool:
    """Locks the site and returns whether its changes need a review."""
    row = conn.execute("SELECT review_required FROM sites WHERE id = %s FOR NO KEY UPDATE", [site_id]).fetchone()
    if row is None:
        raise NotFound("Site not found")
    return bool(row["review_required"])


# Nodes and edges in ONE statement: under READ COMMITTED each statement sees
# its own snapshot, so two queries could pair old nodes with a newer commit's
# edges and show a dangling relationship that never existed.
HEAD_SQL = """
SELECT 'node' AS kind, id, type, label, props, NULL AS from_id, NULL AS rel, NULL AS to_id
FROM ontology_nodes WHERE site_id = %(site)s
UNION ALL
SELECT 'edge', id, NULL, NULL, NULL, from_id, rel, to_id
FROM ontology_edges WHERE site_id = %(site)s
ORDER BY kind DESC, id
"""


def load_head(conn: Conn, site_id: uuid.UUID) -> o.Graph:
    graph = o.empty_graph()
    for r in conn.execute(HEAD_SQL, {"site": site_id}):
        if r["kind"] == "node":
            graph["nodes"][r["id"]] = {"id": r["id"], "type": r["type"], "label": r["label"], "props": r["props"]}
        else:
            graph["edges"][r["id"]] = {"id": r["id"], "from": r["from_id"], "rel": r["rel"], "to": r["to_id"]}
    return graph


def load_staged(conn: Conn, site_id: uuid.UUID, user: User) -> list[o.Op]:
    rows = conn.execute(
        "SELECT op FROM staged_ops WHERE site_id = %s AND user_id = %s ORDER BY position", [site_id, user.id]
    )
    return [r["op"] for r in rows]


def working(conn: Conn, site_id: uuid.UUID, user: User) -> o.Graph:
    return o.apply_ops(load_head(conn, site_id), load_staged(conn, site_id, user))[0]


def _commit_row(r: dict[str, Any]) -> o.Commit:
    return {
        "id": r["id"],
        "message": r["message"],
        "author": r["author_name"],
        "date": iso(r["created_at"]),
        "ops": r["ops"],
        "inverses": r["inverses"],
        "stats": r["stats"],
        "reviewer": r["reviewer_name"],
    }


def history(conn: Conn, site_id: uuid.UUID, limit: int = 50, offset: int = 0) -> list[o.Commit]:
    rows = conn.execute(
        """
        SELECT id, message, author_name, created_at, ops, inverses, stats, reviewer_name FROM commits
        WHERE site_id = %s ORDER BY seq DESC LIMIT %s OFFSET %s
        """,
        [site_id, limit, offset],
    )
    return [_commit_row(r) for r in rows]


def stage(conn: Conn, site_id: uuid.UUID, user: User, *ops: o.Op) -> list[o.Op]:
    """Stages ops in order, all or none: each is checked against the working
    graph including the ones before it, and they are written in one transaction."""
    lock_site(conn, site_id)
    staged = load_staged(conn, site_id, user)
    # One pass: the working graph once, then each op on the graph the ones before it made
    # (as o.stage does op by op, which would rebuild the working graph for every op).
    o.apply_ops(o.apply_ops(load_head(conn, site_id), staged)[0], list(ops))
    with conn.cursor() as cur:
        cur.executemany(
            "INSERT INTO staged_ops (site_id, user_id, position, op) VALUES (%s, %s, %s, %s)",
            [(site_id, user.id, len(staged) + i, Jsonb(op)) for i, op in enumerate(ops)],
        )
    return [*staged, *ops]


def names(conn: Conn, site_id: uuid.UUID, ops: list[o.Op], known: list[o.Op] | None = None) -> dict[str, Any]:
    """What ops name by id only, for the audit log (T1.18): `{"names": {id: label}}`, a relationship
    as "Line 1 —contains→ Press 1", from the committed graph and the nodes and relationships that
    `ops` and `known` (staged before them, or a commit's inverses) add. {} when nothing needs one."""
    nodes: dict[str, str] = {}
    edges: dict[str, o.Edge] = {}
    for op in [*(known or []), *ops]:
        if op["kind"] == "addNode":
            nodes[op["node"]["id"]] = op["node"]["label"]
        elif op["kind"] == "addEdge":
            edges[op["edge"]["id"]] = op["edge"]
    gone = {op["id"] for op in ops if op["kind"] == "removeEdge"}
    for r in conn.execute(
        "SELECT id, from_id, rel, to_id FROM ontology_edges WHERE site_id = %s AND id = ANY(%s)",
        [site_id, list(gone - edges.keys())],
    ):
        edges[r["id"]] = {"id": r["id"], "from": r["from_id"], "rel": r["rel"], "to": r["to_id"]}
    named = {op["id"] for op in ops if op["kind"] in ("setProp", "removeNode")}
    named |= {op["edge"][end] for op in ops if op["kind"] == "addEdge" for end in ("from", "to")}
    wanted = named | {e[end] for i, e in edges.items() if i in gone for end in ("from", "to")}
    for r in conn.execute(
        "SELECT id, label FROM ontology_nodes WHERE site_id = %s AND id = ANY(%s)",
        [site_id, list(wanted - nodes.keys())],
    ):
        nodes[r["id"]] = r["label"]
    own = {op["node"]["id"] for op in ops if op["kind"] == "addNode"}
    said = {i: nodes[i] for i in sorted(named - own) if i in nodes}
    for i in sorted(gone):
        if e := edges.get(i):
            said[i] = f"{nodes.get(e['from'], e['from'])} —{e['rel']}→ {nodes.get(e['to'], e['to'])}"
    return {"names": said} if said else {}


def commit_names(conn: Conn, site_id: uuid.UUID, entry: o.Commit) -> dict[str, Any]:
    """The same for a commit's ops: what it removed is in its inverses."""
    return names(conn, site_id, entry["ops"], entry["inverses"])


def discard(conn: Conn, site_id: uuid.UUID, user: User) -> list[o.Op]:
    """Drops the user's staged ops and returns exactly the ones dropped (read under the site lock)."""
    lock_site(conn, site_id)
    dropped = load_staged(conn, site_id, user)
    conn.execute("DELETE FROM staged_ops WHERE site_id = %s AND user_id = %s", [site_id, user.id])
    return dropped


def unstage(conn: Conn, site_id: uuid.UUID, user: User, count: int, of: int) -> list[o.Op]:
    """Drops the user's last `count` staged ops (undo, U5.05) and returns the ones dropped. `of` is
    how many the browser saw: another tab having staged or discarded since makes it refuse."""
    lock_site(conn, site_id)
    staged = load_staged(conn, site_id, user)
    if len(staged) != of:
        raise o.OntologyError("Your staged changes changed elsewhere since: refresh to see them")
    if count > len(staged):
        raise o.OntologyError(f"Only {len(staged)} staged change(s) to undo")
    keep = len(staged) - count
    conn.execute(
        "DELETE FROM staged_ops WHERE site_id = %s AND user_id = %s AND position >= %s", [site_id, user.id, keep]
    )
    return staged[keep:]


def _write_ops(conn: Conn, site_id: uuid.UUID, ops: list[o.Op]) -> None:
    """Apply already-validated ops to the stored graph."""
    for op in ops:
        kind = op["kind"]
        if kind == "addNode":
            n = op["node"]
            conn.execute(
                "INSERT INTO ontology_nodes (site_id, id, type, label, props) VALUES (%s, %s, %s, %s, %s)",
                [site_id, n["id"], n["type"], n["label"], Jsonb(n.get("props") or {})],
            )
        elif kind == "removeNode":
            conn.execute("DELETE FROM ontology_nodes WHERE site_id = %s AND id = %s", [site_id, op["id"]])
        elif kind == "addEdge":
            e = op["edge"]
            conn.execute(
                "INSERT INTO ontology_edges (site_id, id, from_id, rel, to_id) VALUES (%s, %s, %s, %s, %s)",
                [site_id, e["id"], e["from"], e["rel"], e["to"]],
            )
        elif kind == "removeEdge":
            conn.execute("DELETE FROM ontology_edges WHERE site_id = %s AND id = %s", [site_id, op["id"]])
        elif kind == "setProp":
            if op.get("value") is None:
                conn.execute(
                    "UPDATE ontology_nodes SET props = props - %s WHERE site_id = %s AND id = %s",
                    [op["key"], site_id, op["id"]],
                )
            else:
                conn.execute(
                    "UPDATE ontology_nodes SET props = props || %s WHERE site_id = %s AND id = %s",
                    [Jsonb({op["key"]: op["value"]}), site_id, op["id"]],
                )
        else:  # pragma: no cover - apply_op rejected it already
            raise o.OntologyError(f"Unknown op {kind}")


def record(
    conn: Conn,
    site_id: uuid.UUID,
    author: tuple[uuid.UUID | None, str],
    ops: list[o.Op],
    message: str,
    reverts: str | None,
    reviewer: str | None = None,
) -> o.Commit:
    """Validates `ops` on the head, applies them and records the commit. The caller holds the site lock."""
    author_id, author_name = author
    _, entry = o.make_commit(load_head(conn, site_id), ops, {"message": message, "author": author_name}, "")
    _write_ops(conn, site_id, entry["ops"])
    row = one(
        conn.execute(
            """
        INSERT INTO commits
            (site_id, id, seq, message, author_id, author_name, ops, inverses, stats, reverts, reviewer_name)
        VALUES (%s, %s, (SELECT coalesce(max(seq), 0) + 1 FROM commits WHERE site_id = %s),
                %s, %s, %s, %s, %s, %s, %s, %s)
        RETURNING id, message, author_name, created_at, ops, inverses, stats, reviewer_name
        """,
            [
                site_id,
                entry["id"],
                site_id,
                entry["message"],
                author_id,
                author_name,
                Jsonb(entry["ops"]),
                Jsonb(entry["inverses"]),
                Jsonb(entry["stats"]),
                reverts,
                reviewer,
            ],
        ).fetchone()
    )
    return _commit_row(row)


REVIEW_REQUIRED = "This site requires a review: request one instead of committing"


def commit(conn: Conn, site_id: uuid.UUID, user: User, message: str) -> o.Commit:
    if lock_site(conn, site_id):
        raise ReviewRequired(REVIEW_REQUIRED)
    entry = record(conn, site_id, (user.id, user.name), load_staged(conn, site_id, user), message, None)
    conn.execute("DELETE FROM staged_ops WHERE site_id = %s AND user_id = %s", [site_id, user.id])
    return entry


def find_commit(conn: Conn, site_id: uuid.UUID, commit_id: str) -> o.Commit:
    target = conn.execute(
        "SELECT id, message, author_name, created_at, ops, inverses, stats, reviewer_name FROM commits"
        " WHERE site_id = %s AND id = %s",
        [site_id, commit_id],
    ).fetchone()
    if target is None:
        raise NotFound(f"Commit {commit_id} not found")
    return _commit_row(target)


def revert(conn: Conn, site_id: uuid.UUID, user: User, commit_id: str) -> o.Commit:
    if lock_site(conn, site_id):
        raise ReviewRequired(REVIEW_REQUIRED)
    target = find_commit(conn, site_id, commit_id)
    if load_staged(conn, site_id, user):
        raise o.OntologyError("Commit or discard staged changes first")
    info = o.revert_info(target, user.name)
    return record(conn, site_id, (user.id, user.name), target["inverses"], info["message"], target["id"])
