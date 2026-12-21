# T2.11: tag suggestions on the four sample plants, December 2026

T2.11 ([#40](https://github.com/dipeshrohan/tiles/issues/40)) is done when at least 70% of suggestions are accepted on the partner's tag list. There is no partner yet, so the four sample plants stand in. The [stand-in audit](stand-in-2026-12.md#t211-agentic-ingestion) measured 39% on battery and 33% on biologics for a new machine's tags. This page measures again on 2026-12-21, on `main` at f2894d3.

**Result:** every plant is at 90% or more in every scenario, by the audit's method, **when the tags' units are known**. Without units, or with names that don't separate the machine from the quantity, new nodes fall below 70% ([below](#where-it-does-not-hold)).

## The measurement

From `api/`, with no database:

```sh
uv run python tests/suggestion_score.py            # the table below
uv run python tests/suggestion_score.py --misses   # each wrong suggestion, and why
```

`api/tests/test_suggest_plants.py` runs it in CI and fails when any plant is under 70% in any scenario. On the code before #568 it fails for battery and biologics.

A suggestion is right when it links the node the plant model has for the tag, or creates one under the model's PLC with the tag's unit. The first three scenarios are the audit's. "New site" is added: machines and PLCs only, no Signal node and no mapped tag.

| Plant | Tags | Link | Create | New machine | New site |
| --- | --: | --: | --: | --: | --: |
| Die casting | 89 | 86 (97%) | 87 (98%) | 87 (98%) | 87 (98%) |
| Battery | 76 | 71 (93%) | 76 (100%) | 73 (96%) | 73 (96%) |
| Graphene | 86 | 77 (90%) | 86 (100%) | 82 (95%) | 82 (95%) |
| Biologics | 141 | 131 (93%) | 140 (99%) | 134 (95%) | 134 (95%) |

## Why suggestions were rejected

- **Then:** the audit ran before #568. Its script gives the audit's numbers on the code before #568 (new machine: 89%, 39%, 84%, 33%) and the numbers above after it. The causes were [#543](https://github.com/dipeshrohan/tiles/issues/543) (a number elsewhere in the tag picked the machine) and [#544](https://github.com/dipeshrohan/tiles/issues/544) (`ctc1` not read as CT-C1).
- **Now, new nodes:** all the misses but one are laboratory tags (`lab.hydrogen`, `lab.bulk_hcp`), which name no machine; the other is `hall.ambient_temp`. Most are offered with no PLC, and say so. Three name a wrong one: `lab.peel_cathode` (PLC Cathode line) and `lab.foil_roughness` (PLC Foil preparation) from a word in the tag, and `lab.em_grade_a` (LIMS, in Create only) from its sibling tags.
- **Now, links:** the misses are nodes named in other words than the tag (`heater_power`, `titre`). The tag is offered a new node instead, so accepting it would make a second node for the same signal. No link goes to a wrong node.

## No plant was held out

`suggest.py` is unchanged here, so nothing was fitted in this work. But #568 was written after the audit had listed the failures on all four plants, and it reported its score on all four. None of them is an unseen test of it. All four were also written by the same project, with the same tag style (`machine.quantity`). The two conditions below are the nearest thing to an unseen list.

## Where it does not hold

Share right for a new site; the test does not hold these to the bar.

| Condition | Die casting | Battery | Graphene | Biologics |
| --- | --: | --: | --: | --: |
| As above | 98% | 96% | 95% | 95% |
| Units not known (`--no-units`) | 61% | 45% | 43% | 21% |
| Flat names, `ctc1_web_speed` (`--flat-names`) | 61% | 25% | 63% | 73% |

- **Units not known:** the PLC is found as often as before; the unit is what is missing or wrong. A tag that arrives with its readings (edge agent or import) has no unit until someone sets it, so this is what the queue shows unless units are entered first. The suggestion then says no unit was found, or guesses one from the name. Of those guesses 16, 10, 28 and 23 are wrong (`speed` read as m/s where the plant has m/min). The [assessment](../pilot/assessment.md) asks the partner for each signal's unit.
- **Flat names:** without `.`, `/` or `:` the equipment part isn't found, so `ctc1` is not matched to CT-C1. Event streams (`mes_dc01_downtime`) aren't recognised either and are offered nodes, which count as wrong here.
