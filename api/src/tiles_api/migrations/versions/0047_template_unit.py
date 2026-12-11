"""Detector templates keyed on unit too (T13.02): a template names the kind of machine, the measure
and, optionally, the unit of the signal it watches, so a measure read in different units on
different machines (biologics' leak rate: mL/h on a seal, µbar·L/s on the lyophiliser) is never
watched with settings tuned for the other.

Revision ID: 0047
Revises: 0046
Create Date: 2026-12-11 12:00:00.000000
"""

from collections.abc import Sequence

from alembic import op

revision: str = "0047"
down_revision: str | None = "0046"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

UPGRADE = """
ALTER TABLE detector_templates ADD COLUMN unit text CHECK (length(unit) BETWEEN 1 AND 40);  -- a Signal's unit
"""

DOWNGRADE = """
ALTER TABLE detector_templates DROP COLUMN unit;
"""


def upgrade() -> None:
    op.execute(UPGRADE)


def downgrade() -> None:
    op.execute(DOWNGRADE)
