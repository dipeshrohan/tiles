"""Maintenance history (T13.06): past jobs from a maintenance system's export, imported in batches,
changed by a newer export, and read back by anyone on the site."""

import csv
import json
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

import psycopg
import pytest
from fastapi.testclient import TestClient
from test_agents import ENG, VIEWER, api, site  # noqa: F401 - api and site are fixtures

from tiles_api.db import downgrade, upgrade
from tiles_api.sample_plant.load import Loader, maintenance_jobs
from tiles_api.settings import Settings

PLANTS = Path(__file__).resolve().parents[2] / "data" / "sample-plants"
JOB = {
    "work_order": "WO-1",
    "type": "Corrective",
    "asset": "DC-01",
    "component": "Plunger",
    "code": "DT-PLG",
    "reported_at": "2026-03-01T08:00:00+01:00",
    "started_at": "2026-03-01T08:10:00+01:00",
    "finished_at": "2026-03-01T09:00:00+01:00",
    "labour_hours": 1.5,
    "parts": "Plunger tip",
    "parts_cost": 410.5,
    "description": "Tip seized, 100% worn",
}


def start(api: TestClient, site: str, kind: str = "maintenance") -> str:  # noqa: F811
    res = api.post(f"/sites/{site}/imports", json={"name": "cmms.csv", "kind": kind}, headers=ENG)
    assert res.status_code == 201, res.text
    assert res.json()["kind"] == kind
    return str(res.json()["id"])


def send(api: TestClient, site: str, imp: str, *jobs: dict[str, Any], currency: str | None = "EUR") -> Any:  # noqa: F811
    body = {"jobs": list(jobs), "currency": currency}
    return api.post(f"/sites/{site}/imports/{imp}/maintenance-jobs", json=body, headers=ENG)


def counts(res: Any) -> tuple[int, int, int]:
    assert res.status_code == 200, res.text
    return res.json()["received"], res.json()["stored"], res.json()["updated"]


def history(api: TestClient, site: str, **params: Any) -> dict[str, Any]:  # noqa: F811
    res = api.get(f"/sites/{site}/maintenance-jobs", params=params, headers=VIEWER)
    assert res.status_code == 200, res.text
    body: dict[str, Any] = res.json()
    return body


def orders(page: dict[str, Any]) -> list[str]:
    return [j["work_order"] for j in page["jobs"]]


def test_a_job_is_kept_whole_and_read_by_everyone(api: TestClient, site: str) -> None:  # noqa: F811
    imp = start(api, site)
    assert counts(send(api, site, imp, JOB)) == (1, 1, 0)
    page = history(api, site)
    assert page["total"] == 1
    [job] = page["jobs"]
    times = {k: datetime.fromisoformat(job.pop(k)) for k in ("reported_at", "started_at", "finished_at")}
    assert times == {k: datetime.fromisoformat(str(JOB[k])) for k in times}
    rest = {k: v for k, v in JOB.items() if k not in times}
    # DC-01 isn't a machine in this site's plant model: kept, and said to be unknown.
    assert job == {**rest, "currency": "EUR", "machine": None, "machine_label": None}


def test_the_same_file_changes_nothing_and_a_newer_one_changes_what_it_says(
    api: TestClient,  # noqa: F811
    site: str,  # noqa: F811
    database_url: str,
) -> None:
    two = {**JOB, "work_order": "WO-2"}
    gone = {**JOB, "work_order": "WO-0"}
    first = start(api, site)
    assert counts(send(api, site, first, JOB, two, gone)) == (3, 3, 0)
    again = start(api, site)
    assert counts(send(api, site, again, JOB, two)) == (2, 0, 0)
    newer = start(api, site)
    three = {**JOB, "work_order": "WO-3"}
    changed = {**JOB, "labour_hours": 2.0, "component": ""}  # emptied in the CMMS: empty here
    assert counts(send(api, site, newer, changed, two, three)) == (3, 1, 1)
    done = api.post(f"/sites/{site}/imports/{newer}/finish", headers=ENG).json()
    assert (done["received"], done["stored"], done["updated"]) == (3, 1, 1)
    page = history(api, site)
    assert orders(page) == ["WO-3", "WO-2", "WO-1", "WO-0"]  # WO-0, not in the newer file, stays
    assert (page["jobs"][2]["labour_hours"], page["jobs"][2]["component"]) == (2.0, None)
    assert page["jobs"][1]["labour_hours"] == 1.5
    with psycopg.connect(database_url) as conn:
        audit = conn.execute("SELECT action, after FROM audit_log WHERE entity_id = %s ORDER BY id", [newer]).fetchall()
        kept: dict[str, str] = dict(
            conn.execute(
                "SELECT work_order, import_id::text FROM maintenance_jobs WHERE site_id = %s", [site]
            ).fetchall()
        )
    assert audit == [
        ("import.start_maintenance", {"name": "cmms.csv"}),
        ("import.finish_maintenance", {"name": "cmms.csv", "jobs": 3, "new": 1, "changed": 1, "unchanged": 1}),
    ]
    assert kept == {"WO-0": first, "WO-1": newer, "WO-2": first, "WO-3": newer}  # the import that last changed each


def test_the_audit_log_counts_the_new_the_changed_and_the_unchanged(
    api: TestClient,  # noqa: F811
    site: str,  # noqa: F811
    database_url: str,
) -> None:
    def job(n: int, **over: Any) -> dict[str, Any]:
        return {**JOB, "work_order": f"WO-{n}", **over}

    send(api, site, start(api, site), *(job(n) for n in range(3)))
    imp = start(api, site)
    jobs = [job(0), job(1, code="A"), job(2, code="A"), *(job(n) for n in range(3, 7))]
    assert counts(send(api, site, imp, *jobs)) == (7, 4, 2)
    api.post(f"/sites/{site}/imports/{imp}/finish", headers=ENG)
    with psycopg.connect(database_url) as conn:
        row = conn.execute(
            "SELECT after FROM audit_log WHERE entity_id = %s AND action = 'import.finish_maintenance'", [imp]
        ).fetchone()
    assert row and row[0] == {"name": "cmms.csv", "jobs": 7, "new": 4, "changed": 2, "unchanged": 1}


@pytest.mark.parametrize("order", ["WO\x01", "WO\n1", "WO\t1", "WO\x7f", "WO\x85-1"])
def test_an_order_number_with_a_control_character_is_refused(api: TestClient, site: str, order: str) -> None:  # noqa: F811
    res = send(api, site, start(api, site), {**JOB, "work_order": order})
    assert res.status_code == 422 and res.json()["detail"][0]["loc"][-1] == "work_order", res.text
    assert history(api, site)["total"] == 0


def test_a_field_the_file_lacks_keeps_what_is_stored(api: TestClient, site: str) -> None:  # noqa: F811
    imp = start(api, site)
    send(api, site, imp, JOB)
    short = {k: JOB[k] for k in ("work_order", "type", "asset", "reported_at")}
    assert counts(send(api, site, imp, short, currency=None)) == (1, 0, 0)
    # Jobs of one batch may name different fields.
    fewer = {**short, "type": "Preventive"}
    assert counts(send(api, site, imp, fewer, {**short, "work_order": "WO-2", "code": "PL-PM"})) == (2, 1, 1)
    job = history(api, site, type="Preventive")["jobs"][0]
    assert (job["component"], job["parts_cost"], job["currency"]) == ("Plunger", 410.5, "EUR")


def test_a_cost_has_its_currency_whatever_it_is(api: TestClient, site: str) -> None:  # noqa: F811
    imp = start(api, site)
    res = send(api, site, imp, JOB, currency=None)
    assert res.status_code == 422 and "say which currency" in res.text
    for bad in ("eur", "EURO", "€"):
        assert send(api, site, imp, JOB, currency=bad).status_code == 422, bad
    assert counts(send(api, site, imp, JOB, currency="SEK")) == (1, 1, 0)
    assert counts(send(api, site, imp, JOB, currency="CHF")) == (1, 0, 1)
    assert history(api, site)["jobs"][0]["currency"] == "CHF"
    assert counts(send(api, site, imp, {**JOB, "parts_cost": None})) == (1, 0, 1)
    job = history(api, site)["jobs"][0]
    assert (job["parts_cost"], job["currency"]) == (None, None)


def test_a_persons_name_and_anything_unknown_is_refused_and_a_batch_is_all_or_nothing(
    api: TestClient,  # noqa: F811
    site: str,  # noqa: F811
) -> None:
    imp = start(api, site)
    ok = {**JOB, "work_order": "WO-9"}
    for bad in (
        {"technician": "A. Person"},
        {"episode": "E-1"},
        {"work_order": " "},
        {"asset": ""},
        {"type": None},
        {"reported_at": None},
        {"reported_at": "2026-03-01T08:00:00"},  # no offset
        {"reported_at": "0026-03-01T08:00:00Z"},
        {"labour_hours": -1},
        {"parts_cost": -1},
        {"labour_hours": True},
        {"component": "x" * 201},
        {"description": "a\x00b"},
    ):
        assert send(api, site, imp, ok, {**JOB, **bad}).status_code == 422, bad
    res = send(api, site, imp, JOB, {**JOB, "work_order": " WO-1 "})
    assert res.status_code == 422 and "work order WO-1 is in this batch twice" in res.text
    assert send(api, site, imp, *({**JOB, "work_order": f"W{i}"} for i in range(1001))).status_code == 422
    assert history(api, site) == {"total": 0, "jobs": []}


def test_a_job_started_before_it_was_reported_is_kept(api: TestClient, site: str) -> None:  # noqa: F811
    early = {**JOB, "started_at": "2026-03-01T07:59:00+01:00", "finished_at": "2026-03-01T07:59:00+01:00"}
    assert counts(send(api, site, start(api, site), early)) == (1, 1, 0)


def test_only_engineers_import_and_each_import_takes_its_own_kind(api: TestClient, site: str) -> None:  # noqa: F811
    imp, plain = start(api, site), start(api, site, "readings")
    base = f"/sites/{site}/imports"
    assert api.post(f"{base}/{imp}/maintenance-jobs", json={"jobs": []}, headers=VIEWER).status_code == 403
    assert send(api, site, plain, JOB).json()["code"] == "import.other_kind"
    reading = {"signal": "a.b", "at": "2026-03-01T08:00:00Z", "value": 1.0}
    assert api.post(f"{base}/{imp}/samples", json={"samples": [reading]}, headers=ENG).status_code == 409
    assert api.post(f"{base}/{imp}/units", json={"units": {"a.b": "bar"}}, headers=ENG).status_code == 409
    assert api.post(f"{base}/{imp}/finish", headers=ENG).status_code == 200
    assert send(api, site, imp, JOB).json()["code"] == "import.finished_start_new"
    assert send(api, site, "00000000-0000-0000-0000-000000000000", JOB).status_code == 404
    assert history(api, site)["total"] == 0


def test_the_history_is_searched_narrowed_and_paged(api: TestClient, site: str) -> None:  # noqa: F811
    node = {"id": "dc-01", "type": "Machine", "label": "Die-casting cell 1", "props": {"asset": " DC-01 "}}
    press = {"id": "press", "type": "Machine", "label": "Press 7", "props": {}}
    for n in (node, press):
        staged = api.post(f"/sites/{site}/ontology/staged", json={"kind": "addNode", "node": n}, headers=ENG)
        assert staged.is_success, staged.text
    assert api.post(f"/sites/{site}/ontology/commits", json={"message": "Machines"}, headers=ENG).is_success
    t0 = datetime(2026, 3, 1, tzinfo=UTC)
    jobs = [
        {
            **JOB,
            "work_order": f"WO-{i:02}",
            "reported_at": (t0 + timedelta(days=i)).isoformat(),
            "asset": ("DC-01", "Press 7", "GONE-9")[i % 3],
            "component": None if i % 2 else "Plunger",
            "type": "Preventive" if i == 4 else "Corrective",
            "code": "PL_PM" if i == 4 else "PLAPM",
            "description": "50% off" if i == 5 else "Tip",
            "parts": "Seal kit" if i == 6 else None,
        }
        for i in range(9)
    ]
    assert counts(send(api, site, start(api, site), *jobs)) == (9, 9, 0)
    page = history(api, site, limit=4)
    assert (page["total"], orders(page)) == (9, ["WO-08", "WO-07", "WO-06", "WO-05"])
    assert orders(history(api, site, limit=4, offset=8)) == ["WO-00"]
    assert history(api, site, offset=90) == {"total": 9, "jobs": []}
    assert orders(history(api, site, asset="DC-01")) == ["WO-06", "WO-03", "WO-00"]
    assert orders(history(api, site, type="Preventive")) == orders(history(api, site, code="PL_PM")) == ["WO-04"]
    assert history(api, site, component="Plunger")["total"] == 5
    assert orders(history(api, site, q="wo-07")) == ["WO-07"]
    assert orders(history(api, site, q="0%")) == ["WO-05"]  # taken literally
    assert orders(history(api, site, q="seal")) == ["WO-06"]
    span = {"from": (t0 + timedelta(days=2)).isoformat(), "to": (t0 + timedelta(days=4)).isoformat()}
    assert orders(history(api, site, **span)) == ["WO-03", "WO-02"]  # the end isn't included
    machines = {j["asset"]: (j["machine"], j["machine_label"]) for j in history(api, site)["jobs"]}
    assert machines == {
        "DC-01": ("dc-01", "Die-casting cell 1"),
        "Press 7": ("press", "Press 7"),
        "GONE-9": (None, None),
    }
    choices = api.get(f"/sites/{site}/maintenance-jobs/choices", headers=VIEWER).json()
    assert choices == {
        "assets": [
            {"asset": "DC-01", "machine": "dc-01", "machine_label": "Die-casting cell 1"},
            {"asset": "GONE-9", "machine": None, "machine_label": None},
            {"asset": "Press 7", "machine": "press", "machine_label": "Press 7"},
        ],
        "types": ["Corrective", "Preventive"],
        "components": ["Plunger"],
        "codes": ["PLAPM", "PL_PM"],
    }


def test_an_unfinished_import_of_jobs_is_news_in_its_own_words(
    api: TestClient,  # noqa: F811
    site: str,  # noqa: F811
    database_url: str,
) -> None:
    imp = start(api, site)
    send(api, site, imp, JOB)
    with psycopg.connect(database_url) as conn:
        conn.execute("UPDATE imports SET created_at = now() - interval '2 hours' WHERE id = %s", [imp])
    [item] = api.get(f"/sites/{site}/inbox", headers=ENG).json()["items"]
    assert item["detail"] == "1 maintenance jobs received; start it again from Import data"


@pytest.mark.parametrize(
    ("plant", "jobs", "no_component", "currency"),
    [
        ("die-casting", 2800, 446, "EUR"),
        ("battery", 1311, 530, "EUR"),
        ("graphene", 794, 510, "GBP"),
        ("biologics", 394, 288, "EUR"),
    ],
)
def test_each_sample_plants_export_loads_whole(
    api: TestClient,  # noqa: F811
    site: str,  # noqa: F811
    database_url: str,
    plant: str,
    jobs: int,
    no_component: int,
    currency: str,
) -> None:
    root = PLANTS / plant
    loader = Loader(api, site, ENG)
    loader.ontology(root)
    assert loader.maintenance(root) == jobs
    assert loader.maintenance(root) == 0  # loaded again: nothing twice
    with (root / "cmms" / "work-orders.csv").open(encoding="utf-8", newline="") as f:
        rows = {r["work_order"]: r for r in csv.DictReader(f)}
    kept: list[dict[str, Any]] = []
    while len(kept) < jobs:
        page = history(api, site, limit=200, offset=len(kept))
        assert page["total"] == jobs and page["jobs"]
        kept += page["jobs"]
    assert all(j["machine"] for j in kept)  # every asset is in the plant's model
    assert sum(j["component"] is None for j in kept) == no_component
    for j in kept:
        r = rows.pop(j["work_order"])
        for key in ("type", "asset", "component", "code", "parts", "description"):
            assert (j[key] or "") == r[key], (j["work_order"], key)
        for key in ("reported", "started", "finished"):
            assert datetime.fromisoformat(j[f"{key}_at"]) == datetime.fromisoformat(r[key])
        cost = r[f"parts_cost_{currency.lower()}"]
        assert (j["labour_hours"], j["parts_cost"], j["currency"]) == (float(r["labour_hours"]), float(cost), currency)
    assert rows == {}
    # No one's name is stored, whatever the table: the file's technicians are nowhere in the site's jobs.
    with (root / "cmms" / "work-orders.csv").open(encoding="utf-8", newline="") as f:
        names = {r["technician"] for r in csv.DictReader(f)}
    with psycopg.connect(database_url) as conn:
        stored = conn.execute("SELECT to_jsonb(m)::text FROM maintenance_jobs m WHERE site_id = %s", [site]).fetchall()
    text = "\n".join(json.dumps(json.loads(s[0]), ensure_ascii=False) for s in stored)
    assert len(stored) == jobs and [n for n in names if n in text] == []


def test_the_loader_moves_the_jobs_and_stops_where_it_is_told() -> None:
    root = PLANTS / "graphene"
    until = datetime(2026, 1, 1, tzinfo=UTC)
    currency, some = maintenance_jobs(root, timedelta(weeks=2), until)
    _, whole = maintenance_jobs(root)
    assert currency == "GBP" and 0 < len(some) < len(whole) == 794
    assert max(datetime.fromisoformat(j["reported_at"]) for j in some) < until + timedelta(weeks=2)
    for key in ("reported_at", "started_at", "finished_at"):
        assert datetime.fromisoformat(some[0][key]) - datetime.fromisoformat(whole[0][key]) == timedelta(weeks=2)


def test_the_migration_goes_down_and_up_again_with_jobs_imported(
    api: TestClient,  # noqa: F811
    site: str,  # noqa: F811
    database_url: str,
) -> None:
    readings = start(api, site, "readings")
    imp = start(api, site)
    assert counts(send(api, site, imp, JOB)) == (1, 1, 0)
    settings = Settings(database_url=database_url)
    downgrade(settings, "0050")
    try:
        with psycopg.connect(database_url) as conn:
            left = conn.execute("SELECT id::text FROM imports WHERE site_id = %s", [site]).fetchall()
            table = conn.execute("SELECT to_regclass('maintenance_jobs')").fetchone()
    finally:
        upgrade(settings)
    # The older version knows readings only: the import of jobs goes with its jobs, the other stays.
    assert (left, table) == ([(readings,)], (None,))
    assert history(api, site)["total"] == 0
    assert counts(send(api, site, start(api, site), JOB)) == (1, 1, 0)
