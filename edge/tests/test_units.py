"""Units (T2.11): what the sources state is kept, sent after the readings, and never holds them up."""

import time
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import pytest
from test_buffer import sample

from tiles_edge.buffer import DiskBuffer
from tiles_edge.client import RejectedError, TransientError
from tiles_edge.forwarder import Forwarder


class Tiles:
    """An API that knows a tag from its first reading on; an older one has no /agent/units."""

    def __init__(self, *, old: bool = False) -> None:
        self.old = old
        self.calls: list[tuple[str, dict[str, Any]]] = []
        self.known: set[str] = set()
        self.units: dict[str, str] = {}
        self.error: Exception | None = None

    def post(self, path: str, body: dict[str, Any]) -> dict[str, Any]:
        self.calls.append((path, body))
        if path == "/agent/samples":
            assert all(s.keys() == {"signal", "at", "value", "quality"} for s in body["samples"])  # as before
            self.known |= {s["signal"] for s in body["samples"]}
            return {"received": len(body["samples"]), "stored": len(body["samples"])}
        assert path == "/agent/units"
        if self.old:
            raise RejectedError("Tiles answered 404: Not Found", 404)
        if self.error:
            raise self.error
        assert len(body["units"]) <= 1000
        self.units |= {t: u for t, u in body["units"].items() if t in self.known}
        return {"received": len(body["units"]), "filled": 0, "unknown": sorted(body["units"].keys() - self.known)}


@pytest.fixture
def buffer(tmp_path: Path) -> Iterator[DiskBuffer]:
    b = DiskBuffer(tmp_path / "b.sqlite")
    yield b
    b.close()


@pytest.fixture
def clock(monkeypatch: pytest.MonkeyPatch) -> list[float]:
    """The forwarder's clock: move it with clock[0] += seconds."""
    now = [1000.0]
    monkeypatch.setattr("tiles_edge.forwarder.time.monotonic", lambda: now[0])
    return now


def test_only_what_can_be_a_unit_is_kept_and_only_news_is_sent(buffer: DiskBuffer) -> None:
    for unit in ("", "  ", "x" * 41, "a\nb", None, 5):
        buffer.unit("a", unit)
    assert buffer.units_waiting() == {}
    buffer.unit("a", " bar ")
    assert buffer.units_waiting() == {"a": "bar"}
    buffer.units_sent({"a": "mbar"})  # it changed while they were on their way: it still waits
    assert buffer.units_waiting() == {"a": "bar"}
    buffer.units_sent({"a": "bar"})
    buffer.unit("a", "bar")
    assert buffer.units_waiting() == {}
    buffer.unit("a", "mbar")
    assert buffer.units_waiting() == {"a": "mbar"}


def test_units_survive_a_restart_and_go_once_more(tmp_path: Path) -> None:
    first = DiskBuffer(tmp_path / "b.sqlite")
    first.unit("a", "bar")
    first.units_sent({"a": "bar"})
    first.close()
    again = DiskBuffer(tmp_path / "b.sqlite")
    try:
        assert again.units_waiting() == {"a": "bar"}
    finally:
        again.close()


def test_units_follow_the_readings_and_tags_tiles_lacks_are_sent_again(buffer: DiskBuffer, clock: list[float]) -> None:
    tiles = Tiles()
    forwarder = Forwarder(buffer, tiles)
    buffer.unit("press1.temperature", "°C")
    buffer.unit("press1.speed", "m/min")
    buffer.put(sample(0))
    assert forwarder.send_once() == 1
    assert forwarder.send_units() == 1
    assert tiles.units == {"press1.temperature": "°C"}
    calls = len(tiles.calls)
    assert forwarder.send_units() == 0 and len(tiles.calls) == calls  # not straight away
    buffer.unit("press1.temperature", "°F")  # but news doesn't wait for it
    assert forwarder.send_units() == 1 and tiles.calls[-1][1] == {"units": {"press1.temperature": "°F"}}
    clock[0] += 200
    buffer.put(sample(1, "press1.speed"))
    forwarder.send_once()
    assert forwarder.send_units() == 1
    assert tiles.units == {"press1.temperature": "°F", "press1.speed": "m/min"}
    assert buffer.units_waiting() == {}


def test_an_older_tiles_gets_its_readings_and_is_asked_again_later(buffer: DiskBuffer, clock: list[float]) -> None:
    tiles = Tiles(old=True)
    forwarder = Forwarder(buffer, tiles)
    buffer.unit("press1.temperature", "°C")
    for i in range(3):
        buffer.put(sample(i))
        assert forwarder.send_once() == 1
        assert forwarder.send_units() == 0
    assert [p for p, _ in tiles.calls].count("/agent/units") == 1
    status = forwarder.status()
    assert (status["queued"], status["rejected"], status["problem"]) == (0, 0, "")
    tiles.old = False  # upgraded
    clock[0] += 3601
    assert forwarder.send_units() == 1 and tiles.units == {"press1.temperature": "°C"}


@pytest.mark.parametrize("error", [TransientError("busy"), RejectedError("Tiles answered 422: no", 422)])
def test_a_failure_with_units_never_holds_up_readings(buffer: DiskBuffer, clock: list[float], error: Exception) -> None:
    tiles = Tiles()
    tiles.error = error
    forwarder = Forwarder(buffer, tiles)
    buffer.unit("press1.temperature", "°C")
    buffer.put(sample(0))
    forwarder.send_once()
    assert forwarder.send_units() == 0
    buffer.put(sample(1))
    assert forwarder.send_once() == 1 and forwarder.status()["problem"] == ""
    tiles.error = None
    clock[0] += 3601
    assert forwarder.send_units() == 1


def test_many_units_go_in_parts(buffer: DiskBuffer) -> None:
    tiles = Tiles()
    tiles.known = {f"t{i}" for i in range(2500)}
    for t in tiles.known:
        buffer.unit(t, "bar")
    assert Forwarder(buffer, tiles).send_units() == 2500
    assert len(tiles.calls) == 3 and len(tiles.units) == 2500


def test_the_running_forwarder_sends_units(buffer: DiskBuffer) -> None:
    tiles = Tiles()
    forwarder = Forwarder(buffer, tiles, idle_seconds=0.01)
    buffer.unit("press1.temperature", "°C")
    buffer.put(sample(0))
    forwarder.start()
    try:
        deadline = time.time() + 10
        while not tiles.units and time.time() < deadline:
            time.sleep(0.01)
    finally:
        forwarder.stop()
    assert tiles.units == {"press1.temperature": "°C"}
