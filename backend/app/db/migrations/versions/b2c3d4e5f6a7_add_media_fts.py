"""add media_fts FTS5 table

Revision ID: b2c3d4e5f6a7
Revises: a1b2c3d4e5f6
Create Date: 2026-06-06 00:00:00.000000

"""
from typing import Sequence, Union

from alembic import op


revision: str = 'b2c3d4e5f6a7'
down_revision: Union[str, None] = 'a1b2c3d4e5f6'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.execute("""
        CREATE VIRTUAL TABLE IF NOT EXISTS media_fts
        USING fts5(
            media_id UNINDEXED,
            title,
            artist_name,
            album_title,
            tokenize='unicode61'
        )
    """)
    # Populate from existing media data
    op.execute("""
        INSERT INTO media_fts (media_id, title, artist_name, album_title)
        SELECT m.id,
               m.title,
               COALESCE(a.name, ''),
               COALESCE(al.title, '')
        FROM media m
        LEFT JOIN artists a  ON a.id  = m.artist_id
        LEFT JOIN albums  al ON al.id = m.album_id
    """)


def downgrade() -> None:
    op.execute("DROP TABLE IF EXISTS media_fts")
