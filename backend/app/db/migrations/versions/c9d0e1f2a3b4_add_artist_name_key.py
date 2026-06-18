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


def _richness(name: str) -> tuple[int, int]:
    capitals = sum(1 for c in name if c.isupper())
    specials = sum(1 for c in name if not c.isalnum() and not c.isspace())
    return (capitals + specials, capitals)


def upgrade() -> None:
    conn = op.get_bind()

    # --- Step 1: add column if it doesn't already exist (idempotent for retries) ---
    existing_cols = {row[1] for row in conn.execute(sa.text("PRAGMA table_info(artists)")).fetchall()}
    if 'name_key' not in existing_cols:
        with op.batch_alter_table('artists', schema=None) as batch_op:
            batch_op.add_column(sa.Column('name_key', sa.String(length=255), nullable=True))

    # --- Step 2: backfill name_key ---
    rows = conn.execute(sa.text("SELECT id, name FROM artists")).fetchall()
    for row_id, name in rows:
        key = _normalize(name)
        conn.execute(
            sa.text("UPDATE artists SET name_key = :key WHERE id = :id"),
            {"key": key, "id": row_id},
        )

    # --- Step 3: resolve collisions before adding unique index ---
    # Group artists by their normalized key; merge duplicates keeping the richest name.
    from collections import defaultdict
    rows = conn.execute(sa.text("SELECT id, name, name_key FROM artists")).fetchall()
    groups: dict[str, list[tuple[int, str]]] = defaultdict(list)
    for row_id, name, key in rows:
        groups[key or _normalize(name)].append((row_id, name))

    for key, members in groups.items():
        if len(members) < 2:
            continue
        # Sort richest display name first; that row becomes the keeper
        members.sort(key=lambda m: _richness(m[1]), reverse=True)
        keeper_id, keeper_name = members[0]
        # Ensure keeper has the best name set
        conn.execute(sa.text("UPDATE artists SET name = :name WHERE id = :id"),
                     {"name": keeper_name, "id": keeper_id})
        for dup_id, _dup_name in members[1:]:
            # Re-point all FK references to the keeper
            conn.execute(sa.text("UPDATE media SET artist_id = :kid WHERE artist_id = :did"),
                         {"kid": keeper_id, "did": dup_id})
            conn.execute(sa.text("UPDATE albums SET artist_id = :kid WHERE artist_id = :did"),
                         {"kid": keeper_id, "did": dup_id})
            # Also fix any play_history rows that store artist info indirectly via media (no direct FK)
            conn.execute(sa.text("DELETE FROM artists WHERE id = :did"), {"did": dup_id})

    # --- Step 4: add unique index if it doesn't already exist ---
    existing_indexes = {row[1] for row in conn.execute(sa.text("PRAGMA index_list(artists)")).fetchall()}
    if 'ix_artists_name_key' not in existing_indexes:
        with op.batch_alter_table('artists', schema=None) as batch_op:
            batch_op.create_index('ix_artists_name_key', ['name_key'], unique=True)


def downgrade() -> None:
    with op.batch_alter_table('artists', schema=None) as batch_op:
        batch_op.drop_index('ix_artists_name_key')
        batch_op.drop_column('name_key')
