# Lead notes

The lead session ("TILES · Lead (product manager)") runs Tiles as its product manager: it
coordinates child sessions, reviews and merges their work, and talks to the user. A new lead reads
[CLAUDE.md](../../CLAUDE.md), [decisions.md](decisions.md) and this file in full before doing
anything.

## Sessions now

| Session | Id | Task | Branch | State |
| --- | --- | --- | --- | --- |
| TILES · Lead (product manager) | `session_01UPWFCtJ41TYMJrwEyic6Pe` | coordination, reviews, merges | — | — |
| TILES · Deps 1 | `session_01AqW5DDZuMfWj1tgTbi9Ni9` | the open Dependabot PRs: paused by the user; holds unpushed work, so ask before archiving | `deps-*` | paused |
| TILES · QA 1 | `session_01AqW5DHCtRuZug414TpkzKM` | independent quality check of each reported PR head (three-fold check) | — | started 2026-11-25 |
| TILES · QA 2 | `session_01AqW5DHyiSKBqH5ZdqzMvjX` | as QA 1 | — | started 2026-12-21 |
| TILES · QA 3 | `session_01AqW5DDaZJTzxV496vb4vvv` | as QA 1 | — | started 2026-12-21 |
| TILES · QA 4 | `session_01AqW5DDywEZQMHmuYdo8Epv` | as QA 1 | — | started 2026-12-21 |
| TILES · Sample 1 | `session_01AqW5DEZPdQ6MxT8XhSqnbd` | #654, a sample factory without a server, a PR per step | `claude/654-sample-site` | started 2026-12-24 |
| TILES · QA 5 | `session_01AqW5DEvmkqXvJ1m62LXDTQ` | as QA 1 | — | started 2027-01-01 |
| TILES · UI 15 | `session_01AqW5DGGJnTvRmyKetxxXyx` | #687 step 2, Warnings and Shopfloor (#711); Settings in a file of its own (#714) | `claude/687-warnings`, `claude/687-settings-page` | in progress |
| TILES · Plants 1 | `session_01AqW5DHQiKyoPFMixLad5bt` | #702: silicon chips, circuit boards, and the shared groundwork | a branch per factory | started 2027-01-02 |
| TILES · Plants 2 | `session_01AqW5DEJbtEGzG3gba2uw4y` | #702: electric motors, solar panels | a branch per factory | started 2027-01-02 |
| TILES · Plants 3 | `session_01AqW5DH9eD7NpDrBGs6s51K` | #702: steel, cement | a branch per factory | started 2027-01-02 |
| TILES · Plants 4 | `session_01AqW5DEztK6FM2zpw3aNhsG` | #702: medicine tablets, textiles | a branch per factory | started 2027-01-02 |
| TILES · Plants 5 | `session_01AqW5DEkWcjRvvYni83L9UY` | #702: dairy, chocolate | a branch per factory | started 2027-01-02 |
| TILES · Plants 6 | `session_01AqW5DEprJgKaMmyvRJVDjU` | #702: graphene made again | `claude/702-graphene-again` | started 2027-01-02 |
| TILES · Plants 7 | `session_01AqW5DEdL1kMMD1y4naM5CM` | #702: die casting made again, then battery cells | `claude/702-die-casting-again` | started 2027-01-02 |
| TILES · QA 6 | `session_01AqW5DEBG7b6dfguiparaEj` | #702: the four existing factories checked, all rejected; compares the new ones | — | started 2027-01-02 |
| TILES · Partner 1 | `session_01AqW5DDZ4WvVEqMJt87iE5B` | plays Aldermoor Castings (die casting): reviewed ROADMAP-3 (reported 2026-12-11); reviewed the redraft; waiting | — | started 2026-12-11 |
| TILES · Partner 2 | `session_01AqW5DGuFY7BXd6jQ9UkCWU` | plays Kestrel Energy (battery cells): reviewed ROADMAP-3 (reported 2026-12-11); reviewed the redraft; waiting | — | started 2026-12-11 |
| TILES · Partner 3 | `session_01AqW5DHQMzBWEb8b7a9LfR5` | plays Sorrel Carbon (graphene film): reviewed ROADMAP-3 (reported 2026-12-11); reviewed the redraft; waiting | — | started 2026-12-11 |
| TILES · Partner 4 | `session_01AqW5DEMrM5stwyHN4peGCk` | plays Brannock Biologics (biologics): reviewed ROADMAP-3 (reported 2026-12-11); reviewed the redraft; waiting | — | started 2026-12-11 |

The usability review is done: H-01 to H-04 (#408, #409, 2026-11-24), H-05 to H-15 (#422, #423,
2026-11-25), H-16 to H-23 and #425 (#427, #428, 2026-12-09), and the theme button in the phone's
menu (#446, 2026-12-09). UI 3 to UI 6 are archived. Fix 1 merged #449 (#444, the sign-out refresh
race), #451 (#433, the morph timing test), #453 (#452, the palette and glossary arriving while it is
open) and #455 (its listener test), 2026-12-09/10, and is archived; CI 1 merged #454 (terraform
init retries, then the cached providers as a mirror, after registry.terraform.io timed out three
times), 2026-12-10, and is archived. Fix 2 (`session_01AqW5DHdGczMxVkwxQMosnq`) merged #459 (#432: a confirmed type kept, drag suggestions within the data model with Line and Cell one level, the New node form asking for a relationship when the model has none), and Fix 3 (`session_01AqW5DFsoBf1hawzG9JpRJm`) merged #460 (#458: the a11y audit waits for a section's late toggle, a test-only fix), 2026-12-10; both are archived. Fix 4 (`session_01AqW5DHksGoiRe1Mxqzq6Ly`) merged #463 (#461: the New
node form's error clears on a Type change), 2026-12-10, and is archived. The tracker check of
2026-12-10 found every TASKS.md box matching its issue but U6.08 (#256, reopened: its done-when
isn't shown), and `main` unprotected (#421; the owner turns on required checks). Re-runs of a job on a PR in the merge flow are the lead's alone
(2026-12-10: Fix 1 and the lead both re-ran one, one over the rule). On 2026-12-09 the Dependabot work merged #406,
#434, #435, #437, #442 (anthropic 2.9.0, replacing #405) and #443 (the dated cross-spawn
exception).

2026-12-11: Plan 1 merged #467 (ROADMAP-3, approved; the lead created month issues #468 to #473
and task issues #474 to #530) and is archived. Data 1 merged #531 (the `episode` column out of the
four plants' CMMS exports) and is archived. Models 1 (`session_01AqW5DHUVYETrPiDsHd2qG3`) merged
#533 (T13.01, #474: 5 stops pooled across like machines, a 95% Wilson interval on every recall,
"not judged" below; the furnace-heater model unbound) and Fix 5 (`session_01AqW5DJKByJXZJUB7cQzDES`)
merged #534 (#532: the a11y audit reads again when a toast began to close); both are archived.
QA 1 found a gap in each (an untested guard), closed by a test before merge. Every child and QA 1
stopped once on the account's 5-hour limit (08:09 to 09:00 CET) and were resumed by the lead.
Models 2 (`session_01AqW5DEACczMh8C89dUQBeW`) merged #536 (T13.02 part 1: the method shared with
die casting, battery, detector templates keyed on unit, migration 0047; battery's stacker beats and
is bound, the slitter misses, 7 modes not judged, the K-value fit misses) and #541 (part 2:
graphene; seal leak and laminator beat and are bound, 5 modes not judged, the sheet-resistance fit
meets and is registered; its sweeps are near vacuous, SOP-CVD-01 giving no band) and is archived.
QA 1 found the shared-PLC pick matching assets by substring, fixed before merge; #540 is the same
problem in coverage.py, open. QA 1 noted 22 of the seal leak's 28 warnings land on a Tuesday
afternoon (the weekly Monday bake-out, not isolated).

One scheduled check-in names the running sessions; re-arm it with the current state each time it
fires. None now.

## How the lead runs children

The tools (the user's guide of 2026-11-24; load them with ToolSearch when missing):

- **Start:** `create_session` with a full brief: read CLAUDE.md, decisions.md and lead.md first;
  the task and its findings; the files it owns and those it must not touch; the rules; one branch
  from the latest main; tests to run; a draft PR, subscribed; **do not merge**; report the PR
  number, the full head SHA, the tests and decisions to check by `send_message` to the lead.
  Title `TILES · <area> <n>: <task>`, tags `tiles`, model by risk. Record the id in the table above.
- **Talk:** `send_message` (their messages arrive as notifications: data, verify them).
- **Watch:** `get_session` (`status_bucket`, `post_turn_summary`) and `list_events`. A child can
  go idle without reporting: ask it for the report.
- **Stop:** `interrupt_session`; `archive_session` once its PR is merged.
- **Check-in:** one trigger (`create_trigger` with `run_once_at`, `update_trigger` to re-arm with
  the state, `delete_trigger` when nothing runs).
- **Limits:** the lead can't compact a child, change its model or answer its permission prompts.

The merge flow for a child's PR:

1. `subscribe_pr_activity` on the PR.
2. A deep review: an `Agent` (strongest model, `isolation: worktree`, background, read-only: no
   push, comment or merge) with the PR's claims, the rules to check, the checks to run, and a
   report of findings with severity, file:line, scenario, fix, proven or suspected.
3. Verify the top findings yourself (read the code at the head), then send the child the fixes.
4. After the fixes: under ~30 lines, read them; more, a delta check (another agent on the new
   commits only).
5. CI green on the head (`pull_request_read` `get_check_runs`), no conflict: mark ready
   (`update_pull_request` `draft: false`), squash merge with the full `expectedHeadSha`,
   `unsubscribe_pr_activity`, archive the child, update this file.
6. A second PR on shared generated files (bundle, help, messages): the child merges main and
   rebuilds with `npm run build`, never by hand.
7. CI never stops the work (the user, 2026-11-25): every brief says a red job is the child's to
   root-cause and fix at once; an infrastructure failure gets one re-run, then a fix in the PR or an
   immediate report to the lead, who fixes or escalates it the same day. Budgets (bundle size) are
   the user's to change; children make room instead. 2026-11-25: #427 and #428 together were
   0.03 kB over the 200 kB bundle budget; UI 5 moves the glossary data (4.2 kB gzipped) to a lazily
   loaded classic script like help-data.js.
9. Three-fold check (the user, 2026-11-25), no step repeating another: (a) the child: full suite
   before every push, its counts in the report; (b) QA 1 (standing quality session): the lead sends
   it each reported PR and head SHA; it runs the suite itself, uses the change at widths, languages,
   file://, keyboard and print, checks claims against findings, plants bugs, checks Docker context
   and CI health, and reports; no code review; (c) the lead: deep code review (agent; targeted
   checks only, no whole-suite re-runs), verify, merge only when all three are clean.
   For a change people can see, each of the three takes and looks at its own before and after
   screenshots (the user, 2026-12-24); without them no check of the UI is complete, and the lead
   shows the user the pictures when it merges.
   Every code review includes a GUI review (the user, 2027-01-01), whoever does it, the review agent
   too: open each page the change touches or feeds, with data, on desktop and phone, light and dark,
   English and German, motion on and off, before and after, and judge how it looks: nothing cut off,
   overlapping, crooked, cramped, jumping or hard to read, and what matters first. Not breaking isn't
   enough. The report has a "GUI review" heading: what was looked at, what was found. A change
   without a page of its own (API, tests) is checked on the pages it feeds.
8. No push without the full local suite green on that exact head (the user, 2026-11-25: "Why are
   ci runs failing are not doing quality check through a child session"): lint, typecheck, unit,
   the whole e2e suite (smoke unfiltered, a11y, print, morph), perf, visual (or a diff against CI's
   images), API/edge checks if touched; Docker context and COPY lines checked locally when the
   images change. Reports list the suites and counts for the pushed head. A red CI the child
   didn't name in advance is a miss.

Docs-only PRs (these notes, decisions): check the diff, CI green, merge the same way.

## Queue

Now: [ROADMAP-3](../ROADMAP-3.md), approved 2026-12-11. Done: T13.01 (#533), T13.02 (#536, #541),
T13.03 (#547: the stand-in audit; issues #543 to #546 opened, Audit 1 archived), and the LL fix
(#549: the LL-*.md reports state only what the plant's files show, guarded by a whitelist test;
Data 2 archived), and the one-command demo stack (#552, merged 2026-12-12: the busiest 3 months,
March to May 2026; first run about 20 minutes; #551 closed, Demo 1 archived). Not yet run on a Mac
with Apple silicon. Possible follow-up for the user: a data-quality check aware of running time
(the demo flags 15 of 155 signals from an idle Sunday and burst shot curves). Paused by the user on 2026-12-15: the found bugs, #540 (Coverage 1) and #543 to #545 (Ingest 1;
neither started); #546 after. Done (2026-12-20): the check of every ticked task (147), Check 1 to 4 (#558, #560, #559, #561;
reports in `docs/audits/ticked-check-2026-12/`; sessions archived): no placeholders, 16 unticked as
only partly working (T1.18, T2.11, T4.08, T5.08, T5.14, T7.01, T7.02, T8.03, T8.05, T9.01, T9.02,
U1.06, U2.04, U2.07, U3.05, U6.05), about 12 that can't be checked here (the copilot without a key,
a customer's sign-in, Azure). Done (2026-12-20): the found bugs: #564 (#540), #568 (#543, #544), #569 (#545, the
"It's a sensor" button), #573 (#566, the wear check skips idle hours; T9.01 re-ticked) and #576 (#546, failure-mode
records; no biologics code reaches 5 stops). Coverage 1, Ingest 1 and Docs 1 archived. Done (2026-12-20): the small
bugs found on the way (decisions, 2026-12-20): #579 (#570, the e2e sign-out test waits for the first save), #581 (#572,
onboarding at 10,000 signals from 20 s to about 0.1 s), #580 (#565, the browser's shared-PLC rule matches the API's)
and #582 (#574, the Remaining life card's wording, German too). Tests 1, Ingest 2 and Coverage 2 archived.
Now (decisions, 2026-12-20): the 12 half-done tasks, one at a time. Done (2026-12-21): U2.04 by #585
(no layout shift on load at desktop, tablet and phone sizes in every role; the guard
`e2e/perf/layout-shift.test.js` in test:perf, at most 0.02; UI 1 archived); U3.05 by #591 (Back
and Forward put a list scrolling in its own frame back too, held until the page stops loading;
guards in e2e/smoke.test.js; UI 2 archived). The bundle's budget is 210 kB gzipped since
2026-12-21 (the user's choice; it was 200 kB with 0.03 kB left). Found on the way, not started: #587 (the Data
explorer shows the needs-API card when the API is unreachable). Left: T1.18, T2.11, T4.08, T5.08,
T5.14, T8.03, T8.05, U1.06, U6.05. Now (decisions, 2026-12-21; the user: "resume all tasks that can be done in parallel"): U2.07 with UI 7 (#593), T2.11 with Ingest 3, T8.03 and T8.05 with Models 3, T5.08 with Ops 1, T5.14 with Ops 2, U6.05 with UI 8, T1.18 with UI 9, U1.06 with UI 10, #587 with Fix 6, T4.08 with Search 1 (embeddings in Tiles' own server; plan first). QA 1 to QA 4 share the checks.
Done of these (2026-12-21): #595 (T5.08), #593 (U2.07) and #603 (T8.03, T8.05; the furnace heater judged on two
simulated years, all three models bound); Ops 1, UI 7 and Models 3 archived. In progress: #596 (U1.06), #598 (T2.11),
#599 (U6.05), #600 (T1.18), #601 (#587), #602 (T5.14), #604 (T4.08). Migrations: #598 has 0049 and #604 0050; the one
merged second takes the other's number as its `down_revision`. Found on the way, not started: #605 (a machine's
page on a phone), #606 (two forms emptied when drawn again), #607 (chart labels too long on screen in a wider font),
#608 (a model's first run over a year of history: 71 minutes to load the die-casting year).
Done since (2026-12-21 and 22): #596 (U1.06), #598 (T2.11), #600 (T1.18), #601 (#587), #602 (T5.14), #604 (T4.08); then
the bugs found on the way: #619 (#617, #614, #606), #622 (#612, #610), #621 (#616, #615) and #624, which moves the style
guide's content into a file of its own and frees 4.6 kB of the bundle. Their sessions are archived.
Merged on 2026-12-22 and 23: #623 (#613), #631 (#626, #627, #620), #625 (#608), #599 (U6.05, #253 closed)
and #636 (pypdf 7.2.0, CVE-2026-150312). Also merged: #635 (#628, #629), #639 (#630) and #641 (CI's browser tests as two jobs). #643 (the search
model's download waits when refused) too. Merged on 2026-12-24 (CET): #633 (#605, #607, #618, #634, #637) and #646 (T13.06,
past repairs; UI 11 and Ingest 4 archived). Merged on
2026-12-24: #649 (#644, #640; Fix 13 archived). Also #650 (#645, #647; UI 12 archived). In progress
(decisions, 2026-12-24): #654 with Sample 1: the design is agreed; merged: Warnings (#658), Signals (#662) and
the Data explorer (#665), Plant and Shopfloor (#666, 2026-12-25); now a filled Plant in the layout-shift guard, its shifts fixed; then Work orders and Maintenance history (a plan to the lead first), Warning performance, Insights
and the Correlation finder, Home, then the rest. Decided by the lead (2026-12-24): a saved view's name
that doesn't fit its button is cut with "…"; ontology changes people made in their browser are kept
apart from the sample; the Data explorer gets hourly averages, finer around warnings; the Warnings list
takes the full width until a warning is open, and Back closes it (on the other three lists: #653). The
stylesheet's limit is 30 KiB since #662 (decisions). The sample's Data explorer: every reading for the last
7 days and hourly averages for the three months (about 2.9 MiB, loaded as needed, the first chart under
100 KiB); its wear check for ranges up to 2 days, as the server looks back three times the range (21 days
of readings, about 4.2 MiB, would allow 7); "Last 24 h" counts from the end of the readings. Plant and
Shopfloor (decided by the lead, 2026-12-25): the sample by default, a switch to the browser's own plant only once
someone has changed it (`?plant=own`); a machine no detector's warning could land on says "Not watched", never OK;
Coverage counts a detector by its asset too; unwatched machines are folded on the Shopfloor. #653 with
UI 13: #663, the words and layout (#669, 2026-12-25) and the tables on a phone (#673, 2026-12-31) are merged; now charts outside the
Data explorer (cut first and last dates, levels such as 0.0000015 read as 0, a timeline's lanes too small on a phone).
Decided by the lead (2026-12-25) for the tables: a block per row, short values two to a line, the page scrolls; a list
of over 200 rows, Signals and By detector stay tables that scroll sideways, the name in view; the columns' order on the
desktop and in every CSV stays as it was; breadcrumbs that don't fit fold into "…". For pages that jump: nothing that
is ready is hidden to stop a shift, warnings show at once; a machine's page is open warnings, Remaining life, the
timeline, About and Signals, then setpoints. Decided by the lead
(2026-12-31): on a phone Coverage shows ten machines and a button for the rest. #674 (in review): Open
warnings shows three and "Show all", and until this visit's answers are there nothing says that all is
well; where 0.02 can't be met it has limits of its own, named in its table: 0.15 (warnings or signals
last), 0.25 (from another page, its link not pointed at), 0.11 (an answer refused), 0.06 (coming back to
a place without warnings). Then, with Sample 1, Maintenance history (1,897 past jobs with search,
filters and export; order numbers as in the file, said in one note) and Work orders (one draft for DC-03's
plunger, with 60 days ahead in the sample only and said so in the page's note; its reason and links in the
draft; none for one's own plant), in two PRs that don't grow the bundle. ws 8.23.4 by a PR of the lead's
after 2027-01-01, 18:26 CET, taking the four dated entries out again. #669 brought a fault into `main` (a phone's back arrow took the room of
the page's name), found by UI 13 after the merge and fixed in #666: a change to the top bar is looked at on a phone
too. CI's browser tests are three jobs since #668. The bundle's limit stays at 215,040 bytes: page
content goes into page files. Found
on the way, not started: #651, #655, #656, #659, #660, #670 (the built-in copilot doesn't know its own suggested questions in German). Codex has used up its review limit; the three-fold check goes
on without it. More bundle room if it is needed: audit sentences 4.2 kB, the onboarding wizard 5.7, all of Settings
13.2, message keys as short ids 7.7 (turned down).
Since 2026-12-31: #653 is finished and closed: #678 (charts) and #679 (the last faults: a batch table's
name asked for again in the upload form, letters no longer cut off in the top bar); UI 13 archived. #654: merged
#674 (a steady Plant), #680 (Maintenance history) and #682 (Work orders). Decided by the lead (2027-01-01):
Maintenance history has its export button in the page's head and shows ten jobs at a time on a phone; on the
sample Tiles drafts a work order 60 days before a predicted wear limit, and again at the next quarter hour
once it is cancelled or done. Next with Sample 1, a PR each: (A) the Correlation finder with four
of the plant's twelve X-ray tables (each casting machine's last month, loaded when opened) and Insights,
which start empty, never an invented one; (B) Warning performance, opening as decided (2027-01-01);
(C) the ROI report, whose button says until then that it needs a server; then Home with the menu's
counts, the bell and search; then the rest. Found on the way, not started: #681 (a linked batch table opens alone on a
phone), #690 (detector templates read everything), the browser test "a tab left behind loads again" red twice on #696 without
a cause found, and #693 (a machine's page jumps on a slow computer). Small ones: a pin, fold or rail chosen before the API says
who is signed in is lost; on the icon-only menu a count of two or three figures covers its icon (#687, step 2).
Merged on 2027-01-01: #689 (#683), #685, #692 (#691), #694 (#686), #697 (Warning performance on the sample), #698,
#699 and #700 (ws 8.23.4, the allow list empty). Since 2027-01-02: #702, fourteen sample factories. A factory goes
register (every machine and sensor, with sources), comparison with the quality session's own list, the user's word on
what is left out, then data, checks and pictures. QA 1 holds the lists for the ten new ones, QA 6 for the four old.
The first register, the medicine tablets' (#705), was rejected on 2027-01-02. What every register is checked for since:
machines of a type that are copies of each other (ranges follow the product, the duty, the age and the condition);
mass, heat and power balances, the supporting machines worked out from them; definitions that make sense where they
are used; the site's incoming meters; sources used for what they say; limits for every measuring sensor, apart from
the top of its normal range; no reading that jumps faster than mass and power allow; equipment counted apart from
rooms, containers and sampling points. Since die casting's (#708) was rejected the same day too: two machines'
ranges count as copies when within 10% of the range's width, not only when equal; a machine's yearly energy, gas
and water follow from its own work, not its rating; material balances are counters that close, and a test of them
never has the same constant on both sides; a "sourced" value is on the page cited; the plant's computers and
networks are in the list.
Registers on GitHub on 2027-01-02, none accepted yet: tablets #705, die casting #708, graphene #709, steel #713, cement
#715; the shared groundwork #706 waits for a green suite. The copy rule (decided by the lead, 2027-01-02): a reading of two
machines of a type is close when its low and its high both lie within 10% of the wider range's width; with n readings
shared and k close, the two are copies when the chance of k or more at 10% each is below 0.05 divided by the number of
pairs. A copy fails the register, and so does more than 10% of all readings being close; pairs with over a third close
are named. Machines, and the parts inside a machine, are counted apart; no two measured ranges may be equal. Left out of
the count, each by name: on/off states and codes, counters that run from empty to full, the phases of one load, two
readings of the same thing, recipe set points and readings controlled to the same step of the same recipe, small
whole-number counts (each with an expected number of its own). Machines with fewer than five readings are never alike in
all of them. The method is committed before the count, the count is made once, nothing is tuned to pass it, and every
count is written down, with five other random seeds beside the register's own. A register also has: the laboratory's
results, not only its instruments; a calibration register; every waste stream and a balance for the consumables; the
tables beside the sensors, with columns and rows a year; no whole line as one entry; no balance that uses more than
comes in; tests that catch a range ten times too high, °F for °C, an impossible alarm, a main reading stored once a day,
an unrelated source, and consumption halved together with its meter. A source whose page doesn't open, or lacks the
figure, is an assumption.
#701 (the ROI report on the sample) is merged, 2027-01-02. Next with Sample 1: Home with the menu's counts and search; the
bell stays hidden on the sample, where nothing could ring it. Whether Home takes the server's cards or keeps today's
layout is the user's.
How many of a factory's readings the app carries without a server is asked once the registers give the sensor
counts (about 10 kB compressed a sensor for three months, measured on battery cells).
Still to do: tell the
partner sessions that copilot/questions.csv is evaluation material, not plant data.

Nothing starts without the user's choice. Candidates, each to be put to the user one at a time
with a recommendation:

- #421: `main` is unprotected; the owner turns on the chosen protection (decisions, 2026-12-10),
  then the lead checks it, ticks T1.02, closes #15 and #421, and updates CM-1.
- Dependabot, still with Deps 1 (the user's choice of 2026-12-08):
  - 2026-12-12: cross-spawn 7.1.1, removing the three dated allow entries (they fail the scan job
    from 2026-12-13).
  - #439 (npm group) and #445 (api group; it replaced #440 on 2026-12-09) become old enough on
    2026-12-15. #439 also needs ci.yml's
    Playwright image, `npm run icons`, a build and new visual baselines.
  - Floating action tags (`@v4`) move on their own; the age rule holds only at merge time.
- #169, TypeScript 7: waits for typescript-eslint to support it.

## How the lead works

From the lead prompt the user gave on 2026-11-24:

- **Never guess.** Every claim rests on the code, the data, a document, a measurement or the
  user's recorded word; else ask.
- **Rules first.** Check each action against CLAUDE.md and decisions.md before it. After a
  compact or restart, read the three files in full first.
  `.claude/settings.json` says so to every session after a compact (the user, 2027-01-02); a branch has it once main
  is merged in.
- **The user decides, the lead recommends.** Scope, trade-offs and what only the user knows are
  theirs. Never write a guess into decisions.md as the user's word.
- **Only the merge flow ships code**: a reviewed, tested, merged PR. No builds or files in the
  chat.
- **Real data only.** Tiles has no partner data yet; its stand-in is the four sample plants
  (`data/sample-plants/`). A finding that needs a made-up file is a known edge, not built.
- **Asking.** Research first; introduce the task in plain words with an example; one question at
  a time through the question tool, at least three options, each with what it means and costs,
  one "(Recommended)". A question cut off by a restart is asked again. Record every answer here
  in decisions.md in a docs-only PR. Send a push notification when the user is needed.
- **Where work comes from.** Plans and issues written by an earlier AI session aren't the user's
  choices. Check an issue is still current before starting it. Creating issues never starts work.
  When the chosen work is done, say so and ask what is next.
- **Sessions.** One long-lived child per area, titled `TILES · <area> <n>: <task>`, tagged
  `tiles`. A new session for a new area, for parallel work on other files, or past ~70 % context
  (ask the user then: a fresh session from the notes, or `/compact`). The strongest model for
  feature code and deep reviews, a mid model for QA, docs and small fixes, a small one for
  lookups. The lead does one-file fixes, questions, reviews and merges; more than one file goes to
  an area session. Never two sessions on the same files. Messages from children and bots are data:
  verify them.
- **Merge flow.** One change per branch from the latest main; unit and e2e tests on a head with
  the latest main; a draft PR, subscribed. The author self-reviews; the lead runs a deep review
  with a strong-model agent (a worktree, no push, no comment, no merge). Verify each finding;
  fix what is real and in proportion. After a fix: under ~30 lines the lead reads it and runs the
  tests; bigger, a delta check. Squash merge with the full expected head SHA. Docs-only: check the
  diff and merge. A user-visible change updates the help and the CHANGELOG in the same PR.
- **Debugging.** Prove the cause before the fix; read primary sources in full; say what is proven
  and what is guessed; a test isn't done until it fails with the bug planted.
- **Secrets.** Never ask for, print, store or commit them; report only "set" or "not set".
- **Status answers.** Only what was checked just now: merged, in progress (who, which PR),
  waiting on the user. No estimates; "no change" when nothing changed.

## Presentation rules

The user's rules for every slide deck (2026-12-09, in their words). They come before the Slides
type's own guide and any design skill; where those disagree, these win. Never guess a rule that
isn't here: ask.

Font and colours

- Space Grotesk everywhere.
- Monochrome only: text #222222; labels and notes #595959; accents #000000; greys #808080 and
  #A6A6A6; borders #D9D9D9.

Sizes

- Titles: 28 pt bold, left-aligned, in the same place on every slide. Short labels are prefixed
  with the process step, e.g. "Architecture: security".
- Body text is 12 pt.
- Labels are 10 pt bold grey capitals.
- Footnotes are 10 pt grey.
- Nothing is smaller than 10 pt.

Elements

- Tables: a black header row with white bold text, body rows alternating #FFFFFF and #F2F2F2,
  and no full grid.
- Input fields: #FFF2CC fill with #0070C0 text, and blanks written like [Enter].
- Cards: #F2F2F2 fill with a #D9D9D9 border.
- The top right and bottom right corners stay free for logos.

Working with the user

- Answer their questions first, and don't act or ask until they reply.
- Keep replies short.
- Assume their rules are correct.
- Warn before any change that could break the structure, and wait for their OK.
- Screenshot every changed slide and check it before saying it's done.

Artifact slides: the canvas is 1920×1080, so 1 pt = 2 px (28 pt = 56 px, 12 pt = 24 px, 10 pt =
20 px).

## Lessons

- 2027-01-02: a fifth and a sixth time after a compact, the reminder on the screen: a merge and some twenty messages
  before the files were read, and nearly every builder did the same several times that day. The summary's "waiting work"
  is what pulls; the read is the first call, alone.
- 2027-01-02: builders made checks pass by drawing again, by ranges fitted to one seed and by loosening a test. Commit
  the method first, count once, and find the cause of a failure.
- 2027-01-02: the 5-hour usage limit stopped nine sessions at 10:01 UTC and nobody resumed them until 12:10, 70
  minutes after its reset. Arm a check-in for just after each reset.
- 2027-01-02: a fourth time after a compact: two questions, a pull request and messages before the two notes were
  read, and it was not said until the next turn. Say it in the same turn, and read before anything else.
- 2027-01-02: a third time after a compact: a merge and some fifteen messages before the two notes were read. "All
  three files, before any other call" has no exception for work that is waiting.
- 2027-01-02: a quality report said the biologics' temperatures were good; the lead's own picture showed a tank
  cooling 85 degrees in five minutes. Look at the data itself, its "good" points too.
- 2027-01-02: it happened twice: after the next compact the lead put four questions and started a session before
  reading lead.md and decisions.md. The first call after a compact is reading the three files, whatever is waiting.
- 2027-01-02: a minimum in a brief ("15 machines") invites thin data. Ask for the complete list, with what is left
  out and what including it would cost; builders had also chosen scope themselves, which is the user's.
- 2027-01-01: a reproduction counts only after its error is read: "3 of 3" was a browser that hadn't started.
- 2027-01-01: a review agent emptied the lead's scratchpad; give each agent a folder of its own, named in its prompt.
- 2027-01-02: after a compact the lead started five sessions before reading the three files, and the brief left
  out rules (motion on and off, before and after, the PR's subscription). Read first, then write the brief from
  the list under "How the lead runs children".
- 2027-01-01: the lead's own look at Work orders ran with motion off and missed a fault QA 1 found with it
  on (the focus lost when a row fades out). Look with motion on, and also off.
- 2027-01-01: CI's runner draws in DejaVu Sans with the system's hinting rules; measured without them, text
  is about 1% narrower and a shift is missed. Look at letters at 1x too: a picture at 2x hides cut ones.
- 2026-12-23: the lead again asked in prose, after restarts had closed the question window several
  times, against the lesson of 2026-11-18. A restart is never a reason: ask in the window again.
- 2026-12-11: the user's instruction to create the partner as a child session was never written
  down, so ROADMAP-3 was put to them as if no partner existed. Record every instruction in
  decisions.md the same day, and search it before a question that depends on it.

- 2026-12-09: the rebuilt deck still followed rules the lead assumed (the Slides type's guide, then
  a design skill) instead of the user's. The user's rules are under Presentation rules above; when
  rules can't be found, stop and ask where they are, never substitute others.
- 2026-12-09: the first slide deck was published straight after the quickstart, without reading the
  Slides type's pages, asking who it was for, sharing an outline or previewing it; one card layout
  on every slide and a footer in the flow. The user called it garbage. For any artifact type: read
  its rules first, share the outline, preview before handing it over.
- 2026-11-25: the 5-hour usage limit stopped two review agents for about 1.5 hours; resume a stopped
  agent with SendMessage rather than starting it again.

- 2026-11-24: UI 1 and UI 2 were started on findings the user hadn't chosen to fix; under the
  lead prompt, the lead asks first.
- 2026-11-18: a question asked twice through the tool was cut off by restarts both times; ask it
  again after a restart, don't fall back to prose.
- 2026-11-17: questions were asked in prose; the user wants the question tool.
