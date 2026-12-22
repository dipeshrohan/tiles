# Stand-in audit, December 2026

T13.03 ([#476](https://github.com/dipeshrohan/tiles/issues/476)) checks five earlier tasks, built and checked on the die-casting sample plant, on the other three plants: battery cells, graphene film and biologics. For each task and plant it says whether the task held, held with a gap, or did not hold, and what fails.

**Every result here is simulated.** The plants are made up ([data/sample-plants](../../data/sample-plants/README.md)); nothing here is a partner's data, and no figure says how Tiles does on a real plant. Only what a partner hands over was used: the plant model, the tag list, the MES's files, the SOPs and the historian's readings. The ground truth (`ground-truth/`) and the lessons-learned reports (`documents/LL-*.md`) were not read. No file under `data/sample-plants/` or `api/src/tiles_api/sample_plant/` was changed, and no code.

## Contents

- [Result](#result)
- [How it was checked](#how-it-was-checked)
- [T2.11: agentic ingestion](#t211-agentic-ingestion)
- [T6.06: new-site onboarding](#t606-new-site-onboarding)
- [T8.01: choose three failure modes](#t801-choose-three-failure-modes)
- [T8.05: bind the new models and go live](#t805-bind-the-new-models-and-go-live)
- [T11.01: process model for recommendations](#t1101-process-model-for-recommendations)
- [Defects opened](#defects-opened)
- [What was not run](#what-was-not-run)
- [Running it again](#running-it-again)

## Result

Held, held with a gap (named), or did not hold (named). All simulated.

| Task | Die casting | Battery | Graphene | Biologics |
| --- | --- | --- | --- | --- |
| T2.11 agentic ingestion | Held with a gap: a second number in a tag picks the wrong PLC for 8 of 89 new-machine tags | **Did not hold** for a new machine: 39% right (bar 70%); 88% and 97% where nodes or sibling tags exist | Held with a gap: 2 wrong links and 9 wrong PLCs from the same cause; 84% for a new machine | **Did not hold** for a new machine: 33% right; 93% and 98% where nodes or sibling tags exist |
| T6.06 onboarding | Held: every step reached | Held: every step reached | Held with a gap: the mapping step stays open at 86 of 87 tags (a renamed tag) | Held: every step reached |
| T8.01 three modes chosen | Held (the furnace's 4 stops are below the later 5-stop rule) | Held with a gap: nine modes, stops only (no hours, cost); 2 have 5 stops | Held with a gap: seven modes, stops only; 2 have 5 stops | **Did not hold**: no record; one code (`DT-WFI`) reaches 5 stops |
| T8.05 models bound, warnings in the workflow | Held, with 2 of 3 models (the furnace is unbound by T13.01) | Held: 1 model, 2 bindings, 12 warnings | Held: 2 models, 6 bindings, 45 warnings | **Did not hold**: nothing to bind, 0 bound |
| T11.01 process model | Held (meets its target) | **Did not hold**: misses its target | Held (meets its target) | Not run: out of scope (change control, T17.11) |

Two kinds of defect reach every plant, die casting included: the suggestion queue offers Signal nodes for event streams and model outputs, and the number rule. Four issues are opened ([below](#defects-opened)).

## How it was checked

- **Code and files:** `main` at 9f7bdf1 (after #541). A copy of that commit (`git archive`) was used for everything that writes; the repository checkout was not changed except for this page and the task list.
- **Database:** there is no Docker in the session, so a local PostgreSQL 16 server stood in for TimescaleDB. The stand-in is an extension of plain SQL functions for the calls the API makes: `create_hypertable`, `by_range`, `add_retention_policy`, `add_columnstore_policy`, `time_bucket` (with an origin), `first` and `last`. In the copy, one statement of migration 0004 (`ALTER TABLE samples SET (timescaledb.enable_columnstore, …)`) was left out, because PostgreSQL has no such table option. So hypertables, compression and retention were **not** exercised. Everything the audit reports about onboarding, the loader, bindings and warnings ran against real SQL, row security and the API's own code.
- **Tests on the stand-in:** `tests/test_suggest.py` and `tests/test_onboarding.py` pass (12). The sample-plant tests (`test_sample_{battery,graphene,biologics,die_casting}.py`, `test_sample_{battery,graphene}_models.py`, `test_failure_modes.py`, `test_process_model.py`, `test_samples.py`): 85 passed, 2 failed. The two failures, `test_a_late_reading_goes_into_a_compressed_chunk` and `test_policies_compress_after_a_week_and_keep_five_years`, read `timescaledb_information.jobs` and compression, which the stand-in lacks; they say nothing about the plants.
- **Large files:** `uv run tiles-sample-plant generate <plant> --all` in the copy (die casting 4 min, battery 3.5 min, graphene 2 min, biologics 1.6 min).
- **Loads:** a real API process (`tiles-api`), a new site created by an organisation admin (`POST /sites`), and the loader's own steps in the order `load()` runs them, with the onboarding endpoint read after each; the batch tables (`tables`) were not loaded. The driver is in [Running it again](#running-it-again).

## T2.11: agentic ingestion

T2.11 ([#40](https://github.com/dipeshrohan/tiles/issues/40)): "suggests the ontology node for each unmapped tag, using names, units, PLC paths and similar tags"; done when at least 70% of suggestions are accepted on the partner's tag list. Its fixture (`api/tests/fixtures/suggestions.json`) is one made-up plant, not a sample plant.

Each plant's tag list (`plant/tags.csv`, the tags that are readings) was run through `suggest.py` against its plant model (`plant/ontology.json`) in three scenarios. A suggestion is right when it links the node the plant model has for the tag, or creates a node under the PLC the plant model has, with the tag's unit.

| Scenario | Die casting | Battery | Graphene | Biologics |
| --- | --: | --: | --: | --: |
| Tags | 89 | 76 | 86 | 141 |
| A. Link: the Signal nodes are there without their `tag` property, no tag is mapped | 86 (97%) | 67 (88%) | 73 (85%) | 131 (93%) |
| B. Create: a quarter of the tags at a time lose their nodes, the rest are mapped | 87 (98%) | 74 (97%) | 86 (100%) | 138 (98%) |
| C. New machine: one equipment prefix at a time loses its nodes, so it has no mapped sibling tag | 79 (89%) | 30 (39%) | 72 (84%) | 46 (33%) |
| C: no PLC found / wrong PLC | 2 / 8 | 42 / 4 | 5 / 9 | 93 / 2 |

With the plants' own `tag` property on the nodes, every tag links (89, 76, 86 and 141 of the same numbers): the node says which tag it was made for, so that case proves nothing. A and B hold the 70% bar on every plant. C is the first tags of a machine, which is what onboarding a machine is; there it fails on the battery and biologics plants and holds with silent wrong answers on the others.

- **Did not hold, battery and biologics (C):** the PLC is found by matching the tag's words against a machine's label, and it isn't when the tag writes the machine's code without its separator (`ctc1.web_speed` against "Cathode coater CT-C1") or the label has another number in it ("Production bioreactor BR-01, 2,000 L"). The suggestion is then a node with no PLC, safe, but 31 and 37 points below the bar. Issue: [#544](https://github.com/dipeshrohan/tiles/issues/544).
- **Gap, all plants but mostly die casting and graphene:** the tag's words are a set, so a number elsewhere in the tag counts as the machine's. `dc02.shot_speed_1st` goes to PLC DC-01; graphene's `cvd03.zone1_temp` links to CVD-01's node at 0.85. The reason shown reads as right. Issue: [#543](https://github.com/dipeshrohan/tiles/issues/543).
- **Gap, all plants:** every event stream (`mes.<asset>.downtime`, `.scrap`: 22, 34, 17 and 31 tags) is offered a new Signal node at 0.4 to 0.8. See [T6.06](#t606-new-site-onboarding).

Evidence: the script in [Running it again](#running-it-again), one run per plant; the numbers above are its output. The minimal reproductions are in the issues.

Measured again after #568 fixed #543 and #544, and after units came to arrive with the tags and flat names were read: [suggestions-2026-12.md](suggestions-2026-12.md), which also says what stays under 70% (a source that states no unit).

## T6.06: new-site onboarding

T6.06 ([#98](https://github.com/dipeshrohan/tiles/issues/98)): a wizard from site creation, edge agent and tag mapping to the first dashboard; done when onboarding a new machine takes under a day. The day is not something a sample plant can measure, so the check is the wizard's four steps in the API (`GET /sites/{id}/onboarding`): a new site, each plant's model imported and committed, an agent registered and called in, the readings imported, the suggestions' links accepted (as the wizard's "Suggest mappings" does), then the loader's catalogue. Every plant's whole historian was loaded (die casting 15.6M readings, battery 14.1M, graphene 11.2M, biologics 8.6M).

| Step reached after | Die casting | Battery | Graphene | Biologics |
| --- | --- | --- | --- | --- |
| Plant model committed | outline: yes | yes | yes | yes |
| Agent called in | agent: yes | yes | yes | yes |
| Readings imported, nothing mapped | "0 of 111 tags mapped" | "0 of 110" | "0 of 104" | "0 of 172" |
| Every link suggestion accepted | 89 of 111; dashboard: DC-01 | 76 of 110; dashboard: CL-A1 | 86 of 104; dashboard: CVD-01 | 141 of 172; dashboard: BR-01 |
| Catalogue loaded (units, event kinds) | 89 of 89, **all five steps** | 76 of 76, **all five** | 86 of 87, **mapping open** | 141 of 141, **all five** |

- **Held:** die casting, battery and biologics reach every step; the link suggestions are right for all of their readings (each Signal node carries its tag).
- **Held with a gap, graphene:** the mapping step stays open at 86 of 87. The tag left is `ep01.ripple_pct`, the rectifier's name before a PLC update (a known gap in the plant's README, "A renamed tag"). The suggestion queue offers it as a new node (0.8), a duplicate of the node of its new name, and the wizard doesn't say which tag is left.
- **Gap, all plants:** until the catalogue sets their kind, the event streams count as tags to map ("0 of 111"), and the wizard's own suggestions offer to create a Signal node for each; accepted, the wizard would be full of nodes for downtime codes. After the catalogue the onboarding step leaves them out ([review H-08](../ui/heuristic-review-2026-11.md#h-08-set-up-a-site-ticks-map-the-tags-at-1-of-5)), but the suggestion queue still lists them (graphene: 18 unmapped, 17 of them event streams) and, once models are bound, their derived signals too (die casting 66: 22 event streams and 44 derived; graphene 24; battery 36; biologics 31). Issue: [#545](https://github.com/dipeshrohan/tiles/issues/545).

## T8.01: choose three failure modes

T8.01 ([#337](https://github.com/dipeshrohan/tiles/issues/337)): three failure modes chosen and recorded with their baseline hours, cost and the history available. Die casting's [record](../failure-modes.md#how-they-were-chosen) has all of that. The figures below are from each plant's `mes/stops.csv` (unplanned stops with an end; hours from start and end; cost from `plant/costs.csv`'s rate for the asset; renamed codes joined; a stop logged on several machines counted once, as the plants' records do). They match the stop counts in [failure-modes-battery.md](../failure-modes-battery.md) and [failure-modes-graphene.md](../failure-modes-graphene.md).

| Plant | Code | Mode | Stops | Hours | Cost |
| --- | --- | --- | --: | --: | --: |
| Battery (EUR) | `DT-STK` | Stacker separator tension | 10 | 17.2 | 12,059 |
| | `DT-BLD` | Slitter blades | 8 | 12.0 | 7,200 |
| | `DT-DIE` | Slot die lips | 4 | 13.2 | 23,798 |
| | `DT-FRM` | Formation rack contacts | 3 | 21.9 | 3,290 |
| | `DT-DRY` | Dryer fan | 2 | 12.3 | 22,172 |
| | `DT-WLD` | Welding horn | 2 | 6.7 | 9,415 |
| | `DT-CAL` | Calender roll bearings | 1 | 5.6 | 5,000 |
| | `DT-FIL` | Electrolyte dosing pump | 1 | 2.0 | 2,742 |
| | `DT-DRM` | Dry room desiccant wheel | 1 | 3.7 | 10,237 |
| Graphene (GBP) | `DT-VAC` | Tube seal leak | 8 | 42.6 | 63,922 |
| | `DT-LAM` | Laminator roll | 6 | 29.1 | 26,150 |
| | `DT-HTR` | Heater element | 4 | 38.1 | 57,151 |
| | `DT-EPL` | Electropolishing rectifier | 3 | 12.0 | 7,216 |
| | `DT-PMP` | Vacuum pump | 2 | 9.7 | 14,514 |
| | `DT-EXH` | Exhaust scrubber packing | 2 | 12.3 | 74,067 |
| | `DT-ETC` | Etchant circulation | 1 | 2.1 | 1,899 |
| Biologics (EUR) | `DT-WFI` | WFI out of specification | 10 | 99.6 | 62,580 |
| | `DT-COL` | Chromatography column repacked | 3 | 60.1 | 72,170 |
| | `DT-FIL` | Filler dosing pump | 3 | 13.8 | 24,851 |
| | `DT-HVAC` | HVAC filters loaded | 3 | 24.5 | 19,625 |
| | `DT-SEAL` | Agitator mechanical seal | 2 | 59.3 | 148,349 |
| | `DT-LYO` | Lyophiliser leak | 2 | 42.1 | 134,786 |
| | `DT-CEN` | Centrifuge spindle bearing | 1 | 16.5 | 19,778 |
| | `DT-UF` | UF/DF cassettes fouled | 1 | 7.5 | 6,736 |

One biologics stop on FR-01, which has no downtime rate, is costed at 0.

- **Die casting: held,** with a note: the furnace heater, chosen with 4 stops on Line 2, has fewer than the 5 that T13.01 later made the rule, so it is "not judged".
- **Battery and graphene: held with a gap.** The records list nine and seven modes, not three, with the signal, SOP action and stops, but not the hours and cost per mode; only stacker tension (10) and slitter blades (8), and seal leak (8) and laminator (6), reach 5 stops. Issue: [#546](https://github.com/dipeshrohan/tiles/issues/546).
- **Biologics: did not hold.** There is no record. One code reaches 5 stops, `DT-WFI` (10); the dearest, `DT-SEAL` and `DT-LYO`, have 2. The same issue.

**Update (#576, 2026-12-20):** the battery and graphene records now give hours and cost per mode, and biologics has a record ([failure-modes-biologics.md](../failure-modes-biologics.md)), all recomputed from `mes/stops.csv` and `plant/costs.csv` and kept in step by `api/tests/test_failure_mode_records.py`. The battery and graphene figures above stand. The biologics rows for `DT-WFI` and `DT-HVAC` counted MES rows, not stops: a stop logged on several machines counts once, as for `DT-DRM` and `DT-EXH`. `DT-WFI` is 2 events (20.6 hours, 30,972 EUR), not 10 stops, and `DT-HVAC` is 1, so no biologics code reaches 5 stops and none could be judged. The text above is kept as it was.

## T8.05: bind the new models and go live

T8.05 ([#341](https://github.com/dipeshrohan/tiles/issues/341)): models bound on the line, each only after its backtest beats its target; done when they are bound and their warnings reach the warning workflow. Since T13.01 only a model that "beats" is bound, so the check is that the loader binds exactly the models whose `summary.json` verdict is "beats", runs them over the loaded history, and that a warning takes the workflow's first step (acknowledge).

| | Die casting | Battery | Graphene | Biologics |
| --- | --- | --- | --- | --- |
| Verdicts "beats" (`summary.json`) | accumulator, die cooling | stacker tension | seal leak, laminator | no `backtests/` |
| Bound by `Loader.failure_models` | 8 bindings, 8 detectors | 2 and 2 | 6 and 6 | 0 |
| Warnings in the inbox after the load | 17 | 12 | 45 | 0 |
| A warning acknowledged (HTTP 200, activity: raised, acknowledged) | yes | yes | yes | no warning to take |

- **Held:** die casting, battery and graphene. The bound set is the same as the verdicts' on each. Die casting binds two of the three models T8.05 named; the furnace heater is unbound by the user's decision of 2026-12-11, so "the three models are bound" no longer holds literally there.
- **Did not hold, biologics:** nothing is bound, because no failure-mode model exists for the plant (T13.02 left it out, T8.01 above). The loader says nothing about it.
- **Shown:** the loaded warnings equal the backtest reports' year rows (the Warnings column of each report's table): die casting 10 (accumulator) + 7 (die cooling) = 17, battery 12 (stacker tension), graphene 29 (seal leak) + 16 (laminator) = 45.

## T11.01: process model for recommendations

T11.01 ([#349](https://github.com/dipeshrohan/tiles/issues/349)): the model predicts the quality driver within its stated error on held-out history. `uv run tiles-sample-plant fit <plant>` was run again for the three plants; each report reproduced the committed one byte for byte.

| Plant | Quality driver | Held-out error (MAE, RMSE) against its target | R² | Verdict |
| --- | --- | --- | --: | --- |
| Die casting | Porosity per shot | 0.0604, 0.0899 against 0.08, 0.12 | 0.477 | Held |
| Battery | Cell self-discharge (K-value, mV a day) | 0.0319, 0.1634 against 0.016, 0.025 | 0.017 | **Did not hold**: not registered |
| Graphene | Sheet resistance per roll (Ω/sq) | 11.5, 16.6 against 33, 50 | 0.920 | Held |
| Biologics | Not run: its process parameters are under change control (T17.11) | | | Not run |

The battery's misses are the target's, not a fault of the code: most cells' K-values sit close together and a few cells with a micro-short read up to 3 mV a day, which a sum of terms can't predict ([process-model.md](../process-model.md#battery-and-graphene)). Since T13.02 already records it and names the next step, no issue is opened for it.

## Defects opened

| Issue | Task | What fails |
| --- | --- | --- |
| [#543](https://github.com/dipeshrohan/tiles/issues/543) | T2.11 | A second number in a tag picks the wrong machine's PLC or node |
| [#544](https://github.com/dipeshrohan/tiles/issues/544) | T2.11, T6.06 | No PLC found for a new machine whose code the tag writes differently (battery 39%, biologics 33%) |
| [#545](https://github.com/dipeshrohan/tiles/issues/545) | T2.11, T6.06 | The suggestion queue offers Signal nodes for event streams and model outputs; the wizard counts event streams as tags until their kind is set |
| [#546](https://github.com/dipeshrohan/tiles/issues/546) | T8.01 | Battery and graphene records lack hours and cost per mode; biologics has none |

The battery's process model (T11.01) is not opened: T13.02 records the miss and its next step.

## What was not run

- **TimescaleDB:** hypertables, compression and retention (see [How it was checked](#how-it-was-checked)); two sample-plant tests that need them fail on the stand-in.
- **The browser's wizard** (`js/views/onboarding.ts`) against these plants: its tests use the in-memory fake API. The API's own onboarding steps were read instead.
- **The batch tables** (`tables`) and the copilot's question sets: not part of these tasks (T13.12 asks the questions).
- **"Under a day"** (T6.06's done-when): not measurable on a sample plant.
- **Biologics** T8.02 to T8.04 and T11.01: there is nothing to run; T13.02 left the plant out.
- **Docker, Helm and the edge agent:** not involved.

## Running it again

From `api/` in a copy of the commit, with `tiles-sample-plant generate <plant> --all` made first and a PostgreSQL (and its TimescaleDB, or the stand-in) at `TILES_DATABASE_URL`.

**T2.11** (no database): `uv run python t211_audit.py ../data/sample-plants/<plant>`, with this script.

```python
"""T2.11 on a sample plant: three scenarios. Run from api/: uv run python t211_audit.py data/sample-plants/<plant>"""
import copy, csv, json, sys
from collections import defaultdict
from pathlib import Path
from tiles_api.suggest import Suggester, prefix

root = Path(sys.argv[1])
raw = json.loads((root / "plant" / "ontology.json").read_text())
tags = [r for r in csv.DictReader((root / "plant" / "tags.csv").open()) if r["kind"] != "event"]  # readings; event streams have no node

def graph():
    nodes = {n["id"]: copy.deepcopy(n) for n in raw["nodes"]}
    edges = {(e.get("id") or f"{e['from']}-{e['rel']}-{e['to']}"): {"from": e["from"], "rel": e["rel"], "to": e["to"]} for e in raw["edges"]}
    return {"nodes": nodes, "edges": {k: {"id": k, **v} for k, v in edges.items()}}

g0 = graph()
node = {n["props"]["tag"]: n for n in g0["nodes"].values() if n["type"] == "Signal"}  # what the plant model says
plc = {e["to"]: e["from"] for e in g0["edges"].values() if e["rel"] == "emits"}
sig = lambda t, mapped=False: {"id": t["tag"], "tag": t["tag"], "unit": t["unit"] or None, "node_id": node[t["tag"]]["id"] if mapped else None}

def without(held):  # the graph with the held-out tags' Signal nodes (and their edges) taken out
    ids = {node[t["tag"]]["id"] for t in held}
    g = graph()
    g["nodes"] = {i: n for i, n in g["nodes"].items() if i not in ids}
    g["edges"] = {i: e for i, e in g["edges"].items() if e["to"] not in ids and e["from"] not in ids}
    return g

def created_right(s, t):  # a new node under the PLC the plant model has, with the tag's unit
    emits = [op["edge"]["from"] for op in s.ops[1:] if op["edge"]["rel"] == "emits"]
    return s.kind == "create" and emits[:1] == [plc[node[t["tag"]]["id"]]] and s.ops[0]["node"]["props"].get("unit") == node[t["tag"]]["props"].get("unit")

# A, link: the plant's Signal nodes are there without their `tag` property, no tag is mapped.
g = graph()
for n in g["nodes"].values():
    n["props"].pop("tag", None)
got = {s.tag: s for s in Suggester(g, [sig(t) for t in tags]).all([sig(t) for t in tags])}
a = sum(got[t["tag"]].kind == "link" and got[t["tag"]].node_id == node[t["tag"]]["id"] for t in tags)
# B, create: a quarter of the tags at a time lose their nodes; the rest are mapped.
b = 0
for k in range(4):
    held = [t for i, t in enumerate(tags) if i % 4 == k]
    got = {s.tag: s for s in Suggester(without(held), [sig(t, True) for t in tags if t not in held] + [sig(t) for t in held]).all([sig(t) for t in held])}
    b += sum(created_right(got[t["tag"]], t) for t in held)
# C, a new machine: one equipment prefix at a time loses its nodes, so it has no mapped sibling tags.
by_prefix = defaultdict(list)
for t in tags:
    by_prefix[prefix(t["tag"])].append(t)
c = none = 0
for held in by_prefix.values():
    got = {s.tag: s for s in Suggester(without(held), [sig(t, True) for t in tags if t not in held] + [sig(t) for t in held]).all([sig(t) for t in held])}
    c += sum(created_right(got[t["tag"]], t) for t in held)
    none += sum(got[t["tag"]].kind == "create" and len(got[t["tag"]].ops) == 1 for t in held)
n = len(tags)
print(f"{root.name}: {n} tags; A link {a} ({a/n:.0%}); B create {b} ({b/n:.0%}); C new machine {c} ({c/n:.0%}), no PLC found for {none}")
```

**T6.06 and T8.05:** a driver ran, per plant, `POST /sites`, `Loader.ontology`, an agent and its heartbeat, `Loader.readings` of `historian_readings` and `event_readings`, `GET …/signals/suggestions` with each `link` accepted by `PATCH …/signals/{id}`, `Loader.catalogue`, `Loader.failure_models`, then `GET …/warnings` and `POST …/warnings/{id}/acknowledge`, reading `GET …/onboarding` and the suggestions after each step. It is the calls above, in that order, against `tiles-api`.

**T11.01 and T8.01:** `uv run tiles-sample-plant fit <plant>`, and the stops from `mes/stops.csv` as described under T8.01.
