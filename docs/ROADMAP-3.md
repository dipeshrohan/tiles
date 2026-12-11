# Tiles: months 13 to 18

> **DRAFT for approval.** Nothing here is agreed. It has no GitHub issues yet: they are listed at the end, to create once the plan is approved. This is the second draft: it takes in the reviews of four sessions that played the partner (see [Who "the partner" is](#who-the-partner-is)).

**Window:** Nov 2027 – Apr 2028, after v1.1 (an open question below) · **Status:** draft, for review · **Before it:** [ROADMAP-2.md](ROADMAP-2.md) · **Why this plan:** [the retrospective](retrospective-2026.md)

## Who "the partner" is

Tiles has no real design partner. By the user's decision (2026-12-11, [decisions](notes/decisions.md)), four sessions play four companies, one per sample plant: Aldermoor Castings (die casting), Kestrel Energy (battery cells), Sorrel Carbon (graphene film) and Brannock Biologics (biologics). Each speaks from its plant's files in [`data/sample-plants/`](../data/sample-plants/README.md), never from the plant's ground truth (`ground-truth/`).

In this plan, **"the partner" means these four companies**, and **every result on them is simulated**: it is marked so in the report, and it is not evidence from a real plant. A simulated sign-off does not close the earlier plans' real-partner tasks. The gates below are written to be judged on what a real plant has (its stop log, CMMS and scrap), not on the simulator's answer key; no figure in this plan comes from `ground-truth/`.

## Goal

**A second line on the same site, the data paths four industries need, and a return counted fairly, all on the sample plants.** ROADMAP-2 builds the pilot line: failure modes, planned work, causes and recommendations. The [retrospective](retrospective-2026.md#what-didnt) shows the software has not yet run on a partner's data. The four partner reviews found what stands between the sample plants and a credible return: too few failures per mode to score a model, most stop cost with no signal that predicts it, scrap logged where it is found and not where it starts, connectors and imports Tiles lacks (Modbus, CMMS work orders, deviations, batch records), and no genealogy. This plan builds those, adds a second line on each site and a generated pilot period, and closes the security items a second customer will ask about.

**Done when:** each plant's pilot line, and each second line, has an ROI report on a generated pilot period after its baseline year, made the same way as v1.0's with the rates that plant needs, marked simulated; the penetration test's high and critical findings are fixed; and a SOC 2 Type I readiness assessment finds nothing that would qualify the report.

## Before it starts

This plan assumes the earlier plans' open tasks are done or stay open under their own IDs and issues; they are not repeated here:

| Waiting on | Tasks |
| --- | --- |
| A real design partner | T2.16, T2.17, T3.06, T3.14, T3.15, T4.05, T4.06, T5.01–T5.03, T6.01–T6.03, T7.04, T12.02 |
| People | U1.01, U5.08, U6.03, U6.04, U6.07, U6.08 |
| A vendor | T6.07 (penetration test) |
| Release | T6.09 (v1.0 on the pilot), T12.03 (v1.1) |

The real-partner tasks stay open: nothing in this plan marks one done. Where a month below needed one as a gate, its gate is the sample plants' files instead, and says so.

## Where it starts

| Have | Use it for |
| --- | --- |
| Failure-mode models, process model and recommendations, backtested on the die-casting sample plant ([failure modes](failure-modes.md), [process model](process-model.md)) | The same backtests on the other three plants |
| Detector templates, line coverage map, onboarding wizard | A second line, set up from the first |
| Four sample plants, each with a year of data and a [known-gaps list](../data/sample-plants/die-casting/README.md#known-gaps) | Everything below; the second line, the data paths and the generated pilot period |
| ROI report v2, per machine and per model, with its digest; planned stops left out | Rates per line, and catches counted from planned work |
| Edge agent with OPC UA, MQTT and SQL connectors; file imports of readings | Modbus and the new imports |
| Threat model actions and the readiness plan's controls ([threat model](security/threat-model.md#actions), [compliance readiness](security/compliance-readiness.md)) | The security work a second customer's IT review asks for |

## What the partners found

Each finding was checked against the plant's own files before it went into this plan: `mes/stops.csv`, `plant/costs.csv`, `baseline.md`, the READMEs and, for die casting, `backtests/`. Nothing here is taken from `ground-truth/`, which no partner holds.

- **Few events, and stops nothing foretells.** The stops a model targets are few. Die casting's backtests on Line 2 (DC-01 to DC-04) had 11 hydraulic stops (10 warned), 6 die-cooling stops and 4 furnace stops in the year ([accumulator](../data/sample-plants/die-casting/backtests/accumulator-charge.md), [die cooling](../data/sample-plants/die-casting/backtests/die-cooling.md), [furnace](../data/sample-plants/die-casting/backtests/furnace-heater.md)). In the MES, graphene has 8 DT-VAC, 4 DT-HTR and 2 DT-PMP stops, biologics 1 to 3 for most of its mode codes, and battery 1 to 10 for its mode-specific codes. Most stop cost has no model: on die-casting Line 2, unplanned stops cost 3,432,513 EUR in the year (hours at `plant/costs.csv`'s downtime rate per cell, matching the 3.43 M of [baseline.md](../data/sample-plants/die-casting/baseline.md)), and DT-ROB, DT-ELE, DT-OTH, DT-TRM and DT-SEN are 2,643,742 EUR of it (77.0%, 1,434 of 1,635 stops); the README's section on what happened, which describes the simulator and is context here, not evidence a partner holds, says nothing foretells them ([README](../data/sample-plants/die-casting/README.md#what-happened-the-ground-truth)). In counts, not cost: battery has 1,441 of 1,479 unplanned stop rows in DT-OTH, DT-ROB, DT-ELE, DT-VIS and DT-WEB; graphene 338 of 540 unplanned stop hours (63%) in DT-FOL, DT-ELE, DT-OTH, DT-WEB, DT-GAS and DT-VIS, the codes its SOPs give no signal or limit for (its SOPs do for DT-HTR, DT-VAC, DT-PMP, DT-EPL, DT-LAM, DT-MFC and DT-ETC: SOP-CVD-01 to 03, SOP-EP-01, SOP-TR-01 and SOP-TR-02); biologics 130 of 173 unplanned stops in DT-CTL, DT-OTH and DT-JAM. The reach of the models is small: on die-casting Line 2 the three modelled modes (hydraulics, die cooling, furnace) are 243,157 EUR, 7% of the 3.43 M, and the seven modes with a signal (those and plunger, spray, vacuum) about 391,000 EUR, 11%. **"Other" hides cost:** DT-OTH is 220 of graphene's 589 unplanned stops and 511,663 EUR on die-casting Line 2.
- **Scrap is logged where it is found.** Battery's EOL-K (134,376 EUR) is booked on the end-of-line tester; graphene's QC-RS (127,680 GBP) on inspection ([battery](../data/sample-plants/battery/baseline.md), [graphene](../data/sample-plants/graphene/baseline.md)). Warning performance matches warnings to events by asset, so a warning on the machine that caused the scrap never meets it.
- **Warm-up scrap follows long stops.** Die casting's SOP-DC-01 books warm-up shots (code WU) after any stop over 30 minutes: 20,247 shots, 436,620 EUR in the year, 352,700 EUR of it on Line 2 (DC-01 to DC-04), by `mes/scrap.csv` and `plant/costs.csv`.
- **A regulated line.** Biologics asks that Tiles is never part of a GMP decision (no lot released or rejected on its output), and that approvals and exports carry an audit trail, signatures and change control. The repository has no GxP mapping today (no mention in `docs/`).
- **Hidden and mislogged data.** Graphene's CVD-02 zone 2 thermocouple read 8 °C high from 12 January 06:00 to 6 February 10:00 2026, which spoils any fit on `runs.csv` there; the scrubber's trip is booked as a stop on each reactor ([baseline](../data/sample-plants/graphene/baseline.md)); its runs last 14 hours and the week ends on Saturday 06:00, so lead times must be in working hours; its lab data (Raman, four-point probe) is one sample per run, not per reading. Battery renamed die cleaning from `SLOT` to `DT-DIE` on 15 January 2026, and its cathode line (CT-C1, VD-C1) has no die or dryer stops, only the anode line does.
- **Missing data paths.** Battery's dry room and utilities PLC, and graphene's utilities PLC, are Modbus TCP only ([battery](../data/sample-plants/battery/README.md#data-landscape-map), [graphene](../data/sample-plants/graphene/README.md#data-landscape-map)); the edge agent has OPC UA, MQTT and SQL. The CMMS work orders (all four plants), biologics' deviations and CAPAs (`qms/`) and batch records (`batch-records/`) have no import.
- **No genealogy anywhere.** Battery, graphene and biologics keep each cell's, roll's or vial's upstream batch, coil, run or lot in their MES tables; Tiles reads none of it. Die casting has none.
- **Each plant's own gaps** (a drifting sensor, a wrong unit, a historian outage, a clock offset, booking errors) are in its README's Known gaps and feed T13.04; this plan points to them and does not list them.

Not taken from the reviews: that every plant's remaining stops lack a predicting signal. Die casting's README says so and graphene's SOPs show it for the six codes above; for battery and biologics it is a hypothesis each model's backtest tests, judged by T13.01's rule.

## Principles

1. **Read-only stays read-only.** As in ROADMAP-2: Tiles never writes to a PLC, and the Modbus connector reads only.
2. **Each month has a gate.** A month whose work needs another's output starts only when it is there. A stand-in (a sample plant, a generated period) is named in the task's checkbox when it is used.
3. **Every model earns its place on each line.** A model or template that worked on one line is backtested again on the next line's history before it goes live there, and judged by T13.01's rule.
4. **Measure as v1.0 measured,** with the rate the plant needs, and say which results are simulated.
5. **Tiles advises; people decide.** No lot is released or rejected, no process parameter under change control is changed, on Tiles' output.

## Monthly plan

### Month 13: Rules and data paths

**Goal:** how a model is judged on few events, and the connectors and imports the plants need, before any model is re-run.

- **A rule for few events:** what "beats its target" means on counts as small as 2 to 10 (T13.01).
- **Re-run on the sample plants:** the die-casting backtests repeated on the other three plants' baseline year, each report kept beside the die-casting one.
- **Modbus TCP** read-only in the edge agent; **CMMS work orders** and **deviations and CAPAs** as imports.
- **A healthy build when nobody pushes:** CI on a schedule, the runner named, the dependency rules written down.

**Gate:** none from a partner; the sample plants' files are the input. **Done when:** every model on a plant has a report judged by T13.01's rule, the three data paths import each plant's files, and a stand-in audit says which earlier tasks hold only on the die-casting plant.

### Month 14: Genealogy and a second line

**Goal:** a cell, roll or vial followed back to its batch, and a second line on each site set up from the first.

- **Genealogy as core work:** a design, an import from the MES and batch-record tables, and genealogy as columns in the correlation finder.
- **Sparse sources:** lab results per run or lot (graphene's Raman and probe, battery's peel and weld pull, biologics' release tests) in the quality check without being read as gaps.
- **A second line, on the same site and deployment:** chosen with the [assessment's scoring](pilot/assessment.md#choosing-the-pilot-problem), onboarded with the wizard with each step timed, its detector templates and model bindings applied and backtested. The partners' first picks are below, each to be scored again in T14.05.

| Plant | Pilot line (partner's reading) | Second line | First candidates (partner's reading) |
| --- | --- | --- | --- |
| Die casting | Line 2 (DC-01 to DC-04) | None clean | Melting (MF-01) scores best, 35 of 65, and is thin; its ownership is open |
| Battery | The anode line (CT-A1) | Assembly line | Welder UW-01, filler EF-01 |
| Graphene | The CVD hall | Transfer cleanroom | TL-01, TL-02, IN-01 |
| Biologics | The bioreactor seals (BR-01 to BR-04) | Fill-finish | Lyophiliser LY-01, filler FL-01 |

The scores are the partners' own, out of 65 (the assessment's weights sum to 13, times 5), and are not re-scored here. The pilot lines are the partners' own readings, not recorded elsewhere. **Die casting has no clean second line:** if T14.05 finds none, T14.06 to T14.08 do not apply to it, and the plan says so.

**Gate:** Month 13's imports. **Done when:** genealogy for the three plants that have it is imported and queried, every machine on a chosen second line has its signals mapped and a tuned detector, its coverage map shows no unexplained gaps, and the onboarding times are recorded.

### Month 15: Models for other industries

**Goal:** models and copilot questions for the other plants, ready before a customer's data.

- **Choose the industry** (or industries) with the user, and each one's modes by cost and by how many events there are.
- **A model for each of three modes,** through the registry, with a parity fixture where the browser runs it, backtested on that plant's year and judged by T13.01's rule.
- **Its copilot questions** in the evaluation, from the plant's question set.
- **The graphene process fit** that leaves out the thermocouple's drift window.

**Done when:** each model has a report that says, by T13.01's rule, beat, missed or not judged and why, and the plant's question set passes the evaluation gate.

### Month 16: Counting what Tiles saves

**Goal:** a return that is counted fairly, per plant, and a pilot period to count it on.

- **Catches counted from planned work:** a warning followed by a part changed at planned work (die cleaning, blade change, turnaround check, pre-use test, a condition-based work order) is a catch.
- **Rates as each plant needs:** per working day, per 1,000 parts, per production hour or per batch.
- **Scrap by origin:** scrap booked where it is found is traced by genealogy to where it started, then scored against warnings there.
- **Repeat failures per component** from the CMMS import, for the stops no signal predicts.
- **A generated pilot period** after each plant's baseline year, so the ROI reports can run.

**Gate:** Months 13 and 14. **Done when:** each plant's ROI figures come with their rate, catches from planned work are counted, and each plant has a generated pilot period with its checks.

### Month 17: Regulated use and a second customer's IT review

**Goal:** the controls a regulated line asks for, and the open security items closed.

- **A GxP line:** an intended-use statement (never in a GMP decision), approvals and exports as signed records with a reason, and recommendations that leave out parameters under change control. Readiness items, not a validation: that is the customer's.
- **The threat model's open actions:** signed images and releases (G-E4 / G-S2), edge tokens that expire (G-E1), a login for the API and jobs that can't migrate (G-D2), `sslmode=verify-full` to a remote database (CR-1).
- **SOC 2 Type I readiness,** with CI's evidence exported every month; **a security contact;** **TypeScript 7** ([#169](https://github.com/dipeshrohan/tiles/pull/169)), once typescript-eslint supports it ([ADR 001](adr/001-stack.md)).

**Gate:** T6.07's report back. **Done when:** the penetration test's high and critical findings are fixed, the threat model's open actions are closed or accepted with a reason, and the readiness assessment finds nothing that would qualify the report.

### Month 18: Prove it, as simulated

**Goal:** each line's return, measured on its generated pilot period and marked as simulated.

- **An ROI report per line,** each against its own baseline, with the same method and digest, in the plant's rate.
- **A simulated sign-off** by the four sessions, marked as such, and the case for a real customer.
- **Release v1.2,** by the Release workflow. **Retrospective** and the next plan.

**Done when:** each report is made and marked simulated, the four sessions have answered, and v1.2 is deployed on the pilot.

## Dropped from the first draft

- **Cross-site benchmarking, one library per organisation, the security review for cross-site reads (the first draft's T16.01 to T16.03).** None of the four plants has a second site, so there is nothing to compare and no data to test row security across sites. They return when a second site exists. The one-library idea is partly met by T14.07 (templates across lines on one site).
- **"Re-run on the partner's history" and "data quality on the partner's signals"** as written: they are now on the sample plants, and marked simulated.

## Task list

`ID` · **title** · owner · estimate in engineer-days · depends on. The owners are as in [TASKS.md](TASKS.md).

### Month 13

- `T13.01` **A rule for judging a model on few events:** the minimum events (pooled across machines of one kind) before "beats its target" can be said, an interval on the result, and "not judged" when there are fewer, written into the backtest report and the [model-author guide](guides/model-author.md) · PM+ML · 1d
- `T13.02` **Re-run on the sample plants:** detector templates (T7.02), the failure-mode backtests (T8.02–T8.04), the process model's fit (T11.01) and the recommendations' sweeps (T11.02) on the battery and graphene baseline years (not biologics: its process parameters are under change control, T17.11), templates keyed on measure, unit and machine kind, each report beside the die-casting one and marked simulated · ML · 5d · T13.01
- `T13.03` **Stand-in audit:** T2.11, T6.06, T8.01, T8.05 and T11.01 checked on the other three plants; TASKS.md says which held on the die-casting plant only · PM+ML · 2d · T13.02
- `T13.04` **Data quality on each plant's signals:** the quality reports at week 1 and week 4, and each gap fixed at source or recorded as known (the [known gaps](../data/sample-plants/battery/README.md#known-gaps) of each README are the check), and a check on the reason codes: the share of "Other" and its comment text · BE+FDE · 3d
- `T13.05` **Modbus TCP connector in the edge agent:** read-only (read holding and input registers only), an extra like the other protocol libraries, registers mapped to tags in the config, tested against a simulator; `docs/hybrid.md` and the data-landscape map updated; the library at least two weeks old; it does not wait for a partner's export · BE · 5d
- `T13.06` **CMMS work-order import:** the work-orders CSV (`cmms/work-orders.csv` in each plant) read in the browser and sent in batches like readings, kept per site with asset, component, code, type, times, parts and labour hours (T16.04 needs the component); it must not read the `episode` column (Data 1 is removing it from the files; this task does not depend on that) · BE+FE · 5d
- `T13.07` **Deviations and CAPAs import** (biologics' `qms/deviations.csv`, `qms/capa.csv`): kept per site, linked to lot and asset · BE · 3d
- `T13.08` **CI on a schedule:** a weekly run of the full CI on `main`, the runner named in every job instead of `ubuntu-latest`, and a failure that reaches an owner · TL · 1d
- `T13.09` **Dependency rules written down:** the two-week age as Dependabot's `cooldown`, VM-1's deadlines (critical 7 days, high 30) in CONTRIBUTING, and an owner for the Dependabot queue each month · TL · 1d

### Month 14

- `T14.01` **Genealogy design (an ADR):** how a lot, batch, run, roll, cell or vial and its upstream are kept, imported and queried, and how it differs from the ontology's nodes · TL+BE · 2d · T13.06
- `T14.02` **Genealogy store and import:** from battery's `mes/coils.csv` and `rolls.csv` and cell tables, graphene's `mes/runs.csv` and `rolls.csv`, and biologics' `batch-records/` (batch records are imported here, not as readings) · BE · 6d · T14.01
- `T14.03` **Genealogy in the correlation finder:** upstream batch, coil, run or lot as columns · ML+BE · 4d · T14.02
- `T14.04` **Sparse sources in the quality check:** lab results per run or lot are a source with its own rate, not gaps; the quality report says so; and a detector rule for inputs with one reading per batch, cycle or vial (biologics' cex_asymmetry, ly01.leak_rate and fl01.fill_weight) · BE · 4d · T14.02
- `T14.05` **Choose a second line per plant,** scored as the assessment scores pilot problems; die casting may have none, and T14.06 to T14.08 then do not apply to it · PM+TL · 1d
- `T14.06` **Onboard it with the wizard,** each step timed; under one day per machine · FDE+FE · 5d · T14.05
- `T14.07` **Templates across lines:** detector templates and model bindings applied to the second line, each backtested on its own history (battery's second line is assembly, the welder UW-01 and filler EF-01, which needs new templates, not the coater's); templates are keyed on measure, unit and machine kind, since biologics' "leak rate" is mL/h on a seal and µbar·L/s on the lyophiliser · BE+ML · 3d · T14.06
- `T14.08` **Onboarding fixes:** the three slowest steps of T14.06's timing made faster · FE+BE · 3d · T14.06

### Month 15

- `T15.01` **Choose the industry or industries** with the user, and each one's three modes by cost and by number of events · PM+ML · 1d · T13.01
- `T15.02` **Model 1** (registry, parity fixture, backtest on its sample plant, T13.01's rule) · ML · 5d · T15.01
- `T15.03` **Model 2** · ML · 5d · T15.01
- `T15.04` **Model 3** · ML · 5d · T15.01
- `T15.05` **Its copilot questions in the evaluation,** passing the gate · BE · 2d · T15.01
- `T15.06` **Graphene process fit without the drift window** (12 January to 6 February 2026 on CVD-02), its lead times in working hours, and the gap recorded in the report; the methane controller's drift, which reads its 30 sccm set point (SOP-CVD-03, the README's known gaps), is found by transmittance and Raman; a scrubber trip booked as five stop rows (SC-01 and CVD-01 to CVD-04) is counted once, as [baseline.md](../data/sample-plants/graphene/baseline.md) costs it, and the runs it aborted (CVD-ABT, 7 runs, 18,200 GBP) are counted against the scrubber · ML · 4d · T15.01

### Month 16

- `T16.01` **Catches from planned work:** a catch counts only when the warning came first and the planned work that followed changed a part or was condition-based; a routine job inside the lead time is not a catch by itself. Condition-based orders are few (battery 3 against 530 preventive, graphene 4, biologics 1, die casting 34, besides PL-TIP and PL-DIE), and the preventive orders of battery, graphene and biologics have no component, so where it is missing the match is the asset plus the SOP's scheduled check. The planned work's own downtime hours and parts are netted off the saving. SOP finds (a turnaround check, a pre-use test) are in the baseline year too, so only work the warning brought forward counts. Warning performance and the ROI report show catches apart from stops that happened, using T13.06's work orders · BE+ML · 5d · T13.06
- `T16.02` **Rates per plant:** per working day (shutdowns and weekends left out), per 1,000 parts, per production hour or per batch, chosen per site and kept in the report's digest; a working day comes from the plant's shift calendar (`calendar/shifts.csv`; die casting's night shift starts at 22:00 the evening before), production hours from `mes/production.csv`'s `shift_minutes` where it has them (die casting only), and the baseline notes when a plant's rules changed (biologics' CAPA-26-003, -006 and -007 changed thresholds in 2026, `qms/capa.csv`) · BE · 3d
- `T16.03` **Scrap by origin:** scrap booked where it is found is associated through genealogy with the machine upstream, and Warning performance and the ROI report score warnings there; genealogy gives an association, not a cause per unit, so the report says "associated with" until an owner writes the rule that assigns a cause · BE+ML · 4d · T14.02
- `T16.04` **Repeat failures per component** from the CMMS import, for the stops no signal predicts (die casting's electrical, robot and trim-press faults) · BE+FE · 3d · T13.06
- `T16.05` **Scrap by cause** as a line in ROI report v2 · BE · 2d · T16.03
- `T16.06` **Lead times in working hours** where a plant's calendar has gaps (graphene's 14-hour runs before Saturday 06:00, biologics' shutdown) · BE · 2d
- `T16.07` **Die-casting pilot period:** the generator extended past September 2026, covering the same months as the baseline (the summer oil-cooler trouble comes again), with warm-up scrap after stops, its planned work and the stops nothing foretells in their baseline share; the generator's assumed warning response is on the report's first line and beside every figure quoted from it, and costs are controlling's 2026 rates (`plant/costs.csv`), which the report says · ML · 3d · T16.01
- `T16.08` **Battery pilot period** (as T16.07) · ML · 4d · T16.01
- `T16.09` **Graphene pilot period** (as T16.07) · ML · 4d · T16.01
- `T16.10` **Biologics pilot period** (as T16.07) · ML · 4d · T16.01

### Month 17

- `T17.01` **Signed images and releases** with cosign, verified at install (G-E4 / G-S2, VM-3) · TL · 3d
- `T17.02` **Edge tokens that expire,** with rotation from the UI (G-E1, AC-5) · BE+FE · 3d
- `T17.03` **A login for the API and jobs that can't migrate** (G-D2) · BE · 2d
- `T17.04` **`sslmode=verify-full` enforced** to a remote database in the Helm chart (CR-1, SR 3.1) · BE · 1d
- `T17.05` **CI evidence exported every month** to the evidence store ([evidence](security/compliance-readiness.md#evidence)) · TL · 1d
- `T17.06` **A security contact:** `security.txt`, an address for vulnerability reports and a security overview for customers (COM-1) · PM+TL · 1d
- `T17.07` **SOC 2 Type I readiness:** the [timeline](security/compliance-readiness.md#timeline)'s weeks 1 to 10, from the policies (GOV-1) to the readiness assessment · TL+PM · 5d (+ auditor time) · T6.07
- `T17.08` **TypeScript 7** (#169), with typescript-eslint's support · FE · 2d · typescript-eslint supporting TypeScript 7
- `T17.09` **A GxP intended-use statement:** Tiles is never part of a GMP decision, no lot released or rejected on its output; in the guides and the partner pack · PM+TL · 2d
- `T17.10` **Approvals as signed records:** work-order exports, recommendations and change reviews keep who, when, why and the meaning of the approval, with a re-sign-in, in the audit trail; a readiness item, not a validation · BE+FE · 5d
- `T17.11` **Parameters under change control** flagged on a recommendation's limits and left out of its sweeps; the card says it is advice · BE · 2d

### Month 18

- `T18.01` **An ROI report per line,** on each plant's generated pilot period against its own baseline, in the plant's rate, each marked simulated, with the assumed warning response on its first line and how much of the stop cost the models can reach (die casting: about 7% for the three modelled modes) · PM+ML · 4d · T16.01–T16.10, T14.07
- `T18.02` **Simulated sign-off** by the four sessions on their reports, marked as such, and the case for a real customer; a biologics report is also read by its QA (the partner's proposal) · PM+TL · 1d · T18.01
- `T18.03` **Release v1.2** by the Release workflow · TL · 1d
- `T18.04` **Retrospective** and the next plan · PM+TL · 1d · T18.02

**Totals:** 48 tasks, about 144 engineer-days of build work (Month 13: 26, 14: 28, 15: 22, 16: 34, 17: 27, 18: 7), before review, the auditor's and vendor's time, and overruns. The first draft had 30 tasks and 77 days.

## Risks

| Risk | Mitigation |
| --- | --- |
| There is no real partner, so every return is simulated | Each report says so; T18.02 is a simulated sign-off and closes no real-partner task; the open tasks stay in "Before it starts" |
| The generated pilot period proves only the generator: catches there are an assumption we wrote, not an effect Tiles had | T16.07 to T16.10 say in the report what response the generator assumes; the ROI reports test the pipeline and the arithmetic, not Tiles' value |
| Too few events per mode to score a model | T13.01's rule; "not judged" is a result; the repeat-failure view (T16.04) and catches from planned work (T16.01) reach what a model cannot |
| Most stop cost has no signal that predicts it | The plan does not promise it; T16.04 shows repeat failures per component, and the report says how much of the cost no model targets |
| Scrap booked on the wrong machine | Genealogy (T14.02) and scrap by origin (T16.03) before the ROI reports |
| A second line is a different kind of plant, or none is clean (die casting) | T14.05 may find none and says so; templates are backtested per line (T14.07) |
| The Modbus library or a CMMS file shape surprises | The connector is read-only and tested on a simulator; the work-order import ignores columns it doesn't know and doesn't read `episode` |
| The GxP items are taken for a validated system | T17.09 and T17.10 say readiness item, not a validation; validation is the customer's |
| Penetration test or audit findings take longer than a month | Book the vendor and the auditor before month 15; month 17 closes only high and critical findings and records the rest |
| CI breaks between pushes, as in November 2026 (#392) | A scheduled run and a named runner (T13.08) |
| typescript-eslint doesn't support TypeScript 7 in the window | T17.08 waits; TypeScript stays on 6.0.x ([ADR 001](adr/001-stack.md)) |

## Decisions and open questions

Open, for the user (none answered here):

- **The window.** Nov 2027 to Apr 2028 is Tiles' own calendar from ROADMAP-2. The sample plants' year ends in September 2026, so at the window's start it is 13 months old, and the generated pilot period would sit after it. Should the plans move to a date instead, and which?
- **The minimum events in T13.01.** What number of events, pooled across machines of one kind, is enough to say a model beats its target? Below it the result is "not judged".
- **Warm-up scrap.** When a stop is avoided, does the ROI report also count the warm-up scrap that stop would have caused (352,700 EUR a year on Line 2)? It would raise die casting's figure.
- **Which industries for Month 15,** and whether all three other plants or fewer.
- **The real-partner tasks.** They stay open; should any be re-scoped now that the partner is simulated?
- **How strict the GxP line is.** T17.09 to T17.11 are readiness items; is that the scope the user wants for a regulated customer?

Settled by the user (2026-12-11): the four plants' companies play the partner; a second line on the same site and deployment; genealogy as core work; Modbus, CMMS work-order, deviation, CAPA and batch-record data paths; avoided stops counted from planned work; rates as each plant needs; a generated pilot period after each baseline year.

## Issues to create once approved

One parent issue per month (Month 13 to Month 18) and one issue per task, labelled `month-N` and `role:*` as before:

- T13.01 A rule for judging a model on few events
- T13.02 Re-run on the sample plants
- T13.03 Stand-in audit
- T13.04 Data quality on each plant's signals
- T13.05 Modbus TCP connector in the edge agent
- T13.06 CMMS work-order import
- T13.07 Deviations and CAPAs import
- T13.08 CI on a schedule
- T13.09 Dependency rules written down
- T14.01 Genealogy design (an ADR)
- T14.02 Genealogy store and import
- T14.03 Genealogy in the correlation finder
- T14.04 Sparse sources in the quality check
- T14.05 Choose a second line per plant
- T14.06 Onboard it with the wizard
- T14.07 Templates across lines
- T14.08 Onboarding fixes
- T15.01 Choose the industry or industries
- T15.02 Model 1
- T15.03 Model 2
- T15.04 Model 3
- T15.05 Its copilot questions in the evaluation
- T15.06 Graphene process fit without the drift window
- T16.01 Catches from planned work
- T16.02 Rates per plant
- T16.03 Scrap by origin
- T16.04 Repeat failures per component
- T16.05 Scrap by cause
- T16.06 Lead times in working hours
- T16.07 Die-casting pilot period
- T16.08 Battery pilot period
- T16.09 Graphene pilot period
- T16.10 Biologics pilot period
- T17.01 Signed images and releases
- T17.02 Edge tokens that expire
- T17.03 A login for the API and jobs that can't migrate
- T17.04 `sslmode=verify-full` enforced
- T17.05 CI evidence exported every month
- T17.06 A security contact
- T17.07 SOC 2 Type I readiness
- T17.08 TypeScript 7
- T17.09 A GxP intended-use statement
- T17.10 Approvals as signed records
- T17.11 Parameters under change control
- T18.01 An ROI report per line
- T18.02 Simulated sign-off
- T18.03 Release v1.2
- T18.04 Retrospective

Then add a "Months 13–18" section to [TASKS.md](TASKS.md) with the issue links, as ROADMAP-2's tasks have.
