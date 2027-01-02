# Sample plants

Made-up plants, each a year of one industry, complete as a design partner would hand it over at the
assessment ([T2.16](../../docs/pilot/assessment.md)): the plant model, tags, historian readings, the
MES's or batch records' events, quality results, maintenance work orders, lab tests, costs,
documents, a copilot question set answerable from the data, and the ground truth of what happened.
Each is simulated from the physics and the routines of its plant, so problems show in the signals
before they stop the line, as they would at a real one; the same seed gives the same year.

## The plants

### High-pressure aluminium die casting

[die-casting](die-casting/README.md): transmission and e-motor housings, covers and brackets.

### Lithium-ion cell manufacturing

[battery](battery/README.md): KX60 prismatic cells (NMC811, 60 Ah), with each cell's genealogy.

### Graphene film by roll-to-roll CVD

[graphene](graphene/README.md): SG-300 transparent conductive film on PET, with each roll's genealogy.

### Monoclonal antibody manufacturing (biologics)

[biologics](biologics/README.md): BRN-217, a humanised IgG1: drug substance and lyophilised vials, with
each lot's and vial's genealogy.

### Silicon chips

Not built yet ([#702](https://github.com/dipeshrohan/tiles/issues/702)).

### Circuit boards

Not built yet ([#702](https://github.com/dipeshrohan/tiles/issues/702)).

### Solar panels (cells and panels)

Not built yet ([#702](https://github.com/dipeshrohan/tiles/issues/702)).

### Electric motors

Not built yet ([#702](https://github.com/dipeshrohan/tiles/issues/702)).

### Steel (hot rolling)

Not built yet ([#702](https://github.com/dipeshrohan/tiles/issues/702)).

### Cement

Not built yet ([#702](https://github.com/dipeshrohan/tiles/issues/702)).

### Dairy

Not built yet ([#702](https://github.com/dipeshrohan/tiles/issues/702)).

### Chocolate

Not built yet ([#702](https://github.com/dipeshrohan/tiles/issues/702)).

### Medicine tablets

Not built yet ([#702](https://github.com/dipeshrohan/tiles/issues/702)).

### Textiles (spinning, weaving, dyeing)

Not built yet ([#702](https://github.com/dipeshrohan/tiles/issues/702)).

## Making and loading them

From `api/`:

```sh
uv run tiles-sample-plant generate <plant> [--all]    # write its files; --all adds the large ones
uv run tiles-sample-plant load <plant> --site <id> --as <engineer's email>
```

To try Tiles on the die-casting plant without any of that, `docker compose --profile demo up --build
--wait` from the repository root loads it into a site of its own once (`tiles-sample-plant demo`; see
the [README](../../README.md#run-it)).

`api/tests/test_sample_<plant>.py` checks each plant's committed files are what its generator
makes, that its year behaves as its industry's would, and that its copilot questions are answered
from it once it is loaded into a site.

## Adding a plant

A plant is found by where its files are, so adding one changes no list that another plant's branch
changes too:

- its package, `api/src/tiles_api/sample_plant/<plant>/` (underscores for the name's hyphens), with a
  `generate` module whose `generate(out, big)` writes the files and returns the manifest;
- its folder here, with a `README.md` and what its generator makes;
- if it has them, a `failure_backtest` or `process_fit` module in its package: `tiles-sample-plant
  backtest`, `templates` and `fit` find the plants by these ([how](../../docs/guides/model-author.md));
- its tests, `api/tests/test_sample_<plant>.py`. CI runs them in one of the parts of its Sample plants
  job, which `api/tests/sample_parts.py` deals out;
- its own paragraph under [The plants](#the-plants). When several plants are made at the same time,
  put all their headings there first, each with a line saying the plant isn't built yet; each branch
  then replaces its own line and nothing else, and they merge without conflicts.

`api/tests/test_plants_listed.py` checks all of it. Keep what only one plant needs in its own package;
`common.py`, `load.py` and the tests' `sample_plants.py` are every plant's. How a plant's year is
simulated is told in its own README.
