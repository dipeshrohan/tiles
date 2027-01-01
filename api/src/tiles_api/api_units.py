"""Units that arrive with the tags (T2.11): what a tag's source says its unit is.

An edge agent passes on the unit its plant system states for a tag, and a file import the one in its unit
column or header. They come after the readings, on their own endpoints, as the source writes them: an older
Tiles answers 404 and its agents' readings still go in. `signals.source_unit` keeps what the source said
last; `unit` stays the site's own. A source fills it in once, while it is empty and no person has set or
cleared it (`unit_by_person`), and never changes it: where the two differ, the data-quality check says so.
"""

import uuid
from typing import Annotated, Any

from fastapi import APIRouter, Header
from pydantic import BaseModel, ConfigDict, Field, StringConstraints

from tiles_api import audit
from tiles_api.api_agents import calling_agent
from tiles_api.api_samples import SignalTag
from tiles_api.store import DbConn, one

router = APIRouter(tags=["edge agents"])

MAX_UNITS = 1000  # in one request
UnitText = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=40, pattern=r"^[^\x00-\x1f\x7f]+$")
]


class UnitsIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    units: Annotated[dict[SignalTag, UnitText], Field(max_length=MAX_UNITS)]  # by tag, as the source writes them


class UnitsOut(BaseModel):
    received: int
    filled: int  # signals that had no unit and now have the source's
    unknown: list[str]  # tags the site doesn't have (yet): send them again once their readings are in


def take_units(conn: Any, site_id: uuid.UUID, units: dict[str, str]) -> tuple[dict[str, str], list[str]]:
    """Keeps the units a source states for a site's signals. A signal without a unit gets it, once: one that
    a person set or cleared stays as they left it. Returns the units filled in, and the tags the site
    doesn't have. A model's derived signals have their model's unit, so what a source says of one is ignored."""
    rows = conn.execute(
        "SELECT id, tag, unit, source, source_unit, unit_by_person FROM signals WHERE site_id = %s AND tag = ANY(%s)"
        " ORDER BY tag FOR NO KEY UPDATE",
        [site_id, list(units)],
    ).fetchall()
    filled: dict[str, str] = {}
    changed = []
    for r in rows:
        unit = units[r["tag"]]
        if r["source"].startswith("model:") or r["source_unit"] == unit:
            continue
        # Empty, and not because a person cleared it.
        if r["unit"] is None and not r["unit_by_person"]:
            filled[r["tag"]] = unit
        changed.append((r["id"], unit, r["tag"] in filled))
    if changed:
        conn.execute(
            "UPDATE signals g SET source_unit = u.unit, unit = CASE WHEN u.fill THEN u.unit ELSE g.unit END"
            " FROM unnest(%s::uuid[], %s::text[], %s::bool[]) AS u (id, unit, fill)"
            " WHERE g.id = u.id AND g.site_id = %s",
            [*(list(c) for c in zip(*changed, strict=True)), site_id],
        )
    known = {r["tag"] for r in rows}
    return filled, sorted(t for t in units if t not in known)


@router.post("/agent/units", response_model=UnitsOut)
def agent_units(body: UnitsIn, conn: DbConn, authorization: Annotated[str, Header()] = "") -> UnitsOut:
    """The units an edge agent's sources state for its tags (at most 1,000), as the sources write them. Fills
    in the unit of a signal that has none, and never changes one; tags the site doesn't have are listed. The
    units filled in are audited under the agent's name."""
    agent = calling_agent(conn, authorization)
    site_id = agent["site_id"]
    filled, unknown = take_units(conn, site_id, body.units)
    if filled:
        site = one(conn.execute("SELECT org_id FROM sites WHERE id = %s", [site_id]).fetchone())
        audit.record(
            conn,
            org_id=site["org_id"],
            site_id=site_id,
            actor_id=None,
            actor_name=agent["name"],
            action="agent.units",
            entity_type="edge_agent",
            entity_id=str(agent["id"]),
            after={"name": agent["name"], "units": filled},
        )
    return UnitsOut(received=len(body.units), filled=len(filled), unknown=unknown)
