"""Documents searched by meaning (T4.08): the model and its files, the vectors kept with the chunks,
and what a search in other words finds, for people and for the copilot."""

import hashlib
import http.client
import io
import os
import pkgutil
import subprocess
import sys
import threading
import urllib.error
import urllib.request
import uuid
from collections.abc import Iterator
from contextlib import contextmanager, nullcontext
from email.message import Message
from importlib import import_module
from pathlib import Path
from time import monotonic
from typing import Any
from urllib.parse import urlsplit

import numpy as np
import psycopg
import pytest
from document_questions import IN_THREE, KEPT, LET_THROUGH, ask
from fastapi.testclient import TestClient
from onnxruntime.capi.onnxruntime_pybind11_state import RuntimeException
from psycopg import sql
from psycopg.rows import dict_row
from test_agents import ADMIN, ENG, VIEWER, api, site  # noqa: F401 - api and site are fixtures
from test_documents import find, upload

from tiles_api import api_documents, copilot_tools, db, documents, embedding_files, embeddings, store
from tiles_api.api_ontology import SiteContext
from tiles_api.identity import User
from tiles_api.settings import Settings, get_settings

# Page 3 answers "tighten bolts" without either word (the audit's own example).
MANUAL = "Housing: overview.\fClean the sealing faces with a dry cloth.\fTorque the housing screws to 45 Nm, crosswise."
ANLEITUNG = (
    "Reinigung: die Dichtflächen mit einem trockenen Tuch abwischen."
    "\fDie Gehäuseschrauben mit 45 Nm Drehmoment über Kreuz anziehen."
)


@pytest.fixture(scope="module", autouse=True)
def model() -> None:
    embeddings.embedder()  # raises, saying how to fetch it, when the model isn't here: never skipped


def found(res: Any) -> list[tuple[int, int, str]]:
    return [(m["document"], m["page"], m["found_by"]) for m in res.json()["matches"]]


def text(api: TestClient, site: str, content: str, **params: Any) -> Any:  # noqa: F811
    res = upload(api, site, content.encode(), "text/plain", **params)
    assert res.status_code == 201, res.text
    return res.json()


def copilot_search(database_url: str, site: str, query: str) -> Any:  # noqa: F811
    """The copilot's search_documents on a site, on a connection under row security, as the API's are."""

    @contextmanager
    def open_ctx() -> Iterator[SiteContext]:
        with psycopg.connect(database_url, row_factory=dict_row, options=store.UNSCOPED) as conn:
            store.act_as_app(conn)
            org = store.one(conn.execute("SELECT org_id FROM sites WHERE id = %s", [site]).fetchone())
            yield SiteContext(
                conn, uuid.UUID(site), org["org_id"], User(uuid.uuid4(), "eng", "eng@example.com", "engineer")
            )

    [tool] = [t for t in copilot_tools.tools_for(open_ctx) if t.name == "search_documents"]
    return tool.run({"query": query})


def test_a_question_in_other_words_finds_the_page(api: TestClient, site: str) -> None:  # noqa: F811
    text(api, site, MANUAL, title="Housing manual")
    res = find(api, site, "tighten bolts")
    assert found(res)[0] == (1, 3, "meaning")
    first = res.json()["matches"][0]
    # Nothing matched by its words, so nothing is marked: the passage itself, whole.
    assert first["snippet"] == "Torque the housing screws to 45 Nm, crosswise."
    assert res.json()["meaning"] is True


def test_german_and_across_languages(api: TestClient, site: str) -> None:  # noqa: F811
    text(api, site, ANLEITUNG, title="Anleitung", language="german")
    # Found, not first: the model is weaker in German (docs/guides/admin.md has the figures).
    assert (1, 2, "meaning") in found(find(api, site, "Schrauben festziehen"))
    assert found(find(api, site, "tighten bolts"))[0] == (1, 2, "meaning")


def test_words_and_meaning_make_one_list(api: TestClient, site: str) -> None:  # noqa: F811
    text(api, site, MANUAL, title="Housing manual")
    # Found both ways: listed once, by its words, with them marked.
    res = find(api, site, "torque screws")
    assert found(res)[0] == (1, 3, "words")
    assert "\x02Torque\x03" in res.json()["matches"][0]["snippet"]
    assert [m[:2] for m in found(res)].count((1, 3)) == 1
    ranks = [m["rank"] for m in res.json()["matches"]]
    assert ranks == sorted(ranks, reverse=True)
    assert len(find(api, site, "torque screws", limit=1).json()["matches"]) == 1


def test_operators_keep_their_meaning(api: TestClient, site: str) -> None:  # noqa: F811
    text(api, site, MANUAL, title="Housing manual")
    for q in ('"tighten bolts"', "tighten -crosswise", "tighten OR fasten"):
        res = find(api, site, q)
        assert (found(res), res.json()["meaning"]) == ([], False), q


def test_what_the_documents_dont_say_finds_nothing(api: TestClient, site: str) -> None:  # noqa: F811
    text(api, site, MANUAL, title="Housing manual")
    for q in ("holiday allowance and sick pay", "canteen menu"):
        res = find(api, site, q)
        assert (found(res), res.json()["meaning"]) == ([], True), q


def test_archived_documents_arent_found_by_meaning(api: TestClient, site: str) -> None:  # noqa: F811
    text(api, site, MANUAL, title="Housing manual")
    assert found(find(api, site, "tighten bolts"))
    assert api.delete(f"/sites/{site}/documents/1", headers=ENG).status_code == 204
    assert found(find(api, site, "tighten bolts")) == []
    assert api.post(f"/sites/{site}/documents/1/restore", headers=ENG).status_code == 200
    assert found(find(api, site, "tighten bolts"))[0] == (1, 3, "meaning")


def test_the_copilot_finds_and_cites_it(api: TestClient, site: str, database_url: str) -> None:  # noqa: F811
    text(api, site, MANUAL, title="Housing manual")
    first = copilot_search(database_url, site, "tighten bolts")["matches"][0]
    assert (first["document"], first["page"], first["found_by"]) == ("Housing manual", 3, "meaning")
    assert "45 Nm" in first["text"]


@pytest.fixture
def other_site(site: str, database_url: str) -> str:  # noqa: F811
    """A second site of the same organisation, with the first one's members."""
    other = str(uuid.uuid4())
    with psycopg.connect(database_url) as conn:
        conn.execute(
            "INSERT INTO sites (id, org_id, slug, name) SELECT %s, org_id, %s, 'Other' FROM sites WHERE id = %s",
            [other, f"other-{other[:8]}", site],
        )
        conn.execute(
            "INSERT INTO site_members (site_id, user_id, role) SELECT %s, user_id, role FROM site_members"
            " WHERE site_id = %s",
            [other, site],
        )
    return other


def test_another_sites_documents_are_never_found(
    api: TestClient,  # noqa: F811
    site: str,  # noqa: F811
    other_site: str,
    database_url: str,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    text(api, other_site, MANUAL, title="The other site's manual")
    text(api, site, "The canteen opens at noon.", title="Notice")
    assert found(find(api, other_site, "tighten bolts"))[0] == (1, 3, "meaning")

    def nothing_leaks() -> None:
        assert find(api, site, "tighten bolts").json()["matches"] == []
        assert copilot_search(database_url, site, "tighten bolts")["matches"] == []
        [theirs] = copilot_search(database_url, other_site, "tighten bolts")["matches"]
        assert theirs["document"] == "The other site's manual"

    nothing_leaks()
    # Row security alone (T5.04) keeps them apart too, should the query ever lose its own filter.
    unfiltered = api_documents.MEANING_SQL.replace("c.site_id = %(site)s AND ", "")
    assert unfiltered != api_documents.MEANING_SQL
    monkeypatch.setattr(api_documents, "MEANING_SQL", unfiltered)
    nothing_leaks()


def test_documents_already_here_are_embedded_by_the_job(
    api: TestClient,  # noqa: F811
    site: str,  # noqa: F811
    database_url: str,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    monkeypatch.setattr(embeddings, "drain", lambda _connect: None)  # as an upload before this version, or cut short
    text(api, site, MANUAL, title="Housing manual")
    res = find(api, site, "tighten bolts")
    assert (found(res), res.json()["meaning"]) == ([], True)
    assert found(find(api, site, "torque")) == [(1, 3, "words")]  # its words are searched meanwhile

    monkeypatch.setattr(embeddings, "get_settings", lambda: Settings(_env_file=None, database_url=database_url))
    embeddings.main()
    assert "3 chunks embedded" in capsys.readouterr().out
    assert found(find(api, site, "tighten bolts"))[0] == (1, 3, "meaning")

    # Another model's vectors aren't compared with this one's; the job makes them again.
    with psycopg.connect(database_url) as conn:
        conn.execute("UPDATE document_chunks SET embedding_model = 'an earlier model' WHERE site_id = %s", [site])
    assert found(find(api, site, "tighten bolts")) == []
    embeddings.main()
    assert "3 chunks embedded" in capsys.readouterr().out
    assert found(find(api, site, "tighten bolts"))[0] == (1, 3, "meaning")
    embeddings.main()
    assert "0 chunks embedded" in capsys.readouterr().out


def test_what_is_stored_is_the_models_vector(api: TestClient, site: str, database_url: str) -> None:  # noqa: F811
    text(api, site, MANUAL, title="Housing manual")
    with psycopg.connect(database_url) as conn:
        rows = conn.execute(
            "SELECT text, embedding::text FROM document_chunks WHERE site_id = %s ORDER BY id", [site]
        ).fetchall()
    made = embeddings.embedder().embed([t for t, _ in rows])  # together, as they were: a batch is padded to its longest
    stored = [[float(v) for v in vector.strip("[]").split(",")] for _, vector in rows]
    # As near as a halfvec's 11 bits hold them (its smallest numbers are 6e-8 apart).
    np.testing.assert_allclose(stored, made, rtol=2**-10, atol=1e-7)


def test_two_jobs_share_the_chunks(
    api: TestClient,  # noqa: F811
    site: str,  # noqa: F811
    database_url: str,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(embeddings, "drain", lambda _connect: None)
    pages = [f"Step {i}: clean filter {i}." for i in range(embeddings.BATCH + 3)]
    text(api, site, "\f".join(pages), title="Filters")
    settings = Settings(_env_file=None, database_url=database_url)

    @contextmanager
    def connect() -> Iterator[store.Conn]:
        with store.connect_job(settings, autocommit=False) as conn:
            conn.execute("SET lock_timeout = '2s'")  # a job that waits for the other fails here, not hangs
            yield conn

    works = embeddings.Embedder._vectors
    taken: list[list[str]] = []
    second: list[int] = []

    def meanwhile(self: embeddings.Embedder, texts: list[str]) -> Any:
        taken.append(texts)
        if len(taken) == 1:  # the first job is at work on its batch: a second one starts
            second.append(embeddings.embed_batch(connect, set()))
        return works(self, texts)

    monkeypatch.setattr(embeddings.Embedder, "_vectors", meanwhile)
    assert embeddings.embed_batch(connect, set()) == embeddings.BATCH
    assert second == [3]
    assert taken == [pages[: embeddings.BATCH], pages[embeddings.BATCH :]]
    assert embeddings.embed_batch(connect, set()) == 0


def test_an_upload_while_another_is_embedded_is_taken_up(monkeypatch: pytest.MonkeyPatch) -> None:
    waiting, done, at_work, go_on = [1], [], threading.Event(), threading.Event()

    def batch(_connect: Any, _failed: set[int]) -> int:
        if not waiting:
            # The first drain has found nothing left, but hasn't stopped yet.
            if not at_work.is_set():
                at_work.set()
                assert go_on.wait(5)
            return 0
        done.append(waiting.pop())
        return 1

    monkeypatch.setattr(embeddings, "embed_batch", batch)
    unused: Any = nullcontext  # the connection `batch` never asks for
    first = threading.Thread(target=embeddings.drain, args=(unused,))
    first.start()
    assert at_work.wait(5)
    waiting.append(2)
    embeddings.drain(unused)  # returns at once: the other is at work
    assert done == [1]
    go_on.set()
    first.join(5)
    assert done == [1, 2]


@pytest.mark.parametrize("by", ["upload", "job"])
def test_a_chunk_the_model_fails_on_doesnt_hold_up_the_others(
    api: TestClient,  # noqa: F811
    site: str,  # noqa: F811
    database_url: str,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
    caplog: pytest.LogCaptureFixture,
    by: str,
) -> None:
    works, drain = embeddings.Embedder._vectors, embeddings.drain

    def fails_on_some(self: embeddings.Embedder, texts: list[str]) -> Any:
        if any("poison" in t for t in texts):
            raise RuntimeException("Non-zero status code returned")
        return works(self, texts)

    monkeypatch.setattr(embeddings.Embedder, "_vectors", fails_on_some)
    monkeypatch.setattr(embeddings, "drain", lambda _connect: None)
    # More than a batch of them, the oldest that wait; in between, one that can be embedded.
    bad = [f"poison {i}" for i in range(embeddings.BATCH + 2)]
    text(api, site, "\f".join([*bad[:3], "Clean the filter weekly.", *bad[3:]]), title="Bad pages")
    if by == "upload":
        monkeypatch.setattr(embeddings, "drain", drain)
    text(api, site, MANUAL, title="Housing manual")
    if by == "job":
        monkeypatch.setattr(embeddings, "get_settings", lambda: Settings(_env_file=None, database_url=database_url))
        embeddings.main()  # no failure of the job: an administrator couldn't clear its alert
        out = capsys.readouterr().out
        assert "4 chunks embedded" in out
        assert f"{len(bad)} chunks not embedded" in out
    assert found(find(api, site, "tighten bolts"))[0] == (2, 3, "meaning")
    assert (1, 1, "words") in found(find(api, site, "poison"))
    with psycopg.connect(database_url) as conn:
        waiting = conn.execute(
            "SELECT count(*) FROM document_chunks WHERE site_id = %s AND embedding IS NULL", [site]
        ).fetchone()
    assert waiting == (len(bad),)
    assert caplog.text.count("not embedded, found by its words only") >= len(bad)


def test_a_model_that_fails_on_everything_stops_the_job(
    api: TestClient,  # noqa: F811
    site: str,  # noqa: F811
    database_url: str,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(embeddings, "drain", lambda _connect: None)
    text(api, site, MANUAL, title="Housing manual")
    tried: list[int] = []

    def fails(_self: embeddings.Embedder, texts: list[str]) -> Any:
        tried.append(len(texts))
        raise RuntimeException("Non-zero status code returned")

    monkeypatch.setattr(embeddings.Embedder, "_vectors", fails)
    monkeypatch.setattr(embeddings, "get_settings", lambda: Settings(_env_file=None, database_url=database_url))
    with pytest.raises(SystemExit, match="Non-zero status code"):
        embeddings.main()
    assert len(tried) == 2  # the batch, then a text known to be good: not every chunk in turn


@pytest.fixture
def fresh() -> Iterator[None]:
    """The model as in a process that hasn't loaded it yet, and none left behind."""
    embeddings._load.cache_clear()
    embeddings._failed.clear()
    yield
    embeddings._load.cache_clear()
    embeddings._failed.clear()


@pytest.fixture
def no_model(fresh: None, tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[Path]:
    monkeypatch.setattr(
        embeddings, "get_settings", lambda: get_settings().model_copy(update={"embedding_dir": tmp_path})
    )
    yield tmp_path


def test_without_its_model_search_goes_by_the_words(api: TestClient, site: str, no_model: Path) -> None:  # noqa: F811
    text(api, site, MANUAL, title="Housing manual")
    res = find(api, site, "torque")
    assert (found(res), res.json()["meaning"]) == ([(1, 3, "words")], False)


def test_a_model_file_that_isnt_the_pinned_one_is_refused(no_model: Path) -> None:
    for file in embedding_files.FILES:
        (no_model / file.name).write_bytes(b"not the model")
    with pytest.raises(embeddings.ModelMissing, match="tiles-fetch-embedding-model") as e:
        embeddings.embedder()
    assert "SHA-256 is" in str(e.value)


def broken(*_: Any, **__: Any) -> Any:
    raise RuntimeException("Load model failed: unknown instruction")  # as ONNX Runtime raises


@pytest.mark.parametrize(
    "target",
    [
        "onnxruntime.InferenceSession",  # on loading
        "tokenizers.Tokenizer.from_file",
        "tiles_api.embeddings.Embedder._vectors",  # on the query
    ],
)
def test_a_failing_model_leaves_search_by_words(
    api: TestClient,  # noqa: F811
    site: str,  # noqa: F811
    fresh: None,
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
    target: str,
) -> None:
    where = target.rsplit(".", 1)
    monkeypatch.setattr(pkgutil.resolve_name(where[0]), where[1], broken)
    text(api, site, MANUAL, title="Housing manual")  # stored, though it can't be embedded
    caplog.clear()
    res = find(api, site, "torque")
    assert (res.status_code, found(res), res.json()["meaning"]) == (200, [(1, 3, "words")], False)
    assert "searched by their words only" in caplog.text
    assert "unknown instruction" in caplog.text


def test_a_vector_that_isnt_numbers_is_refused(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(embeddings.Embedder, "_vectors", lambda _self, texts: np.full((len(texts), 384), np.nan))
    with pytest.raises(embeddings.ModelUnusable, match="numbers"):  # pgvector would refuse it: a 500
        embeddings.embedder().embed(["torque"])


def test_a_wrong_model_file_isnt_read_again_by_every_search(
    api: TestClient,  # noqa: F811
    site: str,  # noqa: F811
    no_model: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    for file in embedding_files.FILES:
        (no_model / file.name).write_bytes(b"not the model")
    read: list[Path] = []
    check = embedding_files.check

    def counted(file: embedding_files.ModelFile, path: Path) -> None:
        read.append(path)
        check(file, path)

    monkeypatch.setattr(embedding_files, "check", counted)
    for _ in range(3):
        assert find(api, site, "torque").status_code == 200
    assert len(read) == 1
    # Later it is tried again: the file may have been put right.
    now = monotonic()
    monkeypatch.setattr(embeddings, "monotonic", lambda: now + embeddings.RETRY + 1)
    assert find(api, site, "torque").status_code == 200
    assert len(read) == 2


def test_a_download_is_kept_only_if_its_checksum_is_right(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    right = b"the model"
    file = embedding_files.ModelFile("model.onnx", "onnx/m.onnx", len(right), hashlib.sha256(right).hexdigest())
    monkeypatch.setattr(embedding_files, "FILES", (file,))
    asked: list[str] = []
    sent = b""

    def urlopen(url: str, timeout: float) -> Answer:
        asked.append(url)
        return Answer(sent, len(sent))

    monkeypatch.setattr(urllib.request, "urlopen", urlopen)
    monkeypatch.setattr(embedding_files, "sleep", lambda _: pytest.fail("a wrong file is asked for once"))
    for wrong in (b"another !", right + b" and more", right[:-1]):  # the first of the right length
        sent = wrong
        with pytest.raises(SystemExit, match="was not downloaded"):  # what fails the image's build
            embedding_files.main(["--dir", str(tmp_path)])
        assert list(tmp_path.iterdir()) == []
    sent = right
    embedding_files.main(["--dir", str(tmp_path)])
    assert (tmp_path / "model.onnx").read_bytes() == right
    # From one commit, over https; not again once it is there.
    assert set(asked) == {
        f"https://huggingface.co/{embedding_files.REPOSITORY}/resolve/{embedding_files.REVISION}/onnx/m.onnx"
    }
    assert len(asked) == 4
    embedding_files.main(["--dir", str(tmp_path)])
    assert len(asked) == 4


class Answer(io.BytesIO):
    """What urlopen gives: the bytes sent, of the length said (none when None)."""

    def __init__(self, sent: bytes = b"", length: int | None = None) -> None:
        super().__init__(sent)
        self.headers = Message()
        if length is not None:
            self.headers["Content-Length"] = str(length)


def busy(code: int, retry_after: str | None = None) -> urllib.error.HTTPError:
    headers = Message()
    if retry_after is not None:
        headers["Retry-After"] = retry_after
    return urllib.error.HTTPError("https://huggingface.co/", code, "busy", headers, None)


RIGHT = b"the model"


@pytest.mark.parametrize(
    ("answers", "waited", "kept"),
    [
        ([busy(429)], [5], True),
        ([busy(408)], [5], True),
        ([busy(429, "81"), busy(503, "2"), busy(524)], [81, 15, 45], True),  # as long as it asks, never less than ours
        ([busy(429, "300")], [300], True),
        ([busy(429, "86400")], [], False),  # not for a day: asking sooner would be refused too
        ([busy(429, "120")] * 3, [120, 120], False),  # nor longer than a build can wait, together
        ([busy(429, "Wed, 23 Dec 2026 22:00:00 GMT")], [5], True),
        ([busy(429, "\u00b2")], [5], True),  # a digit to isdigit(), not a number to int()
        ([urllib.error.URLError("no route"), TimeoutError("timed out")], [5, 15], True),
        ([http.client.BadStatusLine("x")], [5], True),
        ([Answer(RIGHT[:4], len(RIGHT))], [5], True),  # cut half way
        ([busy(429)] * 5, [5, 15, 45, 90], False),  # then it gives up, and the build fails
        ([busy(404)], [], False),  # the same again
        ([Answer(RIGHT[:4], 4)], [], False),  # whole, and not the file
    ],
)
def test_a_download_is_tried_again_only_when_that_may_help(
    answers: list[OSError | http.client.HTTPException | Answer],
    waited: list[int],
    kept: bool,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    file = embedding_files.ModelFile("model.onnx", "onnx/m.onnx", len(RIGHT), hashlib.sha256(RIGHT).hexdigest())
    monkeypatch.setattr(embedding_files, "FILES", (file,))
    left = list(answers)
    waits: list[int] = []

    def urlopen(_url: str, timeout: float) -> Answer:
        answer = left.pop(0) if left else Answer(RIGHT, len(RIGHT))
        if isinstance(answer, Exception):
            raise answer
        return answer

    monkeypatch.setattr(urllib.request, "urlopen", urlopen)
    monkeypatch.setattr(embedding_files, "sleep", waits.append)
    if kept:
        embedding_files.main(["--dir", str(tmp_path)])
    else:
        with pytest.raises(SystemExit, match="was not downloaded"):
            embedding_files.main(["--dir", str(tmp_path)])
    assert waits == waited
    assert [p.name for p in tmp_path.iterdir()] == (["model.onnx"] if kept else [])


def test_a_full_disk_is_not_waited_for(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    def full(file: embedding_files.ModelFile, path: Path) -> None:
        raise OSError(28, "No space left on device")

    monkeypatch.setattr(urllib.request, "urlopen", lambda _url, timeout: Answer(RIGHT, len(RIGHT)))
    monkeypatch.setattr(embedding_files, "check", full)
    monkeypatch.setattr(embedding_files, "sleep", lambda _: pytest.fail("waiting frees no space"))
    with pytest.raises(SystemExit, match="No space left"):
        embedding_files.main(["--dir", str(tmp_path)])
    assert list(tmp_path.iterdir()) == []


def test_a_download_stops_at_the_size_expected(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """A server that keeps sending can't fill the disk: the checksum alone would only tell at the end."""
    file = embedding_files.ModelFile("model.onnx", "onnx/m.onnx", 3 << 20, "0" * 64)
    monkeypatch.setattr(embedding_files, "FILES", (file,))
    sent: list[int] = []

    class Endless(Answer):
        def read(self, size: int | None = -1) -> bytes:
            if len(sent) == 50:  # so that a download without the limit ends too
                return b""
            assert size is not None
            assert size > 0
            sent.append(size)
            return bytes(size)

    monkeypatch.setattr(urllib.request, "urlopen", lambda _url, timeout: Endless())
    with pytest.raises(SystemExit, match=f"larger than the {file.size} bytes expected"):
        embedding_files.main(["--dir", str(tmp_path)])
    assert sum(sent) <= file.size + (1 << 20)  # no more than one read past it
    assert list(tmp_path.iterdir()) == []


OFFLINE = """
import sys

def refuse(event, args):
    if event in ("socket.connect", "socket.getaddrinfo", "socket.gethostbyname", "socket.sendto"):
        raise RuntimeError(f"{event} {args}")

sys.addaudithook(refuse)
from tiles_api import embeddings
assert len(embeddings.embedder().embed(["tighten bolts"])[0]) == embeddings.DIMENSIONS
assert "huggingface_hub" not in sys.modules  # a dependency of tokenizers, for downloads we never make
print("embedded")
"""


def test_nothing_is_downloaded_at_run_time() -> None:
    """In Python; CI also runs the image without a network (the security job), which no library gets around."""
    ran = subprocess.run([sys.executable, "-c", OFFLINE], capture_output=True, text=True, timeout=120)  # noqa: S603
    assert (ran.returncode, ran.stdout) == (0, "embedded\n"), ran.stderr


def test_the_runtime_reports_nothing_to_its_maker(tmp_path: Path) -> None:
    """ONNX Runtime sends usage events to Microsoft from native code, where OFFLINE's hook can't see
    them. When it does, it first writes a device ID and a queue under ~/.cache; switched off, nothing.
    It also keeps quiet in CI and where the variable is set already, so the process gets neither."""
    code = "from tiles_api import embeddings; embeddings.embedder().embed(['tighten bolts'])"
    env = {"PATH": os.environ["PATH"], "HOME": str(tmp_path), "TILES_EMBEDDING_DIR": str(get_settings().embedding_dir)}
    ran = subprocess.run([sys.executable, "-c", code], capture_output=True, text=True, timeout=120, env=env)  # noqa: S603
    assert ran.returncode == 0, ran.stderr
    assert [str(p.relative_to(tmp_path)) for p in tmp_path.rglob("*")] == []


def test_two_rankings_make_one() -> None:
    fused = documents.fuse(["a", "b", "c"], ["c", "d"])
    assert [k for k, _ in fused] == ["c", "a", "b", "d"]  # in both: first. Of equals, by words first (b, d)
    assert dict(documents.fuse([], ["x"])) == pytest.approx({"x": 1 / 61})
    assert documents.fuse([], []) == []


@pytest.mark.parametrize(
    ("query", "words_only"),
    [
        ("tighten bolts", False),
        ("start-up pressure", False),  # a hyphen inside a word leaves nothing out
        ("bolts or screws", False),
        ('"tighten bolts"', True),
        ("bolts -screws", True),
        ("-screws", True),
        ("bolts OR screws", True),
        ("!!! & |", True),
    ],
)
def test_which_queries_go_by_words_only(query: str, words_only: bool) -> None:
    assert documents.by_words_only(query) is words_only


def test_how_well_it_answers_hasnt_got_worse() -> None:
    """The held-out questions, by the floor document_questions.py explains."""
    asked = ask("held_out", embeddings.embedder())
    assert asked.within(3) >= IN_THREE
    assert asked.kept(api_documents.MIN_SIMILARITY) >= KEPT
    assert asked.let_through(api_documents.MIN_SIMILARITY) <= LET_THROUGH


# ---- pgvector in the database (migration 0050) ---------------------------------------------

MIGRATION = import_module("tiles_api.migrations.versions.0050_document_embeddings")


@pytest.fixture
def before_0050() -> Iterator[tuple[str, str]]:
    """A database migrated up to the revision before, as its administrator's URL and as that of a login without
    superuser rights, as a customer's own server gives Tiles."""
    admin_url = os.environ.get("TILES_TEST_DATABASE_URL")
    if not admin_url:
        if os.environ.get("CI"):
            pytest.fail("TILES_TEST_DATABASE_URL must be set in CI")
        pytest.skip("set TILES_TEST_DATABASE_URL to run database tests")
    name = f"tiles_test_{uuid.uuid4().hex[:12]}"
    with psycopg.connect(admin_url, autocommit=True) as conn:
        conn.execute(sql.SQL("CREATE DATABASE {}").format(sql.Identifier(name)))
        conn.execute(sql.SQL("CREATE ROLE {} LOGIN PASSWORD 'plain'").format(sql.Identifier(name)))
    parts = urlsplit(admin_url)._replace(path=f"/{name}")
    plain = parts._replace(netloc=f"{name}:plain@{parts.hostname}:{parts.port or 5432}").geturl()
    try:
        db.upgrade(Settings(_env_file=None, database_url=parts.geturl()), MIGRATION.down_revision)
        with psycopg.connect(parts.geturl()) as conn:
            conn.execute(sql.SQL("GRANT ALL ON ALL TABLES IN SCHEMA public TO {}").format(sql.Identifier(name)))
        yield parts.geturl(), plain
    finally:
        with psycopg.connect(admin_url, autocommit=True) as conn:
            conn.execute(sql.SQL("DROP DATABASE {} WITH (FORCE)").format(sql.Identifier(name)))
            conn.execute(sql.SQL("DROP ROLE {}").format(sql.Identifier(name)))


def test_a_login_that_cant_add_pgvector_is_told_what_to_run(
    before_0050: tuple[str, str], monkeypatch: pytest.MonkeyPatch
) -> None:
    admin, plain = before_0050
    name = urlsplit(admin).path[1:]
    monkeypatch.setattr(db, "get_settings", lambda: Settings(_env_file=None, database_url=plain))
    with pytest.raises(SystemExit) as e:  # tiles-migrate, as the API's pod runs it
        db.main(["upgrade"])
    message = str(e.value)
    assert "Tiles needs the pgvector extension" in message
    assert f"As a database administrator (a superuser), run in the database {name}: CREATE EXTENSION vector;" in message
    assert "Then start Tiles (or run tiles-migrate upgrade) again." in message
    with psycopg.connect(admin) as conn:
        assert conn.execute("SELECT version_num FROM alembic_version").fetchone() == (MIGRATION.down_revision,)
        conn.execute("CREATE EXTENSION vector")  # what it said
    db.upgrade(Settings(_env_file=None, database_url=admin))
    with psycopg.connect(admin) as conn:
        assert conn.execute("SELECT embedding FROM document_chunks").fetchall() == []


class _Database:
    """Answers the migration's questions as a server would."""

    def __init__(self, installed: str | None, offered: bool) -> None:
        self.installed, self.offered = installed, offered

    def exec_driver_sql(self, statement: str) -> Any:
        answer: Any = self.installed
        if "current_database" in statement:
            answer = '"plant db"'
        elif "pg_available_extensions" in statement:
            answer = 1 if self.offered else None

        class Result:
            scalar = scalar_one = staticmethod(lambda: answer)

        return Result()


@pytest.mark.parametrize(
    ("database", "says"),
    [
        (_Database(None, offered=False), "Install pgvector on the server, then, .* CREATE EXTENSION vector;"),
        (_Database("0.6.2", offered=True), 'the database "plant db" has 0.6.2.* ALTER EXTENSION vector UPDATE;'),
    ],
)
def test_a_server_without_pgvector_or_with_an_old_one(
    database: _Database, says: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    migration = MIGRATION
    monkeypatch.setattr(migration.op, "get_bind", lambda: database)
    with pytest.raises(db.MigrationBlocked, match=says):
        migration._pgvector()
    database.installed = "0.7.0"
    migration._pgvector()
