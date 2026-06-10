"""add genre_category to media table

Revision ID: c4d5e6f7a8b9
Revises: b3c4d5e6f7a8
Create Date: 2026-06-09 00:00:00.000000

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa

revision: str = 'c4d5e6f7a8b9'
down_revision: Union[str, None] = 'b3c4d5e6f7a8'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column('media', sa.Column('genre_category', sa.String(length=50), nullable=True))
    op.create_index('ix_media_genre_category', 'media', ['genre_category'])


def downgrade() -> None:
    op.drop_index('ix_media_genre_category', table_name='media')
    op.drop_column('media', 'genre_category')
