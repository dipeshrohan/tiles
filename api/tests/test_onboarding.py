"""Setting up a site (T6.06): organisation admins create sites; a site's onboarding progress is
worked out from its own data, step by step."""

import random
import uuid
from datetime import UTC, datetime, timedelta
from typing import Any

import psycopg
import pytest
from fastapi.testclient import TestClient
from test_agents import ADMIN, ENG, VIEWER, agent_auth, api, beat, site  # noqa: F401 - api and site are fixtures

from tiles_api import api_sites
from tiles_api.api_sites import STOPPED, machine_of


def make_org_admin(database_url: str, email: str, admin: bool = True) -> None:
    with psycopg.connect(database_url) as conn:
        conn.execute("UPDATE users SET org_admin = %s WHERE email = %s", [admin, email])


def new_slug() -> str:
    return f"plant-{uuid.uuid4().hex[:8]}"


def test_an_organisation_admin_creates_a_site_and_is_its_admin(
    api: TestClient,  # noqa: F811
    site: str,  # noqa: F811
    database_url: str,
) -> None:
    slug = new_slug()
    body = {"name": " Plant 2 ", "slug": slug, "timezone": "Europe/Berlin"}
    # An engineer, or a site admin, may not: it takes an organisation admin.
    res = api.post("/sites", json=body, headers=ADMIN)
    assert (res.status_code, res.json()["detail"]) == (403, "Creating a site needs an organisation admin")
    make_org_admin(database_url, "admin@example.com")
    try:
        res = api.post("/sites", json=body, headers=ADMIN)
        assert res.status_code == 201, res.text
        made = res.json()
        assert (made["slug"], made["name"], made["org"], made["timezone"]) == (slug, "Plant 2", "demo", "Europe/Berlin")
        listed = {s["id"]: s for s in api.get("/sites", headers=ENG).json()}
        assert listed[made["id"]]["timezone"] == "Europe/Berlin"  # its times are shown in it (U6.02)
        with psycopg.connect(database_url) as conn:
            row = conn.execute(
                "SELECT s.timezone, m.role FROM sites s JOIN site_members m ON m.site_id = s.id"
                " JOIN users u ON u.id = m.user_id WHERE s.id = %s AND u.email = 'admin@example.com'",
                [made["id"]],
            ).fetchone()
        assert row == ("Europe/Berlin", "admin")
        # The creation is in the new site's audit log.
        make_org_admin(database_url, "admin@example.com", False)  # its membership makes them admin anyway
        audit = api.get(f"/sites/{made['id']}/audit", headers=ADMIN).json()
        entries = audit["entries"] if isinstance(audit, dict) else audit
        assert [(e["action"], e["actor_name"]) for e in entries] == [("site.create", "admin")]
        make_org_admin(database_url, "admin@example.com")

        # A slug is the organisation's once; bad names, slugs and time zones are refused.
        again = api.post("/sites", json=body, headers=ADMIN)
        assert (again.status_code, again.json()["detail"]) == (
            409,
            f"Your organisation already has a site called {slug}",
        )
        for bad in ({"slug": "Plant 3"}, {"name": "  "}, {"timezone": "Mars/Olympus"}):
            res = api.post("/sites", json={**body, "slug": new_slug(), **bad}, headers=ADMIN)
            assert res.status_code == 422, bad
    finally:
        make_org_admin(database_url, "admin@example.com", False)


def test_the_development_identity_names_the_organisation_when_there_are_several(
    api: TestClient,  # noqa: F811
    site: str,  # noqa: F811
    database_url: str,
) -> None:
    make_org_admin(database_url, "admin@example.com")
    other = f"other-{uuid.uuid4().hex[:6]}"
    with psycopg.connect(database_url) as conn:
        conn.execute("INSERT INTO orgs (slug, name) VALUES (%s, 'Other')", [other])
    try:
        body = {"name": "Plant 3", "slug": new_slug()}
        res = api.post("/sites", json=body, headers=ADMIN)
        assert (res.status_code, res.json()["detail"]) == (400, "Name the organisation with ?org=<slug>")
        assert api.post("/sites?org=nowhere", json=body, headers=ADMIN).status_code == 400
        # In the other organisation they are a new user, and no admin there.
        assert api.post(f"/sites?org={other}", json=body, headers=ADMIN).status_code == 403
        res = api.post("/sites?org=demo", json=body, headers=ADMIN)
        assert (res.status_code, res.json()["org"]) == (201, "demo")
    finally:
        make_org_admin(database_url, "admin@example.com", False)
        with psycopg.connect(database_url) as conn:
            conn.execute("DELETE FROM orgs WHERE slug = %s", [other])


def steps(api: TestClient, site_id: str) -> dict[str, Any]:  # noqa: F811
    res = api.get(f"/sites/{site_id}/onboarding", headers=VIEWER)
    assert res.status_code == 200, res.text
    out: dict[str, Any] = res.json()
    out["done"] = [s["key"] for s in out["steps"] if s["done"]]
    out["details"] = {s["key"]: s["detail"] for s in out["steps"]}
    return out


def test_onboarding_follows_the_site_from_created_to_its_first_dashboard(
    api: TestClient,  # noqa: F811
    database_url: str,
) -> None:
    make_org_admin(database_url, "admin@example.com")
    try:
        made = api.post("/sites", json={"name": "Plant 4", "slug": new_slug()}, headers=ADMIN).json()
    finally:
        make_org_admin(database_url, "admin@example.com", False)
    site_id = made["id"]
    for who in (ENG, VIEWER):
        api.get(f"/sites/{site_id}/me", headers=who)
    with psycopg.connect(database_url) as conn:
        conn.execute(
            "UPDATE site_members SET role = 'engineer' WHERE site_id = %s"
            " AND user_id = (SELECT id FROM users WHERE email = 'eng@example.com')",
            [site_id],
        )

    s = steps(api, site_id)
    assert (s["done"], s["next"]) == (["site"], "outline")
    assert s["details"]["outline"] == "No machines in the ontology yet"
    assert s["details"]["agent"] == "No edge agent yet"

    # The plant outlined: a line, a machine and its PLC with a signal.
    def node(id: str, type: str, label: str, **props: Any) -> dict[str, Any]:
        return {"kind": "addNode", "node": {"id": id, "type": type, "label": label, "props": props}}

    def edge(a: str, rel: str, b: str) -> dict[str, Any]:
        return {"kind": "addEdge", "edge": {"id": f"{a}-{rel}-{b}", "from": a, "rel": rel, "to": b}}

    ops = [
        node("line", "Line", "Line 1"),
        node("press", "Machine", "Press 1"),
        node("plc", "PLC", "PLC 1", protocol="OPC UA"),
        node("force", "Signal", "Press force", unit="kN"),
        node("temp", "Signal", "Press temperature", unit="°C"),
        edge("line", "contains", "press"),
        edge("press", "controlledBy", "plc"),
        edge("plc", "emits", "force"),
        edge("plc", "emits", "temp"),
    ]
    assert api.post(f"/sites/{site_id}/ontology/staged/batch", json=ops, headers=ENG).status_code == 201
    assert api.post(f"/sites/{site_id}/ontology/commits", json={"message": "outline"}, headers=ENG).status_code == 201
    s = steps(api, site_id)
    assert (s["done"], s["machines"]) == (["site", "outline"], 1)

    # An agent registered, then calling in.
    token = api.post(f"/sites/{site_id}/agents", json={"name": "edge-01"}, headers=ADMIN).json()["token"]
    assert steps(api, site_id)["details"]["agent"] == "1 agent registered, none has called in yet"
    assert api.post("/agent/heartbeat", json=beat(), headers=agent_auth(token)).status_code == 200
    s = steps(api, site_id)
    assert s["details"]["agent"] == "1 agent has called in, 1 online now"
    assert (s["done"], s["agents_seen"], s["details"]["mapping"]) == (
        ["site", "outline", "agent"],
        1,
        "No tags have arrived yet",
    )

    # An event stream (downtime codes) first: it has no Signal node to map, so it isn't a tag to map.
    downtime = {"samples": [{"signal": "p1.downtime", "at": datetime.now(UTC).isoformat(), "value": 3.0}]}
    assert api.post("/agent/samples", json=downtime, headers=agent_auth(token)).status_code == 200
    # Until its kind is set, it reads as one and waits for it (#545): not a tag to map, nor offered a node.
    s = steps(api, site_id)
    assert (s["tags"], s["event_streams"], s["event_like"]) == (0, 0, 1)
    assert [e["tag"] for e in s["event_like_signals"]] == ["p1.downtime"]
    assert s["details"]["mapping"] == "Only event streams so far: no tags of readings yet"
    queue = api.get(f"/sites/{site_id}/signals/suggestions", headers=VIEWER).json()
    assert (queue["unmapped"], queue["suggestions"]) == (0, [])
    event = api.get(f"/sites/{site_id}/signals?q=p1.downtime", headers=ENG).json()["signals"][0]
    res = api.patch(f"/sites/{site_id}/signals/{event['id']}", json={"event_kind": "downtime"}, headers=ENG)
    assert res.status_code == 200, res.text
    s = steps(api, site_id)
    assert (s["tags"], s["event_streams"], s["event_like"], s["details"]["mapping"]) == (
        0,
        1,
        0,
        "Only event streams so far: no tags of readings yet",
    )
    assert "mapping" not in s["done"]

    # Its tags arrive; one is mapped, and its machine is the first dashboard.
    samples = {
        "samples": [
            {"signal": tag, "at": datetime.now(UTC).isoformat(), "value": 1.0} for tag in ("p1.force", "p1.temp")
        ]
    }
    assert api.post("/agent/samples", json=samples, headers=agent_auth(token)).status_code == 200
    s = steps(api, site_id)
    assert (s["tags"], s["mapped"], s["details"]["mapping"]) == (2, 0, "0 of 2 tags mapped")
    # The step names the tags left and what the suggestions offer for each.
    assert [(t["tag"], t["suggestion"], t["node_label"], t["stopped"]) for t in s["left"]] == [
        ("p1.force", "create", "P 1 force", False),
        ("p1.temp", "create", "P 1 temp", False),
    ]
    signal = api.get(f"/sites/{site_id}/signals?q=p1.force", headers=ENG).json()["signals"][0]
    res = api.patch(f"/sites/{site_id}/signals/{signal['id']}", json={"node_id": "force"}, headers=ENG)
    assert res.status_code == 200, res.text
    # One of two isn't the step done (review H-08); the first dashboard is.
    s = steps(api, site_id)
    assert (s["done"], s["next"], s["details"]["mapping"]) == (
        ["site", "outline", "agent", "dashboard"],
        "mapping",
        "1 of 2 tags mapped",
    )
    temp = api.get(f"/sites/{site_id}/signals?q=p1.temp", headers=ENG).json()["signals"][0]
    res = api.patch(f"/sites/{site_id}/signals/{temp['id']}", json={"node_id": "temp"}, headers=ENG)
    assert res.status_code == 200, res.text
    s = steps(api, site_id)
    assert (s["tags"], s["mapped"], s["details"]["mapping"], s["left"]) == (2, 2, "2 of 2 tags mapped", [])
    assert (s["done"], s["next"]) == (["site", "outline", "agent", "mapping", "dashboard"], None)
    assert s["dashboard"] == {"id": "press", "label": "Press 1"}
    assert s["details"]["dashboard"] == "Press 1: 2 mapped signals"

    # An agent gone quiet has still called in: the step stays done, and says it isn't online.
    with psycopg.connect(database_url) as conn:
        conn.execute("UPDATE edge_agents SET last_seen_at = now() - interval '1 day' WHERE site_id = %s", [site_id])
    assert steps(api, site_id)["details"]["agent"] == "1 agent has called in, 0 online now"

    # Another site's members can't read it.
    other = api.get(f"/sites/{site_id}/onboarding", headers={"Authorization": "Bearer not-a-token"})
    assert other.status_code == 401


def test_a_signal_belongs_to_its_plcs_machine_or_the_machine_containing_it() -> None:
    def g(*edges: tuple[str, str, str], types: dict[str, str]) -> Any:
        return {
            "nodes": {k: {"id": k, "type": t, "label": k.upper(), "props": {}} for k, t in types.items()},
            "edges": {f"{a}{r}{b}": {"id": f"{a}{r}{b}", "from": a, "rel": r, "to": b} for a, r, b in edges},
        }

    types = {"m": "Machine", "p": "PLC", "s": "Signal", "c": "Cell", "x": "Signal"}
    graph = g(
        ("m", "controlledBy", "p"), ("p", "emits", "s"), ("m", "contains", "c"), ("c", "contains", "x"), types=types
    )
    assert machine_of(graph, "s") == "m"
    assert machine_of(graph, "x") == "m"  # through the cell it is in
    assert machine_of(graph, "c") == "m"
    loop = g(("a", "contains", "b"), ("b", "contains", "a"), types={"a": "Cell", "b": "Cell"})
    assert machine_of(loop, "a") is None  # a cycle ends the search


def test_a_tag_that_stopped_and_one_waiting_for_its_kind_are_named(
    api: TestClient,  # noqa: F811
    site: str,  # noqa: F811 - the organisation and its admin exist, run alone too
    database_url: str,
) -> None:
    make_org_admin(database_url, "admin@example.com")
    try:
        made = api.post("/sites", json={"name": "Plant 5", "slug": new_slug()}, headers=ADMIN).json()
    finally:
        make_org_admin(database_url, "admin@example.com", False)
    site_id = made["id"]
    api.get(f"/sites/{site_id}/me", headers=VIEWER)
    token = api.post(f"/sites/{site_id}/agents", json={"name": "edge-01"}, headers=ADMIN).json()["token"]
    now = datetime.now(UTC)
    readings = [
        {"signal": "ep01.current_ripple", "at": now.isoformat(), "value": 1.5},
        {"signal": "ep01.ripple_pct", "at": (now - timedelta(days=30)).isoformat(), "value": 1.4},  # renamed
        {"signal": "mes.ep01.downtime", "at": now.isoformat(), "value": 12.0},
        {"signal": "mes.ep01.scrap", "at": now.isoformat(), "value": 4.0},
        {"signal": "lab.scrap_rate", "at": now.isoformat(), "value": 0.02},  # a reading that names scrap
    ]
    assert api.post("/agent/samples", json={"samples": readings}, headers=agent_auth(token)).status_code == 200
    s = steps(api, site_id)
    assert (s["tags"], s["event_like"]) == (3, 2)
    assert [e["tag"] for e in s["event_like_signals"]] == ["mes.ep01.downtime", "mes.ep01.scrap"]
    assert s["details"]["mapping"] == ("0 of 3 tags mapped; 2 tags that look like event streams wait for their kind")
    left = {t["tag"]: t for t in s["left"]}
    assert sorted(left) == ["ep01.current_ripple", "ep01.ripple_pct", "lab.scrap_rate"]
    assert (left["ep01.ripple_pct"]["stopped"], left["ep01.current_ripple"]["stopped"]) == (True, False)
    assert {t["suggestion"] for t in s["left"]} == {"create"}  # no ontology yet: each a new node


def test_a_reading_named_like_an_event_is_offered_once_marked_as_a_sensor(
    api: TestClient,  # noqa: F811
    site: str,  # noqa: F811 - the organisation and its admin exist, run alone too
    database_url: str,
) -> None:
    make_org_admin(database_url, "admin@example.com")
    try:
        made = api.post("/sites", json={"name": "Plant 6", "slug": new_slug()}, headers=ADMIN).json()
    finally:
        make_org_admin(database_url, "admin@example.com", False)
    site_id = made["id"]
    for who in (ENG, VIEWER):
        api.get(f"/sites/{site_id}/me", headers=who)
    with psycopg.connect(database_url) as conn:
        for email, role in (("eng@example.com", "engineer"), ("viewer@example.com", "viewer")):
            conn.execute(
                "UPDATE site_members SET role = %s WHERE site_id = %s"
                " AND user_id = (SELECT id FROM users WHERE email = %s)",
                [role, site_id, email],
            )
    token = api.post(f"/sites/{site_id}/agents", json={"name": "edge-01"}, headers=ADMIN).json()["token"]
    now = datetime.now(UTC).isoformat()
    readings = [{"signal": t, "at": now, "value": 0.0} for t in ("dc01.emergency.stop", "dc01.force")]
    assert api.post("/agent/samples", json={"samples": readings}, headers=agent_auth(token)).status_code == 200

    def queue() -> set[str]:
        res = api.get(f"/sites/{site_id}/signals/suggestions", headers=VIEWER)
        assert res.status_code == 200, res.text
        return {x["tag"] for x in res.json()["suggestions"]}

    # By its name it reads as an event stream: hidden from the queue, waiting for its kind.
    s = steps(api, site_id)
    assert (s["tags"], [e["tag"] for e in s["event_like_signals"]]) == (1, ["dc01.emergency.stop"])
    assert queue() == {"dc01.force"}
    stop = s["event_like_signals"][0]["id"]

    # Viewers can't say it's a sensor; an engineer can, and it is audited.
    assert api.post(f"/sites/{site_id}/signals/{stop}/sensor", headers=VIEWER).status_code == 403
    res = api.post(f"/sites/{site_id}/signals/{stop}/sensor", headers=ENG)
    assert res.status_code == 200, res.text
    assert (res.json()["tag"], res.json()["sensor"]) == ("dc01.emergency.stop", True)
    audit = api.get(f"/sites/{site_id}/audit", headers=ADMIN).json()
    entries = audit["entries"] if isinstance(audit, dict) else audit
    marked = [e for e in entries if e["action"] == "signal.update"]
    assert [(e["before"], e["after"]) for e in marked] == [
        ({"tag": "dc01.emergency.stop", "sensor": False}, {"tag": "dc01.emergency.stop", "sensor": True})
    ]

    # Now it is a tag to map like any reading, offered in the queue and among the tags left.
    s = steps(api, site_id)
    assert (s["tags"], s["event_like"], s["event_like_signals"]) == (2, 0, [])
    assert [t["tag"] for t in s["left"]] == ["dc01.emergency.stop", "dc01.force"]
    assert queue() == {"dc01.emergency.stop", "dc01.force"}

    # It can't come back as an event stream by its name: marking again changes nothing (no second audit
    # entry), and new readings leave it a sensor.
    assert api.post(f"/sites/{site_id}/signals/{stop}/sensor", headers=ENG).json()["sensor"] is True
    undo = api.patch(f"/sites/{site_id}/signals/{stop}", json={"sensor": False}, headers=ENG)
    assert undo.status_code == 422  # the signal's edit can't take it back
    again = {"samples": [{"signal": "dc01.emergency.stop", "at": datetime.now(UTC).isoformat(), "value": 1.0}]}
    assert api.post("/agent/samples", json=again, headers=agent_auth(token)).status_code == 200
    entries = api.get(f"/sites/{site_id}/audit", headers=ADMIN).json()
    entries = entries["entries"] if isinstance(entries, dict) else entries
    assert len([e for e in entries if e["action"] == "signal.update"]) == 1
    assert steps(api, site_id)["event_like"] == 0
    assert "dc01.emergency.stop" in queue()

    # An event stream (its kind set) can't be marked: once its kind were cleared it would be a reading for good.
    downtime = {"samples": [{"signal": "mes.dc01.downtime", "at": datetime.now(UTC).isoformat(), "value": 3.0}]}
    assert api.post("/agent/samples", json=downtime, headers=agent_auth(token)).status_code == 200
    event = api.get(f"/sites/{site_id}/signals?q=mes.dc01.downtime", headers=ENG).json()["signals"][0]
    res = api.patch(f"/sites/{site_id}/signals/{event['id']}", json={"event_kind": "downtime"}, headers=ENG)
    assert res.status_code == 200, res.text
    refused = api.post(f"/sites/{site_id}/signals/{event['id']}/sensor", headers=ENG)
    assert (refused.status_code, refused.json()["code"], refused.json()["params"]) == (
        409,
        "signal.sensor_event_stream",
        {"tag": "mes.dc01.downtime", "kind": "downtime"},
    )
    assert api.get(f"/sites/{site_id}/signals/{event['id']}", headers=ENG).json()["sensor"] is False


def test_the_tags_waiting_for_their_kind_are_listed_up_to_twenty(
    api: TestClient,  # noqa: F811
    site: str,  # noqa: F811 - the organisation and its admin exist, run alone too
    database_url: str,
) -> None:
    make_org_admin(database_url, "admin@example.com")
    try:
        made = api.post("/sites", json={"name": "Plant 7", "slug": new_slug()}, headers=ADMIN).json()
    finally:
        make_org_admin(database_url, "admin@example.com", False)
    site_id = made["id"]
    api.get(f"/sites/{site_id}/me", headers=VIEWER)
    token = api.post(f"/sites/{site_id}/agents", json={"name": "edge-01"}, headers=ADMIN).json()["token"]
    now = datetime.now(UTC).isoformat()
    streams = [f"mes.m{i:02d}.downtime" for i in range(21)]
    readings = [{"signal": t, "at": now, "value": 1.0} for t in streams]
    assert api.post("/agent/samples", json={"samples": readings}, headers=agent_auth(token)).status_code == 200
    s = steps(api, site_id)
    assert s["event_like"] == 21
    assert [e["tag"] for e in s["event_like_signals"]] == streams[:20]


def scans_of_readings(plan: Any) -> int:
    """How many times a plan read the readings (the hypertable or its chunks): its loops summed."""
    if isinstance(plan, list):
        return sum(scans_of_readings(p) for p in plan)
    if not isinstance(plan, dict):
        return 0
    name = str(plan.get("Relation Name", ""))
    own = int(plan.get("Actual Loops", 0)) if name == "samples" or name.startswith("_hyper_") else 0
    return own + sum(scans_of_readings(v) for v in plan.values() if isinstance(v, (list, dict)))


def test_the_tags_left_read_their_latest_readings_without_a_lookup_per_tag(
    api: TestClient,  # noqa: F811
    site: str,  # noqa: F811 - the organisation and its admin exist, run alone too
    database_url: str,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """#572: the readings are read for the tags listed, not looked up for every tag of the site (which took
    seconds at 10,000 tags), with the same answers."""
    make_org_admin(database_url, "admin@example.com")
    try:
        made = api.post("/sites", json={"name": "Plant 8", "slug": new_slug()}, headers=ADMIN).json()
    finally:
        make_org_admin(database_url, "admin@example.com", False)
    site_id = made["id"]
    api.get(f"/sites/{site_id}/me", headers=VIEWER)
    token = api.post(f"/sites/{site_id}/agents", json={"name": "edge-01"}, headers=ADMIN).json()["token"]
    now = datetime.now(UTC).replace(microsecond=0)
    # 400 tags of readings, two readings each: the first twenty (listed) last read ten days ago and before, a
    # minute apart, but the first five days ago and the second seven; the others still sending, as a mapped tag is.
    tags = [f"m{i:03d}.temp" for i in range(400)]
    at = {t: now - timedelta(days=10, minutes=i) if i < 20 else now - timedelta(minutes=i) for i, t in enumerate(tags)}
    at[tags[0]] = now - timedelta(days=5)
    at[tags[1]] = now - timedelta(days=7)  # silent for exactly a week: not yet stopped
    readings = [{"signal": t, "at": (at[t] - timedelta(hours=1)).isoformat(), "value": 1.0} for t in tags]
    readings += [{"signal": t, "at": at[t].isoformat(), "value": 2.0} for t in tags]
    readings.append({"signal": "zz.mapped", "at": now.isoformat(), "value": 3.0})
    assert api.post("/agent/samples", json={"samples": readings}, headers=agent_auth(token)).status_code == 200
    with psycopg.connect(database_url) as conn:
        conn.execute("UPDATE signals SET node_id = 'n-mapped' WHERE site_id = %s AND tag = 'zz.mapped'", [site_id])
        conn.execute("INSERT INTO signals (site_id, tag) VALUES (%s, 'a.none')", [site_id])  # no reading yet
        conn.execute("ANALYZE signals")  # as autovacuum keeps them: the plans are those of a site in use
        conn.execute("ANALYZE samples")

    seen: list[tuple[str, Any]] = []
    execute = psycopg.Connection.execute

    def spy(self: psycopg.Connection[Any], query: Any, params: Any = None, **kw: Any) -> Any:
        if isinstance(query, str) and "site_samples" in query:
            seen.append((query, params))
        return execute(self, query, params, **kw)

    monkeypatch.setattr(psycopg.Connection, "execute", spy)
    s = steps(api, site_id)
    monkeypatch.undo()

    # The same answers: the first twenty in tag order, each with its latest reading. Measured against the
    # site's latest reading (not only the tags listed): the tag with no reading and those silent for over a
    # week stopped, those of five and seven days ago not.
    listed = ["a.none", *tags[:19]]
    expected_at = [None, *(at[t] for t in tags[:19])]
    assert [t["tag"] for t in s["left"]] == listed
    assert [t["last_at"] and datetime.fromisoformat(t["last_at"]) for t in s["left"]] == expected_at
    assert [t["stopped"] for t in s["left"]] == [True, False, False, *[True] * 17]
    assert s["details"]["mapping"] == "1 of 402 tags mapped"

    # The readings were read for the tags listed: not for each of the site's 402 tags (a lookup per tag reads
    # every chunk of the readings once for each tag: over 1,600 here). The twenty listed take one each, and
    # whether the site has read since each tag's latest + a week a few more, until a tag still sending.
    assert seen, "onboarding reads the readings through site_samples"
    scans = 0
    with psycopg.connect(database_url) as conn, conn.transaction():
        chunks = len(conn.execute("SELECT show_chunks('samples')").fetchall())
        conn.execute("SET LOCAL ROLE tiles_app")
        conn.execute("SELECT set_config('tiles.site_id', %s, true)", [site_id])
        for query, params in seen:
            row = conn.execute("EXPLAIN (ANALYZE, FORMAT JSON) " + query, params).fetchone()
            assert row
            scans += scans_of_readings(row[0])
    assert 0 < scans < len(tags), f"{scans} reads of {chunks} chunks of readings for 402 tags: a lookup per tag?"

    # A model's derived signal read later still is not what a silent tag is measured against: the tag of five
    # days ago stays sending, and a tag with no reading on a site with only a model's is not stopped.
    with psycopg.connect(database_url) as conn:
        model = conn.execute(
            "INSERT INTO signals (site_id, tag, source) VALUES (%s, 'b.out', 'model:b') RETURNING id", [site_id]
        ).fetchone()
        assert model
        conn.execute(
            "INSERT INTO samples (signal_id, at, value) VALUES (%s, %s, 1)", [model[0], now + timedelta(days=3)]
        )
    s = steps(api, site_id)
    assert [t["stopped"] for t in s["left"]] == [True, False, False, *[True] * 17]
    with psycopg.connect(database_url) as conn:
        conn.execute("UPDATE signals SET source = 'model:x' WHERE site_id = %s AND tag LIKE 'm%%'", [site_id])
        conn.execute("UPDATE signals SET source = 'model:x' WHERE site_id = %s AND tag = 'zz.mapped'", [site_id])
    assert [(t["tag"], t["stopped"]) for t in steps(api, site_id)["left"]] == [("a.none", False)]


def test_a_tag_with_no_reading_has_stopped_beside_one_still_sending(
    api: TestClient,  # noqa: F811
    site: str,  # noqa: F811 - the organisation and its admin exist, run alone too
    database_url: str,
) -> None:
    """The site's readings are all of a tag still sending: a tag with no reading has still stopped (#572)."""
    make_org_admin(database_url, "admin@example.com")
    try:
        made = api.post("/sites", json={"name": "Plant 9", "slug": new_slug()}, headers=ADMIN).json()
    finally:
        make_org_admin(database_url, "admin@example.com", False)
    site_id = made["id"]
    api.get(f"/sites/{site_id}/me", headers=VIEWER)
    token = api.post(f"/sites/{site_id}/agents", json={"name": "edge-01"}, headers=ADMIN).json()["token"]
    now = datetime.now(UTC).isoformat()
    sent = {"samples": [{"signal": "m1.temp", "at": now, "value": 1.0}]}
    assert api.post("/agent/samples", json=sent, headers=agent_auth(token)).status_code == 200
    with psycopg.connect(database_url) as conn:
        conn.execute("INSERT INTO signals (site_id, tag) VALUES (%s, 'a.none')", [site_id])
    left = {t["tag"]: t["stopped"] for t in steps(api, site_id)["left"]}
    assert left == {"a.none": True, "m1.temp": False}


def test_stopped_answers_as_the_site_latest_rule_on_random_sites(monkeypatch: pytest.MonkeyPatch) -> None:
    """`stopped` never works out the site's latest reading, but answers as if it had (#572): compared with
    that rule over random sites, asking at most five bounded questions each time."""
    rnd = random.Random(572)  # noqa: S311 - test data
    base = datetime(2026, 12, 1, tzinfo=UTC)
    for _ in range(500):
        n = rnd.randint(1, 20)
        days = [rnd.choice([None, *range(0, 30)]) for _ in range(n)]
        last_at = {
            f"s{i}": None if d is None else base + timedelta(days=d, hours=rnd.choice([0, 12]))
            for i, d in enumerate(days)
        }
        others = [base + timedelta(days=rnd.randint(0, 40)) for _ in range(rnd.randint(0, 3))]  # tags not listed
        site_readings = [at for at in last_at.values() if at is not None] + others
        latest = max(site_readings, default=None)
        expected = {i for i, at in last_at.items() if latest is not None and (at is None or latest - at > STOPPED)}
        asked: list[datetime | None] = []

        def read_after(
            _conn: Any,
            _site: Any,
            after: datetime | None,
            asked: list[datetime | None] = asked,
            site_readings: list[datetime] = site_readings,
        ) -> bool:
            asked.append(after)
            assert len(asked) <= 5, "more than five questions"
            return any(after is None or at > after for at in site_readings)

        monkeypatch.setattr(api_sites, "read_after", read_after)
        assert api_sites.stopped(None, uuid.uuid4(), last_at) == expected, (last_at, others)  # type: ignore[arg-type]
