# Tiles: 6-month roadmap

**Window:** 2 Nov 2026 – 30 Apr 2027 · **Next:** [ROADMAP-2.md](ROADMAP-2.md) (May – Oct 2027) · **Task breakdown:** [TASKS.md](TASKS.md) · **UI and UX plan:** [UI-PLAN.md](UI-PLAN.md)

## Where Tiles is today

Tiles is a working front-end demo with five modules: Copilot, Ontology, Process & Quality, Factory Physics and Design Studio. It has 19 unit tests. It has no backend, no real data connections and no login. All plant data is synthetic and stored in the browser, and the copilot is rule-based.

## Six-month goal

Tiles v1.0 running on one real production line at a design-partner plant. It connects to live machine data, sends downtime warnings that people act on, and shows a measured return on investment (ROI) that justifies a paid contract.

## Assumptions

- **Team of about 6:**
  - Tech lead (TL)
  - 2 backend or data engineers (BE)
  - Frontend engineer (FE)
  - Physics/machine-learning engineer (ML)
  - Engineer working on site at the customer, from month 3 (FDE)
  - Part-time design and product help (PM)
- **With fewer people,** stretch each month to about six weeks, or cut the stretch items marked ◇.
- **Design partner:** a plant willing to pilot is lined up by the end of month 2.

## Target architecture

| Layer | Choice | Why |
|---|---|---|
| Frontend | TypeScript + Vite; port the existing `js/lib` modules as they are | Keeps the tested logic and adds type safety |
| API & analytics | Python (FastAPI) | Physics and data science tooling lives in Python |
| Storage | PostgreSQL + TimescaleDB for time series; ontology stored as tables in Postgres | One database to run; add a graph database only if queries demand it |
| Jobs | Task queue backed by Redis | Sweeps, detection and ingestion stay out of the API |
| Data connectors | Edge agent on site (OPC UA, MQTT, SQL) that only sends data outward | Plant IT approves outbound-only connections; no inbound ports |
| Login | Single sign-on (OIDC); organisation → site → role permissions | Enterprise requirement from day one |
| AI | Claude API with tool use, wrapping the existing copilot skills | Answers stay grounded in tool output |
| Hosting | One managed cloud first; customer-hosted (BYOC) from month 5 | Covers cloud, customer-hosted and hybrid installs with one codebase |

## Monthly plan

### Month 1: Foundations
**Goal:** turn the demo into a real product codebase without losing anything that works.
- Merge PR #1. Set up automated checks on GitHub (lint, type checks, tests, browser smoke test).
- Migrate to TypeScript + Vite, porting `js/lib/*` with its tests.
- Set up FastAPI, Postgres/TimescaleDB, the database schema and Docker Compose.
- Move ontology change tracking (stage, commit, revert, health check) to the server.
- Add single sign-on and an audit log.
- Write up the ISA-95-aligned data model.

**Done when:** two users on different machines see the same ontology history, and checks run on every PR.

### Month 2: Real data in
**Goal:** replace the synthetic generators with live and historical plant data.
- **Edge agent v0:** OPC UA and MQTT, buffering while offline, outbound-only TLS.
- **Historical data:** CSV and historian bulk import for backfill.
- **Data quality:** a signal catalogue (tag → unit → sample rate) and checks for gaps, stuck values and unit mismatches.
- **Agentic ingestion v1:** suggests which ontology node each raw tag belongs to; an engineer approves or rejects each suggestion.
- **Change approvals:** a reviewer approves ontology changes, which are shown as diffs.
- **Design partner:** run the assessment and pick the one problem to prove.

**Done when:** one month of real data from the partner's target machine is stored and mapped in the ontology.

### Month 3: Operations analytics on real data
**Goal:** the Factory Physics and Quality modules work on the partner's data.
- **Virtual sensor framework:** a model registry, with plunger friction as the first registered model.
- **Detection:** streaming detection job, tuned on the partner's history.
- **Warning workflow:** raise, acknowledge, assign, record the outcome, and notify by email or Teams.
- **Events:** import downtime and scrap events from the production-tracking system (MES) and measure warning precision and warning time automatically.
- **Correlation finder v2** on real batch tables, with saved insights.
- **Pilot kickoff:** the on-site engineer starts at the plant.

**Done when:** on backtested partner data, warnings catch at least 50% of the targeted downtime events, with a false-alarm rate the shift lead accepts.

### Month 4: Copilot and Design Studio
**Goal:** make the AI layer real and give R&D users a backend.
- **AI copilot:** Claude API with tool use; every answer cites the tools behind it, and the copilot declines when no tool supports an answer.
- **Copilot evaluation:** 100+ partner questions; the automated checks fail if accuracy or grounding drops.
- ◇ **Document search** over SOPs and manuals, with page citations.
- **Design Studio backend:** model registry, sweeps as background jobs, runs stored server-side with lineage, PDF and JSON audit export.
- ◇ Register models from GitHub or an HTTP endpoint.

**Done when:** copilot evaluation is ≥ 85% correct with 0 unsupported claims, and a design run can be traced end to end.

### Month 5: Pilot in production and enterprise hardening
**Goal:** the pilot runs live, and the product passes an enterprise IT review.
- **Live pilot:** live warnings with weekly tuning reviews.
- **Security:** role-based permissions per site, single sign-on with the customer's identity provider, encryption at rest, secrets management, threat model, IEC 62443 gap list.
- **Deployment:** customer-hosted install (Helm + Terraform) and hybrid edge mode.
- **Operations:** monitoring, backups and restore drills, load test (10k signals at 1 Hz).
- **UX:** shopfloor tablet views and a site → line → machine navigator.

**Done when:** the pilot has 4+ weeks of live warnings with outcomes logged, and the security review is passed or has a clear list of remaining items.

### Month 6: Prove value, ship v1.0
**Goal:** turn the pilot into evidence and a releasable product.
- **ROI report:** downtime hours avoided, scrap reduced, warning time and false-alarm rate, compared with the month-2 baseline.
- **v1.0 release:** versioned releases and upgrade path, documentation, onboarding for a new site.
- **Security:** penetration test and fixes; SOC 2 / ISO 27001 readiness plan.
- ◇ **App Studio** templates for configuring new use cases without core code changes.
- **Next six months:** plan the second line or site.

**Done when:** v1.0 is tagged, the partner signs off on the ROI report, and a production deployment is quoted.

## Milestones

| End of | Milestone |
|---|---|
| Month 1 | Shared backend, single sign-on, server-side ontology history, automated checks |
| Month 2 | Live partner data ingested and mapped |
| Month 3 | Warnings validated on real history; pilot started |
| Month 4 | Grounded AI copilot with an evaluation suite; Design Studio backend |
| Month 5 | Live pilot; enterprise security and customer-hosted install |
| Month 6 | ROI proven; v1.0 shipped |

## Risks and mitigations

Reviewed monthly (T0.02). Reviewed 2026-11-18 (the review before: 15 October 2026). Since then 1.0.0 is tagged (`v1.0.0`, [#381](https://github.com/dipeshrohan/tiles/pull/381)) and the second plan's software is built up to the ROI report v2 (T7.01 to T12.01, but T7.04), all on the [sample plants](../data/sample-plants/README.md) rather than the partner's line. Everything still open needs the design partner or other people, so the first risk still decides the plan. The month's figures are in [the metrics report](metrics/2026-11.md).

| Risk | Mitigation | Where it stands |
|---|---|---|
| No design partner, or slow data access (biggest risk) | Secure the partner before month 2. Plan for CSV/historian backfill if live access is late. Keep developing against public datasets (NASA turbofan, SECOM) in the meantime | **Open, and still blocking.** The assessment (T2.16), data access (T2.17), tuning (T3.06), the kickoff (T3.14), go-live (T5.01), the tuning reviews (T5.02), the ROI report on real data (T6.01), mapping the rest of the line (T7.04) and both sign-offs (T6.02, T12.02) all wait on it. Since the last review, four simulated plants stand in for partner data (die casting, battery cells, graphene film, biologics: [#370](https://github.com/dipeshrohan/tiles/pull/370), [#371](https://github.com/dipeshrohan/tiles/pull/371), [#374](https://github.com/dipeshrohan/tiles/pull/374), [#373](https://github.com/dipeshrohan/tiles/pull/373)), each complete as a partner would hand it over, to rehearse the visit with the [assessment kit](pilot/assessment.md) |
| Warnings don't transfer to real machines | Backtest before going live; treat thresholds as configuration, not code; track precision and warning time on a dashboard from day one | Tooling done: the backtest, Warning performance, detector templates (T7.02) and the ROI report. Of the three failure-mode models (T8.02 to T8.04, [#375](https://github.com/dipeshrohan/tiles/pull/375)), the accumulator and die cooling beat their targets on the die-casting sample plant's year and the furnace heater, on 4 stops, is not judged by T13.01's rule of 5 stops and stays unbound until it is ([backtests](../data/sample-plants/die-casting/backtests/summary.json)). That year is simulated with its precursors built in, so it shows the tooling works, not that warnings transfer. **Open** until T3.06 runs on partner history |
| Copilot inventing answers | Tool-only answers, an evaluation gate in the automated checks, visible step traces | Grounding check and evaluation gate in CI, now on 18 cases from a known plant (the root-cause case added with T10.03, [#364](https://github.com/dipeshrohan/tiles/pull/364)). Each sample plant's question set (108 to 128 questions) is answered by an oracle through the grounding check in CI's Sample plants job. No score from Claude is kept in the repository. **Open:** the 100+ real partner questions (T4.05) need the partner |
| Too much scope | Cut ◇ items first. Never cut data quality checks, the evaluation suite or the audit log | **Closed for now:** no ◇ items left open, and the second plan's build tasks are done but T7.04. Nothing to cut |
| Plant IT/OT security approval | Outbound-only edge agent, security review started in month 3, customer-hosted option | The [partner review pack](security/partner-review.md) is ready to share (T3.15, not yet shared: it needs the partner). **Open:** the external penetration test (T6.07) still has no vendor, and 1.0.0 was tagged before it ran, so it must finish before 1.0 is deployed on the pilot (the half of T6.09 still open). The threat model's G-D2, G-E1, G-E3 and G-E4 / G-S2 (signed releases and images: neither workflow signs yet) are still [open actions](security/threat-model.md#actions) |
| The interface isn't tested with real users | The UI plan's two moderated studies (U1.01, U6.07) and the shop-floor field round (U5.08) | **Open.** The [study kit](ui/research/README.md) and the [field round](pilot/field-round.md) are ready; neither has run, so the SUS and task measures have no numbers yet |
| German and accessibility unchecked by people | A native speaker reviews the German (U6.03); the five flows are walked with NVDA and VoiceOver (U6.04) | **Open.** Automated checks pass (the pseudo-locale, axe, reflow, forced colours); axe 4.14's new findings were fixed in [#392](https://github.com/dipeshrohan/tiles/pull/392), whose German labels are marked for review. The people-run checks haven't been done |
| CI breaks when GitHub changes its runners or tools (new, November 2026) | Take each month's minor and patch updates once they are two weeks old; fix what a new runner breaks in the same pull request | **Mitigated:** the runners' move to Ubuntu 26.04 and a new Chromium broke the kind, print and morph checks; [#392](https://github.com/dipeshrohan/tiles/pull/392) made `main` green again. It can happen with any runner image |
| A security advisory with no fixed release (new) | `scripts/npm-audit.js` fails on a high or critical advisory unless `scripts/npm-audit-allow.json` names it with a reason and a date to look again; an entry past its date, or no longer reported, fails too ([#392](https://github.com/dipeshrohan/tiles/pull/392)) | **Open:** picomatch's GHSA-fc5q-39xc-vjpf (every version up to 4.0.7) is allowed until 2026-12-15. It reaches only vite and vitest at build and test time; nothing that ships uses it. The images' certifi and uv advisories were fixed in [#392](https://github.com/dipeshrohan/tiles/pull/392) |
| Tools held back by their dependants (new) | Pin, say why where the pin is, and move when the dependant catches up | **Open:** TypeScript stays on 6.0.x until `typescript-eslint` supports TypeScript 7 ([ADR 001](adr/001-stack.md)). paho-mqtt waited two weeks for 2.2.0, now taken ([#393](https://github.com/dipeshrohan/tiles/pull/393)) |
| A release can't be tagged where tags can't be pushed, as in an agent's session (new) | The Release workflow, run by hand with a version and a commit on `main`, makes the tag itself after the same checks ([#383](https://github.com/dipeshrohan/tiles/pull/383), [releasing](releasing.md)) | **Closed:** worked around |

## Metrics to track monthly

- **Warnings:** recall, precision and median warning time.
- **Copilot:** evaluation accuracy and unsupported-claim rate.
- **Data freshness:** time from sensor to dashboard.
- **Adoption:** weekly active users on the pilot line.
- **Ontology:** health score.
- **Onboarding:** time to bring a new machine online (target: under 1 day by month 6).
