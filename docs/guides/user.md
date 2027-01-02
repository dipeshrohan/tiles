# Tiles user guide

This guide is for engineers, shift leads and viewers who use the Tiles web app. It follows the order a new user usually takes: open the app, sign in, learn the factory map, look at signals and warnings, analyse data, design, and ask the copilot.

Other guides:

- [Admin guide](admin.md): sites, members and roles, sign-in, edge agents, notifications and budgets.
- [Model author guide](model-author.md): physics models, versions and bindings.
- [API guide](api.md): the HTTP API behind the app.
- [Data model](../data-model.md): node types and relationships, mapped to ISA-95.

## Contents

1. [Getting started](#getting-started)
2. [Home](#home)
3. [Ontology builder](#ontology-builder)
4. [Change reviews](#change-reviews)
5. [Signals and data quality](#signals-and-data-quality)
6. [Import data](#import-data)
7. [Data explorer](#data-explorer)
8. [Warnings](#warnings)
9. [Shopfloor](#shopfloor)
10. [Plant](#plant)
11. [Warning performance](#warning-performance)
12. [Factory physics and Process & quality (demo pages)](#factory-physics-and-process--quality-demo-pages)
13. [Correlation finder](#correlation-finder)
14. [Insights](#insights)
15. [App Studio](#app-studio)
16. [Documents](#documents)
17. [Design studio](#design-studio)
18. [Copilot](#copilot)
19. [Set up a site](#set-up-a-site)
20. [Settings](#settings)
21. [Your preferences](#your-preferences)
22. [Glossary](#glossary)

---

## Getting started

### The two ways Tiles runs

Tiles keeps your work in one of two places. You choose which on the **Settings** page, under **Data source**.

- **This browser only** (local mode). Tiles runs on built-in demo data: a battery plant with a die-caster, a notching cutter and a tab welder. Your ontology commits, design runs and copilot chat are saved in this browser only. Nobody else sees them. This is good for learning and demos.
- **Tiles API** (API mode). Tiles connects to a Tiles server that your team shares. Everyone on a site sees the same ontology, signals, warnings, insights and design runs. Real plant data arrives through edge agents and file imports.

**Warnings**, **Signals**, the **Data explorer**, **Plant**, the **Shopfloor**, **Maintenance history**, **Work orders**, the **Correlation finder**, **Insights** and **Warning performance** show a sample site in local mode: a made-up die-casting plant, Aldermoor Castings, marked **Sample data** at the top of the page (press it for what the sample is and what you can do with it; **Connect your site** is beside it). Its signals, warnings, readings and similar warnings are what a Tiles server worked out for that plant, moved on by whole weeks so that they end recently. You can work its warnings as on your own site; what you change stays in this browser, and **Reset workspace** in **Settings** puts it back. Once you connect to your site, you see only your site.

The plant you edit in the **Ontology builder** or outline in **Set up a site** is another one: this browser's own. Once you have changed it, **Plant** and **Shopfloor** offer both by name, **Sample plant** and **Your plant**, and open the one shown last. A link to your plant ends in `?plant=own`. It works in this browser only; in another one the page says that the plant isn't there and offers the sample.

Some pages only work in API mode, because their data is shared: **Change reviews**, **Warning performance**, **App Studio**, **Documents** and **Import data**. In local mode, the menu keeps them together in a group of their own, **Needs your server**, folded until you open it, Home says what connecting adds, and the pages tell you to connect in **Settings**.

Three pages always show the built-in demo data, in both modes: **Home** (its key figures), **Factory physics** and **Process & quality**.

### Opening the app

Open the address your team gives you. Your deployment may already point at its Tiles API. If so, you start in API mode. To try Tiles on your own computer with a plant's data, run the demo (`docker compose --profile demo up --build --wait`, see the [README](../../README.md#run-it)): it opens in API mode on a made-up die-casting plant's site, as that site's admin. Its **Insights** and **Work orders** start empty: an insight is there once you save a finding from the **Correlation finder** or the **Data explorer**; a work order once you draft one from a warning, or set a lead time on the **Work orders** page and the drafting job runs (in the demo, `docker compose exec api tiles-draft-work-orders`).

To switch the data source yourself:

1. Open **Settings** (bottom of the left menu).
2. Under **Data source**, choose **This browser only** or **Tiles API**.
3. For the API, type the **API address** your admin gives you, for example `https://tiles.example.com`.
4. Click **Test connection**. You should see "Connected: Tiles API" with its version. "Not reachable" means the address is wrong or the server is down.
5. Click **Save**. If you have more than one site, the one that is open stays open; another API address opens that API's first site.

You can also add `?api=<address>` to the app's web address to use that API for the visit, for example `…/index.html?api=https://tiles.example.com`. Use `?api=local` to force local mode.

When you connect, Tiles opens your site and loads its ontology. While it loads, pages say "Loading from the Tiles API…". If it can't connect, the Ontology page shows why, with a **Sign in** button if you need one and a link to **Data source settings**.

### Signing in

In API mode, the **Settings** page has an **Account** card.

1. Click **Sign in**. Your browser goes to your company's sign-in page.
2. Sign in there. You come back to the page you left, and Tiles says "Signed in".
3. Your name and email now come from your sign-in, and Tiles records them on your work.

To sign out, click **Sign out** on the same card.

If the API has no sign-in set up (a test or development server), the card says so, and you act as a development user. Some servers let you work as the development user until you sign in; the card tells you when that is the case.

Signing in needs your browser to keep data for Tiles' address. If the browser blocks that, or has no room, Tiles says so and you stay signed out: allow site data for the address in the browser's settings. Everything that needs no sign-in works without it, but what Tiles keeps in the browser is then forgotten when you reload.

### Roles

In API mode, each person has one role on a site. An admin sets it (see the [admin guide](admin.md)). In local mode there are no roles: you can do everything.

| You can… | Viewer | Engineer | Admin |
| --- | --- | --- | --- |
| See the ontology, its history and health | Yes | Yes | Yes |
| Stage, commit and revert ontology changes, import ontology files | No | Yes | Yes |
| Comment on, approve and reject change requests (not your own) | No | Yes | Yes |
| Turn on "Require a review for every change" | No | No | Yes |
| Search signals, plot them, see quality reports | Yes | Yes | Yes |
| Edit signals, run quality checks, link tags to nodes | No | Yes | Yes |
| Import readings and past maintenance jobs from files | No (sees past imports) | Yes | Yes |
| See warnings | Yes | Yes | Yes |
| Acknowledge, assign, resolve, reopen and comment on warnings | No | Yes | Yes |
| Set a detector's asset on **Warning performance** | No | Yes | Yes |
| Run the correlation finder | Yes | Yes | Yes |
| Upload and delete batch tables | No | Yes | Yes |
| Save insights, accept or reject other people's | No | Yes | Yes |
| Save design runs, create projects, start sweeps on the API | No | Yes | Yes |
| Ask the copilot | Yes | Yes | Yes |
| Let the copilot propose ontology changes | No | Yes | Yes |
| Choose your warning emails | No | Yes | Yes |
| Set the Teams channel, register and revoke edge agents | No | No | Yes |
| See copilot usage and the audit log | No | No | Yes |

The app hides controls you can't use. If you think you need more rights, ask a site admin.

### Finding your way

- The left menu groups pages: **Home** and **Copilot** at the top, then **Operations** (starting with **Shopfloor**, the view for a tablet on the line), **Data** (with the **Design studio**) and **Settings**.
- **The page's name** is in the bar at the top, after the pages above it. **About this page**, under it, says what the page is for.
- A small badge on **Ontology builder** shows your uncommitted changes, or the number of health issues. A badge on **Factory physics** shows its open warning windows.
- **The menu remembers you:** a group's name folds it away; the pin beside a page (shown when you point at it or Tab to it) keeps it under **Pinned** at the top; **Recent**, at the bottom, lists the last five pages you opened. **Warnings** and **Change reviews** show how many are open or waiting for you. On a wide screen the button at the top of the menu shrinks it to a rail of icons, each named when you point at it. Tiles keeps these choices for you in this browser.
- **Search and actions:** press **Ctrl K** (**⌘K** on a Mac) or **/** (on a page with its own search box, **/** goes there instead), or the search box at the top, and type. You find pages and actions (triage warnings, plot a signal, change the ontology, run a correlation, set up a site…), and with the Tiles API the site's signals, ontology nodes, warnings, insights, documents and apps; Enter opens what is chosen. What you open last comes first next time. **Ask the copilot** takes what you typed to the Copilot page, ready to send.
- **Tables** (signals, warnings, change reviews, insights, documents, edge agents, the audit log) sort by a column's header, choose their columns and widths, show compact rows, select rows for an action, and export what they show as CSV; see [Finding signals](#finding-signals).
- **Filters and saved views** (Warnings, Signals, Documents): under a list's filters, a bar shows each filter set as a chip (its **×** takes it off), **Add filter** (goes to that filter), **Clear all**, and how many match. **Saved views** keeps the filters with the table's sort, columns and row size under a name: choose **Save this view**, name it, and (engineers and admins) tick **Share it with everyone on** the site. Your views and those shared with you are listed there and, with the Tiles API, under **Saved views** in the menu; choosing one puts it all back. On the [sample site](#the-two-ways-tiles-runs) (Warnings and Signals) your views stay in this browser. **Share** or **Stop sharing** changes who sees yours; the bin deletes it (with **Undo**). A site admin may delete a shared view too.
- **Lists with records** (Warnings, Change reviews, Insights, Documents) are tables: click a row to open it. The list has the page's whole width until you open a record. On a wide screen the record then shows beside its list, which lists each one on two lines; press **j** and **k** to open the next or previous one. The link above it (such as **Back to the insights**) and your browser's Back close it and leave the focus on its row. The address names the record, so a link or a reload shows the same one; the page's name in the breadcrumb goes back to the list (an open warning has no breadcrumb of its own: its machine's name is its heading). One made since you opened the page is read first; Tiles says a record isn't there only once your site has answered, and if it can't be read the link stays, with **Try again**. Switching to another site goes back to the list. On a narrow screen the record takes the list's place, with the link back above it; on a phone, an open warning has the arrow in the top bar instead.
- **The welcome:** the first time you open Tiles, it asks what you mostly do: engineer, maintenance, shift lead or admin. Your answer sets the page Tiles opens at (the Data explorer, Warnings, the Shopfloor or Settings) and pins that role's pages at the top of the menu. Then it offers where to go next: the site wizard (an admin of a new site), the page itself, or its help. **Just look around** skips all that. To see it again, open **Help** and choose **Show the welcome**. In local mode it says that the plant is a demo.
- **Notifications** (with the Tiles API): the bell at the top shows how many things wait for you on the site: warnings someone assigned to you, change requests and insights waiting for your review, and imports of yours that didn't finish. Tiles checks every minute and tells a screen reader when something new arrives. Click the bell to see them, each linked to its page; opening one, **Mark read** or **Mark all read** clears the count. An item goes away by itself once it no longer waits for you (the warning resolved, the request decided).
- **What's new:** after Tiles is updated, a dot on the help button says there is something new. **What's new** (in a page's help, on the Help page, or with Ctrl K) lists what the version brings, each entry with a link to its page; opening it clears the dot.
- **Send feedback:** tell your site's admins what works and what doesn't. Open the help (the **?** button) and choose **Send feedback**, or find it with Ctrl K or on the Help page. Choose how Tiles is working for you, say what happened, and send it. It goes with the page you were on, the version and your browser. It is anonymous unless you tick **Include my name**. Tick **Attach a screenshot of this page** to send a picture of the page as you see it: it is shown to you first, and **Remove the screenshot** takes it off. It needs the Tiles API.
- **Tours:** a few steps on the pages themselves, each lighting up the part of the page it is about: **Triage a warning**, **Find and plot a signal**, **Change the plant model** and **Ask the copilot**. Start one from **Help** (on the guide's first page), from Ctrl K ("tour"), or from the welcome. Use **Next** and **Back**; leave at any step with **Leave the tour** or Escape. The page stays usable underneath, so you can try each step as you go. The first two need the Tiles API.
- **Help on every page:** the **?** button at the top shows the part of this guide about the page you are on, beside it; **Open the full guide** opens the whole guide on the **Help** page (in the menu, at the bottom), at that part. Ctrl K finds the guide's headings too. The help is part of the app: it works offline.
- **Keyboard shortcuts:** press **?** to see them all. **g** then a letter goes to a page (**g w** Warnings, **g s** Signals, **g e** Data explorer, **g o** Ontology builder…); on a page, **a** acknowledges the warning open (**s** assigns it to you, **r** goes to its outcome, **n** opens the next), **e** edits the insight or app open and **/** goes to its search box. A button with a key shows it when you point at it. Keys do nothing while you type in a field. If single keys get in the way of your screen reader or speech input, turn them off in the **?** list (find it again with Ctrl K, "Keyboard shortcuts").
- **Printing:** print a page from your browser (Ctrl P, ⌘P on a Mac). Tiles prints the page as a document, on A4 or Letter, light even in the dark theme: without the menu, the buttons and the forms; with a record open, the record alone (not the list beside it); each link's address after its text (not in a list's rows); folded details opened; and charts in black and white, each line with its own dash and shaded stretches hatched. A list prints the rows on screen. **Signals**, and a file's first rows when it has more than six columns, print one block per row with each value under its column's name. A warning prints with its chart and activity, an insight with its evidence, a change request with its changes, the Design studio with its run history, and a machine's page with its signals.
- **Back**, **Forward** and reloading a page put it back where you had scrolled to.
- The button at the top switches between light and dark themes. On a phone it is in the menu instead, as the **Dark theme** switch, so the top bar has room for the page's name. On a phone, the menu button opens the left menu over the page; tap beside it, swipe it to the left or press Escape to close it. At the top, a phone shows the page you are on, with an arrow back to the page above it.
- Short messages ("toasts") appear at the bottom of the screen when something is saved or fails.
- **Times and numbers:** with the Tiles API, times are the site's own clock (the time zone it was created with), named beside them where a date is shown (15 Oct 2026, 09:30 CEST), so people in other countries read the plant's time; without it, this computer's. Recent moments say how long ago ("3 minutes ago", "yesterday"). Numbers, dates and the order of lists follow the language Tiles is shown in.
- **With a keyboard:** the first Tab offers **Skip to content**, past the menu. Every control is reachable with Tab and works with Enter or Space; ontology nodes too. **With a screen reader:** each chart is described with the numbers it shows (its span, range, latest value, thresholds and shaded warnings), and toasts and the Shopfloor's headline are announced. Tiles follows the system's reduced-motion setting.

---

## Home

**What it's for:** with the Tiles API, what needs you now; in local mode, a starting point with the demo's key figures and recent activity.

**With the Tiles API**, Home is a set of cards, each answering "what needs me now?" with a number and the first few items, each linked to its record. Which cards you start with depends on the work you chose in the welcome (or, until you choose, your site role):

- **Maintenance:** **My open warnings** (assigned to you, not resolved; those still out first) and **Machines out of range** (machines with a signal still out).
- **Engineers:** **Warnings nobody has taken** (open warnings nobody has acknowledged or been assigned; those still out first), **Reviews waiting for me** (change requests you may approve, waiting longest first), **Recent insights** and **Data freshness** (signals with no reading for 15 minutes, or ten of their sample periods when that is longer; the card says this rule, and each signal's own limit beside its last reading, with "no sample rate set" when it has none: set it on the **Signals** page).
- **Shift leads:** **This shift** (warnings raised since 06:00, 14:00 or 22:00, and how many nobody has acknowledged), **Machines out of range** and **My open warnings**.
- **Admins:** **Edge agents** (offline or never called in), **Data quality** (signals whose last check found problems) and **Reviews waiting for me**.

**Customise** lets you add any card, move cards up or down, and remove them (with Undo). Your cards are kept for you on that site, in any browser; **Use the cards for …** goes back to your role's. **Done** ends customising.

**In local mode** you see:

- Four figure cards: **Friction warnings · DC-02**, **Cutter NG rate**, **Ontology health** and **Design runs logged**. The friction and cutter cards use the demo data. Click a card to open its page.
- **Demo data**, at the top: press it for what connecting to your site's Tiles API adds. **Connect your site** beside it opens **Settings**.
- Two product cards, **Tiles Design** and **Tiles Operations**, with links into the Design studio and Process & quality pages.
- **Recent activity**: the latest ontology commits and design runs. Click an item to open it.

Use **Ask the copilot** to open the Copilot, or **See live warnings** to open the Factory physics demo.

---

## Ontology builder

**What it's for:** a map of your factory. It links Site, Workcenter, Line, Cell and Machine to processes, materials, PLCs, signals, documents and models. Every change is staged first, then committed with a message, and you can revert it later. It works like version control for your plant model.

The page has three tabs: **Canvas**, **History** and **Health**.

### Node types and relationships

Node types: Enterprise, Site, Workcenter, Line, Cell, Machine, Process, Material, PLC, Signal, Document and Model. Some types need a property:

- Site needs `location`.
- Machine needs `vendor`.
- PLC needs `protocol`.
- Signal needs `unit`.

Relationships: `contains`, `runs`, `consumes`, `controlledBy`, `emits`, `describes`, `reads`, `monitors` and `feeds`. See the [data model](../data-model.md) for what each one means.

### Moving around the canvas

- **Zoom**: scroll the mouse wheel, or use the **+** and **−** buttons. **Fit to screen** shows the whole map, and **Focus selection** zooms to the nodes selected.
- **Move**: drag the canvas, or press or drag on the minimap, which is in its corner while you see only a part (the frame on it is what you see).
- **Select a node**: click it (or tab to it and press Enter). Its details open in the panel on the right.
- **Move between nodes**: with a node focused, the arrow keys go to the nearest node that way. Escape clears the selection.
- **Select several**: Shift-click each node, or hold Shift and drag a box around them. Shift-click a selected node to take it out.
- **Fold or open a node**: double-click it. A folded node shows "+N" for the nodes hidden below it.
- **Fold a whole level**: use the fold list: **Show everything**, **Fold signals into their PLC**, **Fold into machines**, **Fold into lines** or **Fold into workcenters**. Large ontologies (over 400 nodes) open with signals folded into their PLC.
- **Find a node**: type in **Find a node**. Matches light up. Press Enter or **Next** to go to each one; Tiles opens any folds above it.
- **Share a node**: the node selected is in the page's address and in the breadcrumb at the top, under the places that hold it, so a link or a reload opens the same node. Back and Forward go through the nodes you opened; moving with the arrow keys, or from match to match, counts as one step.
- **Hide a type**: click a type chip under the canvas to hide or show that type.

Each column is as wide as its longest name, up to a limit. A longer name shows its first words and "…"; point at the node or move to it with Tab to read the whole name.

Nodes with health issues and nodes touched by your staged changes are marked on the canvas.

### Adding a node

1. Make sure no node is selected (close the panel with **✕**). The **New node** form shows.
2. Choose the **Type** (it starts at Machine) and type a **Label**.
3. Optionally choose **Link from** and a **Relationship** to connect it to an existing node. Choosing **Link from** sets the **Type** and **Relationship** that fit under that node (a Line's Machine, a Machine's PLC, a PLC's Signal), unless you chose them yourself.
4. Click **+ Stage node**.

### Relating two nodes by dragging

1. Click the first node. A dot shows on its right edge.
2. Drag the dot onto the other node.
3. The panel shows the relationship their types most likely mean (a line `contains` a machine, a PLC `emits` a signal), among those the [data model](../data-model.md#relationships) allows. Change it if needed, or click **Swap direction**. When the data model has none for the two types (a line and a PLC: only a machine is `controlledBy` a PLC), it asks you to choose one.
4. Click **Add relationship**.

### Changing several nodes at once

With several nodes selected, the panel lists them and offers:

- **Set a property on all of them**: type a key and value and click **Set**.
- **Delete N nodes and their relationships**. Delete (or Backspace) on a focused node does the same for the selection.

### Undo and redo

**Undo** (Ctrl Z, ⌘ Z on a Mac) takes back the last thing you staged: a node with its relationship, a property set on several nodes or a deletion each go back in one step. **Redo** (Ctrl Shift Z or Ctrl Y) stages it again. Undo works on staged changes only: a commit is undone by reverting it in **History**. After a reload, undo takes back one change at a time.

### Editing a node

1. Click the node on the canvas.
2. In the panel:
   - To set a property, type a key and value and click **Set**. Missing required properties are listed in orange, and the first one is filled in as the key.
   - To remove a property, click **✕** next to it.
   - To add a relationship, choose a relationship and a target node and click **Link**.
   - To remove a relationship, click **✕** next to it.
   - To delete the node, first remove its relationships, then click **Delete node**.

Click a related node's name to go to it. The path above the properties shows where the node sits, for example Site → Line → Machine.

### Committing your changes

Every edit is staged, not saved. A bar at the top shows "N uncommitted" with a summary.

1. Type a message that says what you changed, for example "add alarms node to ontology".
2. Click **Commit**.

To throw away all staged changes, click **Discard**.

In API mode you can also send the changes for review instead (see [Change reviews](#change-reviews)):

1. Type the message.
2. Optionally pick a reviewer. Leave **Any engineer** to let anyone review.
3. Click **Request review**.

If your site requires a review for every change, there is no **Commit** button; **Request review** is the only way.

The message names the change request it made, for example "Sent change request #4 for review", with **Open** to go to it. The change leaves the canvas until it is approved; while it waits, a line above the canvas names each of your open change requests with a link to it.

Tips:

- Staged changes are yours. Other people don't see them until you commit.
- If someone else commits first and your staged changes no longer fit, the bar turns red. Click **Discard** and redo what you still need.

### History

The **History** tab lists every commit, newest first: message, author, reviewer (if approved through a review), time, and what changed. Open "N operation(s)" to see each change.

To undo a commit, click **Revert**. Tiles adds a new commit that reverses it. When reviews are required, the button reads **Request revert** and sends the revert for review.

### Health

The **Health** tab gives a score out of 100 and lists issues: orphan nodes, dangling and duplicate relationships, and missing required properties. Each issue has a fix:

- **Stage delete** for an orphan node.
- **Remove duplicate** for a duplicate relationship.
- **Inspect** to open the node on the canvas.

Fixes are staged like any other change. Commit them afterwards.

### Import and export (API mode)

The bar at the top of the page (API mode only) has these buttons:

- **Export JSON** and **Export CSV** download the committed ontology.
- **Import file** reads a JSON or CSV ontology file. (Commit or discard your staged changes first.)
- **Load demo ontology** appears when the site's ontology is empty. It copies in the demo plant.
- **Change reviews** opens the reviews page. **Refresh** reloads the ontology.

To import a file:

1. Click **Import file** and choose the file.
2. Tiles checks the file against the ontology and shows a preview of every change.
3. Choose the **Mode**:
   - **Merge: add and update** adds new nodes and relationships and updates properties.
   - **Replace: the ontology becomes the file** also removes what is not in the file.
4. Read the summary, then click **Stage N change(s)**, or **Cancel**.
5. Commit the staged changes or send them for review.

If someone commits between the preview and your click, Tiles refuses and shows the new preview.

---

## Change reviews

**What it's for:** a second engineer checks ontology changes before they are committed. This page needs API mode.

The page shows the site's policy at the top: either "Engineers commit directly, or ask for a review when they want one", or "Every ontology change on this site needs another engineer's approval". Admins see a **Require a review for every change** checkbox there.

### Reviewing a change request

1. Open **Change reviews**. The **Open** tab lists requests waiting for review.
2. Click a request. You see its changes as a diff (`+` added, `−` removed, `~` changed) and its discussion.
3. Read the changes. A "doesn't apply" badge means a change no longer fits the ontology.
4. Write a comment if you like, then:
   - Click **Approve and commit** to commit the changes. You are recorded as the reviewer.
   - Click **Reject** to send them back. You must say why.
   - Click **Comment** to discuss without deciding.

Rules:

- You can't review your own change.
- If the author named a reviewer, only that person or an admin can decide.
- A request that no longer fits the ontology can't be approved; its author must rework it.

### Reworking your own request

- **Withdraw and rework** (open request) or **Rework** (rejected request) puts the changes back into your staged changes on the Ontology page. Edit them, then send them again.
- For a revert request, **Withdraw** just withdraws it.

The **Closed** tab lists approved, rejected and withdrawn requests. An approved request links to its commit in the ontology **History**.

Requests marked **Proposed by the copilot** were written by the copilot for the person who asked. That person can't approve them; another engineer must (see [Copilot](#copilot)).

---

## Signals and data quality

**What it's for:** the catalogue of every tag with readings on your site: its unit, sample rate, source, ontology link, latest reading and data quality. In local mode it shows the [sample site](#the-two-ways-tiles-runs)'s signals: you can search, filter and export them and read their quality reports. Changing a signal, checking quality and suggesting mappings need a Tiles server, as their buttons say.

Signals appear here once an edge agent or a file import sends readings for them.

### Finding signals

Use the search bar at the top:

- **Search**: part of a tag, description or node name.
- **Source**: **Edge agents**, **Imports** or **Entered by hand**.
- **Ontology link**: **Linked** or **Not linked**.
- **Quality**: **Problems**, **Warnings**, **Good**, **No data** or **Not checked**.

Click a tag to plot it in the [Data explorer](#data-explorer).

Every matching signal is in one table (up to 10,000; it fills as they arrive), and it works like the app's other tables:

- **Sort** by a column: click its header (again for the other way, a third time for the list's own order).
- **Columns** chooses which are shown. Drag a header's right edge to widen it (or focus it and use ← and →). **Compact** fits more rows. Tiles remembers these for each table, in this browser.
- **Select** rows with their boxes (the box in the header selects them all): a bar offers what to do with them. Here, **Plot** opens up to eight in the Data explorer, and engineers can **Check quality** for them.
- **Export CSV** saves the table as you see it: its columns, in its order, every row. The tag's machine and the kind of events it carries are columns of their own there, **Asset** and **Events**.
- A long table draws only the rows in view, so it scrolls smoothly however long it is; the header row and the first column stay in place as you scroll.

### Editing a signal (engineers and admins)

1. Click **Edit** at the end of the row.
2. Fill in what you know:
   - **Unit**, for example °C. If the tag's source states one, Tiles has filled it in; where the two differ, the source's is shown under the field. Where the source states none, you have to fill it in.
   - **Sample rate (Hz)**.
   - **Description**.
   - **Ontology node**: the committed Signal node this tag belongs to. Each node can have one tag.
   - **Expected min** and **Expected max**: readings outside this range count as out of range.
   - **Stuck after (min)**: how long a value may stay the same before it counts as stuck (60 if empty).
   - **Events**: mark the signal as an event stream (**downtime**, **scrap** or **other events**). Each reading is then an event, and its value is the event code. Leave **none: readings** for normal signals.
   - **Asset**: the machine as your MES names it, for example DC-01. Events are matched to detectors by asset.
   - **Wear limit**: the level at which the component this signal measures is worn out, for example a welder tip's power. Choose which way **Wear moves it** (up or down): a limit needs one. Its remaining life then shows on the Plant page.
3. Click **Save**, or **Cancel**.

### Checking data quality

Each signal has a quality badge: **Good**, **Warnings**, **Problems**, **No data** or **Not checked**. Click the badge to see the report: how many readings were checked, how often readings are expected, how much of the time is covered, and each problem found.

The check looks for gaps, stuck values, out-of-range values, readings the source flagged as bad, unit mismatches (with the linked node, or with the unit the source states; another spelling of the same unit, such as `degC` for °C, isn't one) and edge tags that went silent.

To run it now (engineers and admins):

1. Filter the list to the signals you want.
2. Click **Check quality**. Tiles checks the signals listed and updates their badges.

Quality is also checked after you edit a signal's settings, and on a schedule if your admin set one up.

### Mapping tags to the ontology

The **Map tags to the ontology** card suggests a Signal node for each tag that has none.

1. Click **Suggest mappings**.
2. Each suggestion is either **Link to** an existing free Signal node, or **New node** under the PLC the tag comes from (or the machine the tag names). It shows how sure Tiles is and why.
3. For each one, click **Link** (or **Stage node** for a new node), or **Skip**. **Link all N** links every link suggestion at once.
   Check the unit of a new node. If the tag has none, Tiles offers one only where its name can hardly mean another (°C for a temperature, for example) and says it is a guess to check. For a name that can be in several units, such as a speed or a pressure, it says to set the unit before you commit. It is quicker to set the tags' units first, by **Edit** above.
4. New nodes are staged. Commit them on the Ontology page, then click **Suggest mappings** again to link them.

---

## Import data

**What it's for:** backfilling history from a CSV file: readings from a historian export, or [past maintenance jobs](#importing-past-maintenance-jobs) from your maintenance system (CMMS). This page needs API mode. Viewers can see past imports but can't run one.

The file is read in your browser. Importing the same file twice is safe: readings Tiles already has (same signal and time) are skipped, and a job with the same order number is never added twice.

### Importing a file

1. Under **Import a file**, choose the **File** (CSV, TSV or text). Tiles reads UTF-8 and UTF-16. Anything else it reads as Windows-1252, which Excel often uses in Western Europe, and says so: check letters such as ö and units such as °C in the first rows.
2. Tiles shows the first rows and guesses the layout. Check it:
   - **One column per signal**: a time column, then one column per signal. Tick the columns to import and check the signal name for each, and its **Unit**. A unit at the end of the column's name is filled in (`Temp [°C]`, `Speed (m/min)`); correct it, or type the ones you know.
   - **One row per reading (tag, time, value)**: choose the **Tag column** and **Value column**. Tags become signal names in lower case (TT-101 becomes tt-101). If the file has a **Unit column**, each tag gets its unit from it; a tag with more than one unit in the file gets none, and the summary names it.
3. Choose the **Time column** and **Time format**: ISO 8601, day first, month first, seconds since 1970 or milliseconds since 1970.
4. Set the **Time zone** for times that don't include one. It starts as your browser's zone.
5. Tick **Decimal comma (21,5)** if your numbers use commas. Tick **Keep text cells as text readings** to keep non-numeric values.
6. Read the summary: how many readings, for which signals, over what time range, and any rows skipped (with example lines).
7. Click **Import**. A progress bar shows readings sent and how many were new. Click **Stop** to stop early; what was sent is kept. The file's units go after its readings, so after **Stop** the ones not sent yet stay out, and the result says so. Import the file again to send them.

Tiles stores a unit as the file writes it, and only for a signal that has none. It never changes a unit a person set, nor fills in one a person cleared. Where the file states no unit, someone has to fill it in: here before importing, or later on the Signals page.

**Past imports** lists each import with its file, who ran it, when, what was sent, how much of it was new or changed, and its status.

### Importing past maintenance jobs

Your maintenance system can export its work orders as a CSV file. Tiles keeps them as history: they have nothing to do with the drafts on the [Work orders](#work-orders) page, and Tiles never connects to the maintenance system.

1. Choose the file. Tiles recognises such an export by its columns; if it doesn't, choose **Past maintenance jobs** above the columns.
2. Check which column holds what. Every job needs an **Order number**, a **Type**, a **Machine** and when it was **Reported**. The component, the code, when it was started and finished, the labour hours, the parts and their cost, and the description are kept when the file has them. A cell that is empty in the file stays empty in Tiles.
3. Check the **Currency** of the parts costs. It is read from the column's name where that says it (`parts_cost_eur`); otherwise type its three letters.
4. Set the **Time format** as for readings, and the **Time zone** for times that don't include one. It starts as the site's zone, not your browser's (your browser's only if the site has none).
5. Check **Decimals in the hours** and **Decimals in the costs**. Tiles reads thousands with or without marks (`1,250.50`, `1.250,50`, `1 250`) once the column shows which mark is the decimal one. Where `1,250` could be 1250 or 1.25, or the column has decimals written both ways, you must choose before you can import. The first rows show hours and costs as Tiles reads them.
6. Read the summary: how many jobs, over what time, any rows skipped (with example lines), and the columns left out.
7. Click **Import**. Afterwards Tiles says how many jobs were new, changed and unchanged; the audit log keeps the same counts.

**Importing a newer export.** Where Tiles already has a job with the same order number, the file's values replace it. Jobs that aren't in the file stay, and so does what a missing column would have held. A file doesn't say when it was exported, so import the newest one last: an older one would put the old values back. If an order number is in one file twice, the first row is kept and the other is reported as skipped.

**People's names.** Columns Tiles recognises as naming a person, such as `technician`, `Completed by` or `Erledigt von`, aren't offered, shown or sent. It goes by the column's name, so check the columns chosen: one with an unusual name isn't recognised. A **description** is free text and may name someone too. Look through the first rows before you import, and choose **Not in the file** for anything that shouldn't be kept.

**Machines Tiles doesn't know.** A job whose machine isn't in the plant model is imported all the same, under the name the file gives it.

Everyone on the site reads the jobs under [Maintenance history](#maintenance-history).

---

## Data explorer

**What it's for:** plotting any of your site's signals over a time range, and checking a signal for wear.

In local mode it plots the [sample site](#the-two-ways-tiles-runs)'s signals and starts with one worth a look. The last week is there reading by reading, so are the event streams for the whole three months; a longer range shows averages by the hour, and says so. **Last 1 h** to **Last 30 days** count back from the end of the readings, which the line under the range gives. Averages by the hour cover whole hours only: when the range isn't on the hour, the page says which hours it shows. What the sample can't answer (half an hour of a month ago, a wear check over more than two days) says why, and offers a range that works. Saving an insight needs a server.

### Plotting signals

1. Type in **Add a signal** (tag, description or node) and click a result to add it. You can plot up to eight signals on one time axis.
2. Pick a range: **Last 1 h**, **Last 24 h**, **Last 7 days**, **Last 30 days**, or **Latest data** (the 24 hours up to the latest reading). Or set **From** and **To** and click **Show**. The fields show dates as your browser writes them; the line under them says the range in Tiles' format, on the site's clock.
3. Move through time with **←** (earlier) and **→** (later). Click **Zoom out** to double the range.
4. Drag across a chart to zoom into that stretch of time. **Reset zoom** goes back to the range you started from.

**Reading a chart** (every chart in Tiles):

- **Point at it** to see a crosshair at the nearest reading, with its time and value (an average shows its minimum and maximum too). On a touch screen, **tap** it.
- **With the keyboard**, Tab to the chart: it shows the latest reading. **←** and **→** step through the readings, **Page Up** and **Page Down** ten at a time, **Home** and **End** to the first and last; each is read out by a screen reader. **Escape** hides it.
- **The legend** above a chart with more than one part (the average and its min-to-max band, a threshold, a shaded warning, each line) shows and hides each part.
- **PNG** saves the chart as an image; **CSV** saves the readings behind it, with their times.

Long ranges show averages with their minimum and maximum, so a year plots as fast as an hour. Text signals show their latest values in a table. Remove a signal with the **×** on its chip. You can show up to five years at once.

You can also reach this page from a tag on the **Signals** page, from a saved insight, or from a copilot answer.

### Comparing

**Compare**, below the charts, puts two things on one chart, with their difference below it:

- **Two ranges:** one signal over the range shown against another stretch of its own time: **The period just before**, **The same time a day earlier**, **The same time a week earlier**, or **From a start you choose**. Both are lined up from their start (the axis reads "+3 h" since each began), so this week's Monday lies over last week's. Use it to see before and after a change.
- **Two signals** (with two or more plotted): the same range of two signals, for example the same tag on two machines.

A line under the charts says which is higher on average and by how much, over the points where both have readings. Two signals with different units can be compared, but only their shapes mean something. The comparison is in the page's address, so a link shows it too. **Off** hides it.

### Checking for wear

Each chart has a wear check. It compares the recent level of the signal (about the last day of the range) with the baseline before it. Idle stretches are skipped: a run of hours without readings more than four times as long as the signal's usual spacing between readings, such as a night, a weekend or a stop for a signal read every minute. The windows are then counted in working hours, so the check can reach back before the range's start. A signal read every few hours keeps its gaps: they are its usual spacing.

1. Set the range you want to check (up to 120 days).
2. Under the chart, set **Wear moves it**: **either way**, **up** or **down**.
3. Optionally type a **Limit**, the value at which the part should be replaced.
4. Click **Check for wear**.

The result is **Wearing**, **Stable** or **Not enough data**, with a sentence explaining it and, if you gave a limit and the signal is moving towards it, an estimate of when it gets there. The chart shows the baseline, your limit, and the recent window shaded.

If the range is too short, Tiles asks you to zoom out; if it is longer than 120 days, to zoom in.

### Saving an insight (engineers and admins)

1. Set up the charts you want to keep.
2. Click **Save as insight**.
3. Edit the **Title**, **Summary** and **Proposed actions** (one per line).
4. Save. Tiles keeps the charts as they are now. Another engineer then reviews the insight (see [Insights](#insights)).

---

## Warnings

**What it's for:** the inbox of warnings that detectors raised on your site. You see the signal around each warning and work it through: acknowledge, assign, resolve with what it turned out to be. In local mode it shows the [sample site](#the-two-ways-tiles-runs)'s warnings, with the way to their machine, to a work order and to the batch tables the sample has. Sharing a saved view comes with your own site.

Detectors watch signals and raise a warning when a reading moves too far from its normal level for long enough. Engineers and admins set detectors up through the Tiles API (`POST /sites/{site_id}/detectors`; there is no page for it yet); the [model-author guide](model-author.md) explains their settings.

### Two separate states

Each warning has:

- A **workflow status**: **New**, **Acknowledged** or **Resolved**. People change it.
- A **signal state**: **still out** or **back**. Only the detector changes it, when the signal returns to normal.

A warning can be resolved while the signal is still out, and the signal can be back while the warning is still new.

### Filtering

Everything is on one line above the list:

- Which warnings: **To do** (not resolved), **New**, **Acknowledged**, **Resolved** or **All**. Where there is no room for the tabs, they are a list to choose from.
- **Filters**: **Assigned to** (**anyone**, **me** or **nobody**) and **Signal** (**out or back**, **still out** or **back in**). Those you set show under the line, each with a cross to take it off.
- How many warnings are listed, your saved views (see [Finding your way](#finding-your-way)), and, as icons, **Refresh**, **Columns**, **Compact** and **Export CSV**. Point at an icon for its name. On a phone they are in the **More** menu (three dots), and **Select all** says how many warnings are listed.

**Show older warnings** loads more.

### Reading the list

Each row says the machine, as the **Shopfloor** places it, then what is wrong, its status with who has it or what it turned out to be, when it started, whether the signal is **Still out** or **Back since** when, with how long it was out, and the signal's tag. Lengths of time are rounded in the list ("2 days"); the warning itself says them exactly. Under **Columns** you can also show **Machine**, **Detector**, **Assigned to** and **Outcome** on their own.

What is wrong comes from your own data, never from a guess. For a signal worked out by one of Tiles' failure models, it is what the model watches ("Shot accumulator: pressure builds up too slowly"). For any other, it is the signal's name in the plant model, else its description on the **Signals** page, else its detector's name, with **higher than usual** or **lower than usual**. So a clear name or description there makes a clear warning here.

### Working a warning (engineers and admins)

1. Click a warning in the list. Its record shows beside the list, which then lists each warning's machine, what is wrong, its status and when it started. The record names the machine the warning is on (from its signal's node, else its detector's asset), linked to its page on **Plant**, what is wrong and how far the signal went. Below are the steps you can take, the signal's chart around the warning, with the threshold and baseline as lines and the warning shaded, and the activity so far.
2. Optionally write a note in the text box. It is saved with the step.
3. Take a step. The filled button is the usual next one: **Acknowledge** while the warning is new, then **Resolve**.
   - **Acknowledge**: you have seen it (only for new warnings).
   - **Assign**: choose a person under **Assign to** and click **Assign**, or **Assign to me**. Choose **nobody** to unassign.
   - **Resolve**: choose an **Outcome**: **True alarm**, **False alarm** or **Unknown**, then click **Resolve**.
   - **Reopen**: for a resolved warning that needs more work.
   - **Comment**: adds your note without changing anything. A comment needs text.

Every step and comment is kept in **Activity**, with who did it and when. Open **Payload** to see what the detector saw and how it was set.

After a step, **Next warning** opens the next one in the list, so you can work through them in turn.

### Similar past warnings

Under a warning's chart, **Similar past warnings** lists the earlier warnings most like it: on the same signal, from the same detector or for the same machine, that went about as far past their threshold for about as long. **Match** says how alike each is. For each you see how it was resolved (with its note) and **What followed**: the machine's first stop, scrap or other event within a day of it, or nothing. The line above sums them up, so you can see at a glance whether warnings like this one have been true alarms and what came after them. Open one to read it.

**In the correlation finder** links the batch tables that name the warning's machine or tag (in their name or description, a column named as the tag, or a row naming the machine), to look for what separates the bad batches.

**Triage by keyboard:** **j** and **k** open the next and previous warning, **a** acknowledges the one open, **s** assigns it to you, **r** goes to its **Outcome** (choose with the arrow keys, then **Resolve**), and **n** opens the next warning after a step. To act on many at once, tick them in the list: **Acknowledge** or **Assign to me** does them all.

Tips:

- Resolve with an honest outcome. **Warning performance** uses these outcomes to show how good each detector is.
- Viewers can see warnings but not act on them.

### Notifications

Engineers and admins can get emails about warnings. Set them on the **Settings** page under **Notifications** (see [Settings](#notifications)). You can choose:

- **A warning someone assigns to me**.
- **Every new warning on this site**.

Admins can also post every new warning to a Microsoft Teams channel.

---

## Shopfloor

The Shopfloor page is the warnings page for a tablet on the line: large type, read at arm's length, with buttons big enough to press with gloves on. It is the first page under **Operations**.

- **The headline** says what needs someone in one sentence: how many warnings are open, how many of them are still out, and how many nobody has taken ("8 warnings, 2 still out, 3 not taken yet"). Green means all clear. When the last refresh failed, or had no answer after 12 seconds, it says what was last known and when instead, and machines without a warning show **Not known**.
- **The warnings come first, worst first:** signals still out, then warnings nobody has taken, then the rest; newest first within each. Each card names the machine, with its line above it, then what is wrong, in the words the [Warnings](#reading-the-list) page uses, whether the signal is **Still out**, and for how long, or **Back since** when and how long it was out, and the signal's tag.
  - Tiles finds the machine from the ontology: the signal's `Signal` node (linked on the Signals page, or carrying the tag in its `tag` property), the PLC that emits it, and the machine that PLC controls. When the signal has no `Signal` node, the machine is the one its detector watches: the detector's asset (else the signal's) matched to a `Machine` node's `asset` property, else to its name, exactly as written.
  - A warning Tiles still can't place is titled by what is wrong and marked **Not on a machine**.
- **Engineers and admins** act on a warning with the buttons on its card:
  - **I'm on it** acknowledges a new warning and assigns it to you. **Take it** assigns a warning someone else has to you.
  - **Resolve** asks what it was: **True alarm**, **False alarm** or **Unknown**. **Back** closes the question.
  - **Details** opens the warning on the Warnings page, with its chart, activity and comments.
- **Machines** below show every machine of the site, coloured by its worst open warning: red for a signal out or a warning nobody has taken, amber while someone handles it, green when it has none. A machine no detector watches has no colour and says **Not watched**: without a detector it would show no warnings whatever happens to it. Those machines are folded under the others, with how many they are: press the line to see them. When Tiles can't read its detectors, the page says so and calls no machine **OK**. Open warnings Tiles can't place have a tile of their own, **Not on a machine**, sorted with the machines by its worst warning.
- The page refreshes itself every 30 seconds. **Refresh** fetches now.
- **Full view** hides the menu and the top bar, for a tablet mounted on a machine. **Show navigation** brings them back.
- **High contrast** makes every grey the page's darkest colour and thickens the borders, for direct light. The tablet keeps the choice. The page also follows the system's "increase contrast" setting.
- **Offline**, the page keeps the last list and says **Offline: as of** its time. Taking and resolving wait for the network. When the network is back, the list refreshes at once.
- While the page is open, the screen stays on (where the browser allows it).

Viewers see the same page without the buttons. In local mode, the page shows the [sample site](#the-two-ways-tiles-runs)'s warnings, to take and resolve in this browser. On your own plant there it shows the demo plunger-friction detector's warnings on Die-caster DC-02, read-only.

---

## Plant

The Plant page walks the site the way it is laid out: site, workcenters, lines and cells, machines. It is built from the ontology's hierarchy (the `contains` relationships between them), so it changes when the ontology does. In local mode it shows the [sample site](#the-two-ways-tiles-runs)'s plant, with the coverage, remaining life and timelines a Tiles server worked out for it. You can draft a work order for a component there. Setting limits, asking for recommendations and detector templates need a Tiles server, as their buttons say. On a plant of your own in this browser, a place shows its machines and a machine its properties and signals.

- **Places.** Each place shows the places in it as cards, with how many machines they hold and their open warnings: red when a signal is out or nobody has taken a warning, amber while someone handles it, green when there are none. A machine no detector watches says **Not watched** rather than OK, and a place says how many of its machines are not. A place without machines says **No machines**. Its open warnings are listed below the cards, the three most urgent first; **Show all** lists the rest. Warnings are placed on machines as on the Shopfloor; those Tiles can't place are listed at the top of the plant, under **Open warnings not on a machine**.
- **The trail** under the title shows where you are; each step is a link back up. With one site, the page opens on it; with several, on their cards. Machines that are in no place are listed there on a card of their own, **Not in a place of the plant**.
- **A machine** shows:
  - its open warnings, the three most urgent first and the rest behind **Show all**, with **Details** to open each on the Warnings page;
  - its properties (vendor, model and so on);
  - its signals: those its PLCs emit, and any it contains. In API mode each has its tag and latest reading, and **Plot** opens it in the Data explorer, once its tag is linked to the signal on the Signals page;
  - its controllers, the processes it runs and their materials, the models that watch it, its documents;
  - the machines that feed it and that it feeds, as links.
- **Coverage** (API mode, on a place that holds machines) lists each machine under it with what Tiles watches and what is still missing:
  - **Signals:** how many of the machine's signals in the plant model have a tag linked (on the Signals page). When one PLC controls several machines (a die-casting cell's machine, holding furnace and vacuum unit), each machine counts only the PLC's signals whose name contains its asset (`HF-01 heater power` is HF-01's), and those that name none of them. Remaining life, detector templates and the machine timeline find a machine's signals the same way;
  - **Detectors** on those tags, and those that name the machine as their asset, such as one on a failure-mode model's output;
  - **Models** on those tags;
  - **Event streams:** the MES's downtime, scrap and other event signals for the machine. They are matched by the machine's `asset` property in the ontology (the name the MES uses, such as `DC-01`), or by its name when it has none;
  - **Missing,** in the order to do it: signals in the plant model, then linked tags, a detector and an event stream. A machine with nothing missing is **Complete**, and the line's count of fully watched machines is above the table.
- **Line or machine** searches the places by name, for every word you type. **Enter** opens the best match.
- Each place has its own address (`#/plant/<node id>`), so you can bookmark a line or put a machine's page on a tablet beside it.

### Machine timeline

On each machine's page (API mode), **Timeline** puts what happened to the machine on one time axis, over the last **24 hours**, **7 days** or **30 days**:

- **Lanes** for its warnings (from their start to their end, or to now while the signal is still out), its stops and other events from the MES (matched by its `asset` property, as for Coverage), the planned stops for it or the whole site, and the changes to it: plant model commits that touch the machine, its PLCs or its signals, and edits of its signals and detectors (who made them is shown to engineers and admins). Point at a mark to read it.
- **Its readings** below, one chart per linked signal (the first six), on the same axis, with its warnings shaded.
- **A list** of everything, newest first, each warning a link to it on the Warnings page; one still out says **still out**. A stop in a planned stop or with a planned code says **planned downtime**.

**Refresh** asks again. A range with more than 500 of one kind gives the latest 500 of it, says from when they are, and shades the time before on its lanes.

### Remaining life

On a place that holds machines, and on each machine's page (API mode), **Remaining life** lists each component with a wear limit: a Signal node of the machine whose linked tag has a **Wear limit** on the Signals page.

For each, Tiles runs the wear check: its last 24 hours against the 72 hours before them, idle stretches skipped: a run of hours without readings more than four times as long as the signal's usual spacing between readings (a night, a weekend or a stop for a signal read every minute, not a 6-hourly signal's usual gap). A component checked on a Monday morning is judged on its last working hours, not on an empty Sunday; it looks back at most 12 days. It shows the level **now** and the **limit**, and when the component **reaches its limit** at the pace of those last 24 hours, with an interval: the earliest and latest times the slope's 95% confidence interval allows. "at the earliest" is the soonest the interval allows, and "or maybe never" means the slope could be flat or moving away from the limit. **Not at this pace** means it isn't heading there now; "but maybe in" a time when the interval allows it. **Not enough readings to say** means there aren't 4 hours with readings in that last day and 6 before it, within the last 12 days. Times past a year read "over a year". The soonest are first, and those within a week are in red. **Refresh** asks again.

**Next planned stop** is the next planned stop (on the Warning performance page's Planned stops card) for the component's machine, or for the whole site, that is on now or starts before the predicted limit: the window to change the part in. **None before the limit** means there is none in time, so plan one. **May be too late** means it starts after the earliest time the limit may come.

### Detector templates (engineers and admins)

On a place that holds machines (API mode), **Detector templates** sets up a detector once for a kind of machine and applies it to every machine of that kind under the place. Each detector is tuned on its own machine.

1. In the ontology, give each machine a `kind` property (for example `die-caster`), and give the signal to watch a `measure` property (for example `friction`). Without a `measure`, a signal whose name contains the word is used.
2. Link each of those signals to its tag on the Signals page, and mark the MES's downtime signals with their asset, as for Warning performance.
3. Open **New template**:
   - give it a **Name**, the **Machine kind** and the **Signal measure**;
   - optionally give the **Signal unit** (for example `N`): only a signal in that unit is watched, its node's `unit` property or else its tag's unit on the Signals page. A measure read in different units on different machines (a leak rate in mL/h on a seal and in µbar·L/s on a lyophiliser) then never gets settings tuned for the other;
   - give the values to try for **k values**, **Readings in a row** and **Baseline readings**, up to four of each, separated by spaces, and up to 48 combinations in all;
   - choose which way to warn, and **Warned within**: how long before a stop a warning counts;
   - optionally give the **Downtime codes** it should warn of.
4. Click **Add template**, then **Apply here** on the line or cell.

When a PLC controls several machines and so carries several signals of the measure, each machine watches the one whose name contains its asset (ST-02's tension, not ST-01's). For each machine of that kind, Tiles replays the signal's history with every combination of the values and scores the warnings against that machine's unplanned stops (planned stops left out). The best setting becomes a detector called `<template>-<asset>`, watching that machine's asset. A machine with no unplanned stops yet takes the first value of each setting.

The results list each machine: **Made**, with the stops, the share warned of and the false warnings per day; **Already there** when it has the detector; or what is missing (**No signal node**, **No linked tag**, **No readings**). **Download report** saves the detector's backtest as Markdown: every setting tried and how each scored. Each share warned of comes with its 95% interval. The report ranks the settings and gives no verdict on a target. With fewer than 5 stops it says **Not judged**: too few to say a detector beats a target, however high the share. A detector is judged only on at least 5 stops of machines of the same kind and failure mode, taken together; the template doesn't do that, as it backtests each machine on its own stops. Applying the template again makes only the detectors still missing. Removing a template keeps the detectors made from it.

### Setpoint recommendations

On a machine's page (API mode), **Setpoint recommendations** suggests settings that lower scrap. A recommendation sweeps a process model, such as the porosity model, over the machine's state, within the limits engineers set. Someone other than the engineer who asked for it approves it, then the line sets it by hand. Tiles never writes to the machine.

1. **Limits** (engineers): give each setting a recommendation may change its **Minimum** and **Maximum**, then **Save limit**. A setting without a limit is never recommended. **Remove limit** takes it away.
2. **Recommend a setting** (engineers):
   - choose what to **Lower** (the chance a part is scrap, say);
   - tick up to two **Settings to change**: those with a limit;
   - give the machine's state: type a value, or choose a signal to read it from (its median over the last hour; a signal with no reading in that hour is refused). A value left empty is the model's default.
   - **Recommend**. Tiles tries values across each setting's limits and proposes the one that lowers it most, changing nothing that doesn't help. If nothing inside the limits does better, it says so.
3. **Approve** (another engineer) or **Reject**; the engineer who asked for it can **Withdraw** it. A limit tightened or removed after the recommendation was made refuses approving one outside it.
4. Once the line has set it, **Mark as applied**.
5. An applied recommendation shows **what followed**: what the model expected, the mean of the signal chosen in **Outcome measured by** before and after, and the machine's scrap and unplanned stops a day before and after, over the days in **Judged over** either side (7 by default). It says **still collecting** until those days have passed.

Each recommendation shows what it changes (from, to, and the limit it was made within), what the model expected now and with it, and who did each step. Every step is in the audit log.

---

## Warning performance

**What it's for:** how well the warnings did against the downtime and scrap your MES reported. You see which events were warned of, which warnings were followed by an event, and how far ahead.

In local mode the page scores the [sample plant](#the-two-ways-tiles-runs)'s warnings. It opens with the three failures its detectors watch, warned of up to 14 days ahead; to count everything its MES reported, clear **Only codes** and shorten **Warned within** (8 hours, for example), or a warning counts for every part scrapped in the two weeks after it. Changing planned stops and making an ROI report need a Tiles server.

Events are readings on signals marked as event streams on the **Signals** page, with their asset. A detector's warnings are matched to events of the same asset.

### Reading the report

1. Choose **Last** (1, 7, 30 or 90 days).
2. Choose **Warned within** (1 hour to 14 days): how long before an event a warning may start and still count. Wear and slow leaks show days ahead, so give them days.
3. Optionally list **Only codes**, for example `DT-SEIZURE, DT-LUBRICATION`.
4. Click **Show**.

You see:

- Four figure cards: **Events warned of**, **Warnings an event followed**, **Confirmed true by people** and **Warning time (median)**.
- **By detector**: each detector's warnings, events warned of, the share followed by an event, false warnings per day, warning time (median, 10th to 90th percentile) and how people resolved its warnings. The range is left out where it reads the same as the median. Detectors with warnings come first; a button shows those with nothing to count, neither a warning nor an event. Below 1,280 pixels each is a block. A detector is counted against every event of its asset, also those another detector watches for.
- **Events**: each event with its asset, kind and code, and whether it was **warned** (and how far ahead) or **missed**.

### Time to cause

**Time to cause** shows, per month on the site's clock, how long after a stop its cause was recorded, and for how many stops. A stop's cause is recorded when the warning that warned of it is resolved as a **true alarm** on the Warnings page; a cause recorded before the stop counts as 0. Stops with no warning, or whose warning is still open or resolved otherwise, aren't counted.

### Matching a detector to an asset (engineers and admins)

A detector with no asset can't be scored. In **By detector**, type the asset (for example DC-01) and click **Set**. If events exist for assets that no detector watches, the page lists them.

### Planned stops (engineers and admins)

Planned downtime, such as a die change or planned maintenance, isn't a stop a warning could have prevented, so the report and the ROI report leave it out. Everyone sees the **Planned stops** card; engineers and admins change it. A long list shows the ten stops nearest to now; **Show all** lists the rest.

- **Planned-downtime codes:** the codes your MES uses for planned downtime, for example `PM, CHANGEOVER`. Click **Save codes**. A downtime event with one of them is planned.
- **Add a planned stop:** an **Asset** (empty for the whole site), **From** and **To** on the site's clock (written out under each field in Tiles' format) and an optional **Reason**, then **Add planned stop**. A downtime event of that asset (or any asset, for the whole site) that starts within it is planned.
- **Remove** takes a stop out again; the report counts its events once more.

A warning that starts within a planned stop for its detector's asset (or the whole site) is the planned work moving the signal, so it isn't counted either. Scrap is never planned downtime: it is always counted. The ROI report names the planned codes and stops it left out, and they are part of its digest.

### The ROI report

At the foot of the page, **ROI report** compares a pilot period with a baseline before it: the return the pilot shows, for the people who decide on it.

1. Choose the **Baseline** and **Pilot** days. They start as the 90 days before the last 30, and the last 30. Each period runs from the start of its first day to the end of its last, on the site's clock, and the baseline must end before the pilot starts. Each day is written out under its field in Tiles' format.
2. Optionally give **Mean stop length (h)** and where it comes from. Tiles keeps no end times, so take it from the plant's downtime export, the same one the baseline was counted from.
3. Optionally give the **Cost of an hour of downtime**, the **Cost of a scrap event** and the **Currency**.
4. Optionally give the **Parts made** in each period. With both, rates are per 1,000 parts instead of per day.
5. Click **Make report**.

The report counts the unplanned stops and scrap in each period with the codes and **Warned within** chosen above, in the same way as the rest of the page. It shows:

- each period's rates and the change between them;
- in each period, the stops warned of, the warnings followed by a stop, the false warnings per day and the median warning time ("–" where no detector judged the period);
- what was avoided in the pilot period: the baseline's rate over the pilot period less what the pilot had, in stops, hours, scrap and cost.

Below that, the avoided cost is broken down:

- **By machine:** each machine's baseline rate over the pilot period, less its pilot count, made the same way as the totals. The rows add up to the totals; a machine with more stops in the pilot than its baseline rate shows a negative number.
- **By model:** each detector's share of the avoided stops, downtime hours and their cost, in proportion to the pilot's stops its warning came first for. Scrap avoided isn't shared out, as the warnings are of stops.

**Download Markdown** saves the report with how each number is made and the events counted per asset. The **digest** is a fingerprint of the inputs, every event counted and the stops each detector warned of first: made again on the same data, the report has the same digest, and any change to a counted reading changes it.

---

## Work orders

**Work orders** (in Operations) turns what Tiles finds into planned maintenance in your maintenance system (CMMS). Tiles only sends these work orders out: it never connects to the CMMS or changes anything in it. The jobs your plant has already done come in separately, from a file ([past maintenance jobs](#importing-past-maintenance-jobs)), and are never mixed with these.

1. **Draft.** On a warning, **Draft a work order** opens a draft for its machine; on a machine's **Remaining life**, a component heading for its wear limit has one too. **Draft by hand** drafts one for any machine. Write what to do, the details, the priority and when it is due, then **Draft it**. A warning has one open work order at a time. The machine is named as the MES names it: the detector's asset, or the machine of the component's signal.
2. **Approve.** Someone other than its drafter approves a draft (admins too), so every work order is seen by two people.
3. **Export.** **Export approved as CSV** downloads every approved work order as one file for the CMMS's import (most take one: SAP PM through a mass upload, Maximo through its integration framework), and marks them exported with the file's name. If the download was lost, **Download again** on any of them gives the same file. A cell that a spreadsheet would run as a formula starts with a quote.
4. **Close.** When the work is done, **Mark done**; when it turned out not to be needed, **Not needed**. **Cancel work order** takes back one not done yet (cancel it in the CMMS too if it was exported).

**Drafted by Tiles.** An admin can have Tiles draft work orders itself: set **Draft automatically, days before a wear limit** (empty turns it off). Every 15 minutes, Tiles drafts one for each component whose **Remaining life** says it reaches its wear limit within that many days from now (or is there already), unless it has one open. Its details say what was predicted, it is due at the next planned stop before the limit (or at the limit), and it is high priority within two days. It is drafted by **Tiles**, so any engineer approves it; nothing goes out until someone does. A component has one open work order at a time, however it was drafted.

Engineers and admins draft, approve, export and close work orders; everyone sees them. Each step is in the audit log.

In local mode the page shows the sample site's. Tiles has drafted one there, for a plunger on DC-03, 60 days before its predicted wear limit: approve it, export it and close it, or draft your own from a warning, a component's remaining life or by hand. As on your own site, you can't approve what you drafted. If you cancel or close Tiles' draft, it drafts another within 15 minutes, as on your own site, because the readings still say so. How early Tiles drafts them is fixed there; changing it needs a Tiles server.

---

## Maintenance history

**Maintenance history** (in Operations) lists the jobs your plant has already done, [imported from your maintenance system](#importing-past-maintenance-jobs), for everyone on the site. The latest reported come first, 50 at a time; a phone shows the first 10 of them, with **Show all 50 jobs** below. They are kept apart from [Work orders](#work-orders), which are what Tiles proposes next. In local mode it shows the sample plant's jobs, as its maintenance system would export them and a Tiles server lists them: their dates are moved on by whole weeks with the rest of the sample, while the order numbers stay as in the plant's file.

- **Find a job.** Search order numbers, descriptions and parts, or narrow the list to a machine, a type, a component, a code or the days between **Reported from** and **to**. The page's address keeps the filters, so you can send someone the same list, and Back returns to the one before.
- **From a machine.** A machine's page on [Plant](#plant) has **Past jobs** beside **Refresh**, which opens the list for that machine.
- **What a row says.** The order number and type, the machine, component and code, when it was reported, started and finished, the labour hours, the parts with their cost, and the description. A dash means the maintenance system's file had nothing there. **Not in the plant model** means no machine in the ontology has this name.

## Factory physics and Process & quality (demo pages)

These two pages show what Tiles does on the built-in demo data. They work in both modes and don't change your site's data.

**Factory physics** (plunger friction on Die-caster DC-02) shows a virtual sensor. Friction can't be measured directly, so Tiles solves the plunger's equation of motion for each shot and turns pressure and velocity into a friction value.

- The **Run chart** shows friction, the threshold, warning windows and downtime events. Click the chart to inspect a shot.
- Use the slider or **‹** and **›** to step through shots and see each shot's payload.
- **Downtime events** lists each stop, whether it was warned of, and the lead time. Click a row to go to the shot where the warning started.

**Process & quality** (why cutter batches fail) shows the correlation finder and a wear check on demo data.

- Switch between **Pooled** and **Split by material** to see how splitting reveals the cause.
- Choose a variable to compare failed and healthy averages per material.
- The welder card shows the cathode tip's welding power rising before a scheduled swap.

To do the same on your own data, use the [Correlation finder](#correlation-finder) and the wear check in the [Data explorer](#checking-for-wear).

---

## Correlation finder

**What it's for:** finding which settings separate failed batches from good ones. You upload a table with one row per batch. Tiles gives each variable's effect size (Cohen's d) with its 95% confidence interval, overall or split by material, line or shift.

In local mode it shows four of the [sample plant](#the-two-ways-tiles-runs)'s twelve batch tables: each casting machine's shots of the last month, with their process values and X-ray results. A table opens with its X-ray result chosen and the columns that are themselves results (porosity, grade, parts, scrapped) unticked; the effects are worked out as a Tiles server does. Uploading and deleting tables need a server.

### Uploading a batch table (engineers and admins)

1. Under **Upload a batch table**, choose a **CSV file**. It needs one row per batch: its settings and measurements, and a column that says whether it failed.
2. Give it a **Name**, for example "Cutter batches, September". The file's name is filled in, or the first free one after it, such as "batches (2)", when a batch table already has it.
3. Click **Upload**.

If another batch table already has the name, the page says so under **Name**, and keeps the file chosen: change the name and upload again.

### Finding effects

1. Choose a batch table from the list.
2. Choose the **Outcome** column.
3. In **A batch failed when this is**, type the value that means failed, for example `NG` or `scrap` (for a true/false column, `true` if you leave it empty).
4. Choose **Split by** a column (material, line, shift…), or **nothing (pooled)**. Only text and true/false columns with a few values are offered: at most 50, and on average at least two batches each, so a batch's id never is.
5. Tick the **Variables** to test.
6. Click **Find**.

You get:

- How many batches had an outcome, and how many failed.
- Plain sentences for each large, clear effect (|d| at least 0.8 with an interval that leaves out 0).
- A forest plot of the effects with their intervals.
- A table per segment and variable: failed mean, good mean, d, 95% interval, r and failed/good counts.

Tips:

- If nothing stands out pooled, Tiles tries the splits for you (up to five, fewest values first) and shows the ones that reveal effects, each with **Split by** to run it. One setting can fail two materials in opposite directions, and cancel out pooled.
- Engineers can click **Save as insight** to keep a result, and **Delete** to remove a batch table.

---

## Insights

**What it's for:** findings worth keeping. Each insight has the question asked, the evidence Tiles computed for it at the time, and proposed actions. Another engineer accepts or rejects it.

In local mode the page starts empty and holds the insights you save from the [sample plant](#the-two-ways-tiles-runs)'s data, in this browser. You can edit and delete them; accepting one takes another engineer, on a Tiles server.

You save insights from the **Correlation finder** and the **Data explorer**. Each one gets a number, and you can link to it as `#/insights/<number>`.

### Reading insights

1. Choose a tab: **To review**, **Accepted**, **Rejected** or **All**.
2. Click an insight. You see its title, summary, proposed actions and evidence.
3. The evidence is kept as it was when saved. Use the link under **Evidence** to see the same query on today's data.

### Reviewing an insight (engineers and admins)

You can't review your own insight.

1. Open an insight in **To review**.
2. Optionally write a **Review note**. A note is needed to reject.
3. Click **Accept** or **Reject**.

### Managing your own insights

- **Edit**: change the title, summary or actions while it waits for review.
- **Reopen**: send an accepted or rejected insight back for review.
- **Delete**: remove it.

Admins can do these on any insight.

---

## App Studio

*API mode.* An app is a check you set up from a template, without code, on one of your site's signals. It runs on the signal's latest readings each time you open it. Templates:

- **Wear check:** has the signal's level moved from its baseline, as a wearing tool's does, and when will it reach a worn-out level? It is the [wear check](#checking-for-wear) of the Data explorer, kept with its settings.
- **SPC limits:** is the process in control? A control chart: each point is the mean of a bucket of readings. The centre line and the limits (3 sigma by default) come from a baseline when the process was in control, and the recent points are checked against the rules you choose:
  - a point beyond a control limit;
  - two of three points beyond 2 sigma on one side;
  - four of five beyond 1 sigma on one side;
  - eight in a row on one side of the centre;
  - six in a row rising or falling.

### Making an app (engineers and admins)

1. Open **App Studio** and choose **New app**.
2. Pick a template.
3. Give the app a name, choose the signal, and set the other settings. Each setting shows its limits, and the template's defaults are filled in.
4. Choose **Make the app**. It opens on its result.

### Reading an app

Each app shows:

- **Its status:** OK, Alert or No data.
- **A sentence** saying what was found.
- **Its numbers,** such as the change from the baseline or how many signals broke a rule.
- **A chart** of the points, with the reference lines and shaded stretches (the recent window, or the points that broke a rule).
- **Its settings,** under **Settings**.

**Run again** reads the latest readings. Engineers and admins **Change** an app's settings or **Archive** it. Every change is in the site's audit log. An app keeps the template version it was made with, so a later version of a template never changes what an existing app does.

---

## Documents

*API mode.* The site's SOPs, manuals, lessons learned and equipment history, searched by their words and by meaning. Each match shows its document and page. The copilot searches them too, and cites the document and page it answers from.

### Searching

Type words and choose **Search**:

- **Words find their forms:** "valves" finds "valve", "lubricating" finds "lubricate". This uses each document's language.
- **"Quoted words"** find a phrase.
- **-word** leaves out passages with that word.
- **OR** finds either word.
- **Other words for the same thing** are found too: "tighten bolts" finds "Torque the housing screws to 45 Nm", also when you ask in German and the document is in English. A match found only this way says **Similar in meaning, in other words** and shows the whole passage, with nothing marked. With quotes, **-word** or **OR**, Tiles goes by your words alone.

Matching by meaning is a help, not a promise: it misses some passages, more often in German, and sometimes shows one that isn't about your question. Read the page before you act on it, and try the document's own words when nothing fits. A new document is found by its words at once, and by meaning a little later (about a minute for each 500 passages).

Matches come best first, with the matched words marked. **Open page N** opens the document; a PDF opens at that page.

### Uploading (engineers and admins)

Choose a PDF, text or Markdown file, up to 20 MB, and its language, then **Upload**. The title defaults to the file name. Tiles reads the text page by page:

- A **text or Markdown file** has no pages, so a form feed starts a new one, or else every 3,000 characters do.
- A **scanned PDF without a text layer** can't be searched: run OCR on it first.
- An **encrypted PDF** is refused: upload it without its password.

**Archive** takes a document out of the list and out of search. Uploads and archives are in the site's audit log.

---

## Design studio

**What it's for:** exploring physics models from first principles. Every run records the model version and parameters, so you can trace, compare and export any result for audit.

The models are **Cell swelling force** and **Humanoid joint actuator**. See the [model author guide](model-author.md) for how they work.

### Trying a design

1. Choose a model at the top right.
2. Choose a version. The latest is marked.
3. Move the parameter sliders. The result updates as you move.
4. **Across model versions** shows the same parameters on every version.
5. **Sensitivity** shows how much the output changes for ±10% of each parameter.
6. **Reset to defaults** puts the sliders back.

### Saving runs

In local mode, runs are saved in this browser. In API mode, runs belong to a shared **project** on your site, and the API computes and stores each result.

1. (API mode) Choose a **Project**, or type a **New project name** and click **Create project**.
2. Optionally type a **Note for this run**.
3. Click **Save run**.

The project shown is in the breadcrumb and in the page's address, so a link or a reload opens the same one. If a link's project isn't on your site, Tiles says so and shows the latest one; one made since you opened the page is read first. If the projects can't be read, the ones already shown stay to choose from, with **Try again**.

**Run history** lists the runs of this model, newest first, with author, time and what changed from the run before. Click a run to restore its exact parameters and version. If you then save, the new run records its parent, so the history shows the lineage.

Runs are never changed after they are saved.

### Parameter sweeps

The **Parameter sweep** card shows a heat map of the output across two parameters, with the others held at their current values.

1. Choose the two parameters (X × Y).
2. The heat map updates in your browser.

In API mode, engineers can run a larger sweep on the server:

1. Choose **Points per axis**.
2. Click **Run on the API**. A progress bar shows the points done. Click **Cancel** to stop it.
3. When it ends, the card says how many points were computed. An identical earlier sweep is reused instead of being computed again.

### Audit export

- In local mode, **Export audit record** downloads the runs of this model as JSON.
- In API mode:
  - **Audit record (JSON)**: the latest run with its whole lineage, each model version's specification and a SHA-256 digest of the runs.
  - **Audit report (PDF)**: the same, as a report you can file.
  - **All runs (JSON)**: every run of this model in the project.

---

## Copilot

**What it's for:** asking questions about your plant in plain language. The copilot looks up the answer in your site's data and shows where each fact came from.

### Two kinds of copilot

- **With the Tiles API and its copilot turned on**, the copilot answers from your site's own data. Your conversations are saved on the server and are yours alone.
- **Otherwise** (local mode, the server's copilot is off, or a site admin hasn't turned it on for the site in Settings), built-in skills answer on the demo data. They show each step they took and link to the evidence. Questions like "Why are cutter batches failing on tab width?", "Is the welder tip wearing?" or "Where is Tab Welder W-03?" work. **Clear conversation** clears the chat.

### What it can answer (API mode)

The copilot uses read-only tools that look at your site as you are allowed to see it:

- Site overview.
- Signal search and recent readings (time series).
- The ontology: graph queries and the health check.
- Wear checks.
- Virtual sensors.
- Warnings and events.
- Why a machine stopped ("why did DC-01 stop on Tuesday?"): its timeline before the stop, with leads such as its warnings, the signals that moved before it and the changes made to it, strongest first. The answer links to the machine's timeline. Leads are what Tiles recorded before the stop, not proof of its cause.
- The correlation finder on batch tables.
- The site's documents.

For engineers and admins it can also propose ontology changes (see below).

### Asking a question

1. Open **Copilot**.
2. Click **New conversation**, or pick one from the list.
3. Type your question, or click a suggestion chip, and click **Ask**.
4. The answer streams in. Open **Used N tools** to see each tool it called, what it asked and what came back.
5. Numbers in square brackets, like [1], cite a tool result. Click one to jump to that result. Each result links to where you can see the evidence in Tiles, for example **Plot <tag>** or **Open the warnings**.

To delete a conversation, open it and click **Delete**.

### Grounding: can you trust the answer?

Tiles checks every answer before it is kept. Every number and code name in the answer must appear in a tool result it cites, or in your question.

- If the first draft fails the check, Tiles withdraws it and asks again once. You see "A first draft was withdrawn" with the reason.
- If the answer still fails, it is shown with a warning that starts "Check this answer:" and says what is unsupported. Treat those parts with care and check the evidence yourself.

### Proposals go through review

If you are an engineer or admin and ask the copilot to change the ontology (for example, to add a missing node), it doesn't change anything directly. It opens a change request in your name, marked **Proposed by the copilot**, and links to it as **Review change request #N**.

You can't approve it yourself. Another engineer must review it on [Change reviews](#change-reviews). Nothing is committed until they approve.

### Rating answers

Under each answer, click thumbs up (**Helpful**) or thumbs down (**Not helpful**). With a thumbs down you can say what was wrong and click **Send**. Rating an answer shares it, with its question, with your site's admins.

### Limits and budgets

Your organisation may limit how many questions people ask per minute and how many tokens the copilot uses per question and per day.

- If you ask too fast, Tiles tells you to wait and try again shortly.
- If a question uses up its own budget before it finds an answer, Tiles stops and asks you to ask a narrower one.
- If your organisation has used its daily budget, the copilot is unavailable until the next day (UTC).

Admins see usage on the **Settings** page.

---

## Set up a site

**Set up a site**, beside Settings, takes a site from new to its first dashboard. Without the Tiles API it runs on the demo plant (see the end of this section). The steps on the left show what is done, with a short status each. The page opens on the first step left, and works it out from the site itself, so you can leave and come back.

1. **Create the site.** Organisation admins create another site here: its name, a short name for links (filled in from the name) and its time zone. **Set it up now** opens it.
2. **Outline the plant** (engineers and admins). Name a line, optionally its workcenter, and its machines, one per line. Each machine gets a controller (PLC), read by the protocol you choose. It goes into the ontology as one commit, or as a change request when the site requires reviews. Commit or discard any changes you have staged first.
3. **Connect an edge agent** (admins). Register an agent: its token is shown once, with the config file to put beside it and the commands to check and run it. The page notices the agent's first heartbeat by itself.
4. **Map the tags.** Once readings arrive, the page counts the tags mapped to Signal nodes, and links to the Signals page, where **Suggest mappings** proposes one for each. The step is done when every tag of readings is mapped; event streams (such as downtime or scrap codes) aren't counted, as they have no Signal node, and **Suggest mappings** doesn't offer one for them, nor for a model's derived signals. A tag that reads as an event stream (such as `mes.dc01.downtime`) waits for its kind: the step names it, and you set its kind on the Signals page. A tag only named like one, such as an emergency stop's state (`dc01.emergency.stop`), is a reading: engineers and admins press **It's a sensor** beside it, and from then on it is mapped like any other tag (it can't go back to waiting for a kind; the change is in the audit log). Below, **Tags left to map** names each tag not yet mapped, its latest reading and what to do: link it to the node suggested, or create one. A tag with no readings for over a week while others still send may have been renamed or taken out of use; the step says so, and stays open while it is unmapped.
5. **Open the first dashboard:** the Plant page of the machine with the most mapped signals, with their latest readings; and the Shopfloor view.

**Refresh** checks again, the ontology included.

**Without the Tiles API**, the same steps run on the demo plant, so you can learn them first. The site is this browser's demo plant, and it is already outlined (you can still add a line, which goes into this browser's ontology). The agent step shows how an agent is installed and configured, and **Connect a demo agent** stands in for one: it "calls in" with six demo tags. On **Map the tags**, each tag has a suggestion: a Signal node that fits, or a new one under its machine's controller. **Map** takes one; **Map every suggestion** takes the rest. Each is a commit, so the Signal node shows the tag on the Ontology page. Then **Open the first dashboard** opens the die-caster's Plant page.

---

## Settings

**What it's for:** your profile, the data source, sign-in and, for some roles, notifications, edge agents, copilot usage and the audit log.

### Profile

Your **Name** and **Email** are recorded as the author of ontology commits and design runs. Edit them and click **Save**. When you sign in to a Tiles API, they come from your sign-in.

### Your preferences

The theme, the language and your other settings for how Tiles works for you are on their own page: see [Your preferences](#your-preferences).

### Demo data

**Reset workspace** resets this browser's ontology history, design runs and chat to the demo defaults, and clears what this browser keeps for everyone who uses it, such as the menu and table settings, so the welcome asks again. Without the API your preferences go back to the defaults too; with the API they stay with your account, and you change them under **Your preferences**. It doesn't touch data on a Tiles API, and it keeps your data source choice. With the API, the card is called **This browser's data** and says so.

### Data source and Account

See [Getting started](#getting-started).

### Notifications

Shown when you are connected to a site. Emails are sent by the Tiles server.

Engineers and admins:

1. Check the email address shown ("Emails go to …").
2. Tick **A warning someone assigns to me** and/or **Every new warning on this site**.
3. Click **Save**.

Admins also see:

- **Microsoft Teams channel**: paste the channel's webhook URL, tick **Post every new warning there**, and click **Save**. The URL is never shown again; leave the box empty to keep the current one. **Remove the channel** stops posting.
- **Recent messages**: each message with its state: **Sent**, **Waiting**, **Retrying** or **Gave up** (hover for the reason).

### Edge agents

Edge agents run on the plant network and send data out to Tiles. The [admin guide](admin.md#5-edge-agents), in its chapter “5. Edge agents”, says how to install one (admins find a link to this section beside the list). Everyone on the site sees the list: each agent's status (online or offline), last heartbeat, host, version, connectors and buffer (readings waiting to be sent; hover for details).

Admins can register and revoke agents:

1. Type a **New agent name**, for example `press-shop-edge`.
2. Click **Register agent**.
3. Copy the token now. Tiles keeps only a fingerprint of it and won't show it again. The card also shows a starter config file.
4. Click **Done, I've saved it**.

To stop an agent, click **Revoke**. Its token stops working at once. See the [admin guide](admin.md) and `edge/README.md` for installing an agent.

### Copilot usage (admins)

Questions asked on the site over the last 30 days: answered, failed, over budget and ungrounded; tokens used and the share from cache; and how long answers took. It also shows today's organisation budget and the limits in force.

### Audit log (admins)

Every change on the site: who, what and when. For example staged and committed ontology changes, role changes, agents registered and revoked, signal edits, quality checks and imports.

Click a change, or press Enter on its name, to see what it changed: each field with its value before and after. Fields it recorded that stayed the same are listed below them, with the request ID to quote to support. **Export CSV** has the same details in its **Before and after** column.

Tiles' own secrets (agents' tokens, the Teams webhook address, model endpoints' tokens) are never in the log: an entry says only that one was set, changed or removed. What people type, such as an ontology node's properties, is in the log as they typed it. The page and its CSV hide a value whose name looks like a secret's (for example `password`, `API-Schlüssel`, `client_key` or `pin`), and in any value a password or token inside a URL and a Microsoft webhook address. A secret typed under another name, or in the middle of a text, can show, so don't keep secrets in properties.

### About and the style guide

**About** says which way Tiles is running and how to find any page. Its **Style guide** button opens the style guide: every component the app is made of (buttons, fields, tables, dialogs, toasts, empty and loading states), each with the code that makes it, and the colours, spacing and type in light and dark. It is for people who build Tiles pages; it changes nothing.

---

## Your preferences

**Your preferences** (in the menu, under Settings) are how Tiles looks and works for you. Each change applies at once; there is nothing to save. With the Tiles API they are kept with your account, so they are the same on every site and in every browser you sign in to, and they come back when you sign out and in again. The first time you sign in, the preferences you chose in this browser, with or without the API, become your account's; those someone else chose here while signed in to Tiles don't, and you start from the defaults. Without the API, they are kept in this browser.

- **Theme:** as your system's, light or dark. The button at the top (on a phone, **Dark theme** in the menu) switches between light and dark too, and keeps your choice here.
- **Table rows:** comfortable or compact, for every table. A table's **Columns** menu changes its own, until you choose here again.
- **Motion:** as your system asks, or less motion: pages change without a cross-fade, and nothing slides or ticks.
- **Language:** your browser's, English or German (Deutsch). Numbers, dates and the order of lists follow it. A link can name one too: with `?lang=de` in its address Tiles is in German, whatever you chose. With the Tiles API that changes nothing kept with your account; without it, this browser keeps it. Here, **Keep this language** makes the link's yours; or choose another, and that counts at once. This guide and the glossary are in English.
- **Numbers and dates:** as the language writes them, or another way, each shown with an example (English (United States): 1,234.5 · 10/16/2026).
- **Times:** in the site's clock (the time zone it was created with), or in this device's.
- **Open Tiles at:** the page Tiles opens at when its address names none. The welcome sets it from the work you said you do.
- **Single-key shortcuts:** turn off **g**, **j**, **k**, **?** and the other single keys if they get in the way of your screen reader or speech input. The **?** list turns them off too.
- **Home's cards** are kept for you on each site: choose them on Home with **Customise**.

---

## Glossary

Every word Tiles uses is explained on the **Glossary** page: open it from **Help**, or with Ctrl K and "Glossary". On a page, a word with a dotted underline is a glossary term: point at it, Tab to it or tap it to read what it means. The list is kept in [the glossary](../ui/glossary.md).
