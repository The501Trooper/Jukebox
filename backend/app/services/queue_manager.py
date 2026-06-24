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
import random
from datetime import datetime

from sqlalchemy import delete, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models import MediaRoot, PlayHistory, QueueItem, QueueStatus, Media
from app.db.session import AsyncSessionLocal

logger = logging.getLogger(__name__)

# Playback loop waits on this; enqueue() sets it to wake the loop immediately.
_queue_event: asyncio.Event = asyncio.Event()

_RENORM_THRESHOLD = 0.0001

BUMPER_SOURCE = "bumper"
MIN_BUMPER_DURATION_SECONDS = 10.0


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


# ---------------------------------------------------------------------------
# Bumper rebalancing
#
# Bumpers are ordinary PENDING QueueItems (enqueue_source="bumper") inserted
# every `bumper_interval_songs` real items. This function is the *only* code
# path that creates or removes bumper queue rows — the playback loop in
# main.py has zero awareness of bumpers and needs none, since it just pulls
# "next PENDING item by sort_order" regardless of what it is.
#
# Deliberately defensive: every code path is wrapped so a failure here can
# never block or corrupt a caller's real song-queue operation.
# ---------------------------------------------------------------------------

async def _eligible_bumper_media_ids(session: AsyncSession) -> list[int]:
    result = await session.execute(
        select(Media.id).where(
            Media.is_bumper == True,  # noqa: E712
            Media.is_missing == False,  # noqa: E712
            Media.duration_seconds.is_not(None),
            Media.duration_seconds > MIN_BUMPER_DURATION_SECONDS,
        )
    )
    return list(result.scalars().all())


async def _bumper_play_stats(session: AsyncSession, media_ids: list[int]) -> dict[int, tuple[int, datetime | None]]:
    """Return {media_id: (play_count, last_played_at)} for each id, defaulting
    to (0, None) for clips with no PlayHistory rows at all."""
    stats: dict[int, tuple[int, datetime | None]] = {mid: (0, None) for mid in media_ids}
    if not media_ids:
        return stats
    rows = (await session.execute(
        select(PlayHistory.media_id, func.count(PlayHistory.id), func.max(PlayHistory.played_at))
        .where(PlayHistory.media_id.in_(media_ids))
        .group_by(PlayHistory.media_id)
    )).all()
    for media_id, count, last_played_at in rows:
        stats[media_id] = (count, last_played_at)
    return stats


class _BumperPicker:
    """Picks the least-played eligible bumper for each queue slot.

    Ties (lowest play count) are broken by the oldest `last_played_at`
    (never-played clips sort first); any remaining tie is broken randomly —
    there's no clear winner, so true random is exactly right there.

    Selections within a single picker instance are tracked with a virtual
    play count so that filling several slots in one rebalance pass spreads
    across different clips instead of repeatedly picking the same
    "currently least-played" clip before any of them have actually played.
    """

    def __init__(self, stats: dict[int, tuple[int, datetime | None]]):
        self._counts = {mid: count for mid, (count, _) in stats.items()}
        self._last_played = {mid: last for mid, (_, last) in stats.items()}

    def pick(self) -> int:
        min_count = min(self._counts.values())
        candidates = [mid for mid, count in self._counts.items() if count == min_count]
        if len(candidates) > 1:
            def sort_key(mid: int):
                last = self._last_played[mid]
                return (0,) if last is None else (1, last)
            best_key = min(sort_key(mid) for mid in candidates)
            candidates = [mid for mid in candidates if sort_key(mid) == best_key]
        chosen = random.choice(candidates)
        self._counts[chosen] += 1
        return chosen


async def rebalance_bumpers(session: AsyncSession | None = None) -> None:
    """Re-stripe bumper queue items through the current PENDING song queue.

    Pass ``session`` to reuse an existing (e.g. request-scoped or test)
    session, matching ``enqueue()``'s pattern — otherwise a new session is
    opened via AsyncSessionLocal (used by background tasks like scans).

    Never raises — any failure is logged and the existing song queue is left
    untouched, since bumpers are a pure addition on top of the real queue and
    must never be load-bearing for playback ("treat songs with priority if
    issues arise").
    """
    try:
        if session is not None:
            await _rebalance_bumpers_inner(session)
        else:
            async with AsyncSessionLocal() as s:
                await _rebalance_bumpers_inner(s)
    except Exception:
        logger.exception("rebalance_bumpers failed; leaving queue as-is")


async def _rebalance_bumpers_inner(session: AsyncSession) -> None:
    from app.services.app_config import get_config_value

    # Always start from a clean slate: remove every PENDING bumper row.
    # PLAYING/PLAYED rows (real or bumper) are never touched.
    await session.execute(
        delete(QueueItem).where(
            QueueItem.status == QueueStatus.PENDING,
            QueueItem.enqueue_source == BUMPER_SOURCE,
        )
    )
    await session.flush()

    bumpers_enabled = (await get_config_value(session, "bumpers_enabled")) == "true"
    if not bumpers_enabled:
        await session.commit()
        return

    try:
        interval = max(1, int(await get_config_value(session, "bumper_interval_songs")))
    except (TypeError, ValueError):
        interval = 5

    has_bumper_root = (await session.execute(
        select(MediaRoot.id).where(
            MediaRoot.is_bumper_root == True,  # noqa: E712
            MediaRoot.enabled == True,  # noqa: E712
        )
    )).first()
    if not has_bumper_root:
        await session.commit()
        return

    eligible_ids = await _eligible_bumper_media_ids(session)
    if not eligible_ids:
        await session.commit()
        return

    songs = (await session.execute(
        select(QueueItem)
        .where(QueueItem.status == QueueStatus.PENDING)
        .order_by(QueueItem.sort_order)
    )).scalars().all()
    if not songs:
        await session.commit()
        return

    picker = _BumperPicker(await _bumper_play_stats(session, eligible_ids))

    count_since_bumper = 0
    for i, song in enumerate(songs):
        count_since_bumper += 1
        if count_since_bumper < interval:
            continue
        count_since_bumper = 0

        next_song = songs[i + 1] if i + 1 < len(songs) else None
        lower = song.sort_order
        upper = next_song.sort_order if next_song else lower + 1.0
        session.add(
            QueueItem(
                media_id=picker.pick(),
                sort_order=(lower + upper) / 2.0,
                status=QueueStatus.PENDING,
                enqueued_by_user_id=None,
                enqueue_source=BUMPER_SOURCE,
            )
        )

    await session.flush()
    if await _needs_renorm(session):
        await renormalize(session)
    await session.commit()
    _queue_event.set()
