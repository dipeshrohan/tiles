"""The embedding model's files (T4.08): which they are, and `tiles-fetch-embedding-model`, which
downloads them.

The model is sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2 (Apache-2.0), as the 8-bit
ONNX file its authors publish, at one commit; each file is known by its SHA-256. They are fetched
when the API's image is built (Dockerfile) or a checkout is set up, from huggingface.co (which
redirects to its file hosts), never by the running API: `embeddings.py` only reads them.

Standard library only, and nothing from the rest of the package: the Dockerfile runs this file on
its own, before the code is copied, so a code change doesn't download the model again.
"""

import argparse
import hashlib
import http.client
import os
import sys
import tempfile
import urllib.error
import urllib.request
from collections.abc import Callable, Iterator
from dataclasses import dataclass
from functools import partial
from pathlib import Path
from time import sleep

REPOSITORY = "sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2"
REVISION = "e8f8c211226b894fcb81acc59f3b34ba3efd5f42"


@dataclass(frozen=True)
class ModelFile:
    name: str  # in the model's directory
    path: str  # in the repository
    size: int
    sha256: str


MODEL = ModelFile(
    "model.onnx",
    "onnx/model_quint8_avx2.onnx",
    118_453_870,
    "98a01d88b7de996cdea58c32ca71208c09968d143798814b2ea09d3439dc334f",
)
TOKENIZER = ModelFile(
    "tokenizer.json",
    "tokenizer.json",
    9_081_518,
    "2c3387be76557bd40970cec13153b3bbf80407865484b209e655e5e4729076b8",
)
FILES = (MODEL, TOKENIZER)


# The seconds waited before each further try when huggingface.co is busy or the connection fails. It may
# ask for longer (Retry-After); a file is given up once its waits would pass LONGEST together.
WAITS = (5, 15, 45, 90)
LONGEST = 300


class WrongFile(ValueError):
    """A file that isn't the one pinned here."""


class Unavailable(OSError):
    """No whole answer, but another try may get one: a busy server or a connection that failed."""

    def __init__(self, why: str, asked: int = 0) -> None:
        super().__init__(why)
        self.asked = asked  # the seconds the server asks to wait


def check(file: ModelFile, path: Path) -> None:
    """Raises WrongFile unless `path` holds exactly the pinned file."""
    with path.open("rb") as f:
        found = hashlib.file_digest(f, "sha256").hexdigest()
    if found != file.sha256:
        raise WrongFile(f"{path}: SHA-256 is {found}, not {file.sha256}")


def url(file: ModelFile) -> str:
    return f"https://huggingface.co/{REPOSITORY}/resolve/{REVISION}/{file.path}"


def number(header: str | None) -> int:
    """A header's whole number; 0 when it has none (Retry-After may be a date)."""
    return int(header) if header and header.isascii() and header.isdigit() else 0


def received(file: ModelFile) -> Iterator[bytes]:
    """What the server sends. Unavailable when another try may help; an answer that would be the same
    again (404) is raised as it is."""
    size = 0
    try:
        with urllib.request.urlopen(url(file), timeout=60) as res:  # noqa: S310 - an https URL made here
            while data := res.read(1 << 20):
                size += len(data)
                yield data
            # A connection cut half way ends like a whole answer: only its length tells.
            whole = number(res.headers.get("Content-Length"))
    except urllib.error.HTTPError as e:
        if e.code not in (408, 429) and e.code < 500:
            raise
        raise Unavailable(str(e), number(e.headers.get("Retry-After"))) from e
    except (OSError, http.client.HTTPException) as e:
        raise Unavailable(str(e) or type(e).__name__) from e
    if size < whole:
        raise Unavailable(f"the connection closed after {size} of {whole} bytes")


def patiently(download: Callable[[], None]) -> None:
    """Runs `download`, again after a wait when it was Unavailable."""
    waited = 0
    for wait in WAITS:
        try:
            return download()
        except Unavailable as e:
            pause = max(wait, e.asked)
            if waited + pause > LONGEST:
                raise
            print(f"{e}: trying again in {pause} s", flush=True)
        sleep(pause)
        waited += pause
    return download()


def download(file: ModelFile, target: Path) -> None:
    """Downloads one file beside `target`, checks it and puts it in place."""
    handle, name = tempfile.mkstemp(dir=target.parent, prefix=f".{file.name}.")
    part = Path(name)
    try:
        with os.fdopen(handle, "wb") as out:
            size = 0
            for data in received(file):
                size += len(data)
                if size > file.size:
                    raise WrongFile(f"{url(file)}: larger than the {file.size} bytes expected")
                out.write(data)
        check(file, part)
        part.chmod(0o644)
        part.replace(target)
    finally:
        part.unlink(missing_ok=True)


def fetch(directory: Path) -> None:
    """Downloads the files `directory` doesn't already hold. A file is checked before it is put in
    place, so a wrong or partial download never becomes the model."""
    directory.mkdir(parents=True, exist_ok=True)
    for file in FILES:
        target = directory / file.name
        if target.exists():
            try:
                check(file, target)
                print(f"{target}: already there")
                continue
            except WrongFile as e:
                print(f"{e}: downloading it again")
        patiently(partial(download, file, target))
        print(f"{target}: {file.size / 1e6:.0f} MB, SHA-256 checked")


def default_directory() -> Path:
    """TILES_EMBEDDING_DIR, else a cache in the user's home (settings.embedding_dir's default)."""
    given = os.environ.get("TILES_EMBEDDING_DIR")
    return Path(given) if given else Path.home() / ".cache" / "tiles" / "embedding"


def main(argv: list[str] | None = None) -> None:
    parser = argparse.ArgumentParser(
        prog="tiles-fetch-embedding-model", description="Download the embedding model documents are searched with."
    )
    parser.add_argument("--dir", type=Path, default=None, help="where to (default: TILES_EMBEDDING_DIR)")
    args = parser.parse_args(argv)
    try:
        fetch(args.dir or default_directory())
    except (WrongFile, OSError) as e:
        sys.exit(f"The embedding model was not downloaded: {e}")


if __name__ == "__main__":
    main()
