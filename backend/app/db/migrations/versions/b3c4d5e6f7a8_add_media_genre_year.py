"""add genre and year to media table

Revision ID: b3c4d5e6f7a8
Revises: a2b3c4d5e6f7
Create Date: 2026-06-09 00:00:00.000000

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa

revision: str = 'b3c4d5e6f7a8'
down_revision: Union[str, None] = 'a2b3c4d5e6f7'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column('media', sa.Column('genre', sa.String(length=255), nullable=True))
    op.add_column('media', sa.Column('year', sa.Integer(), nullable=True))


def downgrade() -> None:
    op.drop_column('media', 'year')
    op.drop_column('media', 'genre')
