# Tiles data model and ISA-95

**Task:** T1.19 · **Status:** v1 · **Code:** `NODE_TYPES` in `js/lib/ontology.ts` and `api/src/tiles_api/ontology.py`, the type check in migration `0002`

Tiles describes a plant as an ontology: typed nodes joined by named relationships. This page maps those types to ISA-95 (IEC 62264), the standard most plant IT and MES teams already use. Partners can then read a Tiles ontology in their own terms, and importers (T2.11, T2.13) know where things go.

## Equipment hierarchy

ISA-95 Part 1 describes equipment as a tree, from the company down to the unit that does the work. Tiles follows the same tree with `contains` relationships from parent to child.

| ISA-95 level | Tiles node type | Examples | Required properties |
|---|---|---|---|
| Enterprise | `Enterprise` | the customer company | – |
| Site | `Site` | a plant | `location` |
| Area | `Workcenter` | Electrode, Cell Assembly, Housing Casting | – |
| Work center: production line | `Line` | Cutting Line 1, Die-cast Line 1 | – |
| Work center: process cell, production unit or storage zone | `Cell` | a welding cell, a heat-treatment unit | – |
| Work unit / equipment | `Machine` | Notching Cutter C-01, Die-caster DC-02 | `vendor` |

The type ISA-95 calls Area is named `Workcenter` in Tiles. Existing ontologies, the demo data and the shared parity fixtures already use that name, so it stays; the UI may show "Area" later without changing stored data. ISA-95's own "work center" level is covered by `Line` and `Cell`:
- **`Line`** is a discrete production line: units in sequence, material flowing through.
- **`Cell`** is any other work center:
  - a batch process cell
  - a continuous production unit
  - a storage zone

`Enterprise` and `Cell` were added in v1 (migration `0002`). Both are optional: an ontology that starts at `Site` and has only lines is still valid.

A `Machine` is the ISA-95 work unit. Smaller equipment modules (a spindle, a pump inside a machine) are not separate types yet. Model them as properties of the machine, or as `Machine` nodes contained by it, until a customer needs more.

Two properties tie machines and signals to the detectors Tiles sets up (T7.02): a `Machine`'s `kind` (for example `die-caster`) says which detector templates apply to it, and a `Signal`'s `measure` (for example `friction`) says which of its signals a template watches. A machine's `asset` property is the name the MES knows it by (T7.01).

## Everything else

These types sit beside the hierarchy rather than in it:

| Tiles node type | ISA-95 / plant meaning | Typical relationships |
|---|---|---|
| `Process` | a process segment (Part 2): what a work unit does, e.g. electrode notching | `Machine` `runs` `Process` |
| `Material` | a material definition (Part 2), e.g. anode sheet, AlSi10Mg melt | `Process` `consumes` `Material` |
| `PLC` | the Level 1–2 controller of a machine | `Machine` `controlledBy` `PLC` |
| `Signal` | a process value tag from the control layer (Level 1–2); one time series | `PLC` `emits` `Signal` |
| `Document` | an SOP, manual or drawing | `Document` `describes` any node |
| `Model` | a physics or ML model, e.g. a virtual sensor | `Model` `reads` `Signal`, `Model` `monitors` `Machine` |

Required properties are kept short and are only those the health check can't do without. `PLC` needs `protocol` (OPC UA, Modbus TCP, …) and `Signal` needs `unit`.

## Relationships

| Relationship | From → to | Meaning |
|---|---|---|
| `contains` | parent → child in the equipment hierarchy | ISA-95 hierarchy; every hierarchy node except the top has one parent |
| `runs` | Machine → Process | the machine performs this process segment |
| `consumes` | Process → Material | the process uses this material |
| `controlledBy` | Machine → PLC | the controller that runs the machine |
| `emits` | PLC → Signal | the controller publishes this tag |
| `reads` | Model → Signal | the model takes this signal as input |
| `monitors` | Model → Machine | the model watches this equipment |
| `describes` | Document → any | the document is about this node |
| `feeds` | Line/Cell/Machine → Line/Cell/Machine | material flows from one to the next |

The ontology does not enforce these pairs: any relationship may join any two nodes, and the health check reports structural problems (orphans, dangling and duplicate relationships, missing required properties) rather than modelling rules. Rule checks per relationship are a candidate for a later addition to change reviews (T2.12), where a second engineer already reads each change before it is committed.

## Signals and their readings

A `Signal` node in the ontology is the modelling view of a tag. The readings themselves live outside the ontology, in two tables:

- **`signals`**: one row per tag and site (`tag`, `unit`, `sample_rate_hz`, `source`, and `node_id`, the `Signal` node it is mapped to). An edge agent that sends a tag Tiles hasn't seen adds it here, with `source` = `edge:<agent name>`. `source_unit` is the last unit the tag's source stated (an edge agent's OPC UA, MQTT or SQL source, or an imported file): it fills in an empty `unit` once, unless a person set or cleared it (`unit_by_person`), and never changes one, and the data-quality check says where the two differ. Mapping tags to nodes is the signal catalogue (T2.08): on the Signals page an engineer links a tag to a `Signal` node of the committed ontology, and each node maps to at most one tag per site. If the node is later removed from the ontology, the link stays and the catalogue shows it as missing. Engineers can also give a signal an expected range (`range_min`, `range_max`) and a stuck limit (`stuck_after_s`); the data-quality check (T2.09) uses them, and compares the signal's `unit` with the linked node's `unit` property. Each signal's latest check is kept in **`signal_quality`** (badge, time and report). A Signal node created from a mapping suggestion (T2.11) carries the tag in its `tag` property, so the tag links to it in one step once it is committed. A tag whose name reads as an event stream (`mes.dc01.downtime`) isn't offered a node until its `event_kind` is set, unless an engineer marks it as a reading (`sensor`, #545: `dc01.emergency.stop`).
- **`samples`**: one row per signal and time (a TimescaleDB hypertable, one-day chunks). A reading is a number (`value`), text (`value_text`) or true/false (`value_bool`), with a `quality` of good, uncertain or bad. The primary key `(signal_id, at)` makes a re-sent reading a no-op. Chunks older than 7 days are compressed (column store, segmented by signal); readings older than 5 years are dropped. Both are TimescaleDB policies, changed with SQL (see migration 0004).

History can also be backfilled from files (T2.07): the Import data page reads a CSV or historian export in the browser, maps its columns to signal tags and sends the readings in batches; each import is a row in **`imports`** (who, when, readings received and new), and its new tags get `source` = `import:<file name>`. Re-importing a file stores nothing new.

A plant's past maintenance jobs come in the same way (T13.06), as an import of `kind` `maintenance`: **`maintenance_jobs`** has one row per site and order number of the maintenance system (type, asset, component, code, when it was reported, started and finished, labour hours, parts and their cost with its currency, description). A newer export changes the jobs it names (`imports.updated` counts them) and leaves the others. `asset` is the machine as the maintenance system names it, matched to a Machine node's `asset` property (else its label) when read, and kept when nothing matches; an empty component stays empty. There is no field for who did a job. **`work_orders`** (T9.02) are Tiles' own drafts going out, and nothing links the two.

Agents post readings to `POST /agent/samples` in batches of up to 10,000, each batch in one statement; a batch with an invalid reading is refused whole (422), and the agent narrows it down to that reading.

## How this maps to other systems

- **MES equipment model:** import the equipment tree level by level, following the mapping table above. Keep the MES equipment ID as a property (`mes_id`) so events from the MES (T3.10) can be joined to nodes.
- **OPC UA:** a server's object tree usually mirrors the equipment hierarchy. Variables become `Signal` nodes, emitted by the `PLC` node for that server.
- **Historian tags:** each tag becomes a `Signal` with `unit`. The tag-to-node suggestions of agentic ingestion (T2.11) use this page to choose the parent machine.
