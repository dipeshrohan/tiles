"""Agentic ingestion v1 (T2.11): suggestions for unmapped tags, scored against a labelled plant."""

import json
from pathlib import Path
from typing import Any

import psycopg
from test_agents import api, site  # noqa: F401 - api and site are fixtures

from tiles_api import ontology as o
from tiles_api.suggest import (
    Suggester,
    Suggestion,
    code_key,
    codes,
    equipment_keys,
    flat_keys,
    flat_prefix,
    humanize,
    looks_like_event,
    prefix,
    quantity,
    reads_as_event,
    to_map,
    tokens,
)

FIXTURE = json.loads((Path(__file__).parent / "fixtures" / "suggestions.json").read_text())


def plant() -> o.Graph:
    nodes = {n["id"]: n for n in FIXTURE["graph"]["nodes"]}
    edges: dict[str, o.Edge] = {}
    for e in FIXTURE["graph"]["edges"]:
        eid = f"{e['from']}-{e['rel']}-{e['to']}"
        edges[eid] = {"id": eid, "from": e["from"], "rel": e["rel"], "to": e["to"]}
    return {"nodes": nodes, "edges": edges}


def signals() -> list[dict[str, Any]]:
    mapped = [{"id": f"sig-{i}", **m} for i, m in enumerate(FIXTURE["mapped"])]
    cases = [
        {"id": f"case-{i}", "tag": c["tag"], "unit": c["unit"], "node_id": None} for i, c in enumerate(FIXTURE["cases"])
    ]
    return mapped + cases


def matches(s: Suggestion, expect: dict[str, Any]) -> bool:
    if s.kind != expect["kind"]:
        return False
    if s.kind == "link":
        return bool(s.node_id == expect["node_id"])
    node = s.ops[0]["node"]
    emits = [op["edge"]["from"] for op in s.ops[1:] if op["edge"]["rel"] == "emits"]
    return bool((emits[0] if emits else None) == expect["plc"] and node["props"].get("unit") == expect["unit"])


def test_tags_read_as_words_numbers_and_quantities() -> None:
    assert tokens("DC02_PlungerVel") == ["dc", "2", "plunger", "vel"]
    assert tokens("Line2/Oven-3:ZoneTemp") == ["line", "2", "oven", "3", "zone", "temp"]
    assert tokens("Oven3Temp") == ["oven", "3", "temp"]  # a number between words stands alone
    assert tokens("zone1b") == ["zone", "1", "b"]
    assert (prefix("line2/press1.temp"), prefix("temp")) == ("line2/press1", "")
    assert humanize("press1.platen_temp") == "Press 1 platen temp"
    assert quantity(tokens("press1.temperature")) == ("°C", "temperature")
    assert quantity(tokens("c01.blade_age")) is None


def test_the_suggestions_match_what_an_engineer_would_pick() -> None:
    all_signals = signals()
    unmapped = [s for s in all_signals if s["node_id"] is None]
    suggestions = {s.signal_id: s for s in Suggester(plant(), all_signals).all(unmapped)}
    misses = []
    for i, case in enumerate(FIXTURE["cases"]):
        s = suggestions[f"case-{i}"]
        if not matches(s, case["expect"]):
            misses.append((case["tag"], s.as_dict()))
    accepted = 1 - len(misses) / len(FIXTURE["cases"])
    assert accepted >= 0.7, misses  # the task's acceptance bar
    assert misses == []  # and on this plant, every one


def test_a_link_says_why_and_a_new_node_is_ready_to_stage() -> None:
    all_signals = signals()
    by_tag = {s.tag: s for s in Suggester(plant(), all_signals).all([s for s in all_signals if not s["node_id"]])}
    link = by_tag["dc02.plunger_vel"]
    assert link.score >= 0.8
    assert "both in m/s" in link.reasons and "emitted by PLC DC-02" in link.reasons
    new = by_tag["press1.temperature"]
    assert new.ops == [
        {
            "kind": "addNode",
            "node": {
                "id": "signal-press1-temperature",
                "type": "Signal",
                "label": "Press 1 temperature",
                "props": {"tag": "press1.temperature", "unit": "°C"},
            },
        },
        {
            "kind": "addEdge",
            "edge": {
                "id": "plc-press1-emits-signal-press1-temperature",
                "from": "plc-press1",
                "rel": "emits",
                "to": "signal-press1-temperature",
            },
        },
    ]
    assert new.reasons[0] == "emitted by PLC Press 1: 1 other tag(s) under press1 come from PLC Press 1"
    assert by_tag["w03.current"].reasons[0] == "the tag names Welder W-03, which has no PLC in the ontology"
    assert by_tag["c01.blade_age"].reasons[-1] == "no unit found: set one before committing"
    # The staged ops apply to the graph as they are.
    g = plant()
    for op in new.ops:
        g, _ = o.apply_op(g, op)
    assert "signal-press1-temperature" in g["nodes"]


def test_once_created_the_node_links_to_its_tag_in_one_step() -> None:
    g = plant()
    g["nodes"]["signal-press1-temperature"] = {
        "id": "signal-press1-temperature",
        "type": "Signal",
        "label": "Press 1 temperature",
        "props": {"tag": "press1.temperature", "unit": "°C"},
    }
    sig = {"id": "x", "tag": "press1.temperature", "unit": None, "node_id": None}
    s = Suggester(g, [sig]).suggest(sig)
    assert (s.kind, s.node_id, s.score) == ("link", "signal-press1-temperature", 1.0)


def test_a_node_is_offered_to_one_tag_only() -> None:
    g = plant()
    twins = [
        {"id": "a", "tag": "dc02.plunger_vel", "unit": "m/s", "node_id": None},
        {"id": "b", "tag": "dc02.plunger_velocity_raw", "unit": "m/s", "node_id": None},
    ]
    result = {s.signal_id: s for s in Suggester(g, twins).all(twins)}
    links = [s for s in result.values() if s.kind == "link"]
    assert [s.signal_id for s in links] == ["a"] or [s.signal_id for s in links] == ["b"]
    assert len({s.node_id for s in links}) == len(links)


def test_suggest_stage_commit_and_link_through_the_api(api: Any, site: str) -> None:  # noqa: F811
    from test_agents import ENG, VIEWER
    from test_signals import backfill, by_tag

    base = f"/sites/{site}/ontology"
    ops = [
        {
            "kind": "addNode",
            "node": {"id": "machine-press1", "type": "Machine", "label": "Press 1", "props": {"vendor": "Acme"}},
        },
        {
            "kind": "addNode",
            "node": {"id": "plc-press1", "type": "PLC", "label": "PLC Press 1", "props": {"protocol": "OPC UA"}},
        },
        {
            "kind": "addEdge",
            "edge": {"id": "e1", "from": "machine-press1", "rel": "controlledBy", "to": "plc-press1"},
        },
    ]
    assert api.post(f"{base}/staged/batch", json=ops, headers=ENG).status_code == 201
    assert api.post(f"{base}/commits", json={"message": "press 1"}, headers=ENG).status_code == 201
    backfill(api, site, {"press1.temperature": [21.0]})

    res = api.get(f"/sites/{site}/signals/suggestions", headers=VIEWER)
    assert res.status_code == 200, res.text
    body = res.json()
    assert body["unmapped"] == 1
    (s,) = body["suggestions"]
    assert (s["kind"], s["node_id"], s["tag"]) == ("create", "signal-press1-temperature", "press1.temperature")
    assert s["reasons"][0] == "emitted by PLC Press 1: the tag names Press 1, controlled by PLC Press 1"

    # Accept: stage the ops; until committed, the tag waits on it and gets no other suggestion.
    assert api.post(f"{base}/staged/batch", json=s["ops"], headers=ENG).status_code == 201
    waiting = api.get(f"/sites/{site}/signals/suggestions", headers=ENG).json()
    assert waiting == {"unmapped": 1, "staged": ["press1.temperature"], "suggestions": []}
    # Commit; the tag then links to its new node in one step.
    assert api.post(f"{base}/commits", json={"message": "add press1.temperature"}, headers=ENG).status_code == 201
    (link,) = api.get(f"/sites/{site}/signals/suggestions", headers=VIEWER).json()["suggestions"]
    assert (link["kind"], link["node_id"], link["score"]) == ("link", "signal-press1-temperature", 1.0)
    sig = by_tag(api, site, "press1.temperature")
    patched = api.patch(f"/sites/{site}/signals/{sig['id']}", json={"node_id": link["node_id"]}, headers=ENG)
    assert patched.status_code == 200
    assert api.get(f"/sites/{site}/signals/suggestions", headers=VIEWER).json() == {
        "unmapped": 0,
        "staged": [],
        "suggestions": [],
    }


def test_new_nodes_get_distinct_ids_and_a_node_made_for_another_tag_is_not_offered() -> None:
    g = plant()
    g["nodes"]["signal-press1-temp-a"] = {
        "id": "signal-press1-temp-a",
        "type": "Signal",
        "label": "Press 1 temp a",
        "props": {"tag": "press1.temp_a", "unit": "°C"},
    }
    tags = [
        {"id": "1", "tag": "press1.temp", "unit": None, "node_id": None},
        {"id": "2", "tag": "Press1/Temp", "unit": None, "node_id": None},  # the same slug
        {"id": "3", "tag": "press1.temp_b", "unit": "°C", "node_id": None},  # close to the node made for _a
    ]
    result = {s.signal_id: s for s in Suggester(g, tags, reserved=["signal-press1-temp-2"]).all(tags)}
    ids = {result["1"].node_id, result["2"].node_id}
    assert len(ids) == 2 and "signal-press1-temp-2" not in ids  # distinct, and not a staged id
    assert result["3"].kind == "create"  # signal-press1-temp-a is for press1.temp_a


def test_the_node_type_word_does_not_count_against_a_match() -> None:
    g = plant()
    g["nodes"]["signal-x"] = {"id": "signal-x", "type": "Signal", "label": "Signal oven 3 door", "props": {}}
    s = Suggester(g, [])
    assert s.node_tokens(g["nodes"]["signal-x"]) == {"oven", "3", "door", "x"}


def test_an_event_stream_is_not_a_tag_to_map() -> None:
    assert looks_like_event("mes.cvd01.downtime") and looks_like_event("mes.dc01.scrap")
    assert looks_like_event("line1/scrap_code") and looks_like_event("press2:stop_reason")
    assert not looks_like_event("lab.scrap_rate") and not looks_like_event("dc01.downtime_minutes_avg")
    assert not looks_like_event("press1.temperature")
    # Whatever its case or separators, and with no equipment part (the quick check before the words, #572).
    assert looks_like_event("MES.DC01.DOWNTIME") and looks_like_event("line1/ScrapCode") and looks_like_event("stops")
    assert not looks_like_event("downtime.minutes") and not looks_like_event("Stopwatch")
    reading = {"tag": "press1.temperature", "event_kind": None, "source": "edge:edge-01"}
    assert to_map(reading)
    assert not to_map({**reading, "event_kind": "downtime"})  # its kind set
    assert not to_map({**reading, "source": "model:wear"})  # a model's derived signal
    assert not to_map({**reading, "tag": "mes.press1.downtime"})  # reads as one, its kind not set yet
    # Marked as a sensor, a tag named like an event stream is a reading for good.
    stop = {**reading, "tag": "dc01.emergency.stop"}
    assert not to_map(stop) and reads_as_event(stop)
    assert to_map({**stop, "sensor": True}) and not reads_as_event({**stop, "sensor": True})
    assert not to_map({**stop, "sensor": True, "event_kind": "downtime"})  # a kind set still makes it an event


def test_the_queue_leaves_out_event_streams_and_derived_signals(
    api: Any,  # noqa: F811
    site: str,  # noqa: F811
    database_url: str,
) -> None:
    from test_agents import ENG, VIEWER
    from test_signals import backfill, by_tag

    def queue() -> dict[str, Any]:
        res = api.get(f"/sites/{site}/signals/suggestions", headers=VIEWER)
        assert res.status_code == 200, res.text
        out: dict[str, Any] = res.json()
        return out

    before = queue()["unmapped"]
    # A reading, and two event streams: one whose kind is set, one that only reads as one.
    backfill(api, site, {"q9.force": [1.0], "mes.q9.downtime": [3.0], "mes.q9.scrap": [2.0]})
    stream = by_tag(api, site, "mes.q9.scrap")
    patched = api.patch(f"/sites/{site}/signals/{stream['id']}", json={"event_kind": "scrap"}, headers=ENG)
    assert patched.status_code == 200, patched.text
    # A model binding's derived signal.
    with psycopg.connect(database_url) as conn:
        conn.execute("INSERT INTO signals (site_id, tag, source) VALUES (%s, 'q9-wear.median', 'model:wear')", [site])
    body = queue()
    tags = {s["tag"] for s in body["suggestions"]}
    assert "q9.force" in tags
    assert not tags & {"mes.q9.downtime", "mes.q9.scrap", "q9-wear.median"}
    assert body["unmapped"] == before + 1


def small(machines: list[tuple[str, str, str, dict[str, Any]]], controlled_by: list[tuple[str, str]]) -> o.Graph:
    """A graph of machines and PLCs (id, type, label, props) and which PLC controls each machine."""
    nodes: dict[str, o.Node] = {i: {"id": i, "type": t, "label": label, "props": p} for i, t, label, p in machines}
    edges: dict[str, o.Edge] = {
        f"{a}-controlledBy-{b}": {"id": f"{a}-controlledBy-{b}", "from": a, "rel": "controlledBy", "to": b}
        for a, b in controlled_by
    }
    return {"nodes": nodes, "edges": edges}


def ask(g: o.Graph, tag: str, unit: str | None = None) -> tuple[str, list[str], str]:
    sig = {"id": "x", "tag": tag, "unit": unit, "node_id": None}
    s = Suggester(g, [sig]).all([sig])[0]
    return s.kind, [op["edge"]["from"] for op in s.ops[1:]], s.reasons[0]


def test_only_the_tags_equipment_part_says_which_machine() -> None:
    # #543: '1st' is not machine 1; before, DC-01 and DC-02 tied and the graph's order chose DC-01.
    g = small(
        [
            ("m1", "Machine", "Die-caster DC-01", {}),
            ("m2", "Machine", "Die-caster DC-02", {}),
            ("p1", "PLC", "PLC DC-01", {}),
            ("p2", "PLC", "PLC DC-02", {}),
        ],
        [("m1", "p1"), ("m2", "p2")],
    )
    assert ask(g, "dc02.shot_speed_1st")[:2] == ("create", ["p2"])
    assert ask(g, "dc01.shot_speed_2nd")[:2] == ("create", ["p1"])
    # A free node of another machine whose number is elsewhere in the tag is not a link.
    for i, n in (("1", "01"), ("3", "03")):
        g["nodes"][f"m{i}0"] = {"id": f"m{i}0", "type": "Machine", "label": f"CVD reactor CVD-{n}", "props": {}}
        g["nodes"][f"p{i}0"] = {"id": f"p{i}0", "type": "PLC", "label": f"PLC CVD-{n}", "props": {}}
        g["nodes"][f"s{i}"] = {
            "id": f"s{i}",
            "type": "Signal",
            "label": f"CVD-{n} furnace zone 1 temperature",
            "props": {"unit": "°C"},
        }
        g["edges"][f"e{i}"] = {"id": f"e{i}", "from": f"m{i}0", "rel": "controlledBy", "to": f"p{i}0"}
        g["edges"][f"f{i}"] = {"id": f"f{i}", "from": f"p{i}0", "rel": "emits", "to": f"s{i}"}
    sig = {"id": "x", "tag": "cvd03.zone1_temp", "unit": "°C", "node_id": None}
    s = Suggester(g, [sig]).suggest(sig)
    assert (s.kind, s.node_id) == ("link", "s3")
    assert (
        Suggester(g, [sig]).link_score("cvd03.zone1_temp", tokens("cvd03.zone1_temp"), "°C", g["nodes"]["s1"])[0] < 0.5
    )


def test_machines_tied_from_different_plcs_name_no_plc() -> None:
    g = small(
        [
            ("a", "Machine", "Left press", {}),
            ("b", "Machine", "Right press", {}),
            ("pa", "PLC", "PLC Hall A", {}),
            ("pb", "PLC", "PLC Hall B", {}),
        ],
        [("a", "pa"), ("b", "pb")],
    )
    assert ask(g, "press.temperature") == (
        "create",
        [],
        "the tag could name Left press or Right press: link the node yourself after creating it",
    )
    # Tied machines of one PLC still name it.
    g["edges"]["b-controlledBy-pb"]["to"] = "pa"
    assert ask(g, "press.temperature")[:2] == ("create", ["pa"])


def test_a_machine_is_found_by_its_code_however_it_is_written() -> None:
    # #544: the code without its separator, a capacity in the name, and the `asset` property.
    c = small([("ct", "Machine", "Cathode coater CT-C1", {}), ("p", "PLC", "PLC Cathode line", {})], [("ct", "p")])
    assert ask(c, "ctc1.web_speed", "m/min") == (
        "create",
        ["p"],
        "emitted by PLC Cathode line: the tag names Cathode coater CT-C1, controlled by PLC Cathode line",
    )
    b = small(
        [("br", "Machine", "Production bioreactor BR-01, 2,000 L", {}), ("d", "PLC", "DCS Upstream", {})], [("br", "d")]
    )
    assert ask(b, "br01.temperature", "°C")[:2] == ("create", ["d"])
    assert ask(b, "bioreactor1.temperature", "°C")[:2] == ("create", ["d"])  # by its words, '2,000' aside
    a = small(
        [("mx", "Machine", "Cathode mixer", {"asset": "MX-C1"}), ("p", "PLC", "PLC Cathode line", {})], [("mx", "p")]
    )
    assert ask(a, "mx_c1/torque", "N·m")[:2] == ("create", ["p"])
    assert ask(a, "mxa1.torque", "N·m")[:2] == ("create", [])  # another mixer's code


def test_codes_in_a_name() -> None:
    assert codes("Production bioreactor BR-01, 2,000 L") == ["BR-01"]
    assert codes("DC-05 cycle time, 5-minute average") == ["DC-05"]
    assert codes("N-1 bioreactor SB-01, 500 L") == ["N-1", "SB-01"]
    assert codes("Roll-to-roll CVD reactor CVD-01") == ["CVD-01"]
    assert code_key("CT-C1") == code_key("ctc1") == code_key("ct_c1") == "ctc1"
    assert code_key("BR-01") == code_key("br01") == "br1"
    assert equipment_keys("line2/press1.temp") == {"line2", "press1", "line2press1"}
    assert equipment_keys("lab.peel") == set()


def test_numbers_outside_the_equipment_part_name_no_machine() -> None:
    # Labels with no code: only the tag's equipment part may say which cell ('1st' is not cell 1).
    g = small(
        [
            ("c1", "Machine", "Cell 1 caster", {}),
            ("c2", "Machine", "Cell 2 caster", {}),
            ("pa", "PLC", "PLC A", {}),
            ("pb", "PLC", "PLC B", {}),
        ],
        [("c1", "pa"), ("c2", "pb")],
    )
    assert ask(g, "caster.speed_1st")[:2] == ("create", [])
    assert ask(g, "caster2.speed_1st")[:2] == ("create", ["pb"])


def test_words_of_the_equipment_part_rank_first() -> None:
    # Both name two of the tag's words, but only Press 1 names the equipment part ('shot' is the quantity's).
    g = small(
        [
            ("p", "Machine", "Press 1", {}),
            ("s", "Machine", "Shot blast 1", {}),
            ("pa", "PLC", "PLC A", {}),
            ("pb", "PLC", "PLC B", {}),
        ],
        [("p", "pa"), ("s", "pb")],
    )
    assert ask(g, "press1.shot_count")[:2] == ("create", ["pa"])


def test_a_code_starts_a_word() -> None:
    assert codes("Tank 5BR-01") == []  # not 'BR-01' from the middle of '5BR-01'
    assert codes("Tank (BR-01)") == ["BR-01"]


def test_when_the_equipment_part_ties_more_words_matched_decide() -> None:
    # Both name the equipment part (press, 1); the press's heater also names 'heater' from the quantity part.
    g = small(
        [
            ("p", "Machine", "Press 1", {}),
            ("h", "Machine", "Press 1 heater", {}),
            ("pa", "PLC", "PLC A", {}),
            ("pb", "PLC", "PLC B", {}),
        ],
        [("p", "pa"), ("h", "pb")],
    )
    assert ask(g, "press1.heater_temp")[:2] == ("create", ["pb"])


def test_a_flat_name_is_matched_to_the_machine_whose_code_it_spells() -> None:
    known = {"ctc1", "ctc12", "hg1", "c1"}
    assert flat_prefix("ctc1_web_speed", known) == "ctc1"
    assert flat_prefix("a10_ct-c1_web_speed", known) == "a10_ct-c1"  # not "c1" alone: the longest there
    assert flat_prefix("a10_hg_01_oil_temp", known) == "a10_hg_01"
    assert flat_prefix("ctc1_hg01_temp", known) == "ctc1"  # the first code is the machine's
    assert flat_prefix("ctc2_web_speed", known) == flat_prefix("xctc1_web_speed", known) == ""
    assert flat_keys("a10_ct-c1") >= {"ctc1"} and flat_keys("") == set()
    c = small(
        [
            ("ct1", "Machine", "Cathode coater CT-C1", {}),
            ("ct2", "Machine", "Cathode coater CT-C2", {}),
            ("p1", "PLC", "PLC Hall A", {}),
            ("p2", "PLC", "PLC Hall B", {}),
        ],
        [("ct1", "p1"), ("ct2", "p2")],
    )
    assert ask(c, "ctc1_web_speed", "m/min")[:2] == ("create", ["p1"])
    assert ask(c, "ct_c2-dryer_zone_1_temp", "°C")[:2] == ("create", ["p2"])  # zone 1 is not coater 1
    assert ask(c, "ctc3_web_speed", "m/min")[:2] == ("create", [])


def test_flat_names_of_one_machine_are_siblings() -> None:
    # The mapped sibling's PLC counts, though the ontology doesn't say which PLC controls the machine.
    g = small([("ct", "Machine", "Cathode coater CT-C1", {}), ("p", "PLC", "PLC Hall A", {})], [])
    g["nodes"]["s"] = {"id": "s", "type": "Signal", "label": "Web speed", "props": {}}
    g["edges"]["e"] = {"id": "e", "from": "p", "rel": "emits", "to": "s"}
    mapped = {"id": "1", "tag": "ctc1_web_speed", "unit": "m/min", "node_id": "s"}
    new = {"id": "2", "tag": "ctc1_dryer_temp", "unit": "°C", "node_id": None}
    s = Suggester(g, [mapped, new]).suggest(new)
    assert s.reasons[0] == "emitted by PLC Hall A: 1 other tag(s) under ctc1 come from PLC Hall A"


def test_a_flat_event_stream_ends_in_an_event_word_after_its_equipment() -> None:
    for tag in ("mes_dc01_downtime", "a30_fil02_scrap", "dc_01_stop_code", "dc-01-reject-reason", "mes_line_a_stops"):
        assert looks_like_event(tag), tag
    for tag in ("dc01_emergency_stop", "dc01_scrap_rate", "dc01_stop_count", "conveyor_stop", "dc01_reason"):
        assert not looks_like_event(tag), tag
