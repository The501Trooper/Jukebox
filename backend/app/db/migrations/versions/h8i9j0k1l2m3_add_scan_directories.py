"""add scan_directories table for fast-scan folder-level skip

Revision ID: h8i9j0k1l2m3
Revises: g7h8i9j0k1l2
Create Date: 2026-06-27 00:00:00.000000

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa

revision: str = 'h8i9j0k1l2m3'
down_revision: Union[str, None] = 'g7h8i9j0k1l2'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table('scan_directories',
    sa.Column('id', sa.Integer(), nullable=False),
    sa.Column('media_root_id', sa.Integer(), nullable=False),
    sa.Column('relative_path', sa.String(length=1024), nullable=False),
    sa.Column('entry_count', sa.Integer(), nullable=False),
    sa.Column('dir_mtime', sa.DateTime(), nullable=False),
    sa.Column('last_scanned_at', sa.DateTime(), server_default=sa.text('(CURRENT_TIMESTAMP)'), nullable=False),
    sa.ForeignKeyConstraint(['media_root_id'], ['media_roots.id'], ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('id'),
    sa.UniqueConstraint('media_root_id', 'relative_path', name='uq_scan_directories_root_path')
    )
    with op.batch_alter_table('scan_directories', schema=None) as batch_op:
        batch_op.create_index(batch_op.f('ix_scan_directories_media_root_id'), ['media_root_id'], unique=False)


def downgrade() -> None:
    with op.batch_alter_table('scan_directories', schema=None) as batch_op:
        batch_op.drop_index(batch_op.f('ix_scan_directories_media_root_id'))

    op.drop_table('scan_directories')
