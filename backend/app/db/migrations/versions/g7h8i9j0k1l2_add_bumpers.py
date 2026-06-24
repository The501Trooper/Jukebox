"""add bumper video support (media_roots.is_bumper_root, media.is_bumper)

Revision ID: g7h8i9j0k1l2
Revises: f6a7b8c9d0e1
Create Date: 2026-06-24 00:00:00.000000

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa

revision: str = 'g7h8i9j0k1l2'
down_revision: Union[str, None] = 'd1e2f3a4b5c6'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column(
        'media_roots',
        sa.Column('is_bumper_root', sa.Boolean(), nullable=False, server_default=sa.false()),
    )
    op.add_column(
        'media',
        sa.Column('is_bumper', sa.Boolean(), nullable=False, server_default=sa.false()),
    )


def downgrade() -> None:
    op.drop_column('media', 'is_bumper')
    op.drop_column('media_roots', 'is_bumper_root')
