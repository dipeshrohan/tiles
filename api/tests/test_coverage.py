"""Line coverage (T7.01): what Tiles watches on each machine of a place, and what is missing."""

import json
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient
from test_agents import ENG, VIEWER, api, site  # noqa: F401 - api and site are fixtures
from test_performance import send, signal_id

from tiles_api import coverage
from tiles_api.ontology import Graph, empty_graph
from tiles_api.sample_plant import templates

PLANTS = Path(__file__).resolve().parents[2] / "data" / "sample-plants"

NODES = [
    ("site", "Site", "Plant", {}),
    ("line-a", "Line", "Line A", {}),
    ("m1", "Machine", "Press 1", {"asset": "P-1"}),  # the MES knows it as P-1
    ("m2", "Machine", "Press 2", {}),
    ("m3", "Machine", "Press 3", {}),
    ("m4", "Machine", "Spare press", {}),  # not on the line
    ("plc1", "PLC", "PLC 1", {}),
    ("plc2", "PLC", "PLC 2", {}),
    ("s1", "Signal", "Press 1 force", {}),
    ("s2", "Signal", "Press 1 temperature", {}),
    ("s3", "Signal", "Press 2 force", {}),
]
EDGES = [
    ("site", "contains", "line-a"),
    ("line-a", "contains", "m1"),
    ("line-a", "contains", "m2"),
    ("line-a", "contains", "m3"),
    ("m1", "controlledBy", "plc1"),
    ("m2", "controlledBy", "plc2"),
    ("plc1", "emits", "s1"),
    ("plc1", "emits", "s2"),
    ("plc2", "emits", "s3"),
]


def plant(api: TestClient, site: str) -> None:  # noqa: F811
    ops: list[dict[str, Any]] = [
        {"kind": "addNode", "node": {"id": i, "type": t, "label": label, "props": props}}
        for i, t, label, props in NODES
    ]
    ops += [{"kind": "addEdge", "edge": {"id": f"{a}-{r}-{b}", "from": a, "rel": r, "to": b}} for a, r, b in EDGES]
    assert api.post(f"/sites/{site}/ontology/staged/batch", json=ops, headers=ENG).status_code == 201
    assert api.post(f"/sites/{site}/ontology/commits", json={"message": "Line A"}, headers=ENG).status_code in (
        200,
        201,
    )
    at = datetime.now(UTC).replace(microsecond=0) - timedelta(hours=1)
    send(
        api,
        site,
        [
            {"signal": "p1.force", "at": at.isoformat(), "value": 10},
            {"signal": "p2.force", "at": at.isoformat(), "value": 11},
            {"signal": "mes.p1.downtime", "at": at.isoformat(), "value": "DT-1"},
            {"signal": "mes.p2.scrap", "at": at.isoformat(), "value": 1},
            {"signal": "mes.p3.downtime", "at": at.isoformat(), "value": "DT-3"},
        ],
    )
    for tag, change in (
        ("p1.force", {"node_id": "s1"}),
        ("p2.force", {"node_id": "s3"}),
        ("mes.p1.downtime", {"event_kind": "downtime", "asset": "P-1"}),
        ("mes.p2.scrap", {"event_kind": "scrap", "asset": "Press 2"}),  # its label: no asset property
        ("mes.p3.downtime", {"event_kind": "downtime", "asset": "press 3"}),  # not its name as written
    ):
        res = api.patch(f"/sites/{site}/signals/{signal_id(api, site, tag)}", json=change, headers=ENG)
        assert res.status_code == 200, res.text
    res = api.post(
        f"/sites/{site}/detectors",
        json={"name": "p1-force", "signal_id": signal_id(api, site, "p1.force")},
        headers=ENG,
    )
    assert res.status_code == 201, res.text


def get(api: TestClient, site: str, status: int = 200, **query: str) -> Any:  # noqa: F811
    res = api.get(f"/sites/{site}/coverage", params=query, headers=VIEWER)
    assert res.status_code == status, res.text
    return res.json()


def test_each_machine_of_a_line_shows_what_is_watched_and_what_is_missing(
    api: TestClient,  # noqa: F811
    site: str,  # noqa: F811
) -> None:
    plant(api, site)
    out = get(api, site, place="line-a")
    by = {m["id"]: m for m in out["machines"]}
    assert [m["label"] for m in out["machines"]] == ["Press 1", "Press 2", "Press 3"]  # not the spare press
    p1, p2, p3 = by["m1"], by["m2"], by["m3"]
    assert (p1["asset"], p1["signal_nodes"], p1["signals"], p1["detectors"], p1["models"]) == ("P-1", 2, 1, 1, 0)
    assert p1["event_streams"] == [{"tag": "mes.p1.downtime", "kind": "downtime"}]
    assert p1["missing"] == []
    # A signal linked, no detector; its scrap matched by its label.
    assert (p2["asset"], p2["signals"], p2["detectors"]) == ("Press 2", 1, 0)
    assert p2["event_streams"] == [{"tag": "mes.p2.scrap", "kind": "scrap"}]
    assert p2["missing"] == ["detector"]
    # No PLC and no signal nodes: everything to do.
    assert p3["missing"] == ["signal_nodes", "event_stream"]
    assert out["totals"] == {"machines": 3, "covered": 1, "with_signals": 2, "with_detectors": 1, "with_events": 2}


def test_a_detector_on_a_models_output_counts_for_the_machine_its_asset_names(
    api: TestClient,  # noqa: F811
    site: str,  # noqa: F811
) -> None:
    """#654: a model's output has no Signal node, so its detector is matched by asset, as its warnings are."""
    plant(api, site)
    at = datetime.now(UTC).replace(microsecond=0) - timedelta(hours=1)
    outputs = ("p2-cooling.over", "p2-heater.excess", "p3-cooling.over", "p1-cooling.over")
    send(api, site, [{"signal": tag, "at": at.isoformat(), "value": 1} for tag in outputs])
    made = {}
    for name, tag, asset in (
        ("p2-cooling", "p2-cooling.over", "Press 2"),
        ("p2-stopped", "p2-cooling.over", "Press 2"),
        ("p2-heater", "p2-heater.excess", None),  # its signal says the asset
        ("p3-cooling", "p3-cooling.over", "press 3"),  # not its name as written
        ("p1-cooling", "p1-cooling.over", "P-1"),
        ("p1-own", "p1.force", "P-1"),  # on its linked tag and by its asset: once
    ):
        body = {"name": name, "signal_id": signal_id(api, site, tag), "asset": asset}
        res = api.post(f"/sites/{site}/detectors", json=body, headers=ENG)
        assert res.status_code == 201, res.text
        made[name] = res.json()["id"]
    heater = signal_id(api, site, "p2-heater.excess")
    assert api.patch(f"/sites/{site}/signals/{heater}", json={"asset": "Press 2"}, headers=ENG).status_code == 200
    assert api.delete(f"/sites/{site}/detectors/{made['p2-stopped']}", headers=ENG).status_code == 204
    by = {m["id"]: m for m in get(api, site)["machines"]}
    # Press 1: the plant's own on its linked tag, p1-own and p1-cooling. Press 2: cooling and heater.
    assert {m: by[m]["detectors"] for m in by} == {"m1": 3, "m2": 2, "m3": 0, "m4": 0}
    assert by["m2"]["missing"] == []


def test_the_whole_site_a_machine_and_a_place_that_isnt(api: TestClient, site: str) -> None:  # noqa: F811
    plant(api, site)
    assert [m["id"] for m in get(api, site)["machines"]] == ["m1", "m2", "m3", "m4"]
    assert [m["id"] for m in get(api, site, place="m2")["machines"]] == ["m2"]
    assert get(api, site, 404, place="s1")["code"] == "coverage.no_place"  # a signal isn't a place
    assert get(api, site, 404, place="nowhere")["code"] == "coverage.no_place"


def test_signal_nodes_unlinked_and_contained() -> None:
    g = empty_graph()
    g["nodes"]["m"] = {"id": "m", "type": "Machine", "label": "M", "props": {}}
    g["nodes"]["s"] = {"id": "s", "type": "Signal", "label": "S", "props": {}}
    g["edges"]["e"] = {"id": "e", "from": "m", "rel": "contains", "to": "s"}
    assert coverage.signal_nodes(coverage.Index(g), "m") == ["s"]  # a signal the machine contains itself counts
    row = {"signal_nodes": 1, "signals": 0, "detectors": 0, "event_streams": []}
    assert coverage.missing(row) == ["linked_tags", "event_stream"]


def shared_plc() -> Graph:
    """A die-casting cell's PLC: the machine, its holding furnace and vacuum unit (#540), and a
    press on a PLC of its own whose label names the furnace."""
    g = empty_graph()
    cell: list[tuple[str, str, str, dict[str, str | int | float | bool]]] = [
        ("dc", "Machine", "DC-01 die-casting machine", {"asset": "DC-01"}),
        ("hf", "Machine", "Holding furnace HF-01", {"asset": "HF-01"}),
        ("vu", "Machine", "Vacuum unit VU-01", {"asset": "VU-01"}),
        ("press", "Machine", "Trim press", {}),
        ("plc", "PLC", "PLC DC-01", {}),
        ("plc2", "PLC", "PLC trim", {}),
        ("speed", "Signal", "DC-01 shot speed", {}),
        ("power", "Signal", "HF-01 heater power", {"measure": "power"}),
        ("cell", "Signal", "Cell air temperature", {}),  # names none of the PLC's machines
        ("trim", "Signal", "Trim force after HF-01", {}),  # on a PLC of its own
    ]
    for i, t, label, props in cell:
        g["nodes"][i] = {"id": i, "type": t, "label": label, "props": props}
    for a, r, b in (
        ("dc", "controlledBy", "plc"),
        ("hf", "controlledBy", "plc"),
        ("vu", "controlledBy", "plc"),
        ("press", "controlledBy", "plc2"),
        ("plc", "emits", "speed"),
        ("plc", "emits", "power"),
        ("plc", "emits", "cell"),
        ("plc2", "emits", "trim"),
    ):
        g["edges"][f"{a}-{r}-{b}"] = {"id": f"{a}-{r}-{b}", "from": a, "rel": r, "to": b}
    return g


def test_a_machine_on_a_shared_plc_has_only_its_own_signals() -> None:
    g = shared_plc()
    index = coverage.Index(g)
    assert coverage.signal_nodes(index, "dc") == ["cell", "speed"]  # not HF-01's heater
    assert coverage.signal_nodes(index, "hf") == ["cell", "power"]
    assert coverage.signal_nodes(index, "vu") == ["cell"]  # one naming no machine stays with each
    assert coverage.signal_nodes(index, "press") == ["trim"]  # a PLC of its own: all of it, whatever it names
    # The owner of a signal several machines have is its catalogue tag's asset, else the first.
    assert coverage.owner(g, ["dc", "hf", "vu"], " VU-01 ") == "vu"
    assert coverage.owner(g, ["dc", "hf", "vu"], "MX-01") == "dc"
    assert coverage.owner(g, ["dc", "hf"], None) == "dc"
    assert coverage.owner(g, [], "DC-01") is None


def test_an_asset_names_a_signal_only_as_a_whole_token() -> None:
    g = empty_graph()
    g["nodes"]["plc"] = {"id": "plc", "type": "PLC", "label": "Assembly PLC", "props": {}}
    for i, asset in (("m1", "ST-1"), ("m10", "ST-10")):
        g["nodes"][i] = {"id": i, "type": "Machine", "label": f"Stacker {asset}", "props": {"asset": asset}}
        g["nodes"][f"s{i}"] = {"id": f"s{i}", "type": "Signal", "label": f"{asset} tension", "props": {}}
        g["edges"][f"c{i}"] = {"id": f"c{i}", "from": i, "rel": "controlledBy", "to": "plc"}
        g["edges"][f"e{i}"] = {"id": f"e{i}", "from": "plc", "rel": "emits", "to": f"s{i}"}
    index = coverage.Index(g)
    assert coverage.signal_nodes(index, "m1") == ["sm1"]  # "ST-10 tension" doesn't name ST-1
    assert coverage.signal_nodes(index, "m10") == ["sm10"]
    assert coverage.names(index, "m1", "st-1 TENSION")  # case doesn't matter


@pytest.mark.parametrize("plant", ["die-casting", "battery", "graphene", "biologics"])
def test_no_machine_of_a_sample_plant_has_a_signal_naming_only_another_on_its_plc(plant: str) -> None:
    # Guard for #540 on the real plant models: every one of them has PLCs shared by several machines.
    g = templates.graph(PLANTS / plant)
    index = coverage.Index(g)
    shared = {p: ms for p, ms in index.controls.items() if len(ms) > 1}
    assert shared, f"{plant} has no shared PLC any more: this test checks nothing"
    for plc, machines in shared.items():
        for s in index.out(plc, "emits"):
            named = {m for m in machines if coverage.names(index, m, g["nodes"][s]["label"])}
            having = {m for m in machines if s in coverage.signal_nodes(index, m)}
            assert having == (named or set(machines)), (plant, s, sorted(having))


def test_a_shared_plcs_signals_are_credited_to_their_own_machine_everywhere(
    api: TestClient,  # noqa: F811
    site: str,  # noqa: F811
) -> None:
    # #540: coverage (T7.01), detector templates (T7.02), remaining life (T9.01) and the work order
    # drafted from it (T9.02) on a die-casting cell's PLC shared by the machine, its furnace and vacuum unit.
    g = shared_plc()
    g["nodes"]["dc"]["props"]["kind"] = "die-caster"
    ops: list[dict[str, Any]] = [{"kind": "addNode", "node": n} for n in g["nodes"].values()]
    ops += [{"kind": "addEdge", "edge": e} for e in g["edges"].values()]
    ops += [{"kind": "addNode", "node": {"id": "line", "type": "Line", "label": "Line 1", "props": {}}}]
    ops += [
        {"kind": "addEdge", "edge": {"id": f"line-{m}", "from": "line", "rel": "contains", "to": m}}
        for m in ("dc", "hf", "vu")
    ]
    assert api.post(f"/sites/{site}/ontology/staged/batch", json=ops, headers=ENG).status_code == 201
    assert api.post(f"/sites/{site}/ontology/commits", json={"message": "Cell"}, headers=ENG).status_code in (200, 201)
    end = datetime.now(UTC).replace(minute=0, second=0, microsecond=0)
    samples = []
    for h in range(96):  # four days, hourly; the heater rises 2 kW an hour over the last day
        at = (end - timedelta(hours=96 - h)).isoformat()
        samples += [
            {"signal": "dc01.speed", "at": at, "value": 0.3},
            {"signal": "hf01.power", "at": at, "value": 30 + max(0, h - 72) * 2 + (h % 2) * 0.1},
            {"signal": "cell.air", "at": at, "value": 21},
        ]
    send(api, site, samples)
    for tag, change in (
        ("dc01.speed", {"node_id": "speed"}),
        ("hf01.power", {"node_id": "power", "wear_limit": 200, "wear_direction": "up"}),
        # Its label names none of the cell's machines: its catalogue asset says whose it is.
        ("cell.air", {"node_id": "cell", "asset": "VU-01", "wear_limit": 200, "wear_direction": "up"}),
    ):
        res = api.patch(f"/sites/{site}/signals/{signal_id(api, site, tag)}", json=change, headers=ENG)
        assert res.status_code == 200, res.text

    by = {m["id"]: m for m in get(api, site, place="line")["machines"]}
    assert {m: (r["signal_nodes"], r["signals"]) for m, r in by.items()} == {
        "dc": (2, 2),  # its shot speed and the cell's air, not the furnace's heater
        "hf": (2, 2),
        "vu": (1, 1),
    }

    t = api.post(
        f"/sites/{site}/detector-templates",
        json={"name": "dc-power", "machine_kind": "die-caster", "measure": "power", "grid": {"window": [20]}},
        headers=ENG,
    )
    assert t.status_code == 201, t.text
    res = api.post(f"/sites/{site}/detector-templates/{t.json()['id']}/apply", json={"place": "line"}, headers=ENG)
    assert res.status_code == 200, res.text
    assert [(m["machine"], m["result"]) for m in res.json()["machines"]] == [("dc", "no_signal")]  # not HF-01's

    life = api.get(f"/sites/{site}/remaining-life", params={"place": "line"}, headers=VIEWER).json()
    assert sorted((c["tag"], c["machine"], c["machine_label"]) for c in life["components"]) == [
        ("cell.air", "vu", "Vacuum unit VU-01"),  # not DC-01, the first machine that has it
        ("hf01.power", "hf", "Holding furnace HF-01"),
    ]
    for tag, asset in (("hf01.power", "HF-01"), ("cell.air", "VU-01")):
        order = api.post(
            f"/sites/{site}/work-orders",
            json={"source": "remaining_life", "signal_id": signal_id(api, site, tag), "title": "Replace it"},
            headers=ENG,
        )
        assert order.status_code == 201, order.text
        assert order.json()["asset"] == asset


SHARED_PLC = json.loads((Path(__file__).resolve().parents[2] / "test" / "fixtures" / "shared-plc.json").read_text())


def test_shared_plc_parity_with_the_browser() -> None:
    """The browser's js/lib/machine-signals.ts (Plant and Shopfloor, #565) and coverage give a shared
    PLC's signals to the same machines, and place each on the same one (test/fixtures/shared-plc.json,
    made by test/shared-plc-parity.test.js)."""
    graph: Graph = SHARED_PLC["graph"]
    index = coverage.Index(graph)
    machines = coverage.machines_under(index, None)
    assert {m: coverage.signal_nodes(index, m) for m in machines} == SHARED_PLC["signal_nodes"]
    claims = {s: [m for m in machines if s in coverage.signal_nodes(index, m)] for s in SHARED_PLC["claimants"]}
    assert claims == SHARED_PLC["claimants"]
    for case in SHARED_PLC["owner"]:
        placed = coverage.owner(graph, claims[case["signal"]], case["asset"])
        assert placed == case["machine"], case
    for case in SHARED_PLC["watched"]:  # a detector on the node, on the asset (#654)
        watching = coverage.Watching([{"id": 1, "node_id": case["node"], "on_asset": case["asset"]}])
        on = [m for m in machines if watching.of(graph, m, coverage.signal_nodes(index, m))]
        assert sorted(on) == case["machines"], case


def test_a_blank_asset_is_none() -> None:
    """Blank is no asset (the browser's ownerOf too): it doesn't pick a machine whose asset is blank
    (its label empty), however the machines are ordered."""
    graph: Graph = {
        "nodes": {
            "m-x": {"id": "m-x", "type": "Machine", "label": "Press", "props": {}},
            "m-blank": {"id": "m-blank", "type": "Machine", "label": "", "props": {"asset": "  "}},
        },
        "edges": {},
    }
    assert coverage.asset_of(graph, "m-blank") == ""
    for blank in ("", "  ", None):
        assert coverage.owner(graph, ["m-x", "m-blank"], blank) == "m-x"
    assert coverage.owner(graph, ["m-x", "m-blank"], "Press") == "m-x"
