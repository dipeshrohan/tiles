# T2.11: tag suggestions on the four sample plants, December 2026

T2.11 ([#40](https://github.com/dipeshrohan/tiles/issues/40)) is done when at least 70% of suggestions are accepted on the partner's tag list. There is no partner yet, so the four sample plants stand in. The [stand-in audit](stand-in-2026-12.md#t211-agentic-ingestion) measured 39% on battery and 33% on biologics for a new machine's tags. This page measures again on 2026-12-21.

**Result:**

- **The tags' units arrive with them:** every plant is at 90% or more in every scenario, whether names are written `ctc1.web_speed` or `ctc1_web_speed`.
- **A source states no unit:** links stay above 70%, but only 15 to 27% of new nodes are right. **Someone has to fill in the unit.** Nothing here changes that: a unit can't be known from a name.

## The measurement

From `api/`, with no database:

```sh
uv run python tests/suggestion_score.py                # units known
uv run python tests/suggestion_score.py --flat-names   # the same, names without separators
uv run python tests/suggestion_score.py --no-units     # no unit known
uv run python tests/suggestion_score.py --misses       # each wrong suggestion, and why
```

`api/tests/test_suggest_plants.py` runs the first two in CI and fails when any plant is under 70% in any scenario.

A suggestion is right when it links the node the plant model has for the tag, or creates one under the model's PLC with the tag's unit. The unit is compared **letter for letter**: the table of equal spellings the data-quality check uses (`degC` for °C) plays no part in these scores. The first three scenarios are the audit's. "New site" is added: machines and PLCs only, no Signal node and no mapped tag.

### Units known

| Plant | Tags | Link | Create | New machine | New site |
| --- | --: | --: | --: | --: | --: |
| Die casting | 89 | 86 (97%) | 87 (98%) | 87 (98%) | 87 (98%) |
| Battery | 76 | 71 (93%) | 76 (100%) | 73 (96%) | 73 (96%) |
| Graphene | 86 | 77 (90%) | 86 (100%) | 82 (95%) | 82 (95%) |
| Biologics | 141 | 131 (93%) | 140 (99%) | 134 (95%) | 134 (95%) |

The units are those of each plant's `tags.csv`, taken as what its sources state. That they reach the catalogue is shown apart, by `api/tests/test_units.py` and the edge agent's `tests/test_units.py`, not by this score.

### Units known, flat names

| Plant | Tags | Link | Create | New machine | New site |
| --- | --: | --: | --: | --: | --: |
| Die casting | 89 | 86 (97%) | 87 (98%) | 87 (98%) | 87 (98%) |
| Battery | 76 | 71 (93%) | 73 (96%) | 73 (96%) | 73 (96%) |
| Graphene | 86 | 77 (90%) | 82 (95%) | 82 (95%) | 82 (95%) |
| Biologics | 141 | 131 (93%) | 134 (95%) | 134 (95%) | 134 (95%) |

Before, a new site's score was 61%, 25%, 63% and 73%: `ctc1` was not matched to CT-C1 without a separator after it, and `mes_dc01_downtime` was offered a node. Neither happens now.

### No units: not held to the bar

| Plant | Tags | Link | Create | New machine | New site |
| --- | --: | --: | --: | --: | --: |
| Die casting | 89 | 84 (94%) | 24 (27%) | 24 (27%) | 24 (27%) |
| Battery | 76 | 55 (72%) | 19 (25%) | 19 (25%) | 19 (25%) |
| Graphene | 86 | 70 (81%) | 21 (24%) | 21 (24%) | 21 (24%) |
| Biologics | 141 | 110 (78%) | 21 (15%) | 21 (15%) | 21 (15%) |

The machine is found as often as before; the unit is missing. For a new site this was 61%, 45%, 43% and 21%, and is lower **on purpose**: Tiles used to guess a unit for almost any name, and was often wrong (`speed` as m/s where the plant has m/min). It now guesses only where the name can hardly mean another unit (a temperature in °C), says it is a guess to check, and otherwise asks for the unit. An empty unit is seen; a wrong one is not.

A source states no unit when it is an MQTT topic whose payload is only the value, a SQL query with one column per signal, an OPC UA node without `EngineeringUnits`, or a file with neither a unit column nor units in its column names. The [assessment](../pilot/assessment.md) asks the partner for each signal's unit.

## A list the suggester was not written for

None of the four plants is an unseen test: #568 was written after the audit had listed their failures, and all four come from this project. So a fifth list was written first: a made-up dairy with flat, ISA-like names ([`suggestions-unseen.json`](../../api/tests/fixtures/suggestions-unseen.json), 34 readings and 6 event streams), committed before `suggest.py` was changed. Its misses were not used to write rules. It is still ours, not a partner's.

| On a new site | First | Final |
| --- | --: | --: |
| Readings right, units known | 27 of 34 (79%) | 30 of 34 (88%) |
| Readings right, no units | 11 of 34 (32%) | 6 of 34 (18%) |
| Event streams left out | 0 of 6 | 6 of 6 |

## Why suggestions were rejected

- **In the stand-in audit:** its script gives the audit's numbers on the code before #568 (new machine: 89%, 39%, 84%, 33%). The causes were [#543](https://github.com/dipeshrohan/tiles/issues/543) (a number elsewhere in the tag picked the machine) and [#544](https://github.com/dipeshrohan/tiles/issues/544) (`ctc1` not read as CT-C1).
- **Now, new nodes, units known:** all the misses but one are laboratory tags (`lab.hydrogen`, `lab.bulk_hcp`), which name no machine; the other is `hall.ambient_temp`. Most are offered with no PLC, and say so. Three name a wrong one: `lab.peel_cathode` (PLC Cathode line) and `lab.foil_roughness` (PLC Foil preparation) from a word in the tag, and `lab.em_grade_a` (LIMS, in Create only) from its sibling tags.
- **Now, links:** the misses are nodes named in other words than the tag (`heater_power`, `titre`). The tag is offered a new node instead, so accepting it would make a second node for the same signal. No link goes to a wrong node.
