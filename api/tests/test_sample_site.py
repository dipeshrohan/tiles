"""The browser's sample site (#654) answers warnings' steps, lists and buckets, and the signals' list,
as the API does: test/fixtures/sample-warnings.json and sample-signals.json hold what js/lib/sample-warnings.ts,
sample-series.ts and sample-signals.ts give (test/sample-site.test.js makes them), and the API must give the same."""

import json
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

import psycopg
import pytest
from fastapi.testclient import TestClient
from test_agents import ADMIN, ENG, VIEWER, api, site  # noqa: F401 - api and site are fixtures
from test_signals import commit_nodes
from test_warnings import ENG2, raise_warnings, steps, user_id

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
