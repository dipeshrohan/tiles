"""Agentic ingestion's score (T2.11) on the four sample plants, by the stand-in audit's method.

    uv run python tests/suggestion_score.py [--misses] [--no-units] [--flat-names] [plant ...]

There is no partner's tag list yet, so the plants stand in for it: each plant's tags (`plant/tags.csv`) go
through `suggest.py` against its own plant model (`plant/ontology.json`) with part of the answer taken out.
A suggestion counts as accepted when it links the Signal node the model has for the tag, or creates a node
under the PLC the model has, with the tag's unit. The rest are not. Scenarios:

- **link**: every Signal node is there without its `tag` property, and no tag is mapped;
- **create**: a quarter of the tags at a time lose their nodes; the others are mapped;
- **new machine**: one equipment prefix at a time loses its nodes, so it has no mapped sibling tag;
- **new site**: no Signal node at all and nothing mapped, only the machines and PLCs.

The tags asked about are those the queue offers (`to_map`), so an event stream offered would count as wrong.
`test_suggest_plants.py` fails when any plant is under 70% in any scenario.

Units are compared letter for letter, stricter than the data-quality check, which knows other spellings.
`--flat-names` writes each tag without separators (`ctc1_web_speed`) and is held to the bar too. `--no-units`
asks as for tags whose source states no unit, before anyone has set it: that one is reported, not held to
the bar, as a new node's unit can't be known from a name (docs/audits/suggestions-2026-12.md).
"""

import argparse
import copy
import csv
import json
from collections import defaultdict
from collections.abc import Callable, Iterable
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from tiles_api import ontology as o
from tiles_api.suggest import Suggester, Suggestion, prefix, to_map

PLANTS_DIR = Path(__file__).resolve().parents[2] / "data" / "sample-plants"
PLANTS = ("die-casting", "battery", "graphene", "biologics")
SCENARIOS = ("link", "create", "new machine", "new site")
BAR = 0.7  # the task's done-when


@dataclass
class Score:
    right: int
    misses: list[tuple[str, Suggestion]]  # why it is wrong, and the suggestion

    @property
    def total(self) -> int:
        return self.right + len(self.misses)

    @property
    def share(self) -> float:
        return self.right / self.total


class Plant:
    def __init__(self, name: str, units: bool = True, flat: bool = False) -> None:
        raw = json.loads((PLANTS_DIR / name / "plant" / "ontology.json").read_text())
        self.nodes: dict[str, o.Node] = {n["id"]: n for n in raw["nodes"]}
        self.edges: dict[str, o.Edge] = {}
        for e in raw["edges"]:
            eid = e.get("id") or f"{e['from']}-{e['rel']}-{e['to']}"
            self.edges[eid] = {"id": eid, "from": e["from"], "rel": e["rel"], "to": e["to"]}

        def written(tag: str) -> str:
            return tag.replace(".", "_") if flat else tag

        # The answers: each tag's node, and the PLC that emits it.
        self.answer = {written(str(n["props"]["tag"])): n for n in self.nodes.values() if n["type"] == "Signal"}
        self.emitter = {e["to"]: e["from"] for e in self.edges.values() if e["rel"] == "emits"}
        with (PLANTS_DIR / name / "plant" / "tags.csv").open(encoding="utf-8", newline="") as f:
            rows = list(csv.DictReader(f))
        # As the signals are before anyone has set an event kind.
        signals: list[dict[str, Any]] = [
            {
                "tag": written(r["tag"]),
                "unit": (r["unit"] or None) if units else None,
                "event_kind": None,
                "source": "x",
            }
            for r in rows
        ]
        self.tags = [s for s in signals if to_map(s)]
        self.readings = {written(r["tag"]) for r in rows if r["kind"] != "event"}

    def graph(self, without: Iterable[str] = ()) -> o.Graph:
        """The plant model less the Signal nodes of some tags."""
        gone = {self.answer[t]["id"] for t in without if t in self.answer}
        return {
            "nodes": {i: copy.deepcopy(n) for i, n in self.nodes.items() if i not in gone},
            "edges": {i: e for i, e in self.edges.items() if e["from"] not in gone and e["to"] not in gone},
        }

    def ask(self, graph: o.Graph, asked: list[dict[str, Any]], mapped: list[dict[str, Any]]) -> list[Suggestion]:
        unmapped = [{**s, "id": s["tag"], "node_id": None} for s in asked]
        known = [{**s, "id": s["tag"], "node_id": self.answer[s["tag"]]["id"]} for s in mapped]
        return Suggester(graph, known + unmapped).all(unmapped)

    def problem(self, s: Suggestion, kind: str) -> str | None:
        """Why a suggestion would not be accepted, or None when it would."""
        node = self.answer.get(s.tag)
        if node is None:
            return "not a reading"
        if s.kind != kind:
            return f"a {s.kind}, not a {kind}"
        if s.kind == "link":
            return None if s.node_id == node["id"] else f"wrong node, not {node['label']}"
        emits = [op["edge"]["from"] for op in s.ops[1:] if op["edge"]["rel"] == "emits"]
        right = self.emitter[node["id"]]
        if emits != [right]:
            return f"{'wrong' if emits else 'no'} PLC, not {self.nodes[right]['label']}"
        unit, want = s.ops[0]["node"]["props"].get("unit"), node["props"].get("unit")
        return None if unit == want else f"{'wrong' if unit else 'no'} unit, not {want}"

    def score(self, scenario: str) -> Score:
        if scenario == "link":
            graph = self.graph()
            for n in graph["nodes"].values():
                n["props"].pop("tag", None)
            return self._judge("link", self.ask(graph, self.tags, []))
        # How the tags are held out together: by quarter, by equipment prefix, or all at once.
        group: dict[str, Callable[[int, str], object]] = {
            "create": lambda i, tag: i % 4,
            "new machine": lambda i, tag: prefix(tag),
            "new site": lambda i, tag: 0,
        }
        groups: dict[object, list[dict[str, Any]]] = defaultdict(list)
        for i, s in enumerate(self.tags):
            groups[group[scenario](i, s["tag"])].append(s)
        got: list[Suggestion] = []
        for held in groups.values():
            rest = [s for s in self.tags if s not in held and s["tag"] in self.answer]
            got += self.ask(self.graph(without=[s["tag"] for s in held]), held, rest)
        return self._judge("create", got)

    def _judge(self, kind: str, suggestions: list[Suggestion]) -> Score:
        misses = [(why, s) for s in suggestions if (why := self.problem(s, kind))]
        return Score(len(suggestions) - len(misses), misses)


def unseen(units: bool = True) -> tuple[Score, Score]:
    """The unseen tag list (a dairy, fixtures/suggestions-unseen.json) on a new site: its readings that get the
    right PLC and unit, and its event streams that are left out of the queue."""
    data = json.loads((Path(__file__).parent / "fixtures" / "suggestions-unseen.json").read_text())
    edges: dict[str, o.Edge] = {}
    for e in data["graph"]["edges"]:
        eid = f"{e['from']}-{e['to']}"
        edges[eid] = {"id": eid, "from": e["from"], "rel": e["rel"], "to": e["to"]}
    graph: o.Graph = {"nodes": {n["id"]: n for n in data["graph"]["nodes"]}, "edges": edges}
    asked = [
        {"id": r["tag"], "tag": r["tag"], "unit": r["unit"] if units else None, "node_id": None}
        for r in data["readings"]
    ]
    got = {s.tag: s for s in Suggester(graph, asked).all(asked)}
    readings = Score(0, [])
    for r in data["readings"]:
        s = got[r["tag"]]
        emits = [op["edge"]["from"] for op in s.ops[1:]]
        if emits != [r["plc"]]:
            readings.misses.append((f"{'wrong' if emits else 'no'} PLC, not {r['plc']}", s))
        elif s.ops[0]["node"]["props"].get("unit") != r["unit"]:
            readings.misses.append((f"no or wrong unit, not {r['unit']}", s))
        else:
            readings.right += 1
    events = Score(0, [])
    for tag in data["events"]:
        signal = {"id": tag, "tag": tag, "unit": None, "node_id": None, "event_kind": None, "source": "x"}
        if to_map(signal):
            events.misses.append(("not seen as an event stream", Suggester(graph, [signal]).suggest(signal)))
        else:
            events.right += 1
    return readings, events


def main() -> None:
    parser = argparse.ArgumentParser(description="Score the tag suggestions (T2.11) on the sample plants.")
    parser.add_argument("plants", nargs="*", metavar="plant", help=f"any of {', '.join(PLANTS)} (default: all)")
    parser.add_argument("--misses", action="store_true", help="list each suggestion that isn't right, and why")
    parser.add_argument("--no-units", action="store_true", help="ask without the tags' units")
    parser.add_argument("--flat-names", action="store_true", help="write the tags as ctc1_web_speed")
    args = parser.parse_args()
    if unknown := set(args.plants) - set(PLANTS):
        parser.error(f"no such plant: {', '.join(sorted(unknown))}")
    print("| Plant | Tags | " + " | ".join(SCENARIOS) + " |")
    print("| --- | --: |" + " --: |" * len(SCENARIOS))
    missed: list[str] = []
    for name in args.plants or PLANTS:
        plant = Plant(name, units=not args.no_units, flat=args.flat_names)
        scores = {scenario: plant.score(scenario) for scenario in SCENARIOS}
        print(
            f"| {name} | {len(plant.tags)} | "
            + " | ".join(f"{s.right} ({s.share:.0%})" for s in scores.values())
            + " |"
        )
        for scenario, s in scores.items():
            missed += [
                f"{name}, {scenario}: {g.tag}: {why} ({g.reasons[0] if g.reasons else ''})" for why, g in s.misses
            ]
    if not args.plants and not args.flat_names:
        readings, events = unseen(units=not args.no_units)
        print(
            f"\nUnseen list: readings {readings.right} of {readings.total} ({readings.share:.0%}), "
            f"event streams left out {events.right} of {events.total}"
        )
        for s in (readings, events):
            missed += [f"unseen: {g.tag}: {why} ({g.reasons[0]})" for why, g in s.misses]
    if args.misses:
        print("\n" + "\n".join(missed))


if __name__ == "__main__":
    main()
