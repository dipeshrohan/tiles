# Decisions

Every answer the user gave the lead, dated, with the options they turned down. Only the user's
own words or chosen options go here; the lead's recommendations are marked as such. Correct a
wrong entry the same day and say so.

## 2027-01-02

- **"Make 10 more factories with extensive datasets"** (the user's words), after "Also I have repeated told you
  to have different factories with extensive data sets but you are lying": the request had not been recorded
  here before (#702). The lead first chose the industries without asking; the user: "you need to ask me me which
  factories". Asked group by group, the user chose: _silicon chips, circuit boards, solar panels, electric
  motors, steel, cement, dairy, chocolate, medicine tablets, textiles_. Turned down: displays; car bodies,
  engines and gearboxes, tyres; aluminium, glass bottles; drinks bottling, bakery; paint, fertiliser, plastic
  granules; plastic parts (the lead's recommendation), paper, metal 3D printing.
- **How their data is made** (the user's words): "if you take any shortcuts to build factory data it is not
  allowed. So the data must look real with all equipment all sensors. No shortcuts". The data is invented and
  every factory says so.
- **Thin data is rejected and made again** (the user's words): "if you generate data in order to avoid work you
  put 1 step or few sensors then your review must reject the data and recreate it without taking any shortcuts.
  The more quicker you want to finish the more likely it is trash". Set up as (the lead's reading): a quality
  session writes its own list of a factory's steps, machines and sensors from sources before it sees the
  builder's; a missing step, machine or sensor sends the factory back, and its data is generated anew, never
  patched. No deadline is set for any factory.
- **The four existing factories are checked by the same rule** and made again where they fail ("Yes do that",
  the user, to the lead's recommendation). Graphene first, then die casting, battery cells and biologics.
- **How work is done** (the user's words): "You can do tasks only when you follow rules"; "Same rules apply for all
  child sessions"; "Also I will not respond to text here, there is only one way to ask questions": the question
  window, for every question.
- **How every session reads the rules first after a compact** (nearly every session, the lead too, kept working before
  reading them). Chosen: _an automatic reminder_ the moment a session's context is compacted (the lead's
  recommendation): a hook in `.claude/settings.json`. Turned down: refuse all other work until the files are read;
  leave it as it is.
- **The silicon chip factory, where it ends.** Chosen: _finished chips_, from wafer to packed and tested chip (the
  lead's recommendation). Turned down: cut chips without a case; wafers only.
- **Which chips.** Chosen: _the newest_ (300 mm wafers; many values will be assumptions). Turned down: older chips in
  a small plant (the lead's recommendation); older chips in a big plant. Its size, asked later the same day.
  Chosen: _large_, 20,000 wafers a month, about 698,000 sensors. Turned down: small, 1,000 wafers (the lead's
  recommendation); medium, 5,000.
- **The electric motor factory, what it makes.** Chosen: _both_, electric car motors (about 120,000 a year) and pump
  and fan motors (about 100,000). Turned down: car motors only (the lead's recommendation); pump and fan motors only.
- **The electric motor factory, where it starts and ends.** Chosen: _the complete drive unit_, with the housing cast
  on site, the gearbox and the electronics; read by the lead as for the car motors, the others ending as packed motors.
  Turned down: steel and copper to packed motor (the lead's recommendation); from bought parts.
- **The medicine tablet factory, what it makes.** Chosen: _one continuous line_ from powder to tablet, then coating
  and packing. Turned down: tablets mixed in batches from bought powders (the lead's recommendation); making the
  medicine too.
- **The medicine tablet factory's size.** Chosen: _large_, about 3 billion tablets a year. Turned down: medium, about
  1 billion (the lead's recommendation); small, about 300 million.
- **The steel factory, where it starts and ends.** Chosen: _from bought steel blocks to coils_, some cut to strips and
  sheets (the lead's recommendation). Turned down: from scrap metal; from iron ore.
- **The steel factory's size.** Chosen: _medium_, about 2.4 million tonnes a year, two furnaces, three coilers (the
  lead's recommendation). Turned down: small, 0.8 million; large, 5 million.
- **What the dairy makes.** Chosen: _milk, whipping cream, fruit yoghurt and butter_, from the milk truck to the loaded
  delivery truck (the lead's recommendation). Turned down: milk and yoghurt only; cheese and whey powder too.
- **The dairy's size.** Chosen: _large_, about 1 million litres a day. Turned down: medium, 420,000 (the lead's
  recommendation); small, 100,000.
- **What the textile factory makes.** Chosen: _dyed cotton cloth_ on rolls, from bales through spinning, weaving,
  dyeing and finishing (the lead's recommendation). Turned down: denim; finished bed linen.
- **The textile factory's size.** Chosen: _large_, about 60 million metres a year (perhaps 450 looms, a guess until its
  list is made). Turned down: medium, 20 million (the lead's recommendation); small, 5 million.
- **Where the solar panel factory starts.** Chosen: _it makes the silicon too_. Turned down: bought wafers (the lead's
  recommendation); making its own wafers. Then, where the silicon part starts: _bought silicon metal_, purified on
  site (the lead's recommendation). Turned down: melting quartz rock on site; bought pure silicon.
- **Which solar cells.** Chosen: _TOPCon_ (the lead's recommendation). Turned down: PERC; heterojunction.
- **The solar panel factory's size.** Chosen: _about 1 gigawatt a year_ (the lead's recommendation). Turned down: 300
  megawatts; 5 gigawatts.
- **What the cement factory does.** Chosen: _from the quarry's stone crusher to bags and tank trucks, with waste
  burned as fuel and electricity made from waste heat_. Turned down: quarry to bags without these two (the lead's
  recommendation); grinding and packing only. Blasting and quarry trucks are left out unless the user wants them.
- **The cement factory's size.** Chosen: _large_, two kilns and five cement mills, about 4.3 million tonnes a year.
  Turned down: medium, 2.1 million (the lead's recommendation); small, 1.3 million.
- **What the circuit board factory makes.** Chosen: _both_, bare boards and fitting the parts on them (the lead's
  recommendation). Turned down: bare boards only; fitting parts only. Which boards wasn't asked: the lead reads control
  units for cars and industry, to be put to the user with what its list leaves out.
- **The circuit board factory's size.** Chosen: _small_, 4,000 m² a month, three placing lines, about 1.5 million boards
  a year (the lead's recommendation). Turned down: medium, 20,000 m²; large, 60,000 m².
- **Where the chocolate factory starts.** Chosen: _from cocoa beans_ to bars and pralines (the lead's recommendation).
  Turned down: bought cocoa mass; beans, plus biscuit bars and cocoa powder.
- **The chocolate factory's size.** Chosen: _medium_, 20,000 tonnes a year (the lead's recommendation). Turned down:
  small, 5,000; large, 60,000.
- **Which readings every factory keeps.** Chosen: _mixed_: one a minute while all is quiet, every second while
  something happens (a start, a stop, a refill, a fault); the chips' quiet readings every 15 minutes (the lead's
  recommendation). Turned down: one a minute only; only when a value changes; every reading. Counted since, this gives
  more data than the user was told (tablets 5.1 billion readings a year, not 4.4; motors 7.4 to 10.4 billion): whether
  slow sensors also record every second is asked again.
- **The four existing factories' check** (a result, not a choice): the quality session rejected all four. The lead
  checked all four on their generated years: a 2,000-litre tank cooling from 121 to 37 °C within one reading, furnace zones, casting machines and
  charging racks that are copies of each other, machines without a sensor, steps and support systems missing. They
  are made again, each with its list of equipment and sensors first; the present ones stay until then.
- **Not decided:** whether the redesign's later steps (#687) wait for the factories. The lead wrote that they do
  without asking, and took it back the same day.

## 2027-01-01

- **A request that runs while its person is switched off** (#692). Chosen: _let it finish_, anything new refused at
  once (the lead's recommendation). Turned down: wait for it, as before; stop it at once.
- **The next work after #683.** Chosen: _fix the waiting_ (#691, the lead's recommendation). Turned down: #690, the
  detector templates; both, one after the other; neither for now.
- **The top of every page and the menu** (#687, step 1; three built drafts shown as pictures). Chosen:
  _draft B_: the page's name once, in the top bar; one thin line below with "About this page", "Sample data"
  and "Connect your site"; the whole menu on a laptop's screen, the pages that need a server in one folded
  group (the lead's recommendation). Turned down: A, the name smaller on the page and only the current menu
  group open; C, a large name with its description always shown, the menu's plug symbols kept; none of them.
- **"All code review must include gui review"** (the user's words, after 11:20 CET): every code review, by
  the child, the quality session and the lead or its review agent, also opens the pages the change touches
  or feeds and judges how they look, and reports it under "GUI review".
- **The look of the pages** (the user's words): "the ui looks like shit and you are taking shortcuts to not
  spend time on working on it"; "I said to not destroy the layout and did not say to not touch the layout".
  The layout may be changed and improved; it must not break. #687 (the redesign) started; the user asked to
  see its drafts.
- **"Continue with all tasks"** (the user's words): the lead started #683 and #686 too.
- **What Warning performance counts when it opens on the sample factory** (#654; with the page's defaults,
  8 hours ahead and every code, it says 31 of 2,580 events caught, as each scrapped shot counts). Chosen:
  _only watched failures_: the three failures the detectors watch, up to 14 days ahead (4 of 4 caught in 30
  days, 7 of 11 in 90), a sentence on the page saying what is counted and why, and anyone can change it (the
  lead's recommendation). Turned down: everything, as on a server; both side by side.

## 2026-12-31

- **"Continue"** (the user's word): work goes on after the pause of 2026-12-25.
- **Four advisories on ws** (GHSA-rx28-c24h-x234, GHSA-w7p6-25gg-jppr, GHSA-8862-65x6-997w,
  GHSA-25qv-j4h4-x525; development only, through Lighthouse) failing CI's dependency scan everywhere,
  with the fix 8.23.4 two weeks old on 2027-01-01 at 18:26 CET. Chosen: _a short exception_ until
  2027-01-02, then take 8.23.4 (the lead's recommendation). Turned down: wait until the evening of
  1 January; take 8.23.4 at once against the two-week rule.

## 2026-12-25

- **"Pause all activities"** (the user's words, about 11:07 CET): UI 13, Sample 1 and QA 2 stopped.
- **Saving Sample 1's unfinished work during the pause.** Chosen: _save to two extra branches_ (the
  lead's recommendation). Turned down: only the fix for jumping pages; nothing. Not done: the session
  needed the user's word in its own window, and the work was still there on 2026-12-31.

## 2026-12-24

- **A second task beside the empty pages.** Chosen: _fix the display faults_ (#653; the lead's
  recommendation). Turned down for now: the faults that lose changes (#655, #659); the pages that
  jump (#651); nothing beside #654.
- **Room in the style file** (limit 24 kB compressed, about 0.3 kB left before the empty pages are
  filled). Chosen: _raise the limit_, from 24 to 30 kB, the size named in the option. Turned down: leave
  the developers' comments out of the copy visitors download, the limit unchanged (the lead's
  recommendation); the same with a lower limit; change nothing.
- **#654: which made-up factory Tiles shows without a server** (some pages show a small old demo
  plant, the empty ones will be filled from Aldermoor Castings). Chosen: _one factory everywhere_:
  Aldermoor replaces the old demo page by page, both named until then (the lead's recommendation).
  Turned down: keep both factories; make the old demo bigger.
- **The next work, beside the 4 known bugs.** Chosen: _fill the empty pages_: every page shows a
  sample factory without a server (#654; the lead's recommendation). Turned down for now: fix the
  display faults (#653); redesign the main pages; nothing new yet.
- **"Without screenshots no ui verification is complete that is the rule"** (the user's words), after
  the lead said fixes improved the UI while saved pictures of 12 and 24 December look nearly the same.
  Every change people can see is checked on before and after screenshots, by the child, the quality
  session and the lead.
- **The next work, with past repairs merged.** Chosen: _fix the 4 known bugs_: #644 (Tiles never opens
  when the browser blocks storage), #640 (an old version kept after an update), #645 and #647 (pages
  that jump) (the lead's recommendation). Turned down for now: show repeat failures (T16.04); count
  prevented breakdowns (T16.01); nothing new yet.

## 2026-12-23

- **"Ask questions the way your supposed to. I cannot repeat the same 1000 times. Read all the
  rules"** (the user's words), after the lead put a question in a message because restarts kept
  closing the question window. Every question goes through the question window, however often it is
  cut off.
- **Where people read past repair jobs** (T13.06, #479). Chosen: _its own page_, "Maintenance
  history", with search and filters over the plant and a link from each machine (the lead's
  recommendation). Turned down: only on each machine's page; a tab on Work orders.
- **The next work, with every known small bug being fixed.** Chosen: _repair history_ (T13.06, the CMMS
  work-order import, #479; the lead's recommendation). Turned down: more machine types (T13.05,
  Modbus); check the sensor data (T13.04); nothing new yet.
- **#618: Signals with few signals** (the list shrinks after loading and what is below jumps; always
  keeping a full list's room, as first built, leaves 511 to 627 px empty at 1920x1080, also when a
  search leaves one row). Chosen: _remember the last size_ per site in the browser, so only the first
  visit can jump (the lead's recommendation). Turned down: keep the empty space; leave it as it was.

## 2026-12-21

- **T2.11: when tag suggestions count as done** (90% or more right on each sample plant with the
  tags' units known; on a new site without units 21% to 61%, with flat names such as
  `ctc1_web_speed` 25% to 73%). Chosen: _fix both first_: units come in with the tags and flat names
  are read, the task open until then (the lead's recommendation). Turned down: fix names only; call
  it done with the limits written beside it.
- **T4.08: a customer's server memory** (the search model adds about 450 MB to each API process, two
  a pod, against a 1.5 GB limit). Chosen: _raise the limit to 2.5 GB_, the real use measured first
  (the lead's recommendation). Turned down: a separate search service; one API process instead of
  two.
- **T4.08: a customer's own database without pgvector** (only a superuser can create it). Chosen:
  _the update stops with a clear message_ saying what the administrator must run (the lead's
  recommendation). Turned down: carry on with word search only; search by meaning only on the
  database we ship.
- **T4.08: the search model.** The user first asked what "small" meant; then chose _MiniLM, 118
  million parameters_ (right document in the first 3 for 27 of the session's own 38 questions; the
  lead's recommendation). Turned down: Arctic, 305 million (29 of 38, a 311 MB file); test more
  first.
- **T8.03's furnace heater, judged on 4 stops** (the die-casting year holds 4 heater failures on
  Line 2, 4 of 4 warned, no false alarms; the rule needs 5). Chosen: _add an earlier year_ of
  Line 2's history (October 2024 to September 2025, the same rates, seed fixed before the run),
  all three models judged on both years, the rule and targets unchanged, "the year decides"
  reworded to "the history decides" (the lead's recommendation). Turned down: accept "not
  judged" and bind two models; wait for a pilot's real data.
- **T4.08: where documents get their embeddings.** Chosen: _inside Tiles' own server_ (a small
  open-source model in the API; documents never leave the deployment; a new library and a
  database add-on; the lead's recommendation). Turned down: an outside AI service (text leaves to a
  third party, an API key); no embeddings, a synonyms list (the task stays partly done).
- **The bundle's size limit** (200 kB gzipped, set by the lead's U3.07 work, never by the user;
  0.03 kB left, which blocked T1.18, U1.06 and #587). The user first asked who set it and why;
  then chose _raise the limit to 210 kB_. Turned down: load rarely used pages later (the lead's
  recommendation); drop the limit.
- **After U3.05** (merged in #591). Chosen: _form error placement_ (U2.07: the API's refusal of
  a bad Teams webhook address shows only as a toast, not on its field; the lead's recommendation).
  Turned down: audit log detail (T1.18); printing cut off (U6.05); the Ontology builder's selection
  in the address (U1.06).
- **The next half-done task** (U2.04 merged in #585). Chosen: _back button scroll_ (U3.05: on
  Signals, Back leaves the list at the top instead of where it was; the lead's recommendation).
  Turned down: form error placement (U2.07); audit log detail (T1.18); printing cut off (U6.05).
- **U2.04 on tablets and phones** (#585 was clean at desktop sizes, but on a 768×1024 tablet the
  Correlation finder shifted 0.349, Design 0.234 and Home 0.044, and Documents 0.120 on a phone).
  Chosen: _fix tablet and phone too_, in the same PR (the lead's recommendation). Turned down:
  merge now and tick U2.04 with a follow-up issue; merge now and keep U2.04 unticked.

## 2026-12-20

- **A check of every ticked task.** The user found that ticked tasks were described as working
  without proof ("you create placeholders and say the task is done"). Chosen: _start the full
  check_: every one of the 147 ticked tasks in TASKS.md run in the demo by sessions that didn't
  build it, each judged works, partly works or placeholder with evidence (a screenshot or real
  output); failures are unticked. All other work stays paused (the user's word of 2026-12-15).
- **Vite security fix during the pause.** Chosen: _push it_ (#562, vite 8.3.8). Turned down:
  wait for the pause to end; drop it.
- **After the check.** Chosen: _fix found bugs_: the pause ends for #540 (Coverage 1) and #543 to
  #545 (Ingest 1), then #546. Turned down: finish the 16 unticked tasks first; stay paused.
- **T9.01's idle-day gap** (found by #564: the demo's readings end on a Sunday, so the wear check
  has too few). Chosen: _skip idle days_ (#566): the wear check judges the last working hours. Turned
  down: fix the demo only; leave it for now.
- **Outside PR #556** (biggdawg320, fixing #544, which #568 also fixes). Chosen: _close after
  #568_, with a thank-you comment. Turned down: leave it open; close it now.
- **Tags hidden as event streams** (#569: a real sensor named like a stop or scrap record, such
  as `dc01.emergency.stop`, was hidden from the mapping queue). Chosen: _add "It's a sensor"_ in
  the wizard, in #569. Turned down: merge as is and fix later; narrow the name rule.
- **Sparse signals in the wear check** (#573: a signal read every 6 hours would look back about 6
  days instead of its last day). Chosen: _skip only idle stretches_: gaps much longer than the
  signal's own spacing; a sparse signal keeps the calendar window. Turned down: keep it as is; a
  setting per signal.
- **After the found bugs** (all merged: #564, #568, #569, #573, #576). Chosen: _the small bugs found
  on the way_: #565, #574, #570, #572. Turned down: the 14 tasks left unticked; the dependency
  updates; stop here.
- **After the small bugs** (all merged: #579, #580, #581, #582). Chosen: _finish the half-done tasks_
  (the lead's recommendation): the 12 still unticked from the check (T1.18, T2.11, T4.08, T5.08,
  T5.14, T8.03, T8.05, U1.06, U2.04, U2.07, U3.05, U6.05), one at a time, the ones people see most
  first. Turned down: the dependency updates (#537, #538, #539); stop for now.
- **The first half-done task.** Chosen: _U2.04, pages jumping while they load_ (the lead's
  recommendation). Turned down: U3.05 (Back on Signals loses the scroll); T1.18 (the audit log's
  page shows no before and after); U6.05 (Warning performance prints cut off).

## 2026-12-12

- **The demo's window** (the last 3 months held 2 of the year's 17 warnings: Warning performance
  showed 0% caught in red, and Home 47 signals with problems). Chosen: _the busiest 3 months_ (the
  lead's recommendation): the window with the most stops warned of first, moved to end last week;
  Demo 1 also explains the 47 quality flags and fixes them at their cause if the window makes
  them. Turned down: the last 6 months; the whole year; keeping the last 3 months.
- **Next after the demo** (#552 merged). Chosen: _fix the found bugs_ (the lead's
  recommendation): #540 (Coverage credits a machine with a shared PLC's signals), #543 and #544
  (tag suggestions pick the wrong or no PLC), #545 (suggestions and onboarding disagree); #546
  after. Turned down: a data-quality check aware of running time; the next ROADMAP-3 task; pausing
  while the user tries the demo.

## 2026-12-11

- **The demo's first start** (Demo 1 measured about an hour: a year of readings, 15.6 M, and the
  eight failure-model bindings run over them). Chosen: _the last 3 months of readings_ (the lead's
  recommendation): historian, shot curves and X-ray tables for 3 months; MES events, planned stops
  and documents for the whole year; estimated 15 to 18 minutes. Turned down: the year in parallel;
  3 months and parallel; the whole year in about an hour.
- **Insights and Work orders in the demo** (the loader makes neither; both come from people).
  Chosen: _leave them honestly empty_ and say in the README and user guide how each fills (the
  lead's recommendation). Turned down: the demo drafts one work order with a 180-day lead time; a
  work order and an insight written by us.
- **"Why the application looks like bullshit, nothing is functional, just dummies?"** (the user,
  after running Tiles on a Mac): in local mode 27 of 33 pages need the API, and the Docker stack's
  site has no readings until a sample plant is loaded by hand. What first: chosen _a one-command
  demo_ (the lead's recommendation; Demo 1): `docker compose --profile demo up` starts the stack,
  loads the die-casting sample plant once, signs the demo user in and opens a filled Home, with a
  CI check. Turned down: a page-by-page audit first; a richer local mode; pausing features to
  rethink.
- **What next, after T13.02.** Chosen: _T13.03, the stand-in audit, with the lessons-learned fix_
  (the lead's recommendation; Audit 1 and Data 2): the LL documents state only what the exported
  data shows, not the simulator's onset dates. Turned down: the data paths T13.05 to T13.07; T13.04
  data quality; fixing #540 first.
- **T13.02's failure-mode models on battery and graphene** (neither plant has physics models).
  Chosen: _keep the signal model_ (the lead's recommendation): each mode's own wear signal, its
  hourly median watched by a detector and judged by T13.01's rule; graphene's physics models still
  come in T15.02 to T15.04 and are compared against it. Turned down: physics models for battery's
  slitter and stacker in a follow-up; physics for both now. Merged as #536 and #541.
- **What next, after T13.01 and #532.** Chosen: _T13.02, the re-run on the battery and graphene
  plants_ (the lead's recommendation; #475, Models 2). Turned down: fix the lessons-learned
  documents' onset dates first; the data paths T13.05 to T13.07; CI and dependency rules T13.08 and
  T13.09.
- **T13.01's held-out half** (#533). Chosen: _the year decides, unless a judged held-out half
  misses_ (the lead's recommendation, as built): a model's verdict rests on the whole year's stops;
  a held-out half (April to September) with 5 or more stops that misses makes it miss. Turned down:
  require 5 held-out stops (die cooling would also be not judged and unbound); rolling folds as a
  new task.
- **The furnace-heater model, now "not judged"** (4 stops in the year, #533). Chosen: _unbind until
  judged_ (the lead's recommendation): only a model whose backtest beats its target is bound on the
  sample plant (bindings.json derived from the verdicts; the loader checks them too), as T8.05 said.
  Turned down: keep it live, marked "not judged" on its warnings; keep it live as is.
- **Which ROADMAP-3 work starts first.** Chosen: _T13.01 + #532_ (the lead's recommendation): the
  5-stop rule (#474) and the a11y audit that caught a toast mid-fade (#532). Merged as #533 and
  #534.

- **ROADMAP-3 approved** (PR #467 at 02471cd: 57 tasks, about 171 engineer-days, an order of
  work). Chosen: _approve_ (the lead's recommendation): merge, create the month and task issues,
  add Months 13–18 to TASKS.md, then ask which task starts first. Turned down: approve without
  issues yet; not yet.

- **ROADMAP-3's six open questions**, after the partners reviewed the redraft (#467):
  - _Window:_ chosen _start once approved_ (the lead's recommendation): months 13 to 18 are an
    order of work, real dates recorded as tasks finish. Turned down: Nov 2027 to Apr 2028; a fixed
    start in January 2027.
  - _Fewest stops before "beats its target":_ chosen _5_, pooled across like machines, with an
    interval (the lead's recommendation). Turned down: 3; 10; no minimum.
  - _Warm-up scrap:_ chosen _counted only for a stop fully avoided_ (the lead's recommendation,
    Aldermoor's proposal). Turned down: never; for every catch.
  - _Month 15's industry:_ chosen _graphene_ (the lead's recommendation). Turned down: battery;
    all three; biologics.
  - _The real-partner tasks:_ chosen _add simulated twins_: each keeps its ID and stays open, and a
    ROADMAP-3 task rehearses it on the sample plants. Turned down: keep open unchanged (the lead's
    recommendation); close as simulated.
  - _GMP scope:_ chosen _validation-ready_: T17.09 to T17.11 plus a 21 CFR Part 11 and EU GMP
    Annex 11 mapping and reusable validation documents (about 15 more days; validation stays the
    customer's). Turned down: the readiness items alone (the lead's recommendation); the
    statement only.

- **The ROADMAP-3 draft, after the four partners' reviews** (too few failures a mode; no second
  site; scrap found far from its cause; Modbus and CMMS, QMS and batch-record imports missing; no
  pilot period; an `episode` column in every plant's work-order export giving away the simulator's
  answers). Chosen: _redraft with the findings_ (the lead's recommendation): a second line on the
  same site, genealogy as core, the missing imports, avoided stops counted, rates per working day
  or per batch, a generated pilot period; the `episode` leak fixed first; the partners review the
  redraft before the user approves. Turned down: keep the draft and list the findings as
  questions; fix the leak, then decide.
- **Who plays the partner.** Chosen: _one per industry_: four partner sessions, one per sample
  plant (Aldermoor Castings, Kestrel Energy, Sorrel Carbon, Brannock Biologics), each speaking for
  its company from its plant's files, never its ground truth; the user approves plans and scope.
  Turned down: the die-casting plant alone (the lead's recommendation); an advisor whose data and
  sign-offs never count as the partner's.
- **How ROADMAP-3 treats the partner.** The user's words: _"I explicitly told to create a partner
  as a child session"_. The earlier instruction was never recorded here or in lead.md (the lead's
  miss). Options offered instead, none chosen: split the plan into partner-free and gated tasks
  (the lead's recommendation); approve as written; re-plan without a partner; hold the plan.
- **What next, after the tracker check.** Chosen: _plan ROADMAP-3_ (the lead's recommendation),
  one question at a time, no code until approved. Turned down: the UI handbook proof (#256);
  pausing until branch protection is on.

## 2026-12-10

- **How `main` is protected (#421, T1.02, CM-1).** `main` had no protection (checked 2026-12-10).
  Chosen: _required checks, no required review_ (the lead's recommendation): the 16 CI jobs that run
  on every pull request must pass; no force-pushes or deletion; admins included; branches need not
  be up to date; reviews stay with the lead and QA, recorded on each pull request. Turned down: one
  required review (only the owner's account opens pull requests); leaving it off; deciding later.
  The lead's token may not change repository settings, so the owner turns it on.
- **What next, after #463 (#461).** Chosen: _tracker drift_ (the lead's recommendation). Turned
  down: planning ROADMAP-3; #421 alone; pausing.
- **What next, after #459 (#432) and #460 (#458).** Chosen: _the relationship error that stays after a
  Type change fixes it (#461)_ (the lead's recommendation). Turned down: tracker drift; planning
  ROADMAP-3; pausing.
- **What next, after #444, #433, #452 and the Terraform registry fix (#454).** Chosen: _the
  ontology builder follow-ups (#432)_ (the lead's recommendation): a confirmed type kept, drag
  suggestions within the data model, the compare-start test. Turned down: tracker drift; planning
  ROADMAP-3; pausing.

## 2026-12-09

- **Presentation rules.** The user gave their rules for slide decks (font, monochrome colours,
  sizes, tables, input fields, cards, logo corners, how to work with them) and asked for them to
  be kept in the notes: [Presentation rules](lead.md#presentation-rules). Then: _restyle all 11
  slides of the investor deck_ by them (titles as "Step: topic" labels, monochrome, page numbers
  bottom left, blanks as [Enter]).
- **What next, after the usability polish and the theme in the phone's menu (#446).** Chosen:
  _fix #444 and #433_ (a token refresh during sign-out that may sign the tab back in; the morph
  timing test that fails under load). Turned down: planning ROADMAP-3; the ontology builder
  follow-ups (#432); branch protection (#421).
- **cross-spawn advisories** (GHSA-ghv9-86vm-4v8m critical, GHSA-m6qr-m48x-3xhh and
  GHSA-w3gc-668g-rf8f high; dev-only through ESLint, Windows-only) failing CI's dependency scan
  everywhere, with the fix 7.1.1 released 2026-11-28, under two weeks old. Chosen: _a dated
  exception_ in `scripts/npm-audit-allow.json` until 2026-12-12, then take 7.1.1. Turned down: take
  7.1.1 now against the age rule; leave CI red until 2026-12-12.
- **Who the Tiles slide deck is for**, asked after the user found the first deck ignored the deck
  rules. Chosen: _investors_. Rebuilt for them: results marked as from the simulated die-casting
  plant, and brackets for what the repository can't give (downtime cost and its source, the
  amount, use of funds, milestone, contact). Turned down: a pilot partner (the lead's
  recommendation); the user's own team; not redoing it.

## 2026-12-08

- **The top bar on a 320 px phone with the API** (five buttons: menu, search, notifications, help,
  theme; long page names such as "Änderungsprüfungen" cut in the breadcrumb). Chosen: _theme into
  the menu_ below 640 px (still in Your preferences). Turned down: help into the menu; keep
  cutting names. To do after #428 merges.
- **What next, after H-16 to H-23 and #425.** Chosen: _Dependabot updates_ (the open dependency
  PRs, under the two-week age rule). Turned down: follow-up issues #432 and #433; planning
  ROADMAP-3; branch protection (#421).

## 2026-11-25

- **"Quality check must be three fold , child session, quality session, lead session. Avoid
  repeating tasks but three fold check avoids gaps"** (the user's words). Set up as: the child runs
  the full local suite before every push; a standing quality session (QA 1) checks each reported
  head independently (its own suite run, real use at widths, languages, file://, keyboard and
  print, claims against findings, planted bugs, Docker context, CI health), no code review; the
  lead's deep review covers code, rules and design and no longer re-runs whole suites.

- **"Why are ci runs failing are not doing quality check through a child session"** (the user's
  words). The lead's answer: children ran partial local checks; Docker can't run in their
  sandboxes. Rule sent to UI 5 and UI 6 and kept in lead.md: the full local suite green before
  every push, the suites listed in each report.

- **"Make sure the child sessions follow rules, I do not want work stopped because ci doesn't
  work."** (the user's words). The lead's reading, sent to UI 5 and UI 6: a red CI job is the
  child's to root-cause and fix at once, never to wait on; an infrastructure failure gets one
  re-run, then a fix in the PR or an immediate report; the bundle budget is not raised without the
  user (make room: catalogue, reuse, lazy-loaded files).

- **What next, after H-05 to H-15 merged.** Chosen: _polish H-16 to H-23_ (#413 to #420) and
  #425's follow-ups. Turned down: planning ROADMAP-3; branch protection (#421) steps; pause.

- **Time zone for times given to the user.** Chosen (typed): _"Cet"_, read by the lead as
  Central European Time, UTC+1 now; whether summer times follow CEST wasn't asked. Turned down: India (IST), UK (London), US Eastern, keep
  UTC.
- **The lead's context past 80 %.** Chosen: _/compact here_ (the user runs it). Turned down: a
  fresh lead session from the notes (the lead's recommendation); keep going as is.
- **What next, after H-01 to H-04** ("Continue tasks", then the question). Chosen: _the usability
  review's H-05 to H-15_ (the severity-2 findings). Turned down: all of H-05 to H-23; the
  Dependabot PRs #399 to #406; planning ROADMAP-3.
- **The "three times the return" rule when v1.0's return is zero or below** (sign-off pack).
  Asked twice; the user's words: _"I do not understand the question at all"_, then _"Again no
  context I do not understand the question"_. Not answered. Parked until a partner exists; the
  pack already leaves it to the sign-off meeting. Don't ask again before then.
- **Dependabot PRs #399 to #406.** Chosen: _review and merge_ (each checked for the two-week age
  rule, green CI and breaking changes; held ones reported). Turned down: only the minor updates;
  leave them.
- **Which follow-up issues to create.** Chosen: _usability polish H-16 to H-23_ (one issue each,
  label `ui`) and _tracker drift_ (#15 and #51 closed or unticked as the code shows; an issue for
  the branch-protection mismatch). Turned down: ROADMAP-3's 30 tasks (held until the user approves
  the roadmap). Recording them starts no work.

## 2026-11-24

- **UI 1 and UI 2's draft PRs** (#408: engineers' Home warnings and Shopfloor placement; #409:
  demo pages labelled and the copilot-off wording; review H-01 to H-04). Chosen: _review and
  merge both_. Turned down: only #408; close both.
- **Lead prompt adopted.** The user pasted the lead (product manager) prompt; its rules are in
  [lead.md](lead.md#how-the-lead-works). Among them: creating issues never starts work, the lead
  asks which to start; one question at a time, with a recommendation; times in the user's time
  zone.
- **Child sessions.** The user pasted how to run child sessions (create, message, watch, stop,
  one check-in). No task was named with it.

## 2026-11-18

- **Paperwork to draft** (question: which should I do, several allowed). Chosen: all four:
  sign-off pack (T12.02/T6.02), retrospective and next roadmap (T6.11), risk review and metrics
  (T0.02/T0.01), usability study kit (U1.01/U6.07). Merged as #398, #394, #395, #396.
- **"Continue tasks"** (the user's message) after every code task was merged.

## 2026-11-17

- **picomatch advisory GHSA-fc5q-39xc-vjpf** (no fixed release; build and test tools only).
  Chosen: _dated exception_ (an allowlist entry with a reason and a review date, 2026-12-15).
  Turned down: merge with the check red; wait for a picomatch fix. Done in #392.
- **German names of Home's Customise buttons.** Chosen: _verb form_, "Nach oben verschieben:
  {card}" and "Nach unten verschieben: {card}". Turned down: "Nach oben: {card}". Done in #392.
- **"Do you know how to ask questions?"** The user's reminder to ask through the question tool
  (not prose), as asked before.

## 2026-10-18

- **First release.** Chosen: _tag v1.0.0 now_. Turned down: tag v1.0.0 and v1.1.0; prepare
  only. Released as v1.0.0 through the Release workflow run by hand (#381, #383).
- **"Please do not delegate tasks to me which can be done by agents."** (the user's words)
- **"Continue with the issue list."** (the user's words)

## Before 2026-10-18

Recorded from the conversation's summary, not from the user's words verbatim:

- Short, direct answers. Questions through the question tool, with previews and a recommended
  option.
- "Do not stop. When 1 issue is done move to next." (Since 2026-11-24 the lead prompt says the
  lead asks which work to start; see above.)
- Merge the lead's own PRs when CI is green and review findings are addressed; self-review each
  PR.
- `index.html` must work from `file://`; no empty space on ultrawide screens.
- Never commit proxy or sandbox certificates or credentials; example.com emails only; the edge
  agent is read-only toward the plant and Tiles never writes to a PLC; no model IDs in commits,
  PRs or code; new dependencies at least two weeks old.
- Sample plants: die casting first, then battery cells, graphene film and biologics ("Biologics
  (Recommended)" chosen for the fourth).

## Waiting for the user

