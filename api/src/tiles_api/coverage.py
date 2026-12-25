"""Line coverage (T7.01): for each machine at or under a place of the ontology, what Tiles watches
and what is missing.

A machine's signals are the Signal nodes its PLCs emit (Machine controlledBy PLC emits Signal) and
those it contains itself, as the Plant and Shopfloor pages find them (js/lib/machine-signals.ts, the
same rule, kept alike by test/fixtures/shared-plc.json, #565). A PLC that controls several
machines emits all their signals (a die-casting cell's PLC: the machine, its holding furnace and
vacuum unit), so of a shared PLC's signals a machine has those whose label names its asset as a
whole token (`names`: "HF-01 heater power" is HF-01's, not DC-01's; ST-1 isn't in "ST-10 tension"),
and those whose label names none of the PLC's machines, which stay with each of them (#540; the rule
detector templates pick by, T13.02). A signal node counts once
a catalogue tag is linked to it (signals.node_id). Its detectors are the enabled ones on
those tags, and those whose asset (their own, else their signal's: ON_ASSET) is the machine's, such as
one on a model's output, which has no Signal node (`Watching`; the Shopfloor's "Not watched" is the
same rule, js/lib/machine-signals.ts `watchedBy`, #654). Its model bindings are the enabled ones on
those tags. Its event streams are the catalogue's event signals (downtime, scrap, other)
whose asset is the machine's: the node's `asset` property when it has one, else its label, exactly
as written, the way Warning performance matches events to detectors' assets.

What is missing, in the order it must be done: a signal node or a linked tag, then a detector, then
an event stream (without which its warnings can't be scored).
"""

import re
import uuid
from collections.abc import Iterable, Mapping
from typing import Any

from tiles_api import ontology_store
from tiles_api.ontology import Graph
from tiles_api.store import Conn

PLACES = ("Enterprise", "Site", "Workcenter", "Line", "Cell", "Machine")  # js/lib/ontology.ts HIERARCHY


# In SQL, the machine a detector (d, on the signal g) is on, as the MES names it: its asset, else its
# signal's. Its warnings are on that machine too (api_warnings.py).
ON_ASSET = "COALESCE(d.asset, g.asset)"


class NoPlace(LookupError):
    """The place named isn't a place of the committed ontology."""


class Index:
    """The graph's relationships, read once: each node's targets by relationship, and the places
    that contain each node (in the graph's order), so a large plant isn't scanned per node."""

    def __init__(self, graph: Graph) -> None:
        self.graph = graph
        self.outs: dict[tuple[str, str], list[str]] = {}
        self.containers: dict[str, list[str]] = {}
        self.controls: dict[str, list[str]] = {}  # a PLC's machines
        self.patterns: dict[str, re.Pattern[str]] = {}
        for e in graph["edges"].values():
            if e["to"] not in graph["nodes"]:
                continue
            self.outs.setdefault((e["from"], e["rel"]), []).append(e["to"])
            if e["rel"] == "controlledBy" and e["from"] in graph["nodes"]:
                self.controls.setdefault(e["to"], []).append(e["from"])
            if e["rel"] == "contains" and self.is_place(e["from"]):
                self.containers.setdefault(e["to"], []).append(e["from"])

    def out(self, node: str, rel: str) -> list[str]:
        return self.outs.get((node, rel), [])

    def is_place(self, node: str) -> bool:
        found = self.graph["nodes"].get(node)
        return found is not None and found["type"] in PLACES

    def parent_place(self, node: str) -> str | None:
        """The first place that contains it, as js/lib/plant.ts parentPlace takes it."""
        return next(iter(self.containers.get(node, [])), None)


def machines_under(index: Index, place: str | None) -> list[str]:
    """Every machine at or under `place` (every machine of the site without one), by name."""
    nodes = index.graph["nodes"]
    found: list[str] = []
    if place is None:
        found = [n for n, node in nodes.items() if node["type"] == "Machine"]
    else:
        if not index.is_place(place):
            raise NoPlace(place)
        seen: set[str] = set()
        stack = [place]
        while stack:
            at = stack.pop()
            if at in seen:
                continue
            seen.add(at)
            if nodes[at]["type"] == "Machine":
                found.append(at)
            stack += [c for c in index.out(at, "contains") if index.is_place(c) and index.parent_place(c) == at]
    return sorted(found, key=lambda n: (nodes[n]["label"].lower(), n))


def names(index: Index, machine: str, label: str) -> bool:
    """Whether `label` names the machine's asset as a whole token (bounded by what isn't a letter or
    digit, ignoring case): "HF-01 heater power" names HF-01; "ST-10 tension" doesn't name ST-1.
    Case is ignored with lower(), as the browser's toLowerCase() does (js/lib/machine-signals.ts),
    not casefold(): "STRASSE-1" doesn't name Straße-1 on either side."""
    pattern = index.patterns.get(machine)
    if pattern is None:
        asset = re.escape(asset_of(index.graph, machine).lower())
        pattern = index.patterns[machine] = re.compile(rf"(?<![0-9a-z]){asset}(?![0-9a-z])")
    return pattern.search(label.lower()) is not None


def signal_nodes(index: Index, machine: str) -> list[str]:
    """The machine's Signal nodes: those it contains itself, and those its PLCs emit; of a PLC that
    controls other machines too, those whose label names this machine's asset or none of theirs."""
    nodes = index.graph["nodes"]
    found = [c for c in index.out(machine, "contains") if nodes[c]["type"] == "Signal"]
    for plc in index.out(machine, "controlledBy"):
        sharing = [m for m in dict.fromkeys(index.controls.get(plc, [])) if nodes[m]["type"] == "Machine"]
        for s in index.out(plc, "emits"):
            if nodes[s]["type"] != "Signal":
                continue
            if len(sharing) > 1:
                named = [m for m in sharing if names(index, m, nodes[s]["label"])]
                if named and machine not in named:
                    continue  # another machine's
            found.append(s)
    return sorted(set(found))


def owner(graph: Graph, machines: list[str], asset: str | None) -> str | None:
    """Of the machines that have a Signal node (several when its label names none of its shared
    PLC's machines), the one whose asset is its catalogue tag's `asset`, else the first. A blank asset
    is none."""
    wanted = asset.strip() if asset else ""
    return next((m for m in machines if wanted and asset_of(graph, m) == wanted), next(iter(machines), None))


def asset_of(graph: Graph, machine: str) -> str:
    """The name the MES knows the machine by: its `asset` property, else its label."""
    node = graph["nodes"][machine]
    asset = node["props"].get("asset")
    return str(asset).strip() if isinstance(asset, str) and asset.strip() else node["label"]


class Watching:
    """Which detectors watch a machine: those on one of its Signal nodes, and those on its asset."""

    def __init__(self, detectors: Iterable[Mapping[str, Any]]) -> None:
        self.by_node: dict[str, set[Any]] = {}
        self.by_asset: dict[str, set[Any]] = {}
        for d in detectors:
            if d["node_id"]:
                self.by_node.setdefault(d["node_id"], set()).add(d["id"])
            if d["on_asset"] and d["on_asset"].strip():
                self.by_asset.setdefault(d["on_asset"].strip(), set()).add(d["id"])

    def of(self, graph: Graph, machine: str, nodes: Iterable[str]) -> set[Any]:
        on = [self.by_node.get(n, set()) for n in nodes]
        return set().union(self.by_asset.get(asset_of(graph, machine), set()), *on)


def report(conn: Conn, site_id: uuid.UUID, place: str | None) -> dict[str, Any]:
    """The coverage of every machine at or under `place`, and the totals."""
    graph = ontology_store.load_head(conn, site_id)
    index = Index(graph)
    machines = machines_under(index, place)
    nodes = {m: signal_nodes(index, m) for m in machines}
    every = sorted({n for ns in nodes.values() for n in ns})
    linked = {
        r["node_id"]: r
        for r in conn.execute(
            "SELECT id, tag, node_id FROM signals WHERE site_id = %s AND node_id = ANY(%s)", [site_id, every]
        ).fetchall()
    }
    watching = Watching(
        conn.execute(
            f"SELECT d.id, g.node_id, {ON_ASSET} AS on_asset"  # noqa: S608 - a constant
            " FROM detectors d JOIN signals g ON g.id = d.signal_id WHERE d.site_id = %s AND d.enabled",
            [site_id],
        ).fetchall()
    )
    bindings = conn.execute(
        "SELECT id, inputs FROM model_bindings WHERE site_id = %s AND enabled", [site_id]
    ).fetchall()
    events = conn.execute(
        "SELECT tag, event_kind, asset FROM signals"
        " WHERE site_id = %s AND event_kind IS NOT NULL AND asset IS NOT NULL ORDER BY tag",
        [site_id],
    ).fetchall()
    rows = []
    for m in machines:
        mine = [linked[n] for n in nodes[m] if n in linked]
        tag_ids = {r["id"] for r in mine}
        asset = asset_of(graph, m)
        streams = [{"tag": e["tag"], "kind": e["event_kind"]} for e in events if e["asset"] == asset]
        models = sum(1 for b in bindings if tag_ids & {_uuid(v) for v in b["inputs"].values()})
        row = {
            "id": m,
            "label": graph["nodes"][m]["label"],
            "asset": asset,
            "signal_nodes": len(nodes[m]),
            "signals": len(mine),
            "detectors": len(watching.of(graph, m, nodes[m])),
            "models": models,
            "event_streams": streams,
        }
        row["missing"] = missing(row)
        rows.append(row)
    return {
        "place": place,
        "machines": rows,
        "totals": {
            "machines": len(rows),
            "covered": sum(1 for r in rows if not r["missing"]),
            "with_signals": sum(1 for r in rows if r["signals"]),
            "with_detectors": sum(1 for r in rows if r["detectors"]),
            "with_events": sum(1 for r in rows if r["event_streams"]),
        },
    }


def missing(row: dict[str, Any]) -> list[str]:
    """What a machine still needs, in the order to do it."""
    out = []
    if not row["signal_nodes"]:
        out.append("signal_nodes")  # no Signal node under its PLCs in the ontology
    elif not row["signals"]:
        out.append("linked_tags")  # Signal nodes, but no catalogue tag linked to them
    if row["signals"] and not row["detectors"]:
        out.append("detector")
    if not row["event_streams"]:
        out.append("event_stream")
    return out


def _uuid(value: Any) -> uuid.UUID | None:
    try:
        return uuid.UUID(str(value))
    except ValueError:
        return None
