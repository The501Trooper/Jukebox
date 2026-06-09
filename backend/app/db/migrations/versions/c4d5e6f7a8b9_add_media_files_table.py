"""add media_files table for multi-path deduplication

Revision ID: c4d5e6f7a8b9
Revises: a2b3c4d5e6f7
Create Date: 2026-06-09 00:00:00.000000
"""
from typing import Union

import sqlalchemy as sa
from alembic import op

revision: str = 'c4d5e6f7a8b9'
down_revision: Union[str, None] = 'a2b3c4d5e6f7'
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        'media_files',
        sa.Column('id', sa.Integer(), primary_key=True),
        sa.Column('media_id', sa.Integer(), sa.ForeignKey('media.id', ondelete='CASCADE'), nullable=False, index=True),
        sa.Column('media_root_id', sa.Integer(), sa.ForeignKey('media_roots.id', ondelete='CASCADE'), nullable=False, index=True),
        sa.Column('file_path', sa.String(1024), nullable=False, unique=True, index=True),
        sa.Column('is_missing', sa.Boolean(), nullable=False, server_default='0'),
        sa.Column('last_scanned_at', sa.DateTime(), nullable=False, server_default=sa.text('CURRENT_TIMESTAMP')),
    )

    # Migrate existing media rows into media_files (one row per media row)
    op.execute(
        """
        INSERT INTO media_files (media_id, media_root_id, file_path, is_missing, last_scanned_at)
        SELECT id, media_root_id, file_path, is_missing, last_scanned_at
        FROM media
        """
    )


def downgrade() -> None:
    op.drop_table('media_files')
