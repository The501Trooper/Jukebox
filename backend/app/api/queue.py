from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, Field
from sqlalchemy import or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.dependencies import get_optional_user, require_role
from app.auth.rate_limit import check_guest_queue_limit, guest_queue_allowance
from app.db.models import Artist, Media, QueueItem, QueueStatus, User
from app.db.session import get_db
from app.services import queue_manager
from app.services.ffmpeg_player import ffmpeg_player
from app.ws.state import manager as ws_manager

_KIOSK_USERNAME = "kiosk"

router = APIRouter(prefix="/api/queue", tags=["queue"])


# ---------------------------------------------------------------------------
# Schemas
# ---------------------------------------------------------------------------

class QueueItemResponse(BaseModel):
    id: int
    media_id: int
    sort_order: float
    status: QueueStatus

    model_config = {"from_attributes": True}


class QueueItemDetail(BaseModel):
    """Enriched queue item returned by GET /api/queue — includes media metadata."""
    id: int
    media_id: int
    sort_order: float
    status: QueueStatus
    title: str
    artist_name: str | None
    cover_url: str | None
    duration_seconds: float | None
    type: str  # 'audio' or 'video'
    added_by: str | None  # display name of who added this item
    is_missing: bool


class EnqueueRequest(BaseModel):
    media_id: int


class ReorderRequest(BaseModel):
    sort_order: float = Field(..., gt=0)


# ---------------------------------------------------------------------------
# Endpoints
# ---------------------------------------------------------------------------

def _compute_added_by(item: QueueItem, user: User | None) -> str | None:
    if item.enqueue_source == "smart_playlist":
        return "Smart Playlist"
    if user is None:
        return "Guest"
    if user.username == _KIOSK_USERNAME:
        return "Jukebox"
    return user.first_name or user.username


@router.get("", response_model=list[QueueItemDetail])
async def get_queue(db: AsyncSession = Depends(get_db)):
    rows = (await db.execute(
        select(QueueItem, Media, Artist, User)
        .join(Media, QueueItem.media_id == Media.id)
        .outerjoin(Artist, Media.artist_id == Artist.id)
        .outerjoin(User, QueueItem.enqueued_by_user_id == User.id)
        .where(
            QueueItem.status.in_([QueueStatus.PENDING, QueueStatus.PLAYING]),
            # Bumpers are hidden from the visible queue. enqueue_source is
            # nullable for normal items, so a bare `!= "bumper"` would
            # incorrectly drop every NULL-source row (SQL NULL != 'x' is
            # NULL, which is falsy) — must explicitly allow NULL through.
            or_(QueueItem.enqueue_source.is_(None), QueueItem.enqueue_source != queue_manager.BUMPER_SOURCE),
        )
        .order_by(QueueItem.sort_order)
    )).all()

    return [
        QueueItemDetail(
            id=item.id,
            media_id=item.media_id,
            sort_order=item.sort_order,
            status=item.status,
            title=media.title,
            artist_name=artist.name if artist else None,
            cover_url=f"/api/library/media/{media.id}/cover",
            duration_seconds=media.duration_seconds,
            type=media.type.value.lower(),
            added_by=_compute_added_by(item, user),
            is_missing=media.is_missing,
        )
        for item, media, artist, user in rows
    ]


class GuestAllowance(BaseModel):
    limit: int | None
    remaining: int | None


@router.get("/guest-allowance", response_model=GuestAllowance)
async def get_guest_allowance(
    request: Request,
    db: AsyncSession = Depends(get_db),
    current_user: User | None = Depends(get_optional_user),
):
    """How many more songs a Guest can add this hour (null for signed-in users,
    who aren't rate-limited). Reading it doesn't use up a slot."""
    if current_user is not None:
        return GuestAllowance(limit=None, remaining=None)
    limit, remaining = await guest_queue_allowance(request, db)
    return GuestAllowance(limit=limit, remaining=remaining)


@router.post("", response_model=QueueItemResponse, status_code=201)
async def add_to_queue(
    body: EnqueueRequest,
    request: Request,
    db: AsyncSession = Depends(get_db),
    current_user: User | None = Depends(get_optional_user),
):
    media = await db.get(Media, body.media_id)
    if media is None or media.is_bumper:
        raise HTTPException(status_code=404, detail="Media not found")

    # One copy of a song at a time. Checked before the guest limit so a
    # refused duplicate doesn't use up one of a guest's hourly adds.
    already_queued = (await db.execute(
        select(QueueItem.id).where(
            QueueItem.media_id == body.media_id,
            QueueItem.status.in_([QueueStatus.PENDING, QueueStatus.PLAYING]),
        ).limit(1)
    )).scalar_one_or_none()
    if already_queued is not None:
        raise HTTPException(status_code=409, detail="Song is already in the queue")

    # Guests can enqueue but are rate-limited by IP
    if current_user is None:
        await check_guest_queue_limit(request, db)

    item = await queue_manager.enqueue(body.media_id, user_id=current_user.id if current_user else None, session=db)
    await queue_manager.rebalance_bumpers(session=db)
    await ws_manager.broadcast({"event": "queue_updated"})
    return item


@router.patch("/{item_id}", response_model=QueueItemResponse)
async def reorder_item(
    item_id: int,
    body: ReorderRequest,
    db: AsyncSession = Depends(get_db),
    _: User = Depends(require_role("advanced")),
):
    item = await db.get(QueueItem, item_id)
    if item is None:
        raise HTTPException(status_code=404, detail="Queue item not found")
    if item.enqueue_source == queue_manager.BUMPER_SOURCE:
        raise HTTPException(status_code=403, detail="Cannot modify a bumper queue item")
    item = await queue_manager.reorder(db, item_id, body.sort_order)
    await db.commit()
    await db.refresh(item)
    await queue_manager.rebalance_bumpers(session=db)
    await ws_manager.broadcast({"event": "queue_updated"})
    return item


@router.delete("/{item_id}", status_code=204)
async def remove_item(
    item_id: int,
    db: AsyncSession = Depends(get_db),
    _: User = Depends(require_role("advanced")),
):
    item = await db.get(QueueItem, item_id)
    if item is None:
        raise HTTPException(status_code=404, detail="Queue item not found")
    if item.enqueue_source == queue_manager.BUMPER_SOURCE:
        raise HTTPException(status_code=403, detail="Cannot modify a bumper queue item")
    # Removing the playing item (e.g. from a page whose queue was stale) means
    # "don't play this". Without the skip, FFmpeg played on while the queue
    # showed nothing playing.
    current = ffmpeg_player.now_playing
    was_playing = current is not None and current.queue_item_id == item.id
    await db.delete(item)
    await db.commit()
    if was_playing:
        await queue_manager.skip()
    await queue_manager.rebalance_bumpers(session=db)
    await ws_manager.broadcast({"event": "queue_updated"})


@router.delete("", status_code=204)
async def clear_queue(
    db: AsyncSession = Depends(get_db),
    _: User = Depends(require_role("advanced")),
):
    """Remove all pending queue items (does not affect the currently-playing item)."""
    result = await db.execute(
        select(QueueItem).where(QueueItem.status == QueueStatus.PENDING)
    )
    for item in result.scalars().all():
        await db.delete(item)
    await db.commit()
    await queue_manager.rebalance_bumpers(session=db)
    await ws_manager.broadcast({"event": "queue_updated"})
