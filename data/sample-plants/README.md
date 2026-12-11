# Sample plants

Made-up plants, each a year of one industry, complete as a design partner would hand it over at the
assessment ([T2.16](../../docs/pilot/assessment.md)): the plant model, tags, historian readings, the
MES's or batch records' events, quality results, maintenance work orders, lab tests, costs,
documents, a copilot question set answerable from the data, and the ground truth of what happened.
Each is simulated from the physics and the routines of its plant, so problems show in the signals
before they stop the line, as they would at a real one; the same seed gives the same year.

| Plant | Industry | What it makes |
| --- | --- | --- |
| [die-casting](die-casting/README.md) | High-pressure aluminium die casting | Transmission and e-motor housings, covers, brackets |
| [battery](battery/README.md) | Lithium-ion cell manufacturing | KX60 prismatic cells (NMC811, 60 Ah), with each cell's genealogy |
| [graphene](graphene/README.md) | Graphene film by roll-to-roll CVD | SG-300 transparent conductive film on PET, with each roll's genealogy |
| [biologics](biologics/README.md) | Monoclonal antibody manufacturing (biologics) | BRN-217, a humanised IgG1: drug substance and lyophilised vials, with each lot's and vial's genealogy |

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
