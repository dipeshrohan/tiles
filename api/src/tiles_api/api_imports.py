"""File imports (T2.07): engineers backfill readings from CSV files and historian exports.

The browser reads the file and maps its columns to signals (js/lib/importer.ts),
then calls these endpoints: start an import, send its readings in batches of up
to 10,000, the units the file states (T2.11), and finish it. Batches go through the same storing step as edge
agents' readings, so a reading already stored (same signal and time) is skipped,
and importing the same file twice stores nothing new. New tags join the site's
signals with the import as their source. Starting and finishing are audited;
the batches in between are counted on the import's row.

An import of kind `maintenance` brings a plant's past maintenance jobs instead (T13.06,
api_maintenance.py has its batches); each kind takes only its own.
"""

import uuid
from datetime import datetime
from typing import Annotated, Any, Literal

from fastapi import APIRouter, status
from pydantic import BaseModel, ConfigDict, Field

from tiles_api.api_ontology import Ctx, Editor
from tiles_api.api_samples import SamplesIn, SamplesOut, store_samples
from tiles_api.api_units import UnitsIn, UnitsOut, take_units
from tiles_api.errors import Problem
from tiles_api.store import one

router = APIRouter(tags=["imports"])

ImportName = Annotated[str, Field(min_length=1, max_length=200, pattern=r"^[^\x00-\x1f]+$")]

Kind = Literal["readings", "maintenance"]


class ImportIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    name: ImportName  # e.g. the file's name
    kind: Kind = "readings"


class Import(BaseModel):
    id: uuid.UUID
    name: str
    kind: Kind
    created_by: str | None
    created_at: datetime
    received: int
    stored: int  # new on the site
    updated: int  # maintenance: jobs that were there and changed (a stored reading never does)
    finished_at: datetime | None


IMPORT_SQL = """
SELECT i.id, i.name, i.kind, u.name AS created_by, i.created_at, i.received, i.stored, i.updated, i.finished_at
FROM imports i LEFT JOIN users u ON u.id = i.created_by
"""


def lock_open(ctx: Any, import_id: uuid.UUID, kind: Kind) -> None:
    """Locks an import's row until this request is done, so finishing waits for it (and what arrives after
    the finish is refused): the counts the finish records are final. 404 and 409 when it can't take more,
    or takes the other kind. One person's imports (two tabs) take turns: they may hold the same readings,
    signals or jobs in different orders, which would deadlock."""
    ctx.one_at_a_time("imports")
    row = ctx.conn.execute(
        "SELECT kind, finished_at FROM imports WHERE id = %s AND site_id = %s FOR NO KEY UPDATE",
        [import_id, ctx.site_id],
    ).fetchone()
    if row is None:
        raise Problem(status.HTTP_404_NOT_FOUND, "import.not_found", "No such import on this site")
    if row["finished_at"] is not None:
        raise Problem(status.HTTP_409_CONFLICT, "import.finished_start_new", "This import is finished; start a new one")
    if row["kind"] != kind:
        raise Problem(status.HTTP_409_CONFLICT, "import.other_kind", "This import is of another kind; start a new one")


def get_import(ctx: Any, import_id: uuid.UUID) -> Import:
    row = ctx.conn.execute(IMPORT_SQL + " WHERE i.id = %s AND i.site_id = %s", [import_id, ctx.site_id]).fetchone()
    if row is None:
        raise Problem(status.HTTP_404_NOT_FOUND, "import.not_found", "No such import on this site")
    return Import(**row)


@router.get("/sites/{site_id}/imports", response_model=list[Import])
def list_imports(ctx: Ctx) -> list[Import]:
    """The site's imports, newest first (the last 100)."""
    rows = ctx.conn.execute(IMPORT_SQL + " WHERE i.site_id = %s ORDER BY i.created_at DESC LIMIT 100", [ctx.site_id])
    return [Import(**r) for r in rows]


@router.post("/sites/{site_id}/imports", response_model=Import, status_code=status.HTTP_201_CREATED)
def start_import(ctx: Editor, body: ImportIn) -> Import:
    """Starts an import (engineers and admins) of readings, or of past maintenance jobs (`kind`). They follow
    in batches."""
    row = one(
        ctx.conn.execute(
            "INSERT INTO imports (site_id, name, kind, created_by) VALUES (%s, %s, %s, %s) RETURNING id",
            [ctx.site_id, body.name, body.kind, ctx.user.id],
        ).fetchone()
    )
    if body.kind == "maintenance":
        ctx.audit("import.start_maintenance", "import", str(row["id"]), after={"name": body.name})
    else:
        ctx.audit("import.start", "import", str(row["id"]), after={"name": body.name})
    return get_import(ctx, row["id"])


@router.post("/sites/{site_id}/imports/{import_id}/samples", response_model=SamplesOut)
def import_samples(ctx: Editor, import_id: uuid.UUID, body: SamplesIn) -> SamplesOut:
    """One batch of an import's readings (at most 10,000). All or nothing: one invalid reading
    and the batch is refused (422), naming it."""
    lock_open(ctx, import_id, "readings")
    imp = get_import(ctx, import_id)
    stored = store_samples(ctx.conn, ctx.site_id, f"import:{imp.name}", body.samples)
    ctx.conn.execute(
        "UPDATE imports SET received = received + %s, stored = stored + %s WHERE id = %s",
        [len(body.samples), stored, import_id],
    )
    return SamplesOut(received=len(body.samples), stored=stored)


@router.post("/sites/{site_id}/imports/{import_id}/units", response_model=UnitsOut)
def import_units(ctx: Editor, import_id: uuid.UUID, body: UnitsIn) -> UnitsOut:
    """The units an import's file states for its tags (at most 1,000), sent after their readings. Fills in
    the unit of a signal that has none, and never changes one; tags the site doesn't have are listed."""
    lock_open(ctx, import_id, "readings")
    name = get_import(ctx, import_id).name
    filled, unknown = take_units(ctx.conn, ctx.site_id, body.units)
    if filled:
        ctx.audit("import.units", "import", str(import_id), after={"name": name, "units": filled})
    return UnitsOut(received=len(body.units), filled=len(filled), unknown=unknown)


@router.post("/sites/{site_id}/imports/{import_id}/finish", response_model=Import)
def finish_import(ctx: Editor, import_id: uuid.UUID) -> Import:
    """Marks the import done; its counts are final."""
    row = ctx.conn.execute(
        "UPDATE imports SET finished_at = clock_timestamp()"
        " WHERE id = %s AND site_id = %s AND finished_at IS NULL RETURNING kind, name, received, stored, updated",
        [import_id, ctx.site_id],
    ).fetchone()
    if row is None:
        get_import(ctx, import_id)  # 404 if there is no such import
        raise Problem(status.HTTP_409_CONFLICT, "import.already_finished", "This import is already finished")
    if row["kind"] == "maintenance":
        counts = {
            "jobs": row["received"],
            "new": row["stored"],
            "changed": row["updated"],
            "unchanged": row["received"] - row["stored"] - row["updated"],
        }
        ctx.audit("import.finish_maintenance", "import", str(import_id), after={"name": row["name"], **counts})
    else:
        after = {k: row[k] for k in ("name", "received", "stored")}
        ctx.audit("import.finish", "import", str(import_id), before={"name": row["name"]}, after=after)
    return get_import(ctx, import_id)
