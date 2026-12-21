"""Agentic ingestion v1 (T2.11): suggests the ontology node for each unmapped tag.

For a tag that no Signal node is linked to yet, it suggests either

- **link**: an existing Signal node that no tag is linked to, whose name (or its
  `tag` property) matches the tag and whose unit agrees; or
- **create**: a new Signal node for the tag, with a label read from the tag and
  the tag's unit (or a guess, said to be one, where a word such as `temperature`
  nearly settles it), emitted by the PLC the tag most likely comes from. That PLC is the one
  that emits the signals of sibling tags (same prefix, already mapped), or else
  the one controlling the machine the tag names (`press1.temperature` →
  Machine "Press 1" → its PLC). The node carries the tag in its `tag` property,
  so once it is committed the tag links to it in one step.

The equipment part of a tag is what comes before its last `.`, `/` or `:`; in a
flat name (`ctc1_web_speed`), what spells the code of a machine of the site.

Every suggestion has a score (0 to 1) and the reasons behind it, in words, so an
engineer can judge it. Accepting a link sets the signal's node; accepting a
creation stages the node and its relationship for the engineer to commit. The
rules are deterministic and run on the committed graph; no data leaves Tiles.
"""

import re
from collections.abc import Iterable
from dataclasses import dataclass, field
from typing import Any, Literal

from tiles_api import ontology as o
from tiles_api.units import same_unit

LINK_THRESHOLD = 0.5  # below this a link is not suggested; a new node is
# Words that say what kind of node it is, not which one.
GENERIC = {"plc", "machine", "line", "cell", "signal", "the", "of", "and", "unit"}

# Quantity words in tag names → the unit, where the word nearly settles it. It is a guess all the same, and
# shown as one. Most quantities come in several units (a speed in m/s, m/min or rpm; a pressure in bar, mbar
# or kPa): there None, and the suggestion says that the unit has to be set.
QUANTITIES: list[tuple[tuple[str, ...], str | None, str]] = [
    (("temperature", "temp", "tmp"), "°C", "temperature"),
    (("dewpoint", "dew"), "°C", "dew point"),
    (("pressure", "pres", "psr"), None, "pressure"),
    (("force",), None, "force"),
    (("tension",), None, "tension"),
    (("torque",), None, "torque"),
    (("speed", "velocity", "vel"), None, "speed"),
    (("rpm",), "rpm", "rotational speed"),
    (("kw",), "kW", "power"),
    (("kwh",), "kWh", "energy"),
    (("current", "amps", "amp"), None, "current"),
    (("voltage", "volt", "volts"), None, "voltage"),
    (("power",), None, "power"),
    (("energy",), None, "energy"),
    (("flow", "flowrate"), None, "flow"),
    (("level",), None, "level"),
    (("humidity", "rh"), "%RH", "humidity"),
    (("vibration", "vib"), None, "vibration"),
    (("position", "pos", "stroke"), None, "position"),
    (("thickness",), None, "thickness"),
    (("weight", "mass"), None, "weight"),
    (("count", "counter", "cycles", "shots"), "count", "count"),
    (("state", "status", "mode", "alarm", "running"), "state", "state"),
]


def tokens(text: str) -> list[str]:
    """A name as lower-case words and numbers: 'DC02_PlungerVel' → ['dc', '2', 'plunger', 'vel']."""
    spaced = re.sub(r"([a-z])([A-Z])", r"\1 \2", text)  # camelCase
    words = re.findall(r"[a-z]+|\d+", spaced.lower())  # letters and numbers apart: 'oven3temp' → oven, 3, temp
    return [str(int(w)) if w.isdigit() else w for w in words]


def prefix(tag: str) -> str:
    """The equipment part of a tag: what comes before its last separator ('line2/press1.temp' → 'line2/press1')."""
    cut = max(tag.rfind(c) for c in "./:")
    return tag[:cut] if cut > 0 else ""


def flat(tag: str) -> bool:
    """Whether a tag doesn't mark off its equipment part: 'ctc1_web_speed', not 'ctc1.web_speed'."""
    return not any(c in tag for c in "./:")


# The last part of a tag that names an event stream the MES reports (`mes.dc01.downtime`, `.scrap`): its
# readings are codes, so it has no Signal node; the catalogue sets its `event_kind`.
EVENT_WORDS = {"downtime", "stop", "stops", "stoppage", "scrap", "reject", "rejects"}
EVENT_EXTRA = {"code", "codes", "reason", "reasons", "event", "events"}
ANY_EVENT_WORD = re.compile("|".join(sorted(EVENT_WORDS)), re.IGNORECASE)


def looks_like_event(tag: str) -> bool:
    """Whether a tag reads as an event stream: its last part is an event word, with at most 'code' or 'reason'
    ('mes.cvd01.downtime', 'line1/scrap_code'), not a reading that mentions one ('lab.scrap_rate'). A flat name
    has no last part: there the event words must end it, straight after the equipment ('mes_dc01_downtime',
    'dc_01_stop_code'; not 'dc01_emergency_stop')."""
    last = tag[max(tag.rfind("."), tag.rfind("/"), tag.rfind(":")) + 1 :]
    # Most tags name no event word at all: seen without splitting them into words (onboarding asks it of
    # every tag of the site, #572).
    if not ANY_EVENT_WORD.search(last):
        return False
    words = tokens(last)
    if flat(tag):
        k = len(words)
        while k and words[k - 1] in EVENT_WORDS | EVENT_EXTRA:
            k -= 1
        # The word before says it is equipment: it ends in a number, or all of it comes from the MES.
        if k and not (words[k - 1].isdigit() or words[0] == "mes"):
            return False
        words = words[k:]
    return bool(set(words) & EVENT_WORDS) and set(words) <= EVENT_WORDS | EVENT_EXTRA


def reads_as_event(signal: dict[str, Any]) -> bool:
    """Whether a signal waits for its kind: its name reads as an event stream, its kind isn't set, and no one
    has marked it as a sensor (`dc01.emergency.stop` is a reading once marked, whatever its name says)."""
    return signal["event_kind"] is None and not signal.get("sensor") and looks_like_event(signal["tag"])


def to_map(signal: dict[str, Any]) -> bool:
    """Whether a signal is a tag of readings, to map to a Signal node: not an event stream (its kind set, or
    a tag that reads as one while its kind isn't set yet and it isn't marked as a sensor) nor a model's
    derived signal."""
    return (
        signal["event_kind"] is None and not str(signal["source"]).startswith("model:") and not reads_as_event(signal)
    )


CODE = re.compile(r"[a-z][a-z0-9]*(?:-[a-z0-9]+)+", re.IGNORECASE)


def codes(label: str) -> list[str]:
    """The equipment codes in a name: words that start with a letter and join letters and digits with hyphens
    ('Production bioreactor BR-01, 2,000 L' → ['BR-01']; not '5-minute' or '2,000')."""
    found = (m.group() for m in CODE.finditer(label) if m.start() == 0 or not label[m.start() - 1].isalnum())
    return [c for c in found if any(ch.isdigit() for ch in c)]


def code_numbers(label: str) -> set[str]:
    """The numbers of the equipment codes in a name ('DC-05 cycle time, 5-minute average' → {'5'})."""
    return {w for code in codes(label) for w in tokens(code) if w.isdigit()}


def code_key(text: str) -> str:
    """A code however it is separated: 'CT-C1', 'ct_c1' and 'ctc1' → 'ctc1'; 'BR-01' and 'br01' → 'br1'."""
    return "".join(tokens(text))


def flat_prefix(tag: str, known: set[str]) -> str:
    """The equipment part of a flat name: up to the end of the first run of its words that spells a known code,
    the longest one there ('ctc1_web_speed' and 'a10_ct-c1_web_speed' name CT-C1 → 'ctc1', 'a10_ct-c1');
    empty when there is none."""
    words = [(m.start(), m.end()) for m in re.finditer(r"[^_-]+", tag)]
    for i, (start, _) in enumerate(words):
        for _, end in reversed(words[i : i + 4]):
            if code_key(tag[start:end]) in known:
                return tag[:end]
    return ""


def flat_keys(pre: str) -> set[str]:
    """The code keys that end a flat name's equipment part ('a10_ct-c1' → 'a10ctc1', 'ctc1', 'c1')."""
    starts = [m.start() for m in re.finditer(r"[^_-]+", pre)]
    return {k for k in (code_key(pre[i:]) for i in starts) if any(c.isdigit() for c in k)}


def equipment_keys(tag: str) -> set[str]:
    """The code keys of a tag's equipment part, each segment and the whole ('line2/press1.temp' → 'line2',
    'press1', 'line2press1'); only those with a number, as a code has one."""
    pre = prefix(tag)
    parts = [*re.split(r"[./:]", pre), pre] if pre else []
    return {k for k in (code_key(p) for p in parts) if any(c.isdigit() for c in k)}


def quantity(tag_tokens: Iterable[str]) -> tuple[str | None, str] | None:
    """The quantity a tag's words name, if any, with its unit when the word nearly settles it."""
    words = set(tag_tokens)
    for names, unit, what in QUANTITIES:
        if words & set(names):
            return unit, what
    return None


def humanize(tag: str) -> str:
    """A label from a tag: 'press1.platen_temp' → 'Press 1 platen temp'."""
    words = tokens(tag)
    return " ".join(words).capitalize() if words else tag


def slug(text: str) -> str:
    return re.sub(r"[^a-z0-9]+", "-", text.lower()).strip("-")[:60] or "signal"


@dataclass
class Suggestion:
    signal_id: str
    tag: str
    kind: Literal["link", "create"]
    score: float
    node_id: str  # the node to link, or the one to create
    node_label: str
    reasons: list[str]
    ops: list[o.Op] = field(default_factory=list)  # for "create": what to stage

    def as_dict(self) -> dict[str, Any]:
        return {
            "signal_id": self.signal_id,
            "tag": self.tag,
            "kind": self.kind,
            "score": round(self.score, 3),
            "node_id": self.node_id,
            "node_label": self.node_label,
            "reasons": self.reasons,
            "ops": self.ops,
        }


class Suggester:
    """Suggestions for one site: its committed graph and its signals (dicts with id, tag, unit, node_id)."""

    def __init__(self, graph: o.Graph, signals: list[dict[str, Any]], reserved: Iterable[str] = ()) -> None:
        self.graph = graph
        self.nodes = graph["nodes"]
        self.edges = list(graph["edges"].values())
        linked = {s["node_id"] for s in signals if s.get("node_id")}
        # Signal nodes no tag is linked to yet: candidates for a link.
        self.free = [n for n in self.nodes.values() if n["type"] == "Signal" and n["id"] not in linked]
        self.signals = signals
        self.emitter = {e["to"]: e["from"] for e in self.edges if e["rel"] == "emits"}
        self.controller = {e["from"]: e["to"] for e in self.edges if e["rel"] == "controlledBy"}
        self.reserved = set(reserved)  # node ids taken elsewhere (staged, or suggested for another tag)
        self._tokens = {
            n["id"]: (set(tokens(n["label"])) | set(tokens(n["id"]))) - {n["type"].lower()} for n in self.nodes.values()
        }
        # A machine's or PLC's codes, as keys: those in its name and its `asset` property ('CT-C1').
        self._codes: dict[str, set[str]] = {}
        for n in self.nodes.values():
            if n["type"] in ("Machine", "PLC"):
                asset = n["props"].get("asset")
                found = codes(n["label"]) + ([asset] if isinstance(asset, str) and asset.strip() else [])
                self._codes[n["id"]] = {k for k in map(code_key, found) if k}
        self._known = {k for keys in self._codes.values() for k in keys if any(c.isdigit() for c in k)}
        # Mapped tags by prefix, for the sibling rule.
        self.by_prefix: dict[str, list[dict[str, Any]]] = {}
        for s in signals:
            if s.get("node_id"):
                self.by_prefix.setdefault(self.prefix(s["tag"]), []).append(s)

    def prefix(self, tag: str) -> str:
        """A tag's equipment part; in a flat name, what ends with the code of a machine or PLC of the site."""
        return flat_prefix(tag, self._known) if flat(tag) else prefix(tag)

    def keys(self, tag: str) -> set[str]:
        """The code keys of a tag's equipment part."""
        return flat_keys(self.prefix(tag)) & self._known if flat(tag) else equipment_keys(tag)

    def node_tokens(self, node: o.Node) -> set[str]:
        return self._tokens[node["id"]]

    def plc_for(self, tag: str, tag_tokens: list[str]) -> tuple[str | None, str | None]:
        """The PLC a tag most likely comes from, and why."""
        # 1. Sibling tags (same prefix) already mapped: the PLC that emits their signals.
        pre = self.prefix(tag)
        if pre:
            votes: dict[str, int] = {}
            for s in self.by_prefix.get(pre, []):
                node = s.get("node_id")
                if node and s["tag"] != tag and node in self.emitter:
                    votes[self.emitter[node]] = votes.get(self.emitter[node], 0) + 1
            if votes:
                plc = max(sorted(votes), key=lambda p: votes[p])
                n = votes[plc]
                return plc, f"{n} other tag(s) under {pre} come from {self.nodes[plc]['label']}"
        # 2. A machine (or PLC) whose code is the tag's equipment part, however either separates it: 'ctc1'
        # is Cathode coater CT-C1, 'br01' is BR-01 (its `asset` property counts too).
        keys = self.keys(tag)
        best = [n for n in self.nodes.values() if self._codes.get(n["id"], set()) & keys] if keys else []
        # 3. Else a machine (or PLC) the tag names: the numbers of its code (or of its name, if it has no code;
        # a capacity such as '2,000 L' is not one) and a word of it ('DC-02' in 'dc02.metal_pressure' names
        # 'Die-caster DC-02'). Only the numbers of the tag's equipment part count ('1st' is not machine 1).
        # The most words matched wins, those of the equipment part first; machines tied on it that come from
        # different PLCs name none.
        own = set(tokens(pre or tag))
        words = {w for w in tag_tokens if not w.isdigit()} | own
        most = (0, 0)
        for node in [] if best else self.nodes.values():
            if node["type"] not in ("Machine", "PLC"):
                continue
            name = self.node_tokens(node) - GENERIC
            numbers = self._numbers(node)
            named = name & words
            if not numbers <= words or not (named - numbers):
                continue
            rank = (len(named & own), len(named))
            if rank > most:
                best, most = [node], rank
            elif rank == most:
                best.append(node)
        if not best:
            return None, None
        found = {self.plc_of(node) for node in best}
        if len(found) > 1:
            names = " or ".join(sorted(node["label"] for node in best))
            return None, f"the tag could name {names}: link the node yourself after creating it"
        node = min(best, key=lambda n: n["type"] == "PLC")  # the machine, when it and its PLC are named
        if node["type"] == "PLC":
            return node["id"], f"the tag names {node['label']}"
        controller = self.controller.get(node["id"])
        if controller is None:
            return None, f"the tag names {node['label']}, which has no PLC in the ontology"
        return controller, f"the tag names {node['label']}, controlled by {self.nodes[controller]['label']}"

    def _numbers(self, node: o.Node) -> set[str]:
        """The numbers that say which machine a node is: its codes' ('BR-01'), else every number in its name."""
        coded = code_numbers(node["label"])
        asset = node["props"].get("asset")
        if isinstance(asset, str):
            coded |= {w for w in tokens(asset) if w.isdigit()}
        return coded or {w for w in self.node_tokens(node) if w.isdigit()}

    def plc_of(self, node: o.Node) -> str | None:
        """A PLC itself, or the PLC controlling a machine."""
        return node["id"] if node["type"] == "PLC" else self.controller.get(node["id"])

    def link_score(self, tag: str, tag_tokens: list[str], unit: str | None, node: o.Node) -> tuple[float, list[str]]:
        reasons: list[str] = []
        made_for = node["props"].get("tag")
        if made_for == tag:
            return 1.0, [f"{node['label']} was created for this tag"]
        if made_for:
            return 0.0, reasons  # it was created for another tag
        name = self.node_tokens(node)
        words = set(tag_tokens)
        if not name or not words:
            return 0.0, reasons
        overlap = len(name & words) / len(name | words)
        score = overlap
        if overlap:
            reasons.append(f"the names share {', '.join(sorted(name & words))}")
        # A number in the node's name the tag doesn't have names another one ('zone 1' is not 'zone2'), and so
        # does an equipment code in its name that isn't the tag's: 'CVD-01 zone 1' for 'cvd03.zone1_temp'.
        keys = self.keys(tag)
        coded = {code_key(c) for c in codes(node["label"])}
        if {w for w in name if w.isdigit()} - words or (keys and coded and not coded & keys):
            score -= 0.5
        node_unit = node["props"].get("unit")
        if unit and isinstance(node_unit, str):
            if same_unit(unit, node_unit):
                score += 0.2
                reasons.append(f"both in {node_unit}")
            else:
                score -= 0.3
                reasons.append(f"units differ ({unit} and {node_unit})")
        return max(0.0, min(1.0, score)), reasons

    def suggest(self, signal: dict[str, Any]) -> Suggestion:
        tag: str = signal["tag"]
        unit: str | None = signal.get("unit")
        tag_tokens = tokens(tag)
        plc, why_plc = self.plc_for(tag, tag_tokens)

        best: tuple[float, o.Node, list[str]] | None = None
        for node in self.free:
            score, reasons = self.link_score(tag, tag_tokens, unit, node)
            if plc and self.emitter.get(node["id"]) == plc and score < 1.0:
                score = min(1.0, score + 0.15)
                reasons.append(f"emitted by {self.nodes[plc]['label']}")
            if best is None or score > best[0]:
                best = (score, node, reasons)
        if best and best[0] >= LINK_THRESHOLD:
            score, node, reasons = best
            return Suggestion(signal["id"], tag, "link", score, node["id"], node["label"], reasons)

        # A new Signal node for the tag.
        q = quantity(tag_tokens)
        guess = q[0] if q else None
        node_unit = unit or guess
        reasons = []
        if unit:
            reasons.append(f"its unit is {unit}")
        elif q and guess:
            reasons.append(f"its unit isn't known: {guess} is a guess from '{q[1]}' in the name, so check it")
        elif q:
            reasons.append(f"its unit isn't known, and '{q[1]}' can be in several: set it before committing")
        else:
            reasons.append("no unit found: set one before committing")
        node_id = f"signal-{slug(tag)}"
        k = 2
        while node_id in self.nodes or node_id in self.reserved:
            node_id = f"signal-{slug(tag)}-{k}"
            k += 1
        label = humanize(tag)
        props: dict[str, o.PropValue] = {"tag": tag}
        if node_unit:
            props["unit"] = node_unit
        ops: list[o.Op] = [
            {"kind": "addNode", "node": {"id": node_id, "type": "Signal", "label": label, "props": props}}
        ]
        score = 0.4
        if plc:
            ops.append(
                {
                    "kind": "addEdge",
                    "edge": {"id": f"{plc}-emits-{node_id}", "from": plc, "rel": "emits", "to": node_id},
                }
            )
            reasons.insert(0, f"emitted by {self.nodes[plc]['label']}: {why_plc}")
            score += 0.4
        else:
            reasons.insert(0, why_plc or "no machine or PLC found in the tag: link the node yourself after creating it")
        if node_unit:
            score += 0.2 if unit else 0.1  # a guess counts for less
        return Suggestion(signal["id"], tag, "create", min(1.0, score), node_id, label, reasons, ops)

    def all(self, unmapped: Iterable[dict[str, Any]]) -> list[Suggestion]:
        """Suggestions for the unmapped signals. Each free node is suggested for at most one tag: the
        tags most sure of a link choose first, and a node taken is no longer offered to the others. New
        nodes get distinct ids."""
        pending = list(unmapped)
        first = {s["id"]: self.suggest(s) for s in pending}
        free, reserved = self.free, set(self.reserved)
        result: list[Suggestion] = []
        try:
            for signal in sorted(pending, key=lambda s: (-first[s["id"]].score, s["tag"])):
                suggestion = first[signal["id"]]
                # Suggest again only if the first answer was taken by a tag before this one.
                if suggestion.node_id in self.reserved:
                    suggestion = self.suggest(signal)
                if suggestion.kind == "link":
                    self.free = [n for n in self.free if n["id"] != suggestion.node_id]
                self.reserved.add(suggestion.node_id)
                result.append(suggestion)
        finally:
            self.free, self.reserved = free, reserved
        return sorted(result, key=lambda s: s.tag)
