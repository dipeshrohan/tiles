"""The plant's computers and networks: how many, from the programs they run, the ports and the area they serve, what
each draws, and what each one's own normal range is.

Two server rooms, apart from each other: each can carry every program alone. Loads, ports and sizes are assumed unless
a source row is named (I21 is the 21st row of `sources/tab-it.csv`); `balances.py` writes the results to
`balances.csv`. People's own computers, telephones and cameras aren't here (`left-out.md`)."""

import math
from dataclasses import dataclass
from functools import cache

import design
import fleet
import rooms


@dataclass(frozen=True)
class Program:
    name: str
    servers: int  # virtual servers
    cores: int  # each
    memory: int  # GB each
    disk: float  # TB in all
    cpu: float  # % of its cores on a working day
    answer: float  # ms to answer


PROGRAMS = (
    Program("Batch records and orders (MES)", 4, 8, 32, 4.0, 42, 180),
    Program("Line supervision, lines 1 to 9", 4, 8, 32, 2.0, 48, 60),
    Program("Line supervision, packing and utilities", 2, 8, 32, 1.0, 36, 70),
    Program("Building and room monitoring", 2, 4, 16, 1.0, 30, 90),
    Program("Historian collectors and web pages", 3, 4, 16, 0.5, 52, 110),
    Program("Serialisation", 2, 8, 32, 6.0, 38, 140),
    Program("Warehouse and vehicle control", 3, 4, 16, 1.0, 33, 75),
    Program("Laboratory information (LIMS)", 2, 8, 32, 2.0, 24, 240),
    Program("Chromatography data", 3, 8, 32, 10.0, 40, 320),
    Program("Maintenance planning", 2, 4, 16, 1.0, 16, 260),
    Program("Electronic documents", 2, 4, 16, 3.0, 19, 300),
    Program("Sessions of the operators' terminals", 6, 12, 96, 2.0, 55, 50),
    Program("Directory, certificates, updates and monitoring", 8, 4, 16, 3.0, 12, 25),
    Program("Controller programs, versions kept", 2, 4, 16, 2.0, 9, 130),
    Program("Validation copies", 8, 4, 16, 4.0, 7, 200),
)
HOST_CORES, HOST_GB, SHARED = 48, 768, 3  # a host's cores and memory; virtual cores that share one
ROOMS = ("Server room 1, technical area", "Server room 2, packing hall")
# What each draws, kW (assumed): a host at rest and with all its cores busy, and the others as they run.
HOST_KW, DRAW = (0.22, 0.85), {"HIS": 0.42, "STG": 0.95, "BKP": 0.4, "CSW": 0.32, "FWL": 0.11, "NTP": 0.03}


def servers() -> list[tuple[str, Program, int]]:
    """Every virtual server: its tag, its program and its number within it."""
    out = []
    for p in PROGRAMS:
        for i in range(p.servers):
            out.append((f"VS-{len(out) + 1:02}", p, i))
    return out


def hosts() -> int:
    """Hosts in each room, so that one room with a host out of use still carries every program."""
    cores = sum(p.servers * p.cores for p in PROGRAMS) / SHARED
    memory = sum(p.servers * p.memory for p in PROGRAMS) * 1.1
    return math.ceil(max(cores / (HOST_CORES * 0.75), memory / (HOST_GB * 0.85))) + 1


@cache
def values_a_second() -> dict[str, float]:
    """Readings a second the historian takes, by the gateway they come through, from every sensor's own rate."""
    import build
    import work

    out = {name: 0.0 for name, *_ in GATEWAYS}
    kinds = build.types()
    for code, tags in work.tags().items():
        own = sum(1 / float(s["rate"]) for s in kinds[code]["sensors"] if not s["rate"].startswith("e:"))
        for machine in tags:
            out[gateway(machine, int(kinds[code]["step"].split()[0]))] += own
    return out


GATEWAYS = (
    ("Edge gateway, lines 1 to 3", "L", range(1, 4)),
    ("Edge gateway, lines 4 and 5", "L", range(4, 6)),
    ("Edge gateway, lines 6 and 7", "L", range(6, 8)),
    ("Edge gateway, lines 8 and 9", "L", range(8, 10)),
    ("Edge gateway, packing lines 1 to 4", "P", range(1, 5)),
    ("Edge gateway, packing lines 5 to 9", "P", range(5, 10)),
    ("Edge gateway, coating, inspection and washing", "", range(0)),
    ("Edge gateway, stores, dispensary and laboratory", "", range(0)),
    ("Edge gateway, rooms and air", "", range(0)),
    ("Edge gateway, power, steam, cooling and water", "", range(0)),
    ("Edge gateway, computers and networks", "", range(0)),
)


def gateway(machine: str, step: int) -> str:
    """The gateway a machine's readings go through: one a part of the network, never two across a firewall."""
    for name, letter, numbers in GATEWAYS:
        here = letter and machine[0] == letter and machine[1:2].isdigit() and machine[2:3] == "-"
        if here and int(machine[1]) in numbers:
            return name
    if step == 70:
        return GATEWAYS[10][0]
    if 30 <= step < 40:
        return GATEWAYS[8][0]
    if step in (14, 15, 43):
        return GATEWAYS[6][0]
    if 40 <= step < 60:
        return GATEWAYS[9][0]
    return GATEWAYS[7][0]


# Controllers that aren't part of a line: what each runs, its scan, ms, and whether its cabinet has its own battery.
CONTROLLERS = (
    *((f"Controller, coating pan {n}", 24, False) for n in design.PANS),
    *((f"Controller, inspection machine {n}", 6, False) for n in (1, 2)),
    *((f"Controller, air handling {i}", 70, True) for i in range(1, 7)),
    ("Controller, purified water", 45, True),
    ("Controller, purified water loops", 40, True),
    ("Controller, boilers", 35, True),
    ("Controller, chillers and towers", 55, True),
    ("Controller, compressors", 38, True),
    ("Controller, effluent plant", 50, True),
    ("Controller, power monitoring", 60, True),
    ("Controller, dust collectors", 42, True),
    ("Controller, room monitoring, production", 80, True),
    ("Controller, room monitoring, packing", 75, True),
    *((f"Controller, container washer {n}", 20, False) for n in (1, 2, 3)),
    *((f"Controller, parts washer {n}", 18, False) for n in (1, 2)),
    *((f"Controller, wash-in-place skid {n}", 22, False) for n in (1, 2)),
    ("Controller, coating pan wash skid", 16, False),
    *((f"Controller, palletising robot {n}", 10, False) for n in (1, 2)),
    ("Controller, store conveyors and lifts", 28, False),
    *((f"Controller, dispensing booths {a}", 15, False) for a in ("1 and 2", "3 and 4")),
)
PANELS = (
    *(f"Panel, coating pan {n}" for n in design.PANS),
    *(f"Panel, inspection machine {n}" for n in (1, 2)),
    *(f"Panel, dispensing booth {n}" for n in range(1, 5)),
    *(f"Panel, container washer {n}" for n in (1, 2, 3)),
    *(f"Panel, parts washer {n}" for n in (1, 2)),
    *(f"Panel, wash-in-place skid {n}" for n in (1, 2)),
    "Panel, coating pan wash skid",
    *(f"Panel, palletising robot {n}" for n in (1, 2)),
    "Panel, purified water",
    "Panel, boilers",
    "Panel, chillers and towers",
    "Panel, compressors",
    "Panel, effluent plant",
    "Panel, air handling",
    "Panel, main switchboards",
)
LINE_CONTROLLERS = {  # by the end of the tag: what it runs, scan, ms
    "PLC": ("feeders, blenders and diverters", 12),
    "PLG": ("granulator, dryer and mill", 18),
    "PLT": ("tablet press", 8),
    "PLB": ("blister machine", 5),
    "PLK": ("cartoner and checkweigher", 7),
    "PLE": ("serialisation, bundler and case packer", 9),
}


def controllers() -> int:
    return 2 * len(design.LINES) + len(design.wet_lines()) + 3 * len(design.PACKING) + len(CONTROLLERS)


def panels() -> int:
    return 2 * len(design.LINES) + len(design.wet_lines()) + 3 * len(design.PACKING) + len(PANELS)


def points() -> dict[str, int]:
    """Wireless points by where they are: one covers 120 m2 of rooms with walls, 450 m2 between racks (assumed)."""
    made = sum(r.area for r in rooms.rooms())
    store = next(n * a for name, n, a, *_ in rooms.OTHER if name == "Warehouse")
    return {"production": math.ceil(made / 120), "warehouse": math.ceil(store / 450), "laboratory and offices": 10}


def switches() -> tuple[int, int]:
    """Switches in the production hall and in the offices and laboratory, from the ports in use."""
    wireless = points()
    hall = controllers() * 2 + panels() + len(GATEWAYS) + 9 * 6 + 54 + 60  # weighers and testers, meters, terminals
    hall += wireless["production"] + wireless["warehouse"]
    office = 55 * 2 + 200 + wireless["laboratory and offices"]  # instruments and their computers, desks
    return math.ceil(hall / (16 * 0.75)), math.ceil(office / (48 * 0.75))


@cache
def drawn() -> dict[str, float]:
    """kW the racks of each server room draw."""
    busy = sum(p.servers * p.cores * p.cpu / 100 for p in PROGRAMS) / SHARED / (2 * hosts() * HOST_CORES)
    rest, full = HOST_KW
    each = hosts() * (rest + (full - rest) * min(1.0, busy * SHARED))
    each += sum(DRAW[k] for k in ("HIS", "STG", "BKP", "CSW", "NTP")) + 2 * DRAW["FWL"]
    _, office = switches()
    return {ROOMS[0]: each + office * 0.6 * 0.16, ROOMS[1]: each + office * 0.4 * 0.16}


def coolers() -> tuple[int, int]:
    """Cooling units in each room: 9 kW each, one more than carry it."""
    return tuple(math.ceil(kw * 1.1 / 9) + 1 for kw in drawn().values())  # type: ignore[return-value]


RACKS = (4, 3)  # in each room (assumed: hosts and storage, network, backup, room to work)


def counts() -> list[tuple[str, str, int, str, str]]:
    """Type, name, how many, of what, why."""
    n, (hall, office), (a, b), wireless = hosts(), switches(), coolers(), points()
    cores = sum(p.servers * p.cores for p in PROGRAMS)
    memory = sum(p.servers * p.memory for p in PROGRAMS)
    kw = list(drawn().values())
    rate = sum(values_a_second().values())
    return [
        ("SRV", "Server rooms", 2, "rooms", "two apart, so that a fire or a leak takes one (assumed)"),
        (
            "VMS",
            "Virtual servers",
            len(servers()),
            "virtual servers",
            f"{len(PROGRAMS)} programs (assumed); {cores} cores and {memory} GB asked for",
        ),
        (
            "VHO",
            "Virtualisation hosts",
            2 * n,
            "machines",
            f"{HOST_CORES} cores and {HOST_GB} GB each, {SHARED} virtual cores on one, memory to 85 %: {n - 1} a room "
            "carry every program, and one more a room",
        ),
        ("HIS", "Historian servers", 2, "machines", f"{rate:,.0f} readings a second; both take all of them"),
        (
            "STG",
            "Storage arrays",
            2,
            "machines",
            f"{sum(p.disk for p in PROGRAMS):.0f} TB, one a room, each a copy of the other",
        ),
        ("BKP", "Backup servers", 2, "machines", "one a room, the second with tapes kept apart"),
        ("CSW", "Core switches", 2, "machines", "one a room"),
        ("FWL", "Firewalls", 4, "machines", "a pair between plant and offices, a pair to the outside"),
        ("NTP", "Time servers", 2, "machines", "one a room, each with its own aerial"),
        ("ISW", "Switches in the production hall", hall, "machines", "16 ports each, three quarters used"),
        ("ASW", "Switches, laboratory and offices", office, "machines", "48 ports each, three quarters used"),
        (
            "WAP",
            "Wireless points",
            sum(wireless.values()),
            "machines",
            ", ".join(f"{v} {k}" for k, v in wireless.items()) + "; one for 120 m2 of rooms, 450 m2 of racks",
        ),
        ("EGW", "Edge gateways", len(GATEWAYS), "machines", "one a part of the network"),
        (
            "PLC",
            "Controllers in cabinets",
            controllers(),
            "machines",
            "two a line and one more a wet line, three a packing line, and those of pans, washers and plant rooms",
        ),
        ("HMI", "Operator panels", panels(), "machines", "the same, one a booth, and one a plant room"),
        (
            "CUP",
            "Batteries of controllers' cabinets",
            sum(own for *_, own in CONTROLLERS),
            "machines",
            "cabinets in the plant rooms, which UP-01 doesn't feed",
        ),
        ("PDU", "Rack power units", 2 * sum(RACKS), "machines", f"two a rack, {RACKS[0]} and {RACKS[1]} racks"),
        (
            "CRU",
            "Server room cooling units",
            a + b,
            "machines",
            f"9 kW each; the racks give off {kw[0]:.1f} and {kw[1]:.1f} kW, and each room has one more",
        ),
    ]


def room_of(machine: str) -> int:
    """0 or 1: the server room a machine stands in; the first half of each kind in the first."""
    number = int(machine.split("-")[-1])
    total = {"CRU": sum(coolers()), "PDU": 2 * sum(RACKS), "VHO": 2 * hosts()}
    head = machine.split("-")[0]
    first = {"CL": coolers()[0], "PD": 2 * RACKS[0], "VH": hosts()}.get(head, 1)
    if number > max(total.values()):
        raise ValueError(f"no room for {number}")
    return 0 if number <= first else 1


def host_cpu(i: int) -> float:
    """% of a host's cores busy: the servers are dealt out in turn, so that each host has its own programs."""
    n = 2 * hosts()
    mine = [p for k, (_, p, _) in enumerate(servers()) if k % n == i]
    return sum(p.cores * p.cpu for p in mine) / HOST_CORES


def host_memory(i: int) -> float:
    n = 2 * hosts()
    return sum(p.memory * 1.1 for k, (_, p, _) in enumerate(servers()) if k % n == i) / HOST_GB * 100


def power_of() -> list[tuple[str, str, float, str]]:
    """Machine, meter, kW and how, for the racks' machines, the coolers and the network in the hall."""
    meter, hall = "Meter, server rooms", "Meter, production lights and sockets"
    rest, full = HOST_KW
    out = [
        (f"VH-{i + 1:02}", meter, rest + (full - rest) * host_cpu(i) / 100, f"{host_cpu(i):.0f} % of its cores busy")
        for i in range(2 * hosts())
    ]
    for code, head, count in (
        ("HIS", "HS", 2), ("STG", "SA", 2), ("BKP", "BK", 2), ("CSW", "NC", 2), ("FWL", "FW", 4), ("NTP", "TS", 2),
    ):  # fmt: skip
        out += [(f"{head}-{i:02}", meter, DRAW[code], "always on (assumed)") for i in range(1, count + 1)]
    for i, kw in enumerate(drawn().values()):
        n, before = coolers()[i], coolers()[0] * i
        for j in range(1, n + 1):
            out.append(
                (
                    f"CL-{before + j:02}",
                    meter,
                    kw * 1.1 / n / 3.2 + 0.25,
                    "its share of the racks' heat at 3.2, and its fan",
                )
            )
    a, b = switches()
    out += [
        (f"NO-{i:02}", meter, 0.16, "48 ports, half of them feeding what hangs on them (assumed)")
        for i in range(1, b + 1)
    ]
    out += [(f"NH-{i:02}", hall, 0.035, "(assumed)") for i in range(1, a + 1)]
    out += [(f"WP-{i:02}", hall, 0.014, "(assumed)") for i in range(1, sum(points().values()) + 1)]
    out += [(f"GW-{i:02}", hall, 0.03, "(assumed)") for i in range(1, len(GATEWAYS) + 1)]
    return out


def label(machine: str, code: str) -> str:
    n = int(machine.split("-")[-1]) if machine.split("-")[-1].isdigit() else 0
    end = machine.split("-")[-1]
    if code == "VMS":
        _, p, i = servers()[n - 1]
        name = p.name[0].lower() + p.name[1:] if p.name[1].islower() else p.name
        return f"Virtual server, {name}, {i + 1} of {p.servers}"
    if code == "PLC":
        if end in LINE_CONTROLLERS:
            where = "packing line" if machine[0] == "P" else "line"
            return f"Controller, {where} {machine[1]}: {LINE_CONTROLLERS[end][0]}"
        return CONTROLLERS[n - 1][0]
    if code == "HMI":
        if end[:2] == "OP" and machine[0] in "LP" and machine[1].isdigit():
            keys = ("PLC", "PLT", "PLG") if machine[0] == "L" else ("PLB", "PLK", "PLE")
            where = "packing line" if machine[0] == "P" else "line"
            return f"Panel, {where} {machine[1]}: {LINE_CONTROLLERS[keys[int(end[2]) - 1]][0]}"
        return PANELS[n - 1]
    if code == "CUP":
        return [name.replace("Controller", "Cabinet battery") for name, _, own in CONTROLLERS if own][n - 1]
    if code == "EGW":
        return GATEWAYS[n - 1][0]
    if code == "SRV":
        return ROOMS[n - 1]
    if code in ("VHO", "HIS", "STG", "BKP", "CSW", "NTP", "PDU", "CRU"):
        name = {"VHO": "Virtualisation host", "HIS": "Historian server", "STG": "Storage array", "BKP": "Backup server",
                "CSW": "Core switch", "NTP": "Time server", "PDU": "Rack power unit",
                "CRU": "Cooling unit"}[code]  # fmt: skip
        return f"{name}, server room {room_of(machine) + 1}"
    return ""


def own(machine: str, code: str, key: str) -> tuple[float, float, float | None, float | None, str] | None:
    """A machine's own range and limits where its work sets them."""
    n = int(machine.split("-")[-1]) if machine.split("-")[-1].isdigit() else 0
    k = 1 + 0.16 * (fleet.chance(machine, key) - 0.5)
    if code == "VMS":
        _, p, i = servers()[n - 1]
        busy = p.cpu * k * (1.12 if i == 0 else 1.0 if i == 1 else 0.9)
        match key:
            case "cpu":
                return busy * 0.25, min(busy * 1.45, 86), None, 90, f"{p.name}: {p.cores} cores"
            case "memory":
                v = (52 + 0.4 * p.cpu) * k
                return v * 0.9, min(v * 1.1, 86), None, 90, f"{p.name}: {p.memory} GB"
            case "disk":
                v = 38 + 36 * fleet.chance(machine, "filled")
                return v, v + 4 + p.disk / p.servers, None, 80, f"{p.disk / p.servers:.1f} TB, filling up over the year"
            case "response":
                v = p.answer * k
                return v * 0.6, v * 1.9, None, round(v * 6, -1), p.name
    if code == "VHO":
        if key == "cpu":
            v = host_cpu(n - 1) * k
            return v * 0.55, v * 1.5, None, 90, "the servers on it (controls.py)"
        if key == "memory":
            v = host_memory(n - 1) * k
            return v * 0.95, v * 1.06, None, 90, "the servers on it (controls.py)"
        if key == "power":
            kw = HOST_KW[0] + (HOST_KW[1] - HOST_KW[0]) * host_cpu(n - 1) / 100
            return kw * 0.85 * 1000, kw * 1.25 * 1000, None, 1100, "by how busy its cores are"
    if code == "HIS" and key == "values":
        v = sum(values_a_second().values())
        return v * (0.72 if n == 1 else 0.71), v * 1.02, v * 0.5, None, "every sensor at its own rate"
    if code == "EGW":
        v = values_a_second()[GATEWAYS[n - 1][0]]
        if key == "values":
            return v * 0.75, v * 1.02, v * 0.5, None, "every sensor behind it at its own rate"
        if key == "cpu":
            busy = (9 + 1.9 * v**0.5) * k
            return busy * 0.7, busy * 1.35, None, 90, f"{v:,.0f} readings a second"
    if code == "PLC" and key == "scan":
        scan = LINE_CONTROLLERS[machine.split("-")[-1]][1] if not n else CONTROLLERS[n - 1][1]
        return scan * k * 0.85, scan * k * 1.25, None, 150, "the length of its program"
    if code == "PDU" and (key.startswith("i_l") or key == "energy"):
        room = room_of(machine)
        kw = list(drawn().values())[room]
        first = 2 * RACKS[0] * room
        rack = (n - 1 - first) // 2
        shares = ((0.44, 0.34, 0.15, 0.07), (0.5, 0.33, 0.17))[room]
        if key == "energy":
            return (
                0.0,
                kw * shares[rack] / 2 * 8760 * (1 + 0.1 * (fleet.chance(machine, "side") - 0.5)),
                None,
                None,
                f"half of rack {rack + 1}'s {kw * shares[rack]:.1f} kW all year",
            )
        a = kw * shares[rack] / 2 / 3 / 0.23 / 0.96 * (1 + 0.3 * (fleet.chance(machine, key) - 0.5))
        return a * 0.85, a * 1.2, None, 32, f"half of rack {rack + 1}'s {kw * shares[rack]:.1f} kW over three phases"
    if code == "CRU":
        room = room_of(machine)
        kw = list(drawn().values())[room] * 1.1 / coolers()[room]
        if key == "cooling":
            return kw * 0.75 * k, kw * 1.3 * k, None, 9.5, "its share of the racks' heat"
    return None
