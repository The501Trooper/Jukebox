"""
Queue manager — advances the play queue.

The playback loop in main.py drives all state transitions:
  PENDING → PLAYING (when FFmpeg starts the track)
  PLAYING → PLAYED  (when FFmpeg finishes or is skipped)

enqueue() commits to the DB and sets _queue_event to wake the playback loop.
Sort order uses floats: reorder by (a + b) / 2 between neighbours.
Renormalise to 1.0, 2.0, … when any gap falls below 0.0001.
"""
import asyncio
import logging

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models import QueueItem, QueueStatus, Media
from app.db.session import AsyncSessionLocal

logger = logging.getLogger(__name__)

# Playback loop waits on this; enqueue() sets it to wake the loop immediately.
_queue_event: asyncio.Event = asyncio.Event()

_RENORM_THRESHOLD = 0.0001


# ---------------------------------------------------------------------------
# Internal DB helpers
# ---------------------------------------------------------------------------

async def _get_max_sort_order(session: AsyncSession) -> float:
    result = await session.execute(
        select(func.max(QueueItem.sort_order)).where(
            QueueItem.status.in_([QueueStatus.PENDING, QueueStatus.PLAYING])
        )
    )
    val = result.scalar_one_or_none()
    return val if val is not None else 0.0


async def renormalize(session: AsyncSession) -> None:
    """Reassign sort_order to 1.0, 2.0, 3.0 … for all pending+playing items."""
    result = await session.execute(
        select(QueueItem)
        .where(QueueItem.status.in_([QueueStatus.PENDING, QueueStatus.PLAYING]))
        .order_by(QueueItem.sort_order)
    )
    items = result.scalars().all()
    for i, item in enumerate(items, start=1):
        item.sort_order = float(i)
    await session.flush()


async def _needs_renorm(session: AsyncSession) -> bool:
    result = await session.execute(
        select(QueueItem)
        .where(QueueItem.status.in_([QueueStatus.PENDING, QueueStatus.PLAYING]))
        .order_by(QueueItem.sort_order)
    )
    items = result.scalars().all()
    for a, b in zip(items, items[1:]):
        if (b.sort_order - a.sort_order) < _RENORM_THRESHOLD:
            return True
    return False


# ---------------------------------------------------------------------------
# Enqueue
# ---------------------------------------------------------------------------

async def enqueue(
    media_id: int,
    user_id: int | None = None,
    source: str | None = None,
    session: AsyncSession | None = None,
) -> QueueItem:
    """Append a media item to the queue and wake the playback loop.

    Pass ``session`` to reuse an existing (e.g. test-injected) session.
    When omitted, a new session is opened via AsyncSessionLocal.
    """
    async def _do(s: AsyncSession) -> QueueItem:
        max_order = await _get_max_sort_order(s)
        item = QueueItem(
            media_id=media_id,
            sort_order=max_order + 1.0,
            status=QueueStatus.PENDING,
            enqueued_by_user_id=user_id,
            enqueue_source=source,
        )
        s.add(item)
        await s.flush()
        await s.commit()
        await s.refresh(item)
        return item

    if session is not None:
        item = await _do(session)
    else:
        async with AsyncSessionLocal() as s:
            item = await _do(s)

    _queue_event.set()
    return item


# ---------------------------------------------------------------------------
# Reorder
# ---------------------------------------------------------------------------

async def reorder(session: AsyncSession, item_id: int, new_sort_order: float) -> QueueItem:
    """Update sort_order for an item; renormalise if float precision degrades."""
    item = await session.get(QueueItem, item_id)
    if item is None:
        raise ValueError(f"Queue item {item_id} not found")
    item.sort_order = new_sort_order
    await session.flush()
    if await _needs_renorm(session):
        await renormalize(session)
        await session.refresh(item)
    _queue_event.set()
    return item


# ---------------------------------------------------------------------------
# Skip helper (delegates to ffmpeg_player)
# ---------------------------------------------------------------------------

async def skip() -> None:
    from app.services.ffmpeg_player import ffmpeg_player
    await ffmpeg_player.skip()
