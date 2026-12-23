"""Maintenance history in (T13.06): the past jobs of a plant's maintenance system (CMMS), imported
from its work-order export. Tiles' own work orders (0042) are drafts going out to it; these are
history coming in, and nothing links the two.

A job is its order number on its site: importing a newer export changes the orders it names. An
import now says what it brings (`kind`), and how many jobs it changed (`updated`).

Revision ID: 0051
Revises: 0050
Create Date: 2026-12-23 15:00:00.000000
"""

from collections.abc import Sequence

from alembic import op

revision: str = "0051"
down_revision: str | None = "0050"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

# Tables of a site's data (row security, T5.04): tests/test_row_security.py reads this.
SITE_TABLES = ("maintenance_jobs",)

UPGRADE = """
ALTER TABLE imports ADD COLUMN kind text NOT NULL DEFAULT 'readings' CHECK (kind IN ('readings', 'maintenance'));
-- Stored: new here. Updated: there before, with other values. The rest of those received changed nothing.
ALTER TABLE imports ADD COLUMN updated bigint NOT NULL DEFAULT 0 CHECK (updated >= 0);
ALTER TABLE imports ADD CONSTRAINT imports_counts CHECK (stored + updated <= received);

CREATE TABLE maintenance_jobs (
    site_id      uuid NOT NULL REFERENCES sites (id) ON DELETE CASCADE,
    work_order   text NOT NULL CHECK (length(work_order) BETWEEN 1 AND 64),  -- the CMMS's own number
    type         text NOT NULL CHECK (length(type) BETWEEN 1 AND 64),        -- as the CMMS words it
    asset        text NOT NULL CHECK (length(asset) BETWEEN 1 AND 100),      -- not always in the plant model
    component    text CHECK (length(component) BETWEEN 1 AND 200),           -- null: the export left it empty
    code         text CHECK (length(code) BETWEEN 1 AND 64),
    reported_at  timestamptz NOT NULL,
    -- Real exports have jobs started a moment before they were reported: no order among the times.
    started_at   timestamptz,
    finished_at  timestamptz,
    labour_hours double precision CHECK (labour_hours >= 0),
    parts        text CHECK (length(parts) BETWEEN 1 AND 1000),
    parts_cost   double precision CHECK (parts_cost >= 0),
    currency     text CHECK (currency ~ '^[A-Z]{3}$'),
    description  text CHECK (length(description) BETWEEN 1 AND 4000),
    import_id    uuid REFERENCES imports (id) ON DELETE SET NULL,  -- the one that last changed it
    PRIMARY KEY (site_id, work_order),
    CHECK (parts_cost IS NULL OR currency IS NOT NULL)
);
CREATE INDEX maintenance_jobs_reported ON maintenance_jobs (site_id, reported_at DESC, work_order DESC);
CREATE INDEX maintenance_jobs_asset ON maintenance_jobs (site_id, asset, reported_at DESC);
CREATE INDEX maintenance_jobs_import ON maintenance_jobs (import_id);
"""

DOWNGRADE = """
DROP TABLE maintenance_jobs;
DELETE FROM imports WHERE kind = 'maintenance';
ALTER TABLE imports DROP CONSTRAINT imports_counts;
ALTER TABLE imports DROP COLUMN updated;
ALTER TABLE imports DROP COLUMN kind;
"""


def upgrade() -> None:
    op.execute(UPGRADE)
    for table in SITE_TABLES:
        op.execute(f"ALTER TABLE {table} ENABLE ROW LEVEL SECURITY")
        op.execute(f"ALTER TABLE {table} FORCE ROW LEVEL SECURITY")
        op.execute(
            f"CREATE POLICY site_rows ON {table} USING (tiles_site_visible(site_id))"
            " WITH CHECK (tiles_site_visible(site_id))"
        )


def downgrade() -> None:
    op.execute(DOWNGRADE)
