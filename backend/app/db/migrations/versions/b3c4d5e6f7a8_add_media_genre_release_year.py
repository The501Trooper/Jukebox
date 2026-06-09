"""add media genre and release_year

Revision ID: b3c4d5e6f7a8
Revises: a2b3c4d5e6f7
Create Date: 2026-06-09 00:00:00.000000
"""
from typing import Union

import sqlalchemy as sa
from alembic import op

revision: str = 'b3c4d5e6f7a8'
down_revision: Union[str, None] = 'a2b3c4d5e6f7'
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column('media', sa.Column('release_year', sa.Integer(), nullable=True))
    op.add_column('media', sa.Column('genre', sa.String(128), nullable=True))


def downgrade() -> None:
    op.drop_column('media', 'genre')
    op.drop_column('media', 'release_year')
