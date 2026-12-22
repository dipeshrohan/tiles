"""Sends buffered samples to Tiles (T2.04): oldest first, in batches, acknowledged before they're forgotten.

The units the sources state for their signals (T2.11) follow on their own endpoint, once no samples wait:
Tiles learns of a signal from its first reading. A Tiles too old to know the endpoint answers 404, which
holds up nothing else."""

import logging
import random
import threading
import time
from collections.abc import Callable
from datetime import UTC, datetime
from typing import Any, Protocol

from tiles_edge.buffer import DiskBuffer
from tiles_edge.client import RejectedError, TransientError

log = logging.getLogger("tiles_edge.forwarder")

PATH = "/agent/samples"
UNITS_PATH = "/agent/units"
MAX_UNITS = 1000  # in one request
UNITS_RETRY_SECONDS = 60  # at first for tags Tiles doesn't have yet, doubling
UNITS_REFUSED_SECONDS = 3600  # at most, and after Tiles refused them (an older version, say)


class Poster(Protocol):
    def post(self, path: str, body: dict[str, Any]) -> dict[str, Any]: ...


class Forwarder:
    """One thread. While Tiles is away, samples keep piling up in the buffer; once it answers again,
    the backlog goes out oldest first, as fast as Tiles accepts batches."""

    def __init__(
        self,
        buffer: DiskBuffer,
        client: Poster,
        *,
        batch_size: int = 5000,
        max_retry_seconds: float = 60,
        idle_seconds: float = 1,
        jitter: Callable[[], float] = random.random,
    ) -> None:
        self.buffer = buffer
        self.client = client
        self.batch_size = batch_size
        self._limit = batch_size  # smaller while narrowing down a batch Tiles refused
        self._again = False  # the last batch was split or set aside: carry on without waiting
        self.max_retry_seconds = max_retry_seconds
        self.idle_seconds = idle_seconds
        self.jitter = jitter
        self.stop_event = threading.Event()
        self._thread: threading.Thread | None = None
        self._failures = 0
        self._problem = ""  # why the last batch didn't go, if it didn't
        self._lock = threading.Lock()
        self._units_at = 0.0  # when to send units again (time.monotonic)
        self._units_wait: float = UNITS_RETRY_SECONDS
        self._units_unknown: set[str] = set()  # tags Tiles didn't have the last time

    def start(self) -> None:
        self._thread = threading.Thread(target=self._run, name="forwarder", daemon=True)
        self._thread.start()

    def stop(self, timeout: float = 10) -> None:
        self.stop_event.set()
        if self._thread:
            self._thread.join(timeout)

    def status(self) -> dict[str, Any]:
        """For the heartbeat."""
        oldest = self.buffer.oldest_time()
        with self._lock:
            problem = self._problem
        if self.buffer.write_problem:  # readings are being lost: that comes first
            problem = f"readings can't be stored, so they are lost: {self.buffer.write_problem}"
        return {
            "queued": len(self.buffer),
            "oldest_at": oldest.isoformat() if oldest else None,
            "sent": self.buffer.counter("sent"),
            "dropped": self.buffer.counter("dropped") + self.buffer.lost,
            "rejected": self.buffer.counter("rejected"),
            "problem": problem[:300],
        }

    def _wait(self) -> None:
        delay = min(2.0 ** min(self._failures - 1, 10), self.max_retry_seconds)
        self.stop_event.wait(delay * (0.5 + self.jitter() / 2))

    def _set_problem(self, problem: str) -> None:
        with self._lock:
            changed = self._problem != problem
            self._problem = problem
        if changed and problem:
            log.warning("samples are waiting", extra={"problem": problem, "queued": len(self.buffer)})

    def send_once(self) -> int:
        """Sends one batch. Returns how many samples went (0 when there was nothing, or it failed)."""
        self._again = False
        batch = self.buffer.oldest(self._limit)
        if not batch:
            return 0
        body = {
            "samples": [
                {
                    "signal": q.sample.signal,
                    "at": q.sample.at.isoformat(),
                    "value": q.sample.value,
                    "quality": q.sample.quality,
                }
                for q in batch
            ]
        }
        try:
            self.client.post(PATH, body)
        except TransientError as e:
            self._failures += 1
            self._set_problem(str(e))
            return 0
        except RejectedError as e:
            if e.status in (400, 413, 422):
                if len(batch) > 1:
                    # Too big, or one bad sample among good ones: try halves until the bad one
                    # is alone, so only it is set aside. No wait: this is not Tiles being away.
                    self._limit = max(1, len(batch) // 2)
                    self._again = True
                    return 0
                # Tiles can't take this sample, and never will: set it aside rather than block
                # everything behind it. It is counted (and logged) as rejected.
                self.buffer.reject(batch[-1].seq)
                log.error("Tiles rejected a sample", extra={"error": str(e), "signal": batch[0].sample.signal})
                self._set_problem(f"a sample of {batch[0].sample.signal} was rejected: {e}")
                self._again = True
                return 0
            self._failures += 1
            if e.status == 404:
                self._set_problem("this Tiles has no ingest endpoint (an older version); keeping the samples")
            else:  # 401/403: the heartbeat reports the token problem; keep the samples meanwhile
                self._set_problem(str(e))
            return 0
        self.buffer.ack(batch[-1].seq)
        self._limit = min(self._limit * 2, self.batch_size)  # back to full batches step by step
        self._failures = 0
        self._set_problem("")
        return len(batch)

    def send_units(self) -> int:
        """Sends the units waiting, if it is time to. Returns how many Tiles took. Never raises for
        an answer: units are an extra, and the readings go on without them."""
        waiting = self.buffer.units_waiting()
        # A tag Tiles didn't have waits its turn; a unit that is new goes straight away.
        if time.monotonic() < self._units_at:
            waiting = {s: u for s, u in waiting.items() if s not in self._units_unknown} if self._units_unknown else {}
        if not waiting:
            return 0
        items = list(waiting.items())
        unknown: set[str] = set()
        sent = 0
        for i in range(0, len(items), MAX_UNITS):
            part = dict(items[i : i + MAX_UNITS])
            try:
                answer = self.client.post(UNITS_PATH, {"units": part})
            except (TransientError, RejectedError) as e:
                refused = isinstance(e, RejectedError)
                self._units_at = time.monotonic() + (UNITS_REFUSED_SECONDS if refused else UNITS_RETRY_SECONDS)
                self._units_unknown = set()
                old = isinstance(e, RejectedError) and e.status == 404
                log.info(
                    "this Tiles takes no units (an older version)" if old else "units weren't sent",
                    extra={"error": str(e), "units": len(items)},
                )
                return sent
            listed = answer.get("unknown")
            missing = {t for t in listed if isinstance(t, str)} if isinstance(listed, list) else set()
            taken = {s: u for s, u in part.items() if s not in missing}
            self.buffer.units_sent(taken)
            sent += len(taken)
            unknown |= missing & part.keys()
        if time.monotonic() >= self._units_at:  # the whole list went, not only what was new
            self._units_wait = min(self._units_wait * 2, UNITS_REFUSED_SECONDS) if unknown else UNITS_RETRY_SECONDS
            self._units_at = time.monotonic() + self._units_wait if unknown else 0.0
            self._units_unknown = set()
        self._units_unknown |= unknown
        return sent

    def _run(self) -> None:
        while not self.stop_event.is_set():
            try:
                sent = self.send_once()
                if sent < self.batch_size and not self._again and not self._failures:  # no backlog left
                    self.send_units()
            except Exception as e:  # e.g. the disk: never let the thread die
                self._failures += 1
                self._set_problem(f"{type(e).__name__}: {e}")
                sent = 0
            if sent or self._again:
                continue  # more backlog? go again straight away
            if self._failures:
                self._wait()
            else:
                self.stop_event.wait(self.idle_seconds)
        log.info("forwarder stopped", extra={"queued": len(self.buffer), "at": datetime.now(UTC).isoformat()})
