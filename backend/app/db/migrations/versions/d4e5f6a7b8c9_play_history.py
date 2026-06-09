"""add play_history table and enqueued_by_user_id to queue

Revision ID: d4e5f6a7b8c9
Revises: c3d4e5f6a7b8
Create Date: 2026-06-07 00:00:00.000000

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


revision: str = 'd4e5f6a7b8c9'
down_revision: Union[str, None] = 'c3d4e5f6a7b8'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    # Add enqueued_by_user_id to queue table
    # Note: SQLite doesn't enforce FKs at the column level in batch mode;
    # we declare the column as plain Integer and rely on app-level integrity.
    with op.batch_alter_table('queue') as batch_op:
        batch_op.add_column(sa.Column('enqueued_by_user_id', sa.Integer(), nullable=True))
        batch_op.create_index('ix_queue_enqueued_by_user_id', ['enqueued_by_user_id'])

    # Create play_history table
    op.create_table(
        'play_history',
        sa.Column('id', sa.Integer(), nullable=False),
        sa.Column('media_id', sa.Integer(), nullable=False),
        sa.Column('user_id', sa.Integer(), nullable=True),
        sa.Column('played_at', sa.DateTime(), nullable=False, server_default=sa.func.now()),
        sa.Column('completed', sa.Boolean(), nullable=False, server_default=sa.false()),
        sa.Column('play_duration_seconds', sa.Float(), nullable=True),
        sa.PrimaryKeyConstraint('id'),
    )
    op.create_index('ix_play_history_media_id', 'play_history', ['media_id'])
    op.create_index('ix_play_history_user_id', 'play_history', ['user_id'])
    op.create_index('ix_play_history_played_at', 'play_history', ['played_at'])


def downgrade() -> None:
    op.drop_table('play_history')
    with op.batch_alter_table('queue') as batch_op:
        batch_op.drop_index('ix_queue_enqueued_by_user_id')
        batch_op.drop_column('enqueued_by_user_id')
