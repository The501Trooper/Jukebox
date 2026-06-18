"""add name_key to artists for case/special-char deduplication

Revision ID: c9d0e1f2a3b4
Revises: b8c9d0e1f2a3
Create Date: 2026-06-18 00:00:00.000000

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


revision: str = 'c9d0e1f2a3b4'
down_revision: Union[str, None] = 'b8c9d0e1f2a3'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def _normalize(name: str) -> str:
    import re
    key = name.lower()
    key = re.sub(r"[^a-z0-9]", " ", key)
    key = re.sub(r"\s+", " ", key).strip()
    return key


def upgrade() -> None:
    with op.batch_alter_table('artists', schema=None) as batch_op:
        batch_op.add_column(sa.Column('name_key', sa.String(length=255), nullable=True))

    # Backfill name_key for all existing rows
    conn = op.get_bind()
    rows = conn.execute(sa.text("SELECT id, name FROM artists")).fetchall()
    for row_id, name in rows:
        key = _normalize(name)
        conn.execute(
            sa.text("UPDATE artists SET name_key = :key WHERE id = :id"),
            {"key": key, "id": row_id},
        )

    with op.batch_alter_table('artists', schema=None) as batch_op:
        batch_op.create_index('ix_artists_name_key', ['name_key'], unique=True)


def downgrade() -> None:
    with op.batch_alter_table('artists', schema=None) as batch_op:
        batch_op.drop_index('ix_artists_name_key')
        batch_op.drop_column('name_key')
