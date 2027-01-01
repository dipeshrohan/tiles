"""The browser's sample site (#654) answers warnings' steps, lists and buckets, and the signals' list,
as the API does: test/fixtures/sample-warnings.json and sample-signals.json hold what js/lib/sample-warnings.ts,
sample-series.ts and sample-signals.ts give (test/sample-site.test.js makes them), and the API must give the same.
So must it the charts drawn from averages by the hour and the wear checks (sample-wear.ts) in
sample-readings.json (test/sample-readings.test.js), and work orders, Tiles' own drafts too, those in
sample-orders.json (test/sample-orders.test.js); and the correlation finder's answers and the steps on
insights in sample-tables.json (test/sample-tables.test.js); and how its warnings did, those in
sample-performance.json (test/sample-performance.test.js)."""

import json
import re
import uuid
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

import psycopg
import pytest
from fastapi.testclient import TestClient
from psycopg.rows import dict_row
from test_agents import ADMIN, ENG, VIEWER, api, site  # noqa: F401 - api and site are fixtures
from test_performance import plant as warned_plant
from test_performance import signal_id
from test_remaining_life import plant as worn_plant
from test_signals import commit_nodes
from test_warnings import ENG2, raise_warnings, steps, user_id

from tiles_api import api_remaining_life, performance, work_order_job
from tiles_api.settings import Settings
from tiles_api.store import connect_job, scope_to_site

FIXTURES = Path(__file__).parents[2] / "test/fixtures"
FIXTURE = json.loads((FIXTURES / "sample-warnings.json").read_text())
AS = {"eng": ENG, "eng2": ENG2, "admin": ADMIN, "viewer": VIEWER}


def kept(w: dict[str, Any]) -> dict[str, Any]:
    return {
        **{k: w[k] for k in ("status", "acknowledged_by", "assignee", "resolved_by", "outcome", "resolution_note")},
        "acknowledged": w["acknowledged_at"] is not None,
        "resolved": w["resolved_at"] is not None,
        "activity": [list(a) for a in steps(w)],
    }


def test_the_sample_sites_warnings_are_worked_as_here(api: TestClient, site: str) -> None:  # noqa: F811
    warnings = raise_warnings(api, site)
    ids = {name: user_id(api, site, headers) for name, headers in AS.items()}
    path = f"/sites/{site}/warnings"
    signal = api.get(path, headers=ENG).json()[0]["signal_id"]
    for n, s in enumerate(FIXTURE["steps"]):
        if "lists" in s:
            for listed, expected in s["lists"]:
                query = listed.replace("signal_id=s", f"signal_id={signal}")
                found = api.get(f"{path}?{query}", headers=AS[s["as"]]).json()
                assert [warnings.index(w["id"]) for w in found] == expected, query
            continue
        body = dict(s["body"])
        if body.get("user_id"):
            body["user_id"] = ids[body["user_id"]]
        method = "PUT" if s["action"] == "assignee" else "POST"
        res = api.request(method, f"{path}/{warnings[s['on']]}/{s['action']}", json=body, headers=AS[s["as"]])
        if s["status"] == 200:
            assert res.is_success, (n, res.text)
            assert kept(res.json()) == s["gives"], n
        else:
            assert res.status_code == s["status"], (n, res.text)
            assert s["code"] in (None, res.json()["code"]), n


def test_the_sample_sites_readings_are_bucketed_as_here(api: TestClient, site: str) -> None:  # noqa: F811
    series = FIXTURE["series"]
    start = datetime.fromisoformat(series["from"]).astimezone(UTC)

    def at(ms: float) -> str:
        return (start + timedelta(milliseconds=ms)).isoformat()

    made = api.post(f"/sites/{site}/imports", json={"name": "fixture"}, headers=ENG).json()["id"]
    samples = [
        {"signal": "a.tag", "at": at(s * 1000), "value": v}
        for s, v in zip(series["seconds"], series["values"], strict=True)
    ]
    res = api.post(f"/sites/{site}/imports/{made}/samples", json={"samples": samples}, headers=ENG)
    assert res.is_success, res.text
    signal = api.get(f"/sites/{site}/signals", headers=VIEWER).json()["signals"][0]["id"]
    for case in series["cases"]:
        params = {"from": at(case["from"]), "to": at(case["to"]), "points": case["points"]}
        got = api.get(f"/sites/{site}/signals/{signal}/series", params=params, headers=VIEWER).json()
        expected = case["gives"]
        assert got["bucket_s"] == expected["bucket_s"]
        assert len(got["points"]) == len(expected["points"])
        for g, e in zip(got["points"], expected["points"], strict=True):
            assert datetime.fromisoformat(g["at"]) == datetime.fromisoformat(e["at"])
            assert (g["value"], g["min"], g["max"]) == pytest.approx((e["value"], e["min"], e["max"]))
            assert (g["n"], g["text"]) == (e["n"], e["text"])


def test_the_sample_sites_signals_are_listed_as_here(api: TestClient, site: str, database_url: str) -> None:  # noqa: F811
    fixture = json.loads((FIXTURES / "sample-signals.json").read_text())
    commit_nodes(
        api,
        site,
        *[
            {"id": s["node_id"], "type": "Signal", "label": s["node_label"], "props": {}}
            for s in fixture["signals"]
            if s["node_label"]  # one without names a node that is gone
        ],
    )
    # Written as the API keeps them: agents and models of its own would be needed for these sources and badges.
    with psycopg.connect(database_url) as conn:
        for s in fixture["signals"]:
            conn.execute(
                "INSERT INTO signals (site_id, tag, description, source, node_id) VALUES (%s, %s, %s, %s, %s)",
                [site, s["tag"], s["description"], s["source"], s["node_id"]],
            )
    assert api.post(f"/sites/{site}/signals/quality", json={}, headers=ENG).json()["checked"] == len(fixture["signals"])
    with psycopg.connect(database_url) as conn:
        for s in fixture["signals"]:
            badge = s["quality"] and s["quality"]["badge"]
            its = {"badge": badge, "site": site, "tag": s["tag"]}
            if badge:
                conn.execute(
                    "UPDATE signal_quality SET badge = %(badge)s,"
                    " report = report || jsonb_build_object('badge', %(badge)s::text)"
                    " WHERE signal_id = (SELECT id FROM signals WHERE site_id = %(site)s AND tag = %(tag)s)",
                    its,
                )
            else:
                conn.execute(
                    "DELETE FROM signal_quality"
                    " WHERE signal_id = (SELECT id FROM signals WHERE site_id = %(site)s AND tag = %(tag)s)",
                    its,
                )
    for query, total, tags in fixture["lists"]:
        page = api.get(f"/sites/{site}/signals?{query}", headers=VIEWER).json()
        assert (page["total"], [s["tag"] for s in page["signals"]]) == (total, tags), query


def test_the_sample_sites_hours_and_wear_checks_are_as_here(api: TestClient, site: str) -> None:  # noqa: F811
    fixture = json.loads((FIXTURES / "sample-readings.json").read_text())
    start = datetime.fromisoformat(fixture["from"]).astimezone(UTC)

    def at(minutes: float) -> str:
        return (start + timedelta(minutes=minutes)).isoformat()

    made = api.post(f"/sites/{site}/imports", json={"name": "fixture"}, headers=ENG).json()["id"]
    ids = {}
    for tag, signal in fixture["signals"].items():
        samples = [
            {"signal": tag, "at": at(m), "value": v} for m, v in zip(fixture["minutes"], signal["values"], strict=True)
        ]
        res = api.post(f"/sites/{site}/imports/{made}/samples", json={"samples": samples}, headers=ENG)
        assert res.is_success, res.text
        found = api.get(f"/sites/{site}/signals?q={tag}", headers=VIEWER).json()["signals"][0]
        ids[tag] = found["id"]
        if signal["unit"]:
            res = api.patch(f"/sites/{site}/signals/{found['id']}", json={"unit": signal["unit"]}, headers=ENG)
            assert res.is_success, res.text
    for case in fixture["hours"]:
        # The sample gives whole hours: the API is asked for the same ones, in as many points as whole buckets,
        # and for the last bucket by itself when the range ends within it.
        first, end = case["whole"]
        width = case["gives"]["bucket_s"] / 60
        full, rest = divmod(end - first, width)
        until = first + full * width
        points = []
        for a, b, n in [(first, until, int(full)), *([(until, end, 1)] if rest else [])]:
            size = (b - a) / n
            before = max(0, 10 - n)  # the API gives 10 or more: as many earlier ones as that takes
            params: dict[str, str | int] = {"from": at(a - before * size), "to": at(b), "points": before + n}
            res = api.get(f"/sites/{site}/signals/{ids[case['tag']]}/series", params=params, headers=VIEWER)
            assert res.is_success, res.text
            assert res.json()["bucket_s"] in (size * 60, None)  # None: no more readings than points
            points += [
                p for p in res.json()["points"] if datetime.fromisoformat(p["at"]) >= start + timedelta(minutes=a)
            ]
        assert len(points) == len(case["gives"]["points"])
        for g, e in zip(points, case["gives"]["points"], strict=True):
            assert datetime.fromisoformat(g["at"]) == datetime.fromisoformat(e["at"])
            assert (g["value"], g["min"], g["max"]) == pytest.approx((e["value"], e["min"], e["max"]))
            assert g["n"] == e["n"]
    for case in fixture["wear"]:
        body = {**case["asks"], "end": at(case["end"])}
        res = api.post(f"/sites/{site}/signals/{ids[case['tag']]}/wear-check", json=body, headers=VIEWER)
        assert res.is_success, res.text
        got, expected = res.json(), case["gives"]
        for key in ("start", "recent_from", "end"):
            assert datetime.fromisoformat(got.pop(key)) == datetime.fromisoformat(expected.pop(key)), key
        buckets, theirs = got.pop("buckets"), expected.pop("buckets")
        assert [(datetime.fromisoformat(b["at"]), b["n"]) for b in buckets] == [
            (datetime.fromisoformat(b["at"]), b["n"]) for b in theirs
        ]
        assert [b["value"] for b in buckets] == pytest.approx([b["value"] for b in theirs])
        del got["signal_id"], expected["signal_id"]
        numbers = {k: v for k, v in expected.items() if isinstance(v, int | float)}
        assert {k: got[k] for k in numbers} == pytest.approx(numbers), case["asks"]
        assert {k: v for k, v in got.items() if k not in numbers} == {
            k: v for k, v in expected.items() if k not in numbers
        }


def test_the_sample_sites_maintenance_jobs_are_listed_as_here(
    api: TestClient,  # noqa: F811
    site: str,  # noqa: F811
    database_url: str,
) -> None:
    fixture = json.loads((FIXTURES / "sample-maintenance.json").read_text())
    imp = api.post(f"/sites/{site}/imports", json={"name": "cmms", "kind": "maintenance"}, headers=ENG).json()["id"]
    unknown = {"machine", "machine_label", "currency"}
    jobs = [{k: v for k, v in j.items() if k not in unknown} for j in fixture["jobs"]]
    res = api.post(f"/sites/{site}/imports/{imp}/maintenance-jobs", json={"jobs": jobs, "currency": "EUR"}, headers=ENG)
    assert res.is_success, res.text
    path = f"/sites/{site}/maintenance-jobs"
    for query, total, orders in fixture["lists"]:
        page = api.get(f"{path}?{query}", headers=VIEWER).json()
        assert (page["total"], [j["work_order"] for j in page["jobs"]]) == (total, orders), query
    assert api.get(f"{path}/choices", headers=VIEWER).json() == fixture["choices"]


def test_the_sample_sites_work_orders_are_drafted_by_tiles_as_here(
    api: TestClient,  # noqa: F811
    site: str,  # noqa: F811
    database_url: str,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    fixture = json.loads((FIXTURES / "sample-orders.json").read_text())

    def at(time: str | None) -> datetime | None:
        return time and datetime.fromisoformat(time)  # type: ignore[return-value]

    commit_nodes(api, site, {"id": "m1", "type": "Machine", "label": "Press 1", "props": {"asset": "P-1"}})
    made = api.post(f"/sites/{site}/imports", json={"name": "fixture"}, headers=ENG).json()["id"]
    samples = [{"signal": c["tag"], "at": c["end"], "value": 1} for c in fixture["components"]]
    assert api.post(f"/sites/{site}/imports/{made}/samples", json={"samples": samples}, headers=ENG).is_success
    components = []
    for c in fixture["components"]:
        signal = signal_id(api, site, c["tag"])
        assert api.patch(f"/sites/{site}/signals/{signal}", json={"asset": "P-1"}, headers=ENG).is_success
        window = c["window"] and {**c["window"], "starts_at": at(c["window"]["starts_at"])}
        components.append({**c, "signal_id": uuid.UUID(signal), "end": at(c["end"]), "window": window})
    monkeypatch.setattr(api_remaining_life, "assess", lambda *_: (components, False))
    policy = f"/sites/{site}/work-orders/policy"
    assert api.put(policy, json={"lead_days": fixture["days"]}, headers=ADMIN).is_success
    with connect_job(Settings(_env_file=None, database_url=database_url)) as conn:
        numbers = work_order_job.run(conn, uuid.UUID(site), now=at(fixture["now"]))
        conn.commit()
    assert numbers == [o["number"] for o in fixture["tiles"]]
    orders = {o["number"]: o for o in api.get(f"/sites/{site}/work-orders", headers=VIEWER).json()}
    for expected in fixture["tiles"]:
        got = orders[expected["number"]]
        assert {**{k: got[k] for k in expected}, "due_at": at(got["due_at"])} == {
            **expected,
            "due_at": at(expected["due_at"]),
        }


def test_the_sample_sites_work_orders_are_worked_as_here(api: TestClient, site: str) -> None:  # noqa: F811
    fixture = json.loads((FIXTURES / "sample-orders.json").read_text())
    warned_plant(api, site)
    worn_plant(api, site)
    warning = api.get(f"/sites/{site}/warnings", params={"state": "all"}, headers=VIEWER).json()[0]
    none = "00000000-0000-0000-0000-000000000000"
    ids = {"w": warning["id"], "tip": signal_id(api, site, "w1.tip"), "none": none}
    started = datetime.fromisoformat(warning["started_at"]).isoformat()
    path = f"/sites/{site}/work-orders"
    file = None
    for n, s in enumerate(fixture["steps"]):
        body = {k: ids.get(v, v) if k in ("warning_id", "signal_id") else v for k, v in s["body"].items()}
        if body.get("again") == "FILE":
            body["again"] = file
        res = api.post(path + s["path"], json=body, headers=AS[s["as"]])
        assert res.status_code == s["status"], (n, res.text)
        got = res.json()
        if "gives" not in s:
            if s["code"]:
                assert (got["code"], got["params"]) == (s["code"], s["params"]), n
            continue
        if s["path"] == "/export":
            file = file or got["name"]
            assert got["name"] == file and file.endswith("-1.csv")
            got["csv"] = got["csv"].replace(started, "2026-03-01T10:00:00.250000+00:00")
        else:
            got["closed"] = got["closed_at"] is not None
        assert {k: got[k] for k in s["gives"]} == s["gives"], n
    for show, numbers in fixture["lists"]:
        listed = api.get(path, params={"show": show}, headers=VIEWER).json()
        assert [o["number"] for o in listed] == numbers, show


def near(a: Any, b: Any) -> bool:
    """Whether two answers are one, but for the last digits of what was worked out."""
    if type(a) is float or type(b) is float:
        return bool(a == pytest.approx(b, rel=1e-9, abs=1e-9))
    if isinstance(a, list) and isinstance(b, list):
        return len(a) == len(b) and all(near(x, y) for x, y in zip(a, b, strict=True))
    if isinstance(a, dict) and isinstance(b, dict):
        return a.keys() == b.keys() and all(near(a[k], b[k]) for k in a)
    return bool(a == b)


def test_the_sample_sites_tables_and_insights_are_as_here(api: TestClient, site: str) -> None:  # noqa: F811
    fixture = json.loads((FIXTURES / "sample-tables.json").read_text())
    body = {"name": "batches", "columns": fixture["columns"]}
    table = api.post(f"/sites/{site}/datasets", json=body, headers=ENG).json()["id"]
    path = f"/sites/{site}/datasets/{table}"
    assert api.post(f"{path}/rows", json={"rows": fixture["rows"]}, headers=ENG).status_code == 200
    assert sorted(api.get(path, headers=VIEWER).json()["splits"]) == sorted(fixture["splits"])
    for answer in fixture["answers"]:
        res = api.post(f"{path}/correlate", json=answer["q"], headers=VIEWER)
        if "status" in answer["gives"]:
            code = answer["gives"]["code"] or "validation"
            assert (res.status_code, res.json()["code"]) == (answer["gives"]["status"], code)
        else:
            assert near(res.json(), answer["gives"]), (answer["q"], res.json())

    path = f"/sites/{site}/insights"
    for n, s in enumerate(fixture["steps"]):
        said = json.loads(json.dumps(s["body"]).replace('"table"', f'"{table}"'))
        if said is None:
            res = api.delete(path + s["path"], headers=AS[s["as"]])
        elif s["path"] and s["path"].count("/") == 1:
            res = api.patch(path + s["path"], json=said, headers=AS[s["as"]])
        else:
            res = api.post(path + s["path"], json=said, headers=AS[s["as"]])
        assert res.status_code == s["status"], (n, res.text)
        if "code" in s:
            assert res.json()["code"] == s["code"], n
        elif said is not None:
            got = res.json() | {"reviewed": res.json()["reviewed_at"] is not None}
            got["query"]["dataset_id"] = "table"
            assert {k: got[k] for k in s["gives"]} == s["gives"], n
    for status, numbers in fixture["lists"]:
        listed = api.get(path, params={"status": status} if status else {}, headers=VIEWER).json()
        assert [i["number"] for i in listed["insights"]] == numbers, status


def load_warned(conn: psycopg.Connection[dict[str, Any]], site: str, plant: dict[str, Any]) -> None:  # noqa: F811
    """The small site of sample-performance.json, with the readings its events are made of."""
    scope_to_site(conn, uuid.UUID(site))
    conn.execute("UPDATE sites SET timezone = 'Europe/Berlin' WHERE id = %s", [site])
    streams = {(e["signal_tag"], e["kind"], e["asset"]) for e in plant["events"]}
    signals = {}
    for tag, kind, asset in [*streams, *((d["signal_tag"], None, None) for d in plant["detectors"])]:
        row = conn.execute(
            "INSERT INTO signals (site_id, tag, event_kind, asset) VALUES (%s, %s, %s, %s) RETURNING id",
            [site, tag, kind, asset],
        ).fetchone()
        assert row
        signals[tag] = row["id"]
    for e in plant["events"]:
        conn.execute(
            "INSERT INTO samples (signal_id, at, value_text) VALUES (%s, %s, %s)",
            [signals[e["signal_tag"]], e["at"], e["code"]],
        )
    detectors = {}
    for d in plant["detectors"]:
        signal = signals[d["signal_tag"]]
        conn.execute("INSERT INTO samples (signal_id, at, value) VALUES (%s, %s, 1)", [signal, d["from"]])
        row = conn.execute(
            "INSERT INTO detectors (site_id, signal_id, name, asset, config, done_until)"
            " VALUES (%s, %s, %s, %s, '{}', %s) RETURNING id",
            [site, signal, d["name"], d["asset"], d["until"]],
        ).fetchone()
        assert row
        detectors[d["name"]] = (row["id"], signal)
    for w in plant["warnings"]:
        conn.execute(
            "INSERT INTO warnings (site_id, detector_id, signal_id, started_at, last_at, side, peak, baseline,"
            " threshold, readings, outcome, resolved_at, acknowledged_at)"
            " VALUES (%s, %s, %s, %s, %s, 'above', 3, 1, 2, 5, %s, %s, %s)",
            [
                *(site, *detectors[w["detector"]], w["started_at"], w["started_at"]),
                *(w["outcome"], w["resolved_at"], w["resolved_at"]),
            ],
        )
    for s in plant["stops"]:
        conn.execute(
            "INSERT INTO planned_stops (site_id, asset, starts_at, ends_at) VALUES (%s, %s, %s, %s)",
            [site, s["asset"], s["starts_at"], s["ends_at"]],
        )
    for code in plant["planned"]:
        conn.execute("INSERT INTO planned_codes (site_id, code) VALUES (%s, %s)", [site, code])


def test_the_sample_sites_warning_performance_is_as_here(api: TestClient, site: str, database_url: str) -> None:  # noqa: F811
    fixture = json.loads((FIXTURES / "sample-performance.json").read_text())
    plant = fixture["site"]
    with psycopg.connect(database_url, row_factory=dict_row) as conn:
        load_warned(conn, site, plant)
        for q in fixture["answers"]:
            start, end = (datetime.fromisoformat(q[k]) for k in ("start", "end"))
            got = performance.report(conn, uuid.UUID(site), start, end, timedelta(hours=q["horizon"]), q["codes"])
            for d in got["detectors"]:
                d["id"] = d["name"]
            assert near(plain(got), q["gives"]), q["start"]


def test_the_sample_sites_roi_report_is_as_here(api: TestClient, site: str, database_url: str) -> None:  # noqa: F811
    fixture = json.loads((FIXTURES / "sample-roi.json").read_text())
    plant = json.loads((FIXTURES / "sample-performance.json").read_text())["site"]
    with psycopg.connect(database_url, row_factory=dict_row) as conn:
        load_warned(conn, site, plant)
    for q in fixture["answers"]:
        got = api.post(f"/sites/{site}/roi", json=q["asks"], headers=VIEWER)
        if "refused" in q:
            said = got.json()
            code, field = q["refused"]["code"], q["refused"]["field"]
            assert (got.status_code, said["code"]) == (422, code or "validation"), said
            assert field == (said["field"] if code else said["detail"][0]["loc"][-1]), said
            continue
        assert got.status_code == 200, got.text
        # The document and the digest to the letter.
        assert got.json()["markdown"] == q["gives"]["markdown"]
        whole = json.loads(re.sub(r'(:\d\d)Z"', r'\1.000Z"', got.text))  # as the browser writes a whole second
        assert near(whole, q["gives"]), q["asks"]


def plain(x: Any) -> Any:
    """As the browser writes it: its times to the millisecond, in UTC."""
    if isinstance(x, datetime):
        return x.astimezone(UTC).isoformat(timespec="milliseconds").replace("+00:00", "Z")
    if isinstance(x, dict):
        return {k: plain(v) for k, v in x.items()}
    return [plain(v) for v in x] if isinstance(x, list) else x
