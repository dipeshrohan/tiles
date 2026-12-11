"""Detector templates keyed on kind, measure and unit (T13.02): which Signal node a template watches."""

from tiles_api import coverage
from tiles_api.api_detector_templates import watched
from tiles_api.ontology import Graph, empty_graph


def graph() -> Graph:
    g = empty_graph()
    g["nodes"]["m"] = {"id": "m", "type": "Machine", "label": "Seal", "props": {"kind": "bioreactor"}}
    nodes: dict[str, tuple[str, dict[str, str | int | float | bool]]] = {
        "a": ("Seal leak rate", {"measure": "leak rate", "unit": "mL/h"}),
        "b": ("Seal leak rate, lab", {"measure": "leak rate", "unit": "µbar·L/s"}),
        "c": ("Leak rate, catalogue's unit", {"measure": "leak rate"}),
    }
    for i, (label, props) in nodes.items():
        g["nodes"][i] = {"id": i, "type": "Signal", "label": label, "props": props}
        g["edges"][f"e{i}"] = {"id": f"e{i}", "from": "m", "rel": "contains", "to": i}
    return g


def test_without_a_unit_the_first_signal_of_the_measure_is_watched() -> None:
    g = graph()
    assert watched(g, coverage.Index(g), "m", "leak rate") == "a"


def test_a_unit_picks_the_signal_in_it_by_its_node_else_its_catalogue_tag() -> None:
    g = graph()
    index = coverage.Index(g)
    assert watched(g, index, "m", "leak rate", "µbar·L/s") == "b"
    assert watched(g, index, "m", "Leak Rate", " mL/h ") == "a"  # the measure's case and spaces don't matter
    assert watched(g, index, "m", "leak rate", "kPa", {"c": "kPa"}) == "c"  # the node has none: its tag's
    assert watched(g, index, "m", "leak rate", "ml/h") is None  # a unit's case does: mS isn't ms
    assert watched(g, index, "m", "leak rate", "kPa") is None


def test_of_signals_on_a_shared_plc_the_one_naming_the_machine_is_watched() -> None:
    # The battery plant's assembly PLC controls both stackers and emits both tensions.
    g = empty_graph()
    g["nodes"]["plc"] = {"id": "plc", "type": "PLC", "label": "Assembly PLC", "props": {}}
    for i, asset in (("st1", "ST-01"), ("st2", "ST-02")):
        g["nodes"][i] = {"id": i, "type": "Machine", "label": f"Stacker {asset}", "props": {"asset": asset}}
        g["edges"][f"c{i}"] = {"id": f"c{i}", "from": i, "rel": "controlledBy", "to": "plc"}
        sig = f"sig-{i}"
        g["nodes"][sig] = {
            "id": sig,
            "type": "Signal",
            "label": f"{asset} separator tension",
            "props": {"measure": "tension"},
        }
        g["edges"][f"e{i}"] = {"id": f"e{i}", "from": "plc", "rel": "emits", "to": sig}
    index = coverage.Index(g)
    assert watched(g, index, "st1", "tension") == "sig-st1"
    assert watched(g, index, "st2", "tension") == "sig-st2"


def test_an_asset_is_matched_as_a_whole_token_not_inside_a_longer_one() -> None:
    # QA 1's repro: ST-1 and ST-10 on one PLC; "ST-1" is inside "ST-10 ...", and a-sig sorts first.
    g = empty_graph()
    g["nodes"]["plc"] = {"id": "plc", "type": "PLC", "label": "Assembly PLC", "props": {}}
    for i, asset, sig in (("m1", "ST-1", "z-sig"), ("m10", "ST-10", "a-sig")):
        g["nodes"][i] = {"id": i, "type": "Machine", "label": f"Stacker {asset}", "props": {"asset": asset}}
        g["edges"][f"c{i}"] = {"id": f"c{i}", "from": i, "rel": "controlledBy", "to": "plc"}
        g["nodes"][sig] = {
            "id": sig,
            "type": "Signal",
            "label": f"{asset} separator tension",
            "props": {"measure": "tension"},
        }
        g["edges"][f"e{i}"] = {"id": f"e{i}", "from": "plc", "rel": "emits", "to": sig}
    index = coverage.Index(g)
    assert watched(g, index, "m1", "tension") == "z-sig"
    assert watched(g, index, "m10", "tension") == "a-sig"
