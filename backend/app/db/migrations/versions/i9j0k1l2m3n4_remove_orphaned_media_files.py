"""remove media_files rows orphaned by the missing-media purge

The purge deleted media rows without their media_files rows. The scanner skips
a file whose row points at a deleted media row, so these files could never
return to the library. Reported files are kept: they stay on the Issues tab
until an admin clears them.

Revision ID: i9j0k1l2m3n4
Revises: h8i9j0k1l2m3
Create Date: 2026-10-30 00:00:00.000000

"""
from typing import Sequence, Union

from alembic import op

revision: str = 'i9j0k1l2m3n4'
down_revision: Union[str, None] = 'h8i9j0k1l2m3'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.execute(
        "DELETE FROM media_files "
        "WHERE has_issue = 0 AND media_id NOT IN (SELECT id FROM media)"
    )


def downgrade() -> None:
    pass
