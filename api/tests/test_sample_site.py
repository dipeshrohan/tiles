"""The browser's sample site (#654) answers warnings' steps, lists and buckets as the API does:
test/fixtures/sample-warnings.json holds what js/lib/sample-warnings.ts and sample-series.ts give
(test/sample-site.test.js makes it), and the API must give the same."""

import json
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient
from test_agents import ADMIN, ENG, VIEWER, api, site  # noqa: F401 - api and site are fixtures
from test_warnings import ENG2, raise_warnings, steps, user_id

FIXTURE = json.loads((Path(__file__).parents[2] / "test/fixtures/sample-warnings.json").read_text())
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
