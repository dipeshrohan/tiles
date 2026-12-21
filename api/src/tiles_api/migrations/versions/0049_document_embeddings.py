"""Documents searched by meaning (T4.08): each chunk's vector (pgvector's halfvec) and the model
that made it (embeddings.py). Both are empty until the chunk is embedded, after its upload or, for
documents already here, by `tiles-embed-documents`. No vector index: a search compares one site's
chunks exactly, which stays fast at a site's size and misses nothing.

pgvector is part of the timescale/timescaledb images. On another server, an administrator adds it:
unlike TimescaleDB it isn't a "trusted" extension, so only a superuser can create it.

Revision ID: 0049
Revises: 0048
Create Date: 2026-12-21 21:00:00.000000
"""

from collections.abc import Sequence

from alembic import op
from sqlalchemy.exc import DBAPIError

from tiles_api.db import MigrationBlocked

revision: str = "0049"
down_revision: str | None = "0048"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

NEEDED = (0, 7)  # halfvec came with pgvector 0.7.0

UPGRADE = """
ALTER TABLE document_chunks
    ADD COLUMN embedding halfvec(384),
    ADD COLUMN embedding_model text,
    ADD CONSTRAINT document_chunks_embedded CHECK ((embedding IS NULL) = (embedding_model IS NULL));
"""

# The extension stays: an administrator may have made it, and nothing of ours is left using it.
DOWNGRADE = """
ALTER TABLE document_chunks DROP COLUMN embedding, DROP COLUMN embedding_model;
"""


def _pgvector() -> None:
    """Makes sure of pgvector, creating it where this login may."""
    conn = op.get_bind()
    version = "SELECT extversion FROM pg_extension WHERE extname = 'vector'"
    name = conn.exec_driver_sql("SELECT quote_ident(current_database())").scalar_one()
    again = "Then start Tiles (or run tiles-migrate upgrade) again."
    found = conn.exec_driver_sql(version).scalar()
    if found is None:
        offered = "SELECT 1 FROM pg_available_extensions WHERE name = 'vector'"
        if conn.exec_driver_sql(offered).scalar() is None:
            raise MigrationBlocked(
                "Tiles needs the pgvector extension (0.7 or later), which this database server doesn't have."
                " Install pgvector on the server, then, as a database administrator (a superuser), run in the"
                f" database {name}: CREATE EXTENSION vector; {again}"
            )
        try:
            with conn.begin_nested():
                conn.exec_driver_sql("CREATE EXTENSION vector")
        except DBAPIError as e:
            raise MigrationBlocked(
                "Tiles needs the pgvector extension, and this login may not create it"
                f" ({str(e.orig).splitlines()[0]}). As a database administrator (a superuser), run in the"
                f" database {name}: CREATE EXTENSION vector; {again}"
            ) from e
        found = conn.exec_driver_sql(version).scalar_one()
    if tuple(int(n) for n in str(found).split(".")[:2]) < NEEDED:
        raise MigrationBlocked(
            f"Tiles needs pgvector 0.7 or later; the database {name} has {found}. Install a later pgvector on the"
            " server, then, as a database administrator (a superuser), run in that database:"
            f" ALTER EXTENSION vector UPDATE; {again}"
        )


def upgrade() -> None:
    _pgvector()
    op.execute(UPGRADE)


def downgrade() -> None:
    op.execute(DOWNGRADE)
