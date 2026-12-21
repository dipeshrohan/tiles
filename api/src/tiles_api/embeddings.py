"""Text as vectors (T4.08), so a search finds passages that say the same in other words.

A small multilingual model (embedding_files.py) runs in this process, on the CPU, through ONNX
Runtime: a document's text never leaves the deployment, and nothing here opens a connection. The
files come with the API's image; they are checked against their SHA-256 and loaded on first use
(about 450 MB in each process that searches or embeds).

Chunks are stored without a vector (api_documents.py) and embedded after: `drain`, in the
background after an upload, or `tiles-embed-documents` (from cron), which also takes up what an
interrupted upload, an upgrade or a change of model left. Until then a chunk is found by its words.
"""

import logging
import os
import sys
import threading
from collections.abc import Callable, Sequence
from contextlib import AbstractContextManager
from functools import lru_cache
from pathlib import Path
from time import monotonic

import numpy as np

from tiles_api import embedding_files, telemetry
from tiles_api.settings import get_settings
from tiles_api.store import Conn, connect_job

# ONNX Runtime's official builds send usage events to Microsoft, from native code, unless this is
# set before it loads. Set here whatever the environment says: nothing leaves the deployment.
os.environ["ORT_DISABLE_TELEMETRY"] = "1"

log = logging.getLogger("tiles_api")

# What a vector was made with, kept beside it: only vectors of the same model can be compared.
MODEL = f"paraphrase-multilingual-MiniLM-L12-v2@{embedding_files.REVISION[:12]}"
DIMENSIONS = 384
MAX_TOKENS = 512  # the model reads no more; a chunk (documents.CHUNK_CHARS) is about 250
THREADS = 2  # per call: a search takes a few milliseconds, and embedding leaves cores for requests
BATCH = 8  # chunks embedded, and committed, at a time

Connect = Callable[[], AbstractContextManager[Conn]]


class ModelUnusable(RuntimeError):
    """The model can't be loaded, or can't turn a text into a vector."""


class ModelMissing(ModelUnusable):
    """The model's files aren't there, or aren't the ones expected."""


class Embedder:
    """The model, loaded. Safe to share between threads."""

    def __init__(self, directory: Path) -> None:
        try:
            for file in embedding_files.FILES:
                embedding_files.check(file, directory / file.name)
        except (OSError, embedding_files.WrongFile) as e:
            raise ModelMissing(
                f"The embedding model can't be read ({e}): run tiles-fetch-embedding-model, or set TILES_EMBEDDING_DIR"
            ) from e
        # Imported here, so a server they don't load on (a CPU, a system library) still starts and searches by words.
        try:
            self._load(directory)
        except Exception as e:
            raise ModelUnusable(f"The embedding model can't be loaded: {e!r}") from e

    def _load(self, directory: Path) -> None:
        import onnxruntime
        from tokenizers import Tokenizer

        self._tokenizer = Tokenizer.from_file(str(directory / embedding_files.TOKENIZER.name))
        self._tokenizer.enable_truncation(MAX_TOKENS)
        self._tokenizer.enable_padding(pad_id=self._tokenizer.token_to_id("<pad>"), pad_token="<pad>")  # noqa: S106 - not a password
        options = onnxruntime.SessionOptions()
        options.intra_op_num_threads = THREADS
        options.enable_cpu_mem_arena = False  # it would keep the largest batch's memory for good
        self._session = onnxruntime.InferenceSession(
            str(directory / embedding_files.MODEL.name), options, providers=["CPUExecutionProvider"]
        )

    def embed(self, texts: list[str]) -> list[list[float]]:
        """A vector of length 1 for each text: the mean of its tokens' vectors, as the model was trained."""
        try:
            vectors = self._vectors(texts)
        except Exception as e:
            raise ModelUnusable(f"The embedding model failed: {e!r}") from e
        if not np.isfinite(vectors).all():
            raise ModelUnusable("The embedding model gave a vector that isn't made of numbers")
        found: list[list[float]] = vectors.tolist()
        return found

    def _vectors(self, texts: list[str]) -> np.typing.NDArray[np.float32]:
        read = self._tokenizer.encode_batch(texts)
        ids = np.array([r.ids for r in read], dtype=np.int64)
        mask = np.array([r.attention_mask for r in read], dtype=np.int64)
        tokens = self._session.run(
            None, {"input_ids": ids, "attention_mask": mask, "token_type_ids": np.zeros_like(ids)}
        )[0]
        weights = mask[..., None]
        means = (tokens * weights).sum(axis=1) / weights.sum(axis=1)
        vectors: np.typing.NDArray[np.float32] = means / np.linalg.norm(means, axis=1, keepdims=True)
        return vectors


_loading = threading.Lock()


@lru_cache(maxsize=1)
def _load(directory: Path) -> Embedder:
    return Embedder(directory)


# A model that didn't load isn't tried again for RETRY seconds: a try reads and hashes 127 MB, which
# each search would otherwise wait for.
RETRY = 300
_failed: dict[Path, tuple[float, type[ModelUnusable], str]] = {}


def embedder() -> Embedder:
    """The process's embedder, loaded once; ModelUnusable (ModelMissing for its files) when it can't be."""
    directory = get_settings().embedding_dir
    with _loading:
        if directory in _failed:
            when, kind, why = _failed[directory]
            if monotonic() - when < RETRY:
                raise kind(why)
            del _failed[directory]
        try:
            return _load(directory)
        except ModelUnusable as e:
            _failed[directory] = (monotonic(), type(e), str(e))
            raise


def literal(vector: list[float]) -> str:
    """A vector as pgvector reads it."""
    return "[" + ",".join(f"{v:.7g}" for v in vector) + "]"


# The oldest chunks without a vector of this model. Each batch is its own transaction, its rows
# locked: several processes share the work, and one that stops leaves its batch to the next.
WAITING = """
SELECT id, document_id, page, text FROM document_chunks
WHERE embedding_model IS DISTINCT FROM %s AND id <> ALL(%s)
ORDER BY id LIMIT %s FOR UPDATE SKIP LOCKED
"""


def _one_by_one(texts: list[str]) -> list[list[float] | None]:
    """Each text's vector, None where the model fails on that text; ModelUnusable when it fails on
    any text, so a broken model isn't taken for bad chunks."""
    model = embedder()
    model.embed(["a text it can read"])
    found: list[list[float] | None] = []
    for text in texts:
        try:
            found += model.embed([text])
        except ModelUnusable:
            found.append(None)
    return found


def embed_batch(connect: Connect, failed: set[int]) -> int:
    """Embeds the next waiting chunks, of any site; how many it took. A chunk the model fails on is
    added to `failed`, and those there are passed over: it mustn't hold up the ones after it."""
    with connect() as conn:
        conn.execute("SELECT set_config('tiles.site_id', '*', true)")  # every site's (row security, T5.04)
        rows = conn.execute(WAITING, [MODEL, list(failed), BATCH]).fetchall()
        if not rows:
            return 0
        texts = [r["text"] for r in rows]
        vectors: Sequence[list[float] | None]
        try:
            vectors = embedder().embed(texts)
        except ModelUnusable:
            vectors = _one_by_one(texts)
        for r, v in zip(rows, vectors, strict=True):
            if v is None:
                failed.add(r["id"])
                log.error("not embedded, found by its words only: document %s, page %s", r["document_id"], r["page"])
        with conn.cursor() as cur:
            cur.executemany(
                "UPDATE document_chunks SET embedding = %s::halfvec, embedding_model = %s WHERE id = %s",
                [(literal(v), MODEL, r["id"]) for r, v in zip(rows, vectors, strict=True) if v is not None],
            )
        return len(rows)


_wanted = threading.Event()
_busy = threading.Lock()


def drain(connect: Connect) -> None:
    """Embeds every waiting chunk: what the API does in the background after an upload. One at a
    time in a process; an upload that comes while one is at work is taken up by it, also when it
    was about to stop (`_wanted` is looked at again once `_busy` is free)."""
    _wanted.set()
    while _wanted.is_set() and _busy.acquire(blocking=False):
        try:
            _wanted.clear()
            failed: set[int] = set()
            while embed_batch(connect, failed):
                pass
        except Exception:  # the upload is stored and found by its words; tiles-embed-documents tries again
            log.exception("documents not embedded")
        finally:
            _busy.release()


@telemetry.job_main("tiles-embed-documents")
def main() -> None:
    """tiles-embed-documents: embeds every document chunk still without a vector of this version's
    model; the exit code is 1 when the model can't be used. Chunks it fails on are
    counted and logged, no failure of the job: nobody could clear that alert."""
    settings = get_settings()

    def connect() -> AbstractContextManager[Conn]:
        return connect_job(settings, autocommit=False)

    taken, failed = 0, set[int]()
    try:
        while n := embed_batch(connect, failed):
            taken += n
    except ModelUnusable as e:
        sys.exit(str(e))
    print(f"{taken - len(failed)} chunks embedded")
    if failed:
        print(f"{len(failed)} chunks not embedded, found by their words only: the model fails on them (logged above)")
