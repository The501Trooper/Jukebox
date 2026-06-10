"""add media_files table for multi-path media dedup

Revision ID: a7b8c9d0e1f2
Revises: c4d5e6f7a8b9
Create Date: 2026-06-10 00:00:00.000000

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa

revision: str = 'a7b8c9d0e1f2'
down_revision: Union[str, None] = 'c4d5e6f7a8b9'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table('media_files',
    sa.Column('id', sa.Integer(), nullable=False),
    sa.Column('media_id', sa.Integer(), nullable=False),
    sa.Column('media_root_id', sa.Integer(), nullable=False),
    sa.Column('file_path', sa.String(length=1024), nullable=False),
    sa.Column('is_missing', sa.Boolean(), nullable=False, server_default=sa.text('0')),
    sa.Column('last_scanned_at', sa.DateTime(), server_default=sa.text('(CURRENT_TIMESTAMP)'), nullable=False),
    sa.ForeignKeyConstraint(['media_id'], ['media.id'], ondelete='CASCADE'),
    sa.ForeignKeyConstraint(['media_root_id'], ['media_roots.id'], ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('id')
    )
    with op.batch_alter_table('media_files', schema=None) as batch_op:
        batch_op.create_index(batch_op.f('ix_media_files_media_id'), ['media_id'], unique=False)
        batch_op.create_index(batch_op.f('ix_media_files_media_root_id'), ['media_root_id'], unique=False)
        batch_op.create_index(batch_op.f('ix_media_files_file_path'), ['file_path'], unique=True)

    # Backfill: one media_files row per existing media row
    op.execute(
        "INSERT INTO media_files (media_id, media_root_id, file_path, is_missing, last_scanned_at) "
        "SELECT id, media_root_id, file_path, is_missing, last_scanned_at FROM media"
    )

    with op.batch_alter_table('media', schema=None) as batch_op:
        batch_op.drop_index(batch_op.f('ix_media_file_path'))
        batch_op.drop_index(batch_op.f('ix_media_media_root_id'))
        batch_op.drop_column('file_path')
        batch_op.drop_column('media_root_id')


def downgrade() -> None:
    with op.batch_alter_table('media', schema=None) as batch_op:
        batch_op.add_column(sa.Column('media_root_id', sa.Integer(), nullable=True))
        batch_op.add_column(sa.Column('file_path', sa.String(length=1024), nullable=True))

    # Backfill from the first media_files row per media
    op.execute(
        "UPDATE media SET "
        "media_root_id = (SELECT media_root_id FROM media_files WHERE media_files.media_id = media.id ORDER BY media_files.id LIMIT 1), "
        "file_path = (SELECT file_path FROM media_files WHERE media_files.media_id = media.id ORDER BY media_files.id LIMIT 1)"
    )

    with op.batch_alter_table('media', schema=None) as batch_op:
        batch_op.alter_column('media_root_id', existing_type=sa.Integer(), nullable=False)
        batch_op.alter_column('file_path', existing_type=sa.String(length=1024), nullable=False)
        batch_op.create_index(batch_op.f('ix_media_media_root_id'), ['media_root_id'], unique=False)
        batch_op.create_index(batch_op.f('ix_media_file_path'), ['file_path'], unique=True)
        batch_op.create_foreign_key('fk_media_media_root_id', 'media_roots', ['media_root_id'], ['id'], ondelete='CASCADE')

    with op.batch_alter_table('media_files', schema=None) as batch_op:
        batch_op.drop_index(batch_op.f('ix_media_files_file_path'))
        batch_op.drop_index(batch_op.f('ix_media_files_media_root_id'))
        batch_op.drop_index(batch_op.f('ix_media_files_media_id'))

    op.drop_table('media_files')
