"""The process model for recommendations (T11.01): a die-casting shot's porosity, Line 2's main
quality driver, from its process state, fitted to the sample plant's X-ray table
(`sample_plant/die_casting/process_fit.py`, docs/process-model.md) and judged on history the fit
never saw.

A design model: its parameters are a shot's state (what the line measures and the set points it
casts to), and it gives the porosity expected, the X-ray grade that is and the chance the part is
scrap (grade 3 or more: porosity of 1.1 % or more), from the fit's residual spread. Sweeping its
settable parameters over the line's live state is what a recommendation is (T11.02). The
coefficients are this version's, never changed: a new fit is a new version.
"""

import math
from collections.abc import Mapping, Sequence
from typing import ClassVar

from tiles_api.models.registry import ModelSpec, Param, Port, register

# Fitted on October 2025 to March 2026 (process-model/fit.json); the plant's test checks them.
VACUUM_LEVEL = 50.0  # mbar
BUILDUP_LEVEL = 25.0  # ms
COEFFICIENTS = {
    "base": 0.19302,
    "vacuum": 0.002,
    "intensification": 0.00426,
    "hydrogen": 2.49836,
    "die_temp": 0.00401,
    "speed": 0.10856,
    "buildup": 0.00398,
}
RESIDUAL_SD = 0.09032  # porosity percentage points
GRADES = (0.6, 0.85, 1.1, 1.4)  # SOP-QA-05: the porosity each grade starts above
SCRAP_FROM = 1.1  # grade 3


def grade(porosity: float) -> int:
    return sum(porosity >= limit for limit in GRADES)


@register
class DiePorosity:
    spec: ClassVar[ModelSpec] = ModelSpec(
        key="die-porosity",
        version="1.0.0",
        name="Die-cast porosity",
        kind="design",
        domain="die casting",
        description=(
            "A shot's porosity (%) from its state, fitted by least squares to Line 2's X-ray table: "
            "0.19302 + 0.002 per mbar of vacuum above 50 mbar + 0.00426 per bar of intensification below its "
            "set point + 2.49836 per ml/100 g of hydrogen + 0.00401 per K of die temperature off its set point "
            "+ 0.10856 per m/s of second-phase speed below its set point + 0.00398 per ms of build-up above "
            "25 ms; with the X-ray grade it makes and the chance of scrap (1.1 % or more) from the fit's "
            "residual spread, 0.09032."
        ),
        outputs=(
            Port("porosity", "%", "Porosity expected", per="window"),
            Port("grade", "", "X-ray grade of the porosity expected (SOP-QA-05)", per="window"),
            Port("scrap_chance", "", "Chance the part is scrap (porosity of 1.1 % or more)", per="window"),
        ),
        params=(
            Param("vacuum", "mbar", 48, 0, 500, "Vacuum level"),
            Param("intensification", "bar", 900, 0, 1500, "Intensification pressure"),
            Param("intensification_set", "bar", 900, 500, 1500, "Intensification set point"),
            Param("hydrogen", "ml/100 g", 0.1, 0, 0.5, "Hydrogen in the melt"),
            Param("die_temp", "°C", 232, 100, 350, "Die temperature (mean of the halves)"),
            Param("die_temp_set", "°C", 232, 150, 300, "Die temperature set point"),
            Param("speed", "m/s", 4.8, 0.5, 8, "Second-phase speed"),
            Param("speed_set", "m/s", 4.8, 0.5, 8, "Second-phase speed set point"),
            Param("buildup", "ms", 24, 1, 200, "Pressure build-up time"),
        ),
    )

    def run(self, inputs: Mapping[str, Sequence[float]], params: Mapping[str, float]) -> dict[str, list[float | None]]:
        c = COEFFICIENTS
        porosity = (
            c["base"]
            + c["vacuum"] * max(0.0, params["vacuum"] - VACUUM_LEVEL)
            + c["intensification"] * max(0.0, params["intensification_set"] - params["intensification"])
            + c["hydrogen"] * params["hydrogen"]
            + c["die_temp"] * abs(params["die_temp"] - params["die_temp_set"])
            + c["speed"] * max(0.0, params["speed_set"] - params["speed"])
            + c["buildup"] * max(0.0, params["buildup"] - BUILDUP_LEVEL)
        )
        scrap = 0.5 * math.erfc((SCRAP_FROM - porosity) / (RESIDUAL_SD * math.sqrt(2)))
        return {"porosity": [porosity], "grade": [float(grade(porosity))], "scrap_chance": [scrap]}


# Graphene film (T13.02): fitted on October 2025 to March 2026 (graphene's process-model/fit.json);
# the plant's test checks them.
GRAPHENE_RECIPE_ZONE2 = 1035.0  # °C, SOP-CVD-01
GRAPHENE_PRESSURE_LEVEL = 0.002  # mbar
GRAPHENE_ROUGHNESS_LEVEL = 65.0  # nm
GRAPHENE_COEFFICIENTS = {"base": 264.388, "zone2_below": 2.868, "base_pressure": 61936.931, "roughness": 0.766}
GRAPHENE_RESIDUAL_SD = 16.964  # Ω/sq
GRAPHENE_GRADES = (350.0, 450.0)  # SOP-QA-01: the sheet resistance each grade starts above (B, then NG)


@register
class GrapheneSheetResistance:
    spec: ClassVar[ModelSpec] = ModelSpec(
        key="graphene-sheet-resistance",
        version="1.0.0",
        name="Graphene sheet resistance",
        kind="design",
        domain="graphene film",
        description=(
            "A roll's sheet resistance (Ω/sq) from its run's state, fitted by least squares to the graphene "
            "sample plant's roll and run tables: 264.388 + 2.868 per K of zone 2 below the recipe's 1,035 °C "
            "+ 61,936.931 per mbar of base pressure above 0.002 mbar + 0.766 per nm of foil roughness above "
            "65 nm; with the grade its sheet resistance alone makes and the chance the roll is rejected for it "
            "(over 450 Ω/sq) from the fit's residual spread, 16.964."
        ),
        outputs=(
            Port("sheet_resistance", "Ω/sq", "Sheet resistance expected", per="window"),
            Port("grade", "", "Grade of the sheet resistance expected: 0 A, 1 B, 2 NG (SOP-QA-01)", per="window"),
            Port(
                "reject_chance",
                "",
                "Chance the roll is rejected for its sheet resistance (over 450 Ω/sq)",
                per="window",
            ),
        ),
        params=(
            Param("zone2_temp", "°C", 1035, 900, 1100, "Zone 2 (growth) temperature"),
            Param("base_pressure", "mbar", 0.002, 0, 0.1, "Base pressure after pump-down"),
            Param("roughness", "nm", 70, 0, 500, "Foil roughness Ra"),
        ),
    )

    def run(self, inputs: Mapping[str, Sequence[float]], params: Mapping[str, float]) -> dict[str, list[float | None]]:
        c = GRAPHENE_COEFFICIENTS
        rs = (
            c["base"]
            + c["zone2_below"] * max(0.0, GRAPHENE_RECIPE_ZONE2 - params["zone2_temp"])
            + c["base_pressure"] * max(0.0, params["base_pressure"] - GRAPHENE_PRESSURE_LEVEL)
            + c["roughness"] * max(0.0, params["roughness"] - GRAPHENE_ROUGHNESS_LEVEL)
        )
        grade = float(sum(rs > limit for limit in GRAPHENE_GRADES))
        reject = 0.5 * math.erfc((GRAPHENE_GRADES[1] - rs) / (GRAPHENE_RESIDUAL_SD * math.sqrt(2)))
        return {"sheet_resistance": [rs], "grade": [grade], "reject_chance": [reject]}
