"""The unit a signal's source states for it (T2.11): an edge agent passes on what the plant system says
(OPC UA EngineeringUnits, a Sparkplug property, a JSON field, a column) and a file import its unit column
or header. Kept beside `unit`, which stays the site's own: a source fills it in once, while it is empty,
and never changes it; where the two differ, the data-quality check says so.

An empty unit is either one nobody has set or one a person cleared, and a source may fill only the first:
`unit_by_person` remembers that a person set or cleared it, before this version too (from the audit log).

Revision ID: 0049
Revises: 0048
Create Date: 2026-12-21 21:00:00.000000
"""

from collections.abc import Sequence

from alembic import op

revision: str = "0049"
down_revision: str | None = "0048"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

UPGRADE = """
ALTER TABLE signals ADD COLUMN source_unit text;  -- as the source writes it; null until it states one
ALTER TABLE signals ADD COLUMN unit_by_person boolean NOT NULL DEFAULT false;  -- a person set or cleared it
UPDATE signals g SET unit_by_person = true
 FROM audit_log a
 WHERE a.site_id = g.site_id AND a.action = 'signal.update' AND a.entity_id = g.id::text AND a.after ? 'unit';
"""

DOWNGRADE = """
ALTER TABLE signals DROP COLUMN unit_by_person;
ALTER TABLE signals DROP COLUMN source_unit;
"""


def upgrade() -> None:
    op.execute(UPGRADE)


def downgrade() -> None:
    op.execute(DOWNGRADE)
