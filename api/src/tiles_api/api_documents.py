"""Document search (T4.08): a site's SOPs, manuals and lessons learned, uploaded as PDF, text or
Markdown, searched by their words and by meaning (embeddings.py), with the page of each match to
cite (documents.py reads and cuts them). Engineers upload and archive, audited; anyone on the site
lists, searches and opens them; the copilot searches them too (copilot_tools.search_documents).
"""

import hashlib
import logging
import re
import unicodedata
import uuid
from dataclasses import dataclass
from datetime import datetime
from typing import Annotated, Any, Literal

from fastapi import APIRouter, BackgroundTasks, Depends, Query, Request, Response, status
from pydantic import BaseModel, Field

from tiles_api import documents, embeddings
from tiles_api.api_ontology import Auth, Ctx, Editor, SiteContext
from tiles_api.errors import Problem
from tiles_api.store import one, side_pool

log = logging.getLogger("tiles_api")
router = APIRouter(tags=["documents"])

MAX_RESULTS = 50
CANDIDATES = 50  # of each ranking, before they are made one
# How similar a chunk is at least (the cosine of its vector and the query's) to be found by meaning
# alone, so a question the documents don't answer finds nothing. Chosen by the rule in
# tests/document_questions.py on one half of a question set of ours, and reported on the other half
# (docs/guides/admin.md); another model needs its own.
MIN_SIMILARITY = 0.33
# Around each match in a snippet (STX and ETX: characters a document's text never keeps).
MARK_START, MARK_END = "\x02", "\x03"
TITLE = r"^\S(.*\S)?$"


class DocumentOut(BaseModel):
    number: int
    title: str
    filename: str
    content_type: str
    language: str
    pages: int
    size: int
    sha256: str
    uploaded_by: str
    created_at: datetime


class Match(BaseModel):
    document: int = Field(description="The document's number")
    title: str
    page: int
    snippet: str = Field(
        description="Found by its words: the text around them, each between \\u0002 and \\u0003. Found by meaning"
        " alone: the whole passage"
    )
    found_by: Literal["words", "meaning"] = Field(
        description="`words` when the query's words are in the passage, `meaning` when it only says something similar"
    )
    rank: float = Field(description="Higher is better; only for ordering these matches")


class SearchOut(BaseModel):
    query: str
    matches: list[Match]
    meaning: bool = Field(
        description='Whether passages were also searched by meaning: not for a query with a "phrase", -word or OR,'
        " nor when the server's embedding model can't be used"
    )


DOC_SQL = """
SELECT number, title, filename, content_type, language::text AS language, pages, size, sha256, uploaded_by, created_at
FROM documents WHERE site_id = %s AND archived_at IS NULL
"""

# One query per language the site's documents are in, so each is a constant the GIN index on
# `tsv` can be searched with (a query made per chunk would scan every chunk).
SEARCH_SQL = """
WITH q AS MATERIALIZED (
    SELECT language, websearch_to_tsquery(language, %(q)s) AS q
    FROM (SELECT DISTINCT language FROM documents WHERE site_id = %(site)s AND archived_at IS NULL) langs
)
SELECT c.id, d.number AS document, d.title, c.page,
       ts_rank_cd(c.tsv, q.q) AS rank,
       ts_headline(c.language, c.text, q.q,
                   'MaxFragments=2, MaxWords=30, MinWords=12, FragmentDelimiter=" … ", '
                   'StartSel=' || chr(2) || ', StopSel=' || chr(3)) AS snippet
FROM q
JOIN document_chunks c ON c.site_id = %(site)s AND c.language = q.language AND c.tsv @@ q.q
JOIN documents d ON d.site_id = c.site_id AND d.id = c.document_id
WHERE d.archived_at IS NULL
ORDER BY rank DESC, d.number, c.page, c.ordinal
LIMIT %(limit)s
"""

# The site's chunks compared one by one with the query's vector (<=> is the cosine distance): exact,
# and about 25 ms for 30,000 chunks. Only vectors of this version's model are comparable.
MEANING_SQL = """
SELECT c.id, d.number AS document, d.title, c.page, c.text AS snippet
FROM document_chunks c
JOIN documents d ON d.site_id = c.site_id AND d.id = c.document_id
WHERE c.site_id = %(site)s AND d.archived_at IS NULL AND c.embedding_model = %(model)s
  AND c.embedding <=> %(vector)s::halfvec <= %(distance)s
ORDER BY c.embedding <=> %(vector)s::halfvec, d.number, c.page, c.ordinal
LIMIT %(limit)s
"""


async def upload_body(request: Request) -> bytes:
    """The uploaded file, read on the event loop, refused once it passes the size limit."""
    try:
        size = int(request.headers.get("content-length") or 0)
    except ValueError:
        raise Problem(
            status.HTTP_400_BAD_REQUEST, "upload.length_not_number", "Content-Length must be a number"
        ) from None
    if size > documents.MAX_BYTES:
        raise Problem(status.HTTP_413_CONTENT_TOO_LARGE, "document.too_large", "The file is larger than 20 MB")
    body = bytearray()
    async for part in request.stream():
        body += part
        if len(body) > documents.MAX_BYTES:
            raise Problem(status.HTTP_413_CONTENT_TOO_LARGE, "document.too_large", "The file is larger than 20 MB")
    return bytes(body)


Upload = Annotated[bytes, Depends(upload_body)]


@dataclass(frozen=True)
class Parsed:
    content: bytes
    content_type: str
    pages: list[str]
    chunks: list[documents.Chunk]


def parsed_upload(request: Request, content: Upload) -> Parsed:
    """The upload read and cut into chunks, on a worker thread, before the request takes a
    database connection: a slow upload or a long PDF never holds one."""
    content_type = (request.headers.get("content-type") or "").split(";")[0].strip().lower()
    try:
        found = documents.pages(content, content_type)
    except documents.DocumentError as e:
        raise Problem(
            status.HTTP_422_UNPROCESSABLE_CONTENT, "document.unreadable", str(e), reason=str(e), field="file"
        ) from e
    return Parsed(content, content_type, found, documents.chunk(found))


def _filename(name: str) -> str:
    """A file name safe to send back in a header: letters, digits, dot, dash, underscore, space."""
    name = unicodedata.normalize("NFKD", name).encode("ascii", "ignore").decode()
    name = re.sub(r"[^A-Za-z0-9._ -]+", "_", name).strip(" .")[:120]
    return name or "document"


def _document(ctx: SiteContext, number: int, *, lock: bool = False) -> dict[str, Any]:
    if lock:
        ctx.conn.execute(
            "SELECT 1 FROM documents WHERE site_id = %s AND number = %s FOR NO KEY UPDATE", [ctx.site_id, number]
        )
    row: dict[str, Any] | None = ctx.conn.execute(f"{DOC_SQL} AND number = %s", [ctx.site_id, number]).fetchone()
    if row is None:
        raise Problem(status.HTTP_404_NOT_FOUND, "document.not_found", "No such document on this site")
    return row


@router.post("/sites/{site_id}/documents", response_model=DocumentOut, status_code=status.HTTP_201_CREATED)
def upload_document(
    _principal: Auth,  # signed in before anything is read
    upload: Annotated[Parsed, Depends(parsed_upload)],
    ctx: Editor,  # then a connection, for the writes
    request: Request,
    background: BackgroundTasks,
    title: Annotated[str, Query(min_length=1, max_length=200, pattern=TITLE)],
    filename: Annotated[str, Query(max_length=300)] = "",
    language: Annotated[str, Query(description=f"One of {', '.join(documents.LANGUAGES)}")] = "english",
) -> dict[str, Any]:
    """Uploads a document: the body is the file (Content-Type `application/pdf`, `text/plain` or
    `text/markdown`, up to 20 MB). Its text is read page by page and indexed for search: by its words
    at once, by meaning shortly after, in the background. 422 says why a file can't be read
    (encrypted, a scan without text, not UTF-8…)."""
    if language not in documents.LANGUAGES:
        raise Problem(
            status.HTTP_422_UNPROCESSABLE_CONTENT,
            "document.language_unknown",
            f"language: one of {', '.join(documents.LANGUAGES)}",
            languages=", ".join(documents.LANGUAGES),
            field="language",
        )
    content, content_type, found, chunks = upload.content, upload.content_type, upload.pages, upload.chunks
    digest = hashlib.sha256(content).hexdigest()
    number = one(
        ctx.conn.execute(
            "INSERT INTO document_numbers (site_id, last) VALUES (%s, 1)"
            " ON CONFLICT (site_id) DO UPDATE SET last = document_numbers.last + 1 RETURNING last",
            [ctx.site_id],
        ).fetchone()
    )["last"]
    doc_id = uuid.uuid4()
    name = _filename(filename or title)
    ctx.conn.execute(
        """
        INSERT INTO documents (id, site_id, number, title, filename, content_type, language, pages, size, sha256,
                               content, uploaded_by_id, uploaded_by)
        VALUES (%s, %s, %s, %s, %s, %s, %s::regconfig, %s, %s, %s, %s, %s, %s)
        """,
        [
            doc_id,
            ctx.site_id,
            number,
            title,
            name,
            content_type,
            language,
            len(found),
            len(content),
            digest,
            content,
            ctx.user.id,
            ctx.user.name,
        ],
    )
    with ctx.conn.cursor() as cur:
        cur.executemany(
            "INSERT INTO document_chunks (site_id, document_id, page, ordinal, language, text)"
            " VALUES (%s, %s, %s, %s, %s::regconfig, %s)",
            [(ctx.site_id, doc_id, c.page, c.ordinal, language, c.text) for c in chunks],
        )
    ctx.audit(
        "document.upload",
        "document",
        str(number),
        after={"title": title, "filename": name, "pages": len(found), "chunks": len(chunks), "sha256": digest},
    )
    # After the response, once this transaction is committed, on a connection of its own.
    background.add_task(embeddings.drain, side_pool(request.app.state).connection)
    return _document(ctx, number)


@router.get("/sites/{site_id}/documents", response_model=list[DocumentOut])
def list_documents(ctx: Ctx) -> list[dict[str, Any]]:
    """The site's documents, newest first."""
    return ctx.conn.execute(f"{DOC_SQL} ORDER BY number DESC", [ctx.site_id]).fetchall()


def _query_vector(q: str) -> str | None:
    """The query as a vector, or None when it is searched by its words only."""
    if documents.by_words_only(q):
        return None
    try:
        return embeddings.literal(embeddings.embedder().embed([q])[0])
    except embeddings.ModelUnusable as e:  # missing, wrong or failing: a search never fails for it
        log.error("documents searched by their words only: %s", e)
        return None


def search(ctx: SiteContext, q: str, limit: int = 10) -> dict[str, Any]:
    """The chunks that match the query best, as `GET …/documents/search` answers them."""
    q = q.replace("\x00", "").strip()[:500]
    if not q:
        return {"query": q, "matches": [], "meaning": False}
    args = {"q": q, "site": ctx.site_id, "limit": CANDIDATES}
    words = ctx.conn.execute(SEARCH_SQL, args).fetchall()
    vector = _query_vector(q)
    meaning: list[dict[str, Any]] = []
    if vector is not None:
        args |= {"vector": vector, "model": embeddings.MODEL, "distance": 1 - MIN_SIMILARITY}
        meaning = ctx.conn.execute(MEANING_SQL, args).fetchall()
    # A chunk both found keeps its words' row, with them marked.
    rows = {r["id"]: r | {"found_by": "meaning"} for r in meaning}
    rows |= {r["id"]: r | {"found_by": "words"} for r in words}
    ranked = documents.fuse([r["id"] for r in words], [r["id"] for r in meaning])
    return {
        "query": q,
        "matches": [rows[key] | {"rank": score} for key, score in ranked[:limit]],
        "meaning": vector is not None,
    }


@router.get("/sites/{site_id}/documents/search", response_model=SearchOut)
def search_documents(
    ctx: Ctx,
    q: Annotated[str, Query(min_length=1, max_length=500, description='Words, "a phrase", or -excluded')],
    limit: Annotated[int, Query(ge=1, le=MAX_RESULTS)] = 10,
) -> dict[str, Any]:
    """The passages that match best, each with its document and page to cite: those with the
    query's words (stemmed: "valves" finds "valve") and those that say something similar in other
    words ("tighten bolts" finds a torque). A query with a "quoted phrase", OR or a -word to leave
    out is read as a web search, by its words only."""
    return search(ctx, q, limit)


@router.get("/sites/{site_id}/documents/{number}/file")
def document_file(ctx: Ctx, number: int) -> Response:
    """The file as it was uploaded (a PDF opens at a page with `#page=N`)."""
    doc: dict[str, Any] | None = ctx.conn.execute(
        "SELECT filename, content_type, content FROM documents"
        " WHERE site_id = %s AND number = %s AND archived_at IS NULL",
        [ctx.site_id, number],
    ).fetchone()
    if doc is None:
        raise Problem(status.HTTP_404_NOT_FOUND, "document.not_found", "No such document on this site")
    shown = doc["content_type"] if doc["content_type"] == "application/pdf" else "text/plain; charset=utf-8"
    return Response(
        bytes(doc["content"]),
        media_type=shown,
        headers={
            "Content-Disposition": f'inline; filename="{doc["filename"]}"',
            "X-Content-Type-Options": "nosniff",
            "Content-Security-Policy": "sandbox",  # an uploaded file never runs as this API's page
        },
    )


@router.delete("/sites/{site_id}/documents/{number}", status_code=status.HTTP_204_NO_CONTENT)
def archive_document(ctx: Editor, number: int) -> Response:
    """Archives a document: it leaves the list and search; its number isn't reused."""
    doc = _document(ctx, number, lock=True)
    ctx.conn.execute(
        "UPDATE documents SET archived_at = now() WHERE site_id = %s AND number = %s", [ctx.site_id, number]
    )
    ctx.audit("document.archive", "document", str(number), before={"title": doc["title"]})
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.post("/sites/{site_id}/documents/{number}/restore", response_model=DocumentOut)
def restore_document(ctx: Editor, number: int) -> dict[str, Any]:
    """Brings an archived document back to the list and search (the Undo after archiving one)."""
    row = ctx.conn.execute(
        "UPDATE documents SET archived_at = NULL"
        " WHERE site_id = %s AND number = %s AND archived_at IS NOT NULL RETURNING number",
        [ctx.site_id, number],
    ).fetchone()
    if row is None:
        raise Problem(
            status.HTTP_404_NOT_FOUND,
            "document.archived_not_found",
            "No archived document with that number on this site",
        )
    doc = _document(ctx, number)
    ctx.audit("document.restore", "document", str(number), after={"title": doc["title"]})
    return doc
