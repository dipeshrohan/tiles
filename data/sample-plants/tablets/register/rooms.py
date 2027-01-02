"""Every room with a sensor: what is done in it, how clean it is, which way its air goes, and its own set points.

Pressures are measured against the room's stated neighbour. Rooms with powder are kept below the clean corridor and
their airlocks between the two (E38: the corridor higher than airlocks and rooms; E39: 5 to 20 Pa, a common
reference, no overlap); gowning rooms are bubbles, above both neighbours (E44). Areas, heights, air changes other
than H59's 6 to 20, and the exact set points are assumed. `build.py` writes `rooms.csv`."""

from dataclasses import dataclass

import design
import fleet


@dataclass(frozen=True)
class Room:
    tag: str
    name: str
    kind: str  # production room or packing room
    grade: str  # D: open product; CNC: controlled, not classified
    area: float
    height: float
    changes: float
    against: str  # the neighbour its pressure is measured against
    flow: str  # which way the air goes when the door opens
    pa: tuple[float, float]  # normal pressure against it
    temp: tuple[float, float]
    rh: tuple[float, float]
    ahu: str
    open_product: bool
    extract: float = 0.0  # m3/h taken out by machines and never returned

    @property
    def supply(self) -> float:
        return self.area * self.height * self.changes


def rooms() -> list[Room]:
    out: list[Room] = []

    def add(
        name: str,
        grade: str,
        area: float,
        changes: float,
        against: str,
        pa: tuple[float, float],
        temp: tuple[float, float],
        rh: tuple[float, float],
        ahu: str,
        product: bool,
        *,
        height: float = 3.0,
        kind: str = "ROM",
        extract: float = 0.0,
        tag: str = "",
    ) -> None:
        mid = (pa[0] + pa[1]) / 2
        flow = f"out to the {against}" if mid > 0 else f"in from the {against}"
        tag = tag or f"RM-{sum(1 for r in out if r.kind == 'ROM') + 1:02}"
        pa, temp, rh = ((round(x[0], 1), round(x[1], 1)) for x in (pa, temp, rh))
        out.append(
            Room(tag, name, kind, grade, area, height, changes, against, flow, pa, temp, rh, ahu, product, extract)
        )

    corridor = "production corridor"
    for i, (area, pa, t) in enumerate(((34, -14.5, 21.4), (34, -13.0, 21.7), (38, -14.0, 21.2), (42, -15.5, 21.9)), 1):
        add(
            f"Dispensing room {i}",
            "D",
            area,
            20,
            "dispensary airlock",
            (pa - 1.5 + 6, pa + 1.5 + 6),
            (t - 0.8, t + 0.9),
            (38 + i, 48 + i * 0.5),
            "AHU-01",
            True,
            extract=400,
        )
    add(
        "Sampling room, active ingredients",
        "D",
        28,
        20,
        "goods-in corridor",
        (-14, -10),
        (20.6, 22.4),
        (38, 48),
        "AHU-01",
        True,
        extract=400,
    )
    add(
        "Sampling room, other powders",
        "D",
        24,
        20,
        "goods-in corridor",
        (-11, -7.5),
        (20.9, 22.9),
        (40, 51),
        "AHU-01",
        True,
        extract=300,
    )
    add("Airlock, dispensary goods", "CNC", 22, 20, corridor, (-8.5, -5.5), (20.5, 23.5), (38, 52), "AHU-16", False)
    add("Airlock, dispensary people", "CNC", 12, 20, corridor, (-8, -5.5), (20.8, 23.8), (38, 52), "AHU-16", False)
    for n, made in design.LINES.items():
        wet = design.is_wet(n)
        big = design.DIAB in made
        rh = (min(m.rh[0] for m in made) + (n % 3) * 0.5, min(m.rh[1] for m in made) + (n % 3) * 0.5)
        lock = f"line {n} airlock"
        # Each room is balanced on its own (assumed): up to 1 Pa either way.
        feed, work, press, air = (round((fleet.chance("room", n, k) - 0.5) * 2, 1) for k in range(4))
        ahu = f"AHU-{n + 1:02}"
        add(
            f"Line {n} feeding room",
            "D",
            96 if wet else 80,
            20,
            lock,
            (-9.5 + feed, -6.5 + feed),
            (20.8 + press / 3, 22.4 + press / 3),
            rh,
            ahu,
            True,
            extract=500,
        )
        add(
            f"Line {n} " + ("granulation and drying room" if wet else "blending room"),
            "D",
            (104 if big else 88) if wet else 44,
            20,
            lock,
            (-12 + work, -8.5 + work),
            ((22.0 + air / 3, 24.3 + air / 3) if wet else (21.0 + air / 3, 22.6 + air / 3)),
            rh,
            ahu,
            True,
            extract=max(m.dryer_air for m in made) if wet else 200,
        )
        add(
            f"Line {n} press room",
            "D",
            48,
            20,
            lock,
            (-10.5 + press, -7.5 + press),
            (21.6 + feed / 3, 23.4 + feed / 3),
            (rh[0] + 1, rh[1] + 0.5),
            ahu,
            True,
            extract=900,
        )
        add(
            f"Line {n} airlock",
            "CNC",
            16,
            20,
            corridor,
            (-8 + air, -5.6 + air),
            (21.1 + work / 3, 23.6 + work / 3),
            (36, 50),
            "AHU-16",
            False,
        )
    for n, (load, made) in design.PANS.items():
        rh = (min(m.rh[0] for m in made) + 1, min(m.rh[1] for m in made) + 2)
        add(
            f"Coating room {n}",
            "D",
            56 if load == 300 else 64,
            20,
            corridor,
            (-12 + n * 0.5, -8.5 + n * 0.5),
            (22.3 + n * 0.1, 24.6 + n * 0.1),
            rh,
            f"AHU-{n + 10:02}",
            True,
            extract=500,
        )
    add("Inspection room", "D", 130, 15, corridor, (-9, -6), (20.9, 23.0), (36, 46), "AHU-17", True)
    add("Bulk tablet store, diabetes", "D", 120, 12, corridor, (6, 9), (19.5, 21.8), (30, 38), "AHU-17", False)
    add("Bulk tablet store, others", "D", 110, 12, corridor, (5.5, 8.5), (19.8, 22.2), (34, 43), "AHU-17", False)
    add(
        "Washing room, containers, dirty side",
        "CNC",
        70,
        15,
        corridor,
        (-13, -9),
        (21.5, 25.5),
        (40, 58),
        "AHU-18",
        False,
        extract=1200,
    )
    add(
        "Washing room, containers, clean side",
        "D",
        60,
        15,
        corridor,
        (5.5, 8.5),
        (21.5, 24.5),
        (38, 52),
        "AHU-18",
        False,
        extract=600,
    )
    add(
        "Washing room, parts",
        "CNC",
        48,
        15,
        corridor,
        (-12, -8.5),
        (21.2, 25.0),
        (40, 57),
        "AHU-18",
        False,
        extract=1000,
    )
    add("Clean equipment store", "D", 62, 15, corridor, (6.5, 9.5), (20.5, 23.0), (35, 46), "AHU-18", False)
    add("Tool room", "CNC", 36, 12, corridor, (5.5, 8), (20.5, 22.5), (28, 38), "AHU-18", False)
    for i, (who, pa) in enumerate((("women", 7.0), ("men", 7.6), ("visitors", 6.4), ("packing", 8.1)), 1):
        side = "production corridor and the entrance" if i < 4 else "packing corridor and the entrance"
        add(
            f"Gowning room, {who}",
            "CNC",
            24 if i < 3 else 14,
            20,
            side,
            (pa - 1.2, pa + 1.3),
            (21.0 + i * 0.2, 23.6 + i * 0.2),
            (36 + i, 50 + i),
            "AHU-16",
            False,
        )
    for name, other, pa in (
        ("Production corridor, ground floor", "warehouse", (11, 15)),
        ("Production corridor, upper floor", "technical area", (12.5, 17)),
        ("Packing corridor", "warehouse", (7, 10.5)),
        ("Goods-in corridor", "warehouse", (6, 9)),
    ):
        k = len(name) % 4 * 0.2
        add(
            name,
            "CNC",
            170 if "ground" in name else 150,
            12,
            other,
            pa,
            (20.5 + k, 23.2 + k),
            (38 + k * 4, 52 + k * 3),
            "AHU-19" if "Production" in name else "AHU-20",
            False,
        )
    for n, m in design.PACKING.items():
        add(
            f"Packing room {n}",
            "CNC",
            210 if m is design.CHOL else 190,
            10,
            "packing corridor",
            (5.2 + n * 0.2, 8.4 + n * 0.25),
            (20.6 + n % 4 * 0.3, 23.2 + n % 4 * 0.3),
            (m.rh[0], m.rh[1] + n % 3 * 0.5),
            f"AHU-{n + 20:02}",
            True,
            height=3.5,
            kind="PRM",
            tag=f"PR-{n}",
        )
    return out


# Spaces with air handling and no pressure control: name, number, m2, m, changes, m3/h taken out by machines each.
OTHER = (("Warehouse", 4, 2200, 9.0, 0.8, 0), ("Laboratory", 1, 600, 3.0, 8, 12000))


def limits_pa(room: Room) -> tuple[str, str]:
    """Alarm limits: never through zero, and a gap to the normal range so that noise doesn't alarm."""
    low, high = room.pa
    if high <= 0:
        return f"{low - 4:.3g}", f"{min(high + 3.2, -1.0):.3g}"
    return f"{max(low - 3.2, 1.0):.3g}", f"{high + 4:.3g}"


if __name__ == "__main__":
    for r in rooms():
        print(r.tag, r.name, r.grade, r.ahu, f"{r.supply:.0f}", r.pa, r.against)
