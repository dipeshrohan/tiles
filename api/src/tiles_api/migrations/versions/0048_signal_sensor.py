"""A signal marked as a sensor (#545): a tag that reads as an event stream by its name
(`dc01.emergency.stop`) but is a reading, so an engineer has said so. It is then offered a Signal
node and counted as a tag to map, never again treated as an event stream by its name.

Revision ID: 0048
Revises: 0047
Create Date: 2026-12-20 12:00:00.000000
"""

from collections.abc import Sequence

from alembic import op

revision: str = "0048"
down_revision: str | None = "0047"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

UPGRADE = """
ALTER TABLE signals ADD COLUMN sensor boolean NOT NULL DEFAULT false;  -- a reading, whatever its name says
"""

DOWNGRADE = """
ALTER TABLE signals DROP COLUMN sensor;
"""


def upgrade() -> None:
    op.execute(UPGRADE)


def downgrade() -> None:
    op.execute(DOWNGRADE)
