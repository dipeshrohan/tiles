"""Setting up a site (T6.06): an organisation admin creates a site, and a site's onboarding progress
(its plant outline, an edge agent that has called in, tags mapped to the ontology, a machine with
live signals: the first dashboard), worked out from the site's own data each time, so the wizard
can be left and picked up again."""

import uuid
from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import Annotated, Any, Literal
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

import psycopg
from fastapi import APIRouter, Depends, Query, Request, status
from pydantic import BaseModel, Field, field_validator

from tiles_api import audit
from tiles_api import ontology as o
from tiles_api import ontology_store as store
from tiles_api.api_agents import AGENT_SQL, agent_view, db_now
from tiles_api.api_ontology import Auth, Ctx, Site
from tiles_api.auth import Principal
from tiles_api.errors import Problem
from tiles_api.identity import ensure_org, ensure_user, lock_org
from tiles_api.store import Conn, DbConn, one, scope_to_site
from tiles_api.suggest import Suggester, reads_as_event, to_map

router = APIRouter(tags=["sites"])


@dataclass(frozen=True)
class OrgCaller:
    """Someone who may manage an organisation's sites, and the organisation."""

    conn: Conn
    org_id: uuid.UUID
    org_slug: str
    user_id: uuid.UUID
    name: str
    # Signed in through the organisation's own identity provider (T5.05).
    via_provider: bool = False


def org_slug(principal: Principal, conn: Conn, org: str | None) -> str | None:
    """The caller's organisation: their sign-in's, or for the development identity, which has none
    of its own, the one named with `?org=` or the only one there is (None if that's unclear)."""
    if principal.org is None:
        orgs = [r["slug"] for r in conn.execute("SELECT slug FROM orgs ORDER BY slug")]
        if org is not None:
            return org if org in orgs else None
        return orgs[0] if len(orgs) == 1 else None
    if org is not None and org != principal.org:
        raise Problem(status.HTTP_403_FORBIDDEN, "org.not_yours", "You can manage your own organisation only")
    return principal.org


def org_admin(request: Request, principal: Auth, conn: DbConn, org: Annotated[str | None, Query()] = None) -> OrgCaller:
    """Dependency: the caller, if they may create sites in their organisation: an organisation
    admin, or someone whose sign-in grants admin (tiles-admin), who would be admin of any site they
    open. The development identity, which has no organisation of its own, names one with `?org=`,
    or gets the only one there is. Changes to one organisation are made one at a time."""
    slug = org_slug(principal, conn, org)
    if slug is None:
        raise Problem(status.HTTP_400_BAD_REQUEST, "org.not_named", "Name the organisation with ?org=<slug>")
    org_id = ensure_org(conn, slug)
    if request.method != "GET":
        lock_org(conn, org_id)
    user = ensure_user(conn, principal, org_id)
    if not user["org_admin"] and principal.role != "admin":
        raise Problem(
            status.HTTP_403_FORBIDDEN, "site.create_needs_admin", "Creating a site needs an organisation admin"
        )
    return OrgCaller(conn, org_id, slug, user["id"], str(user["name"]), principal.org_provider)  # type: ignore[arg-type]


org_admin.minimum_role = "organisation admin"  # type: ignore[attr-defined]  # read by apidoc.caller

OrgAdmin = Annotated[OrgCaller, Depends(org_admin, scope="function")]


class NewSite(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    slug: str = Field(pattern=r"^[a-z0-9][a-z0-9-]{0,62}$", description="Lower case, digits and dashes")
    timezone: str = Field("UTC", description="An IANA time zone, e.g. Europe/Berlin")

    @field_validator("name")
    @classmethod
    def _name(cls, v: str) -> str:
        if not v.strip():
            raise ValueError("A site needs a name")
        return v.strip()

    @field_validator("timezone")
    @classmethod
    def _timezone(cls, v: str) -> str:
        try:
            ZoneInfo(v)
        except (ZoneInfoNotFoundError, ValueError) as e:
            raise ValueError(f"{v!r} is not a time zone") from e
        return v


@router.post("/sites", response_model=Site, status_code=status.HTTP_201_CREATED)
def create_site(body: NewSite, caller: OrgAdmin) -> dict[str, Any]:
    """Creates a site in your organisation, with you as its admin. Its slug must be new in the
    organisation (409 otherwise)."""
    conn = caller.conn
    try:
        with conn.transaction():
            row = one(
                conn.execute(
                    "INSERT INTO sites (org_id, slug, name, timezone) VALUES (%s, %s, %s, %s) RETURNING id",
                    [caller.org_id, body.slug, body.name, body.timezone],
                ).fetchone()
            )
    except psycopg.errors.UniqueViolation as e:
        raise Problem(
            status.HTTP_409_CONFLICT,
            "site.slug_taken",
            f"Your organisation already has a site called {body.slug}",
            slug=body.slug,
            field="slug",
        ) from e
    site_id: uuid.UUID = row["id"]
    scope_to_site(conn, site_id)  # its rows: the membership and the audit entry (T5.04)
    conn.execute(
        "INSERT INTO site_members (site_id, user_id, role) VALUES (%s, %s, 'admin')", [site_id, caller.user_id]
    )
    audit.record(
        conn,
        org_id=caller.org_id,
        site_id=site_id,
        actor_id=caller.user_id,
        actor_name=caller.name,
        action="site.create",
        entity_type="site",
        entity_id=str(site_id),
        after=body.model_dump(),
    )
    return {"id": site_id, "slug": body.slug, "name": body.name, "org": caller.org_slug, "timezone": body.timezone}


StepKey = Literal["site", "outline", "agent", "mapping", "dashboard"]


class Step(BaseModel):
    key: StepKey
    done: bool
    detail: str


class EventLike(BaseModel):
    """A tag that reads as an event stream and waits for its kind (or to be marked as a sensor)."""

    id: str
    tag: str


class LeftTag(BaseModel):
    """A tag of readings not mapped yet, and what can be done with it."""

    tag: str
    last_at: datetime | None  # its latest reading
    stopped: bool  # no reading in the STOPPED days before the site's latest: renamed, or no longer sent
    suggestion: Literal["link", "create"]  # what the suggestion queue offers for it
    node_label: str  # the node it offers to link, or the one to create


class Onboarding(BaseModel):
    steps: list[Step]
    next: StepKey | None  # the first step not done; null once the site is set up
    machines: int  # in the committed ontology
    agents: int  # registered and not revoked
    agents_seen: int  # that have called in
    tags: int  # the site's tags that are readings (not a model's derived signals, nor event streams)
    mapped: int  # of those, linked to a Signal node
    event_streams: int  # the site's tags that are event streams (downtime, scrap codes): not to map
    event_like: int  # tags that read as event streams (`mes.dc01.downtime`) whose kind isn't set: not to map
    event_like_signals: list[EventLike]  # the first EVENT_LIKE of them, each to set a kind for or mark as a sensor
    left: list[LeftTag]  # the first LEFT tags of readings not mapped yet, in tag order
    dashboard: dict[str, str] | None  # the machine to open first: {id, label}


Into = dict[tuple[str, str], list[str]]


def edges_into(graph: o.Graph) -> Into:
    """(to, rel) → the nodes those edges come from, sorted: built once, for every lookup."""
    into: Into = {}
    for e in graph["edges"].values():
        if e["from"] in graph["nodes"] and e["to"] in graph["nodes"]:
            into.setdefault((e["to"], e["rel"]), []).append(e["from"])
    for sources in into.values():
        sources.sort()
    return into


def machine_of(graph: o.Graph, node_id: str, index: Into | None = None) -> str | None:
    """The machine a Signal node belongs to: its PLC's (PLC emits it, the machine controlledBy the
    PLC), or the nearest Machine containing it. As the browser's js/lib/shopfloor.ts places it (the
    same ordering: candidates by id)."""
    nodes = graph["nodes"]
    index = edges_into(graph) if index is None else index

    def into(to: str, rel: str) -> list[str]:
        return index.get((to, rel), [])

    for plc in into(node_id, "emits"):
        for m in into(plc, "controlledBy"):
            if nodes[m]["type"] == "Machine":
                return m
    seen = {node_id}
    at = node_id
    while parents := [p for p in into(at, "contains") if p not in seen]:
        at = parents[0]
        if nodes[at]["type"] == "Machine":
            return at
        seen.add(at)
    return None


LEFT = 20  # tags left to map listed by the mapping step
EVENT_LIKE = 20  # tags that read as event streams listed by it
STOPPED = timedelta(days=7)


def latest_readings(conn: Conn, ids: list[str]) -> dict[str, datetime]:
    """The time of each listed signal's latest reading (a signal without one is left out): one lookup
    for each, never one for each of the site's tags (#572)."""
    if not ids:
        return {}
    found = conn.execute(
        "SELECT g.id::text AS id, l.at FROM unnest(%s::uuid[]) g(id)"
        " JOIN LATERAL (SELECT max(at) AS at FROM site_samples s WHERE s.signal_id = g.id) l ON l.at IS NOT NULL",
        [ids],
    )
    return {r["id"]: r["at"] for r in found}


def read_after(conn: Conn, site_id: uuid.UUID, after: datetime | None) -> bool:
    """Whether the site has a reading (of any tag but a model's derived signals) after a time, or at all.
    Bounded by the time, so only the readings after it are looked at: none for a time still to come."""
    if after is None:
        row = conn.execute(
            "SELECT EXISTS (SELECT 1 FROM site_samples s WHERE s.signal_id IN"
            " (SELECT id FROM signals WHERE site_id = %s AND source NOT LIKE 'model:%%')) AS found",
            [site_id],
        ).fetchone()
    else:
        row = conn.execute(
            "SELECT EXISTS (SELECT 1 FROM site_samples s WHERE s.at > %s AND s.signal_id IN"
            " (SELECT id FROM signals WHERE site_id = %s AND source NOT LIKE 'model:%%')) AS found",
            [after, site_id],
        ).fetchone()
    return bool(row and row["found"])


def stopped(conn: Conn, site_id: uuid.UUID, last_at: dict[str, datetime | None]) -> set[str]:
    """Of the signals given with their latest reading, those with no reading in the STOPPED days before the
    site's latest (of any tag but a model's derived signals), or with none at all while the site has some.

    The site's latest would take a lookup per tag (the readings are reached through their signals), so it
    isn't worked out: a tag stopped when the site has a reading after its latest + STOPPED. That holds for
    every time before the site's latest and none after it, so a binary search over the tags' times asks
    at most five times, each bounded by its time (#572)."""
    marks = sorted({None if at is None else at + STOPPED for at in last_at.values()}, key=lambda t: (t is not None, t))
    lo, hi = 0, len(marks)  # marks[:lo] have a reading after them, marks[hi:] none
    while lo < hi:
        mid = (lo + hi) // 2
        if read_after(conn, site_id, marks[mid]):
            lo = mid + 1
        else:
            hi = mid
    passed = set(marks[:lo])
    return {i for i, at in last_at.items() if (None if at is None else at + STOPPED) in passed}


def plural(n: int, word: str) -> str:
    return f"{n} {word}{'' if n == 1 else 's'}"


@router.get("/sites/{site_id}/onboarding", response_model=Onboarding)
def onboarding(ctx: Ctx) -> Onboarding:
    """How far the site is set up, step by step: created, its plant outlined in the ontology, an
    edge agent that has called in, tags mapped to Signal nodes, and a machine with mapped signals
    (the first dashboard to open)."""
    conn = ctx.conn
    head = store.load_head(conn, ctx.site_id)
    machines = sum(1 for n in head["nodes"].values() if n["type"] == "Machine")
    # The agents as their page lists them: called in at all, and online now (the same rule).
    now = db_now(conn)
    listed = [agent_view(r, now) for r in conn.execute(AGENT_SQL, [ctx.site_id])]
    online = sum(1 for a in listed if a.status == "online")
    linked = [
        r["node_id"]
        for r in conn.execute(
            "SELECT node_id FROM signals WHERE site_id = %s AND node_id IS NOT NULL AND source NOT LIKE 'model:%%'",
            [ctx.site_id],
        )
    ]
    # The tags to map are the readings: event streams (downtime, scrap codes) have no Signal node to
    # link (review H-08), nor do a model's derived signals, so the step is done once every reading is
    # mapped. A tag that reads as an event stream waits for its kind rather than counting (as the
    # suggestion queue leaves it out: `to_map`).
    rows = conn.execute(
        "SELECT id::text AS id, tag, unit, node_id, event_kind, source, sensor FROM signals"
        " WHERE site_id = %s AND source NOT LIKE 'model:%%' ORDER BY tag",
        [ctx.site_id],
    ).fetchall()
    readings = [r for r in rows if to_map(r)]
    event_like = [EventLike(id=r["id"], tag=r["tag"]) for r in rows if reads_as_event(r)]
    unmapped = [r for r in readings if r["node_id"] is None]
    # Readings are read for the tags listed only, never a lookup per tag of the site (#572).
    found = latest_readings(conn, [r["id"] for r in unmapped[:LEFT]])
    last_at = {r["id"]: found.get(r["id"]) for r in unmapped[:LEFT]}
    silent = stopped(conn, ctx.site_id, last_at)
    offered = {s.signal_id: s for s in Suggester(head, rows).all(unmapped[:LEFT])}
    left = [
        LeftTag(
            tag=r["tag"],
            last_at=last_at[r["id"]],
            stopped=r["id"] in silent,
            suggestion=offered[r["id"]].kind,
            node_label=offered[r["id"]].node_label,
        )
        for r in unmapped[:LEFT]
    ]
    tags = {"n": len(readings), "mapped": len(readings) - len(unmapped), "arrived": len(rows)}
    # The machine with the most mapped signals: its page on Plant is the first dashboard.
    counts: dict[str, int] = {}
    index = edges_into(head)
    for node in linked:
        if node in head["nodes"] and (m := machine_of(head, node, index)):
            counts[m] = counts.get(m, 0) + 1
    best = min(counts, key=lambda m: (-counts[m], head["nodes"][m]["label"], m)) if counts else None
    dashboard = {"id": best, "label": head["nodes"][best]["label"]} if best else None
    n_agents, n_tags, mapped = len(listed), int(tags["n"]), int(tags["mapped"])
    seen = sum(1 for a in listed if a.last_seen_at is not None)
    steps = [
        Step(key="site", done=True, detail="Created"),
        Step(
            key="outline",
            done=machines > 0,
            detail=f"{plural(machines, 'machine')} in the ontology" if machines else "No machines in the ontology yet",
        ),
        Step(
            key="agent",
            done=seen > 0,
            detail=f"{seen} agent{' has' if seen == 1 else 's have'} called in, {online} online now"
            if seen
            else f"{plural(n_agents, 'agent')} registered, none has called in yet"
            if n_agents
            else "No edge agent yet",
        ),
        Step(
            key="mapping",
            done=n_tags > 0 and mapped == n_tags,
            detail=f"{mapped} of {plural(n_tags, 'tag')} mapped"
            + (
                f"; {plural(len(event_like), 'tag')} that look like event streams wait for their kind"
                if event_like
                else ""
            )
            if n_tags
            else "Only event streams so far: no tags of readings yet"
            if int(tags["arrived"])
            else "No tags have arrived yet",
        ),
        Step(
            key="dashboard",
            done=dashboard is not None,
            detail=f"{dashboard['label']}: {plural(counts[best], 'mapped signal')}"
            if dashboard and best
            else "Needs a machine with a mapped signal",
        ),
    ]
    return Onboarding(
        steps=steps,
        next=next((s.key for s in steps if not s.done), None),
        machines=machines,
        agents=n_agents,
        agents_seen=seen,
        tags=n_tags,
        mapped=mapped,
        event_streams=sum(1 for r in rows if r["event_kind"] is not None),
        event_like=len(event_like),
        event_like_signals=event_like[:EVENT_LIKE],
        left=left,
        dashboard=dashboard,
    )
