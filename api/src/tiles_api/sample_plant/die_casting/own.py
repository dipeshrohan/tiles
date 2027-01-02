"""How one machine's sensors differ from its twin's in the register (#702), why a sensor needs no limit,
and how fast a reading can move.

A machine type gives the range a healthy, middle-aged machine has. What a machine casts, how hard it
works, its age and where it stands move that range, and its own history (``machines.txt``) moves single
sensors. These rules are the builder's (assumed), and plain on purpose: the simulator to come has its
own, per machine. They hold no formula of a model tested on the plant.
"""

import math
import re
from dataclasses import dataclass

WARM = re.compile(
    r"(motor|pump|axis|axis_\w|spindle|cabinet|controller|housing|bearing|ballscrew_\w|air)_?\d?_temp$|oil_temp$"
)
# Where these stand, what they measure is set by the process or by air conditioning, not by the hall.
SET = {"tcu-oil", "cmm", "fluid-lab", "ups", "die-preheater", "transformer", "compressor", "edm"}

# What sets the places of a repeated sensor apart: a factor, then an addition. Turning with the number.
PLACES: dict[str, tuple[tuple[float, float], ...]] = {
    "axis_current": ((1, 0), (1.05, 0), (0.96, 0), (0.78, 0), (0.72, 0), (0.66, 0)),
    "axis_temp": ((1, 1), (1, 5), (1, 3), (1, -2), (1, -4), (1, -6)),
    "die_tc": tuple((1, x) for x in (16, -14, 6, -24, 11, -5, -18, 2, 13, -9, 8, -28, 4, -12, 19, -21)),
    "zone_flow": tuple(
        (x, 0) for x in (1.05, 0.82, 1, 0.7, 0.93, 0.62, 1.02, 0.77, 0.88, 0.66, 0.97, 0.73, 0.85, 0.79, 0.91, 0.69)
    ),
    "zone_temp_out": tuple((1, x) for x in (-3, 4, -1, 7, 1, 9, -2, 5, 2, 8, 0, 6, 3, 10, -4, 5.5)),
    "circuit_flow": ((1, 0), (0.88, 0), (0.7, 0), (0.5, 0)),
    "circuit_time": ((1, 0), (0.9, 0), (0.75, 0), (0.55, 0)),
    "zone_before": tuple((1, x) for x in (14, 4, -8, -2, -20, -13)),
    "slide_pressure": ((1, 0), (0.9, 0), (0.78, 0), (0.7, 0)),
    "slide_time": ((1, 0), (0.94, 0), (0.86, 0), (0.8, 0)),
    "squeeze_stroke": ((1, 0), (0.88, 0), (0.76, 0)),
    "squeeze_pressure": ((1, 0), (0.95, 0), (0.9, 0)),
    "tiebar_force": ((1, 0), (0.99, 0), (1.008, 0), (0.984, 0)),
    "cavity_pressure": ((1, 0), (0.9, 0)),
    "channel_pressure": ((1, 0), (1.08, 0)),
    "element_temp": ((1, 0), (1, 12), (1, -10)),
    "lining_temp": ((1, 0), (1, 5), (1, 3)),
    "wheel_current": tuple((x, 0) for x in (1, 0.98, 1.02, 0.96, 1.01, 0.97, 0.99, 0.95)),
    "wheel_hours": tuple((x, 0) for x in (1, 0.94, 0.88, 0.97, 0.91, 1, 0.86, 0.93)),
    "pump_current": ((1, 0), (0.97, 0), (0.94, 0), (0.99, 0)),
    "pump_temp": ((1, 0), (1, 1.5), (1, -1)),
    "pump_motor_temp": ((1, 0), (1, 3), (1, -2)),
    "pump_bearing_temp": ((1, 0), (1, 2), (1, -2), (1, 1)),
    "pump_case_flow": ((1, 0), (1.06, 0), (0.93, 0)),
    "pump_vibration": ((1, 0), (0.94, 0), (1.05, 0), (0.9, 0)),
    "fan_vibration": ((1, 0), (1.05, 0), (0.92, 0)),
    "fan_current": ((1, 0), (0.97, 0), (1.02, 0), (0.95, 0)),
    "zone_temp": ((1, -4), (1, 0), (1, 2)),
    "chamber_temp": ((1, -5), (1, 0), (1, -3)),
    "charger_current": ((1, 0), (0.97, 0), (0.62, 0), (0.55, 0)),
    "element_current": ((1, 0), (0.98, 0), (1.015, 0)),
    "stage_kv": ((1, 0), (0.97, 0)),
    "pump_pressure": ((1, 0), (0.96, 0), (0.72, 0)),  # two main pumps, a smaller one for the pilot circuit
    "die_temp": ((1, 0), (0.96, 0)),
    "wheel_vibration": tuple((x, 0) for x in (1, 0.95, 1.06, 0.9, 1.02, 0.97, 1.1, 0.93)),
    "receiver_pressure": ((1, 0), (0.985, 0)),
    "hall_pressure": ((1, 0), (0.985, 0), (0.965, 0)),  # by the length of the line
    "winding_temp": ((1, 0), (1, 4), (1, -2)),
    "current": ((1, 0), (0.97, 0), (1.02, 0)),
    "voltage": ((1, 0), (1.002, 0), (0.997, 0)),
    "co": ((1, 0), (0.7, 0), (0.45, 0)),
    "gas": ((1, 0), (0.8, 0), (0.6, 0)),
    "smoke": ((1, 0), (0.8, 0), (0.6, 0), (0.9, 0)),
}


def place(key: str, low: float, high: float) -> tuple[float, float]:
    """A repeated sensor's range where it sits."""
    number = re.search(r"\d+", key)
    places = PLACES.get(re.sub(r"_?\d+", "", key).strip("_"))
    if number is None or places is None:
        return low, high
    by, plus = places[(int(number[0]) - 1) % len(places)]
    return low * by + plus, high * by + plus


def adapt(kind: str, key: str, unit: str, low: float, high: float, wear: float, warmth: float) -> tuple[float, float]:
    """A type's range on a machine of this wear (0 new, 1 worn out), standing ``warmth`` °C above the mean."""
    w = wear - 0.5
    if unit == "°C" and WARM.search(key) and kind not in SET:
        return low + warmth / 2, high + warmth / 2 + 6 * w
    if unit == "mm/s":
        return low * (1 + 0.4 * w), high * (1 + 0.6 * w)
    if re.search(r"(leak$|makeup$|case_flow$|fluid_used$)", key):
        return low * (1 + 0.6 * w), high * (1 + 0.6 * w)
    if re.search(r"(_dp|_dp_\w+|pressure_drop)$", key):
        return low * (1 + 0.5 * w), high * (1 + 0.16 * w)
    if unit == "A" and not re.search(r"(spark|charger)", key):
        return low * (1 + 0.1 * w), high * (1 + 0.1 * w)
    if unit in ("s", "ms", "min") and "time" in key:
        return low * (1 + 0.04 * w), high * (1 + 0.08 * w)
    if unit in ("l/min", "m3/h") and re.search(r"(^|_)(flow|air_flow|flow_\w+)$", key) and kind != "water-intake":
        return low * (1 - 0.08 * w), high * (1 - 0.08 * w)
    if unit == "kW" and key == "power" and kind not in ("grid-supply", "transformer", "area-meter"):
        return low * (1 + 0.1 * w), high * (1 + 0.1 * w)
    if unit == "%" and re.search(r"(axis_current\d|axis_\w_load|spindle_load|rotor_torque)$", key):
        return low * (1 + 0.14 * w), high * (1 + 0.14 * w)  # stiff guides, dull tools
    if unit == "bar" and re.search(
        r"(pump|supply|system|pilot|hydraulic|coolant|wash|rinse|lube|oil|^)_?pressure$", key
    ):
        return low * (1 - 0.06 * w), high * (1 - 0.04 * w)  # a worn pump gives less
    if key == "clamp_force":
        return low * (1 - 0.06 * w), high * (1 - 0.1 * w)  # its springs or cylinder tire
    if unit in ("m/min", "m/s") and key == "belt_speed":
        return low * (1 - 0.05 * w), high * (1 - 0.05 * w)
    if re.search(r"^(code_grade|code_contrast)$", key):
        return low * (1 - 0.1 * w), high * (1 - 0.04 * w)
    return low, high


def inside(low: float, high: float, bottom: float | None, top: float | None) -> tuple[float, float]:
    """A range kept clear of its limits by 3% of the way to them: a healthy machine doesn't touch its alarm."""
    span = (top if top is not None else high) - (bottom if bottom is not None else low)
    if top is not None:
        high = min(high, top - 0.03 * span)
    if bottom is not None:
        low = max(low, bottom + 0.03 * span)
    return min(low, high), high


# Why a sensor has no limit: the first that fits. One without a reason is a fault of the register.
NO_LIMIT = (
    (r"(^|\.)state$", "a code, not a measurement: its faults are the stops"),
    (r"setpoint$|die_height$|ejection_stroke$", "set by people; the value it sets has limits"),
    (
        r"(_output|heater_valve|_on|compensation_steps|cooling_output)$",
        "what a controller does from 0 to full; its result has limits",
    ),
    (r"fan\d_speed$", "what a controller does from 0 to full; the water temperature has limits"),
    (
        r"(energy|\.water$|\.gas$|volume|water_in|parts|shots|starts|door_cycles|hours|load_hours|boxes|lorries)$",
        "a counter: it only rises",
    ),
    (r"^area-meter\.(power|air|gas_flow)$", "shared by many machines, each with limits of its own; for the bill"),
    (r"^compressor\.flow$", "follows the use of air; the pressure has limits"),
    (
        r"(parts_checked|parts_counted|dispatched_weight|briquettes_out|water_reused|distillate_flow)$",
        "a quantity of work done, planned and not controlled",
    ),
    (r"(heat_recovered|heat)$", "a gain that depends on the weather and the load"),
    (r"^weather\.outside_", "the weather"),
    (r"part_sensed$", "all or nothing: anything under 100% stops the robot"),
    (r"flame_signal$", "on or off: without a flame the burner locks out by itself"),
)


def no_limit(kind: str, key: str) -> str:
    return next((why for pattern, why in NO_LIMIT if re.search(pattern, f"{kind}.{key}")), "")


@dataclass(frozen=True)
class Pace:
    """How a reading moves: the time constant in minutes towards a new level, or the most it can change in
    a minute where a heat balance gives it, and what moves it."""

    minutes: float
    per_minute: float
    why: str


STEPS = "switched or set: it can step"
# kind.key, time constant (min), most a minute (0: from the time constant), what moves it. First that fits.
PACES = (
    (
        r"holding-furnace\.bath_temp",
        0,
        4.0,
        "1,000 kg a ladle mixed in over minutes; its heaters alone give under 1 K a minute",
    ),
    (r"melting-furnace\.melt_temp", 0, 3.0, "4 t of melt: burners give about 2 K a minute, cold metal takes as much"),
    (
        r"tcu-oil\..*(oil_temp)",
        0,
        8.0,
        "heats at 5 K, cools at 8 K a minute, and then only with the cooling valve open",
    ),
    (
        r"tcu-water\.water_temp",
        0,
        8.0,
        "heats at 4 K, cools at 8 K a minute, and then only with the cooling valve open",
    ),
    (r"die-caster\.hydraulic_oil_temp", 45, 0, "2,500 l of fluid: an hour to warm up after a stop, slow to cool"),
    (r"ladle-preheater\.lining_temp", 90, 0, "the burner's ramp"),
    (r"holding-furnace\.element_temp", 4, 0, "the heater's output"),
    (r"(lining|shell)_temp", 240, 0, "the melt behind the lining; weeks for wear"),
    (r"(roof|bridge|shaft_temp)", 12, 0, "burners and cold charges"),
    (r"(tempering-oven|ageing-oven)\.\w*temp", 30, 0, "the oven's programme and its load"),
    (r"die-preheater\.\w*temp", 60, 0, "the heater, through tonnes of steel"),
    (r"(winding|core)_temp", 90, 0, "the load and the room"),
    (r"battery_(temp|charge)", 120, 0, "driving, charging, and the cold"),
    (
        r"(outside|ambient|casting_hum|machining_temp|air_temp$|air_hum|room_)",
        60,
        0,
        "the weather, the doors and the machines' heat",
    ),
    (r"(motor|bearing|spindle|ballscrew_\w|axis_?\w?\d?)_temp", 20, 0, "the load of the last half hour"),
    (
        r"(bath|wash|rinse|cure|resin|quench|basin|coolant)_?\w*temp|quench\.water_temp|cooling-tower\.\w+_temp",
        30,
        0,
        "the heater or cooler of a full tank",
    ),
    (r"oil_temp|pump\d?_temp", 30, 0, "the work done, through the oil"),
    (
        r"(exhaust|dryer|inlet)_(temp|o2|co|nox)|air_temp_out",
        3,
        0,
        "what is switched on: gas and air follow in minutes",
    ),
    (r"(conductivity|ph$|turbidity)", 180, 0, "what is dosed or evaporated"),
    (r"(?<!light_)level|stock", 15, 0, "what flows in and out; it can't jump but when filled"),
    (r"oil_cleanliness|(_dp|pressure_drop|_dp_\w+)$", 600, 0, "dirt, over days; it drops when a filter is changed"),
    (r"dew_point|humidity|hydrogen|(^|\.)(co|gas|smoke)\d", 10, 0, "the air around it"),
)


def pace(kind: str, key: str, unit: str) -> Pace:
    name = f"{kind}.{key}"
    for pattern, minutes, most, why in PACES:
        if re.search(pattern, name):
            return Pace(minutes, most, why)
    if unit == "°C":
        return Pace(15, 0, "the heat in and out of what it is fixed to")
    return Pace(0, 0, STEPS)


def largest_step(p: Pace, low: float, high: float, every: float) -> float | None:
    """The most a reading may differ from the one ``every`` minutes before it; none when it can step."""
    if p.per_minute:
        return p.per_minute * every
    if p.minutes:
        return (high - low) * (1 - math.exp(-every / p.minutes))
    return None


# What a line of the equipment list is, so that equipment proper is counted apart.
WHAT = {
    "tool or container": {"die", "ladle"},
    "store or place": {"ingot-store", "dispatch-store", "weather", "inspection-bench"},
    "meter": {"area-meter", "sewer-monitor", "water-intake"},
}


def what(kind: str) -> str:
    return next((name for name, kinds in WHAT.items() if kind in kinds), "equipment")
