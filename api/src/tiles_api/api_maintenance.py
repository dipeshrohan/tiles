"""Maintenance history (T13.06): the past jobs of a plant's maintenance system (CMMS).

Its work-order export is read in the browser (js/lib/maintenance.ts) and arrives in batches within an
import of kind `maintenance` (api_imports.py). A job is its order number on its site: one the site has
takes the values of the file imported last, one it lacks is added, and one a file leaves out stays. A
field a batch doesn't name (a column that isn't in the file) keeps what is stored; one named empty is
emptied. The jobs are history coming in: Tiles' own work orders (api_work_orders.py) are drafts going
out, and neither reads the other.

Who did a job is a person's name: it isn't kept, and a request that names it, or anything else that
isn't a field here, is refused. A job's asset needn't be a machine in the plant model: it is kept as the
CMMS writes it, and `machine` says which one it is, if any. Everyone on the site reads the history.
"""

import uuid
from collections import Counter
from collections.abc import Iterable
from datetime import UTC, datetime
from typing import Annotated, Any, LiteralString

from fastapi import APIRouter, Query
from psycopg import sql
from psycopg.types.json import Jsonb
from pydantic import AwareDatetime, BaseModel, BeforeValidator, ConfigDict, Field, StringConstraints, model_validator

from tiles_api.api_imports import lock_open
from tiles_api.api_ontology import Ctx, Editor
from tiles_api.api_signals import NO_NUL, NoBooleans, _like

router = APIRouter(tags=["maintenance history"])

MAX_JOBS = 1000  # in one request


def _none_if_blank(value: object) -> object:
    return None if isinstance(value, str) and not value.strip() else value


def _text(most: int) -> Any:
    return Annotated[
        Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=most, pattern=NO_NUL)] | None,
        BeforeValidator(_none_if_blank),
    ]


# An order number is one line that a person can type into the search.
Order = Annotated[
    str,
    StringConstraints(strip_whitespace=True, min_length=1, max_length=64, pattern=r"^[^\x00-\x1f\x7f-\x9f]+$"),
]
Name = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=64, pattern=NO_NUL)]
Asset = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=100, pattern=NO_NUL)]
# The years a job can be from: a date read in the wrong format is refused, not stored.
When = Annotated[AwareDatetime, Field(ge=datetime(1900, 1, 1, tzinfo=UTC), lt=datetime(2200, 1, 1, tzinfo=UTC))]
Amount = Annotated[float, Field(ge=0, le=1e12, allow_inf_nan=False)]


class MaintenanceJobIn(NoBooleans):
    model_config = ConfigDict(extra="forbid")
    work_order: Order
    type: Name
    asset: Asset
    reported_at: When
    component: _text(200) = None  # type: ignore[valid-type]
    code: _text(64) = None  # type: ignore[valid-type]
    started_at: When | None = None
    finished_at: When | None = None
    labour_hours: Amount | None = None
    parts: _text(1000) = None  # type: ignore[valid-type]
    parts_cost: Amount | None = None  # in the batch's currency
    description: _text(4000) = None  # type: ignore[valid-type]


class MaintenanceJobsIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    jobs: Annotated[list[MaintenanceJobIn], Field(max_length=MAX_JOBS)]
    currency: Annotated[str, Field(pattern=r"^[A-Z]{3}$")] | None = None  # of the parts costs (ISO 4217)

    @model_validator(mode="after")
    def _whole(self) -> "MaintenanceJobsIn":
        twice = [order for order, n in Counter(job.work_order for job in self.jobs).items() if n > 1]
        if twice:
            raise ValueError(f"work order {twice[0]} is in this batch twice")
        if self.currency is None and any(job.parts_cost is not None for job in self.jobs):
            raise ValueError("say which currency the parts costs are in")
        return self


class MaintenanceJobsOut(BaseModel):
    received: int
    stored: int  # new on the site
    updated: int  # there before, with other values; the rest changed nothing


class MaintenanceJob(BaseModel):
    work_order: str
    type: str
    asset: str
    machine: str | None  # the Machine node with this asset; None: not in the plant model
    machine_label: str | None
    component: str | None
    code: str | None
    reported_at: datetime
    started_at: datetime | None
    finished_at: datetime | None
    labour_hours: float | None
    parts: str | None
    parts_cost: float | None
    currency: str | None
    description: str | None


class MaintenanceJobPage(BaseModel):
    total: int
    jobs: list[MaintenanceJob]


class MaintenanceAsset(BaseModel):
    asset: str
    machine: str | None
    machine_label: str | None


class MaintenanceChoices(BaseModel):
    assets: list[MaintenanceAsset]
    types: list[str]
    components: list[str]
    codes: list[str]


UPSERT = """
WITH done AS (
    INSERT INTO maintenance_jobs AS m ({columns})
    SELECT {columns} FROM jsonb_populate_recordset(NULL::maintenance_jobs, %s)
    ORDER BY work_order  -- so two imports at once lock the jobs in the same order
    ON CONFLICT (site_id, work_order) DO UPDATE SET {sets}
    WHERE ({theirs}) IS DISTINCT FROM ({ours})
    RETURNING m.xmax = 0 AS new
)
SELECT count(*) FILTER (WHERE new) AS stored, count(*) FILTER (WHERE NOT new) AS updated FROM done
"""
KEYS = ("site_id", "work_order", "import_id")


def store_jobs(
    conn: Any, site_id: uuid.UUID, import_id: uuid.UUID, jobs: Iterable[MaintenanceJobIn], currency: str | None
) -> tuple[int, int]:
    """Adds the jobs the site lacks and changes those it has: how many of each."""
    # Jobs that name the same fields go together: a field left out isn't in the statement, so it stays.
    batches: dict[tuple[str, ...], list[dict[str, Any]]] = {}
    for job in jobs:
        row = job.model_dump(mode="json", exclude_unset=True)
        if "parts_cost" in row:  # a cost and its currency come and go together
            row["currency"] = currency if row["parts_cost"] is not None else None
        batches.setdefault(tuple(sorted(row.keys() - {"work_order"})), []).append(
            {**row, "site_id": str(site_id), "import_id": str(import_id)}
        )
    stored = updated = 0
    for fields, rows in sorted(batches.items()):
        names = [sql.Identifier(f) for f in fields]
        comma = sql.SQL(", ")
        query = sql.SQL(UPSERT).format(
            columns=comma.join([*(sql.Identifier(k) for k in KEYS), *names]),
            sets=comma.join(sql.SQL("{0} = excluded.{0}").format(n) for n in [*names, sql.Identifier("import_id")]),
            theirs=comma.join(sql.SQL("m.{}").format(n) for n in names),
            ours=comma.join(sql.SQL("excluded.{}").format(n) for n in names),
        )
        row = conn.execute(query, [Jsonb(rows)]).fetchone()
        stored += row["stored"]
        updated += row["updated"]
    return stored, updated


@router.post("/sites/{site_id}/imports/{import_id}/maintenance-jobs", response_model=MaintenanceJobsOut)
def import_maintenance_jobs(ctx: Editor, import_id: uuid.UUID, body: MaintenanceJobsIn) -> MaintenanceJobsOut:
    """One batch of past jobs (at most 1,000) of an import of kind `maintenance`. A job the site has (by
    its order number) takes these values; a field left out keeps its own. All or nothing."""
    lock_open(ctx, import_id, "maintenance")
    stored, updated = store_jobs(ctx.conn, ctx.site_id, import_id, body.jobs, body.currency)
    ctx.conn.execute(
        "UPDATE imports SET received = received + %s, stored = stored + %s, updated = updated + %s WHERE id = %s",
        [len(body.jobs), stored, updated, import_id],
    )
    return MaintenanceJobsOut(received=len(body.jobs), stored=stored, updated=updated)


# Each asset's machine, as coverage.asset_of names it: its `asset` property, else its label. Of two
# machines with one asset, the first by id.
MACHINES: LiteralString = """
SELECT DISTINCT ON (asset) asset, id, label FROM (
    SELECT id, label, coalesce(CASE WHEN jsonb_typeof(props->'asset') = 'string'
                                    THEN nullif(btrim(props->>'asset'), '') END, label) AS asset
    FROM ontology_nodes WHERE site_id = %(site)s AND type = 'Machine'
) named ORDER BY asset, id
"""


@router.get("/sites/{site_id}/maintenance-jobs", response_model=MaintenanceJobPage)
def list_maintenance_jobs(
    ctx: Ctx,
    q: Annotated[str, Query(max_length=200, pattern=NO_NUL)] = "",
    asset: Annotated[str, Query(max_length=100, pattern=NO_NUL)] = "",
    type: Annotated[str, Query(max_length=64, pattern=NO_NUL)] = "",
    component: Annotated[str, Query(max_length=200, pattern=NO_NUL)] = "",
    code: Annotated[str, Query(max_length=64, pattern=NO_NUL)] = "",
    start: Annotated[AwareDatetime | None, Query(alias="from")] = None,
    end: Annotated[AwareDatetime | None, Query(alias="to")] = None,
    limit: Annotated[int, Query(ge=1, le=200)] = 50,
    offset: Annotated[int, Query(ge=0, le=10_000_000)] = 0,
) -> dict[str, Any]:
    """The site's past maintenance jobs, the latest reported first. `q` searches order numbers,
    descriptions and parts; `from` (included) and `to` (not) are about when a job was reported."""
    where: list[LiteralString] = ["site_id = %(site)s"]
    args: dict[str, Any] = {"site": ctx.site_id, "limit": limit, "offset": offset}
    equal: list[tuple[LiteralString, str, str]] = [
        ("asset = %(asset)s", "asset", asset),
        ("type = %(type)s", "type", type),
        ("component = %(component)s", "component", component),
        ("code = %(code)s", "code", code),
    ]
    for condition, name, value in equal:
        if value:
            where.append(condition)
            args[name] = value
    if q.strip():
        where.append("(work_order ILIKE %(q)s OR description ILIKE %(q)s OR parts ILIKE %(q)s)")
        args["q"] = _like(q.strip())
    if start:
        where.append("reported_at >= %(start)s")
        args["start"] = start
    if end:
        where.append("reported_at < %(end)s")
        args["end"] = end
    # The page and the total in one statement, so both come from the same snapshot.
    query = sql.SQL(
        "WITH matched AS (SELECT * FROM maintenance_jobs WHERE {}),"
        " page AS (SELECT * FROM matched ORDER BY reported_at DESC, work_order DESC LIMIT %(limit)s OFFSET %(offset)s)"
        " SELECT (SELECT count(*) FROM matched) AS total, page.*, n.id AS machine, n.label AS machine_label"
        " FROM (SELECT 1) AS one LEFT JOIN page ON true LEFT JOIN ({}) n ON n.asset = page.asset"
        " ORDER BY page.reported_at DESC, page.work_order DESC"
    ).format(sql.SQL(" AND ").join(sql.SQL(w) for w in where), sql.SQL(MACHINES))
    rows = ctx.conn.execute(query, args).fetchall()
    return {"total": rows[0]["total"], "jobs": [r for r in rows if r["work_order"] is not None]}


@router.get("/sites/{site_id}/maintenance-jobs/choices", response_model=MaintenanceChoices)
def maintenance_choices(ctx: Ctx) -> dict[str, Any]:
    """What the history can be narrowed to: its assets (each with its machine, if the plant model has
    it), types, components and codes."""
    args = {"site": ctx.site_id}
    assets = ctx.conn.execute(
        sql.SQL(
            "SELECT a.asset, n.id AS machine, n.label AS machine_label"
            " FROM (SELECT DISTINCT asset FROM maintenance_jobs WHERE site_id = %(site)s) a"
            " LEFT JOIN ({}) n ON n.asset = a.asset ORDER BY a.asset"
        ).format(sql.SQL(MACHINES)),
        args,
    ).fetchall()
    lists: list[tuple[str, LiteralString]] = [("types", "type"), ("components", "component"), ("codes", "code")]
    found = {
        name: [
            r["value"]
            for r in ctx.conn.execute(
                sql.SQL(
                    "SELECT DISTINCT {0} AS value FROM maintenance_jobs"
                    " WHERE site_id = %(site)s AND {0} IS NOT NULL ORDER BY 1"
                ).format(sql.Identifier(column)),
                args,
            )
        ]
        for name, column in lists
    }
    return {"assets": assets, **found}
