"""Machine timeline (T10.01): a machine's warnings, events, planned stops, changes and readings over
one range, on one time axis.

The machine is a Machine node of the committed ontology. Its signals are its linked catalogue tags
(coverage.signal_nodes); the readings are those that aren't event signals, the first MAX_SIGNALS by
tag (`every`: all of them, for root cause), downsampled as the Data explorer's series. Its warnings
are those of the detectors on its tags or on its asset (coverage.ON_ASSET, asset_of), that are out at some
time in the range. Its events are the readings of the event signals with its asset, each marked when
it is planned downtime (T7.03, `tiles_planned`). Its planned stops are those for its asset or the
whole site. Its changes are the ontology commits whose ops touch the machine, its PLCs or its Signal
nodes, and the edits of its signals and detectors in the audit log (what was done and by whom, not
the values; who only for engineers and admins, as the audit log itself is for admins). Everyone
reads it.
"""

import uuid
from datetime import UTC, datetime, timedelta
from typing import Annotated, Any, Literal

from fastapi import APIRouter, Query, status
from pydantic import AwareDatetime, BaseModel

from tiles_api import coverage, ontology_store
from tiles_api.api_ontology import ROLE_RANK, Ctx, SiteContext
from tiles_api.api_series import Series, read_series
from tiles_api.errors import Problem

router = APIRouter(tags=["ontology"])

DEFAULT_SPAN = timedelta(days=7)
MAX_SPAN = timedelta(days=31)
MAX_SIGNALS = 6  # charts on one page
POINTS = 400  # per chart
MAX_ITEMS = 500  # of each kind: the latest
MAX_COMMITS = 5000  # looked at for the changes that touch the machine


Kind = Literal["warnings", "events", "planned", "changes"]


class TimelineWarning(BaseModel):
    id: uuid.UUID
    detector: str
    tag: str
    started_at: datetime
    ended_at: datetime | None  # None: still out
    status: Literal["open", "acknowledged", "resolved"]
    outcome: Literal["true_alarm", "false_alarm", "unknown"] | None


class TimelineEvent(BaseModel):
    at: datetime
    kind: Literal["downtime", "scrap", "other"]
    code: str
    tag: str
    planned: bool  # planned downtime (T7.03): left out of Warning performance and the ROI report


class TimelineStop(BaseModel):
    id: uuid.UUID
    asset: str | None  # None: the whole site
    starts_at: datetime
    ends_at: datetime
    reason: str


class TimelineChange(BaseModel):
    at: datetime
    kind: Literal["ontology", "signal", "detector"]
    action: str  # the commit's message, or the audit log's action (signal.update…)
    subject: str  # the commit's number, the signal's tag or the detector's name
    author: str | None  # None for a viewer's signal and detector edits: the audit log is for admins


class Timeline(BaseModel):
    machine: str
    label: str
    asset: str
    start: datetime
    end: datetime
    signals: list[Series]
    more_signals: bool  # more linked tags than MAX_SIGNALS
    warnings: list[TimelineWarning]
    events: list[TimelineEvent]
    planned: list[TimelineStop]
    changes: list[TimelineChange]
    more: bool  # a kind had more in the range than MAX_ITEMS: its older ones are left out
    given_from: dict[Kind, datetime]  # of each such kind, from when it is given: none before is


@router.get("/sites/{site_id}/timeline", response_model=Timeline)
def timeline(
    ctx: Ctx,
    machine: Annotated[str, Query(min_length=1, max_length=200)],
    start: Annotated[AwareDatetime | None, Query(alias="from")] = None,
    end: Annotated[AwareDatetime | None, Query(alias="to")] = None,
) -> dict[str, Any]:
    """A machine's warnings, events, planned stops, changes and readings from `from` to `to` (the
    seven days to now without them; at most 31 days)."""
    end = end or datetime.now(UTC)
    start = start or end - DEFAULT_SPAN
    if end <= start:
        raise Problem(status.HTTP_422_UNPROCESSABLE_CONTENT, "series.range_inverted", "`to` must be after `from`")
    if end - start > MAX_SPAN:
        raise Problem(
            status.HTTP_422_UNPROCESSABLE_CONTENT,
            "timeline.range_too_long",
            f"A timeline can be at most {MAX_SPAN.days} days",
            days=MAX_SPAN.days,
        )
    return read(ctx, machine, start, end)


def read(
    ctx: SiteContext,
    machine: str,
    start: datetime,
    end: datetime,
    points: int = POINTS,
    every: bool = False,
) -> dict[str, Any]:
    """The timeline of a Machine node from `start` to `end`, as `GET …/timeline` answers it (the
    copilot's root_cause tool reads it too)."""
    graph = ontology_store.load_head(ctx.conn, ctx.site_id)
    node = graph["nodes"].get(machine)
    if node is None or node["type"] != "Machine":
        raise Problem(
            status.HTTP_404_NOT_FOUND,
            "timeline.no_machine",
            f"No machine {machine} in the plant model",
            machine=machine,
        )
    index = coverage.Index(graph)
    asset = coverage.asset_of(graph, machine)
    nodes = coverage.signal_nodes(index, machine)
    tags = ctx.conn.execute(
        "SELECT id, tag, unit, event_kind FROM signals WHERE site_id = %s AND node_id = ANY(%s) ORDER BY tag",
        [ctx.site_id, nodes],
    ).fetchall()
    readings = [t for t in tags if t["event_kind"] is None]
    shown = readings if every else readings[:MAX_SIGNALS]
    tag_ids = [t["id"] for t in tags]
    given_from: dict[Kind, datetime] = {}

    def capped(kind: Kind, time: str, rows: list[dict[str, Any]]) -> list[dict[str, Any]]:
        """The latest MAX_ITEMS of `rows`, which come latest first, in time order."""
        kept = rows[:MAX_ITEMS][::-1]
        if len(rows) > MAX_ITEMS:
            given_from[kind] = kept[0][time]
        return kept

    span = {"site": ctx.site_id, "start": start, "end": end, "limit": MAX_ITEMS + 1}
    warnings = capped(
        "warnings",
        "started_at",
        ctx.conn.execute(
            f"""
            SELECT w.id, d.name AS detector, g.tag, w.started_at, w.ended_at, w.outcome,
                   CASE WHEN w.resolved_at IS NOT NULL THEN 'resolved'
                        WHEN w.acknowledged_at IS NOT NULL THEN 'acknowledged' ELSE 'open' END AS status
            FROM warnings w JOIN detectors d ON d.id = w.detector_id JOIN signals g ON g.id = w.signal_id
            WHERE w.site_id = %(site)s AND (w.signal_id = ANY(%(tags)s) OR {coverage.ON_ASSET} = %(asset)s)
              AND w.started_at < %(end)s AND (w.ended_at IS NULL OR w.ended_at >= %(start)s)
            ORDER BY w.started_at DESC, w.id DESC LIMIT %(limit)s
            """,  # noqa: S608 - a constant
            {**span, "tags": tag_ids, "asset": asset},
        ).fetchall(),
    )
    events = capped(
        "events",
        "at",
        ctx.conn.execute(
            """
            SELECT s.at, g.event_kind AS kind, g.tag, c.code,
                   g.event_kind = 'downtime' AND tiles_planned(g.site_id, g.asset, s.at, c.code) AS planned
            FROM site_samples s JOIN signals g ON g.id = s.signal_id,
                 LATERAL (SELECT coalesce(s.value_text, s.value::text, s.value_bool::text) AS code) c
            WHERE g.site_id = %(site)s AND g.event_kind IS NOT NULL AND g.asset = %(asset)s
              AND s.at >= %(start)s AND s.at < %(end)s
              AND coalesce(s.value <> 0, s.value_bool, s.value_text <> '')
            ORDER BY s.at DESC, g.tag DESC LIMIT %(limit)s
            """,
            {**span, "asset": asset},
        ).fetchall(),
    )
    planned = capped(
        "planned",
        "starts_at",
        ctx.conn.execute(
            "SELECT id, asset, starts_at, ends_at, reason FROM planned_stops"
            " WHERE site_id = %(site)s AND (asset IS NULL OR asset = %(asset)s)"
            " AND starts_at < %(end)s AND ends_at > %(start)s ORDER BY starts_at DESC, id DESC LIMIT %(limit)s",
            {**span, "asset": asset},
        ).fetchall(),
    )
    changes, unread = _changes(ctx, index, machine, nodes, tags, asset, span)
    if unread:  # the commits before it weren't looked at, so no change from before it is given
        given_from["changes"] = unread
        changes = [c for c in changes if c["at"] >= unread]
    if len(changes) > MAX_ITEMS:
        changes = changes[-MAX_ITEMS:]
        given_from["changes"] = changes[0]["at"]
    return {
        "machine": machine,
        "label": node["label"],
        "asset": asset,
        "start": start,
        "end": end,
        "signals": [read_series(ctx, t["id"], start, end, points, signal=t) for t in shown],
        "more_signals": len(shown) < len(readings),
        "warnings": warnings,
        "events": events,
        "planned": planned,
        "changes": changes,
        "more": bool(given_from),
        "given_from": given_from,
    }


def _changes(
    ctx: SiteContext,
    index: coverage.Index,
    machine: str,
    nodes: list[str],
    tags: list[dict[str, Any]],
    asset: str,
    span: dict[str, Any],
) -> tuple[list[dict[str, Any]], datetime | None]:
    """The commits that touch the machine, its PLCs or its Signal nodes, and the audited edits of
    its signals and detectors, in time order (more than MAX_ITEMS when some are left out); and
    the time of the oldest commit looked at when there were more than MAX_COMMITS."""
    mine = {machine, *index.out(machine, "controlledBy"), *nodes}
    out: list[dict[str, Any]] = []
    authors = ROLE_RANK.get(ctx.user.role, -1) >= ROLE_RANK["engineer"]
    # A commit's ops name nodes by id, or relationships by id (removeEdge), whose ends are in the
    # inverse; ops and inverses together name every node a commit touched.
    commits = ctx.conn.execute(
        "SELECT seq, message, author_name, created_at, ops, inverses FROM commits"
        " WHERE site_id = %(site)s AND created_at >= %(start)s AND created_at < %(end)s"
        " ORDER BY created_at DESC, seq DESC LIMIT %(commits)s",
        {**span, "commits": MAX_COMMITS + 1},
    ).fetchall()
    looked_at = commits[:MAX_COMMITS][::-1]
    for c in looked_at:
        if mine & {n for op in [*c["ops"], *c["inverses"]] for n in _touched(op)}:
            out.append(
                {
                    "at": c["created_at"],
                    "kind": "ontology",
                    "action": c["message"],
                    "subject": f"#{c['seq']}",
                    "author": c["author_name"],
                }
            )
    detectors = ctx.conn.execute(
        "SELECT d.id, d.name FROM detectors d JOIN signals g ON g.id = d.signal_id"  # noqa: S608 - a constant
        f" WHERE d.site_id = %s AND (d.signal_id = ANY(%s) OR {coverage.ON_ASSET} = %s)",
        [ctx.site_id, [t["id"] for t in tags], asset],
    ).fetchall()
    subjects = {("signal", str(t["id"])): t["tag"] for t in tags} | {
        ("detector", str(d["id"])): d["name"] for d in detectors
    }
    edits = ctx.conn.execute(
        "SELECT at, actor_name, action, entity_type, entity_id FROM audit_log"
        " WHERE site_id = %(site)s AND at >= %(start)s AND at < %(end)s"
        " AND ((entity_type = 'signal' AND entity_id = ANY(%(signals)s))"
        "      OR (entity_type = 'detector' AND entity_id = ANY(%(detectors)s)))"
        " ORDER BY at DESC, id DESC LIMIT %(limit)s",
        {
            **span,
            "signals": [str(t["id"]) for t in tags],
            "detectors": [str(d["id"]) for d in detectors],
        },
    ).fetchall()
    for a in reversed(edits):
        out.append(
            {
                "at": a["at"],
                "kind": a["entity_type"],
                "action": a["action"],
                "subject": subjects[(a["entity_type"], a["entity_id"])],
                "author": a["actor_name"] if authors else None,
            }
        )
    out.sort(key=lambda c: c["at"])
    return out, looked_at[0]["created_at"] if len(commits) > MAX_COMMITS else None


def _touched(op: dict[str, Any]) -> set[str]:
    """The node ids an op names."""
    found = {op["id"]} if op.get("kind") in ("removeNode", "setProp") else set()
    if "node" in op:
        found.add(op["node"]["id"])
    if "edge" in op:
        found |= {op["edge"]["from"], op["edge"]["to"]}
    return found
