"""A person's email and sign-in stay unique without being keys (#691). PostgreSQL takes the columns of a
plain unique constraint for a key other tables may refer to, so changing one waits for every running
request that adds a row referring to the person, and keeps new ones waiting. No table refers to a person
by these. A partial index (its condition always true of a row that matters) is as unique and is no such
key: a new email, or a first sign-in, is written without waiting for what the person is doing.

Revision ID: 0052
Revises: 0051
Create Date: 2027-01-01 15:00:00.000000
"""

from collections.abc import Sequence

from alembic import op

revision: str = "0052"
down_revision: str | None = "0051"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

UPGRADE = """
CREATE UNIQUE INDEX users_email ON users (org_id, email) WHERE email IS NOT NULL;
CREATE UNIQUE INDEX users_sign_in ON users (oidc_issuer, oidc_subject) WHERE oidc_subject IS NOT NULL;
ALTER TABLE users DROP CONSTRAINT users_org_id_email_key, DROP CONSTRAINT users_oidc_issuer_oidc_subject_key;
"""

DOWNGRADE = """
ALTER TABLE users ADD UNIQUE (org_id, email), ADD UNIQUE (oidc_issuer, oidc_subject);
DROP INDEX users_sign_in;
DROP INDEX users_email;
"""


def upgrade() -> None:
    op.execute(UPGRADE)


def downgrade() -> None:
    op.execute(DOWNGRADE)
