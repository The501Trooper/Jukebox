import random

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.dependencies import require_role
from app.db.models import Artist, Media, Playlist, PlaylistItem, User
from app.db.session import get_db
from app.services import queue_manager
from app.ws.state import manager as ws_manager

router = APIRouter(prefix="/api/playlists", tags=["playlists"])

_VALID_COUNTS = {5, 10, 15, 25, 50}


# ---------------------------------------------------------------------------
# Schemas
# ---------------------------------------------------------------------------

class PlaylistMeta(BaseModel):
    id: int
    name: str
    track_count: int
    updated_at: str


class PlaylistItemDetail(BaseModel):
    item_id: int
    media_id: int
    title: str
    artist_name: str | None
    cover_url: str
    duration_seconds: float | None
    type: str
    sort_order: float


class PlaylistDetail(BaseModel):
    id: int
    name: str
    items: list[PlaylistItemDetail]


class CreatePlaylistRequest(BaseModel):
    name: str = Field(..., min_length=1, max_length=255)


class RenamePlaylistRequest(BaseModel):
    name: str = Field(..., min_length=1, max_length=255)


class AddItemRequest(BaseModel):
    media_id: int


class ReorderItemRequest(BaseModel):
    sort_order: float = Field(..., gt=0)


class EnqueuePlaylistRequest(BaseModel):
    count: int | None = None  # None means "all"
    shuffle: bool = False


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------

async def _get_playlist_or_404(db: AsyncSession, playlist_id: int) -> Playlist:
    playlist = await db.get(Playlist, playlist_id)
    if playlist is None:
        raise HTTPException(404, "Playlist not found")
    return playlist


async def _ordered_items_with_media(db: AsyncSession, playlist_id: int) -> list[tuple]:
    return (await db.execute(
        select(PlaylistItem, Media, Artist)
        .join(Media, PlaylistItem.media_id == Media.id)
        .outerjoin(Artist, Media.artist_id == Artist.id)
        .where(PlaylistItem.playlist_id == playlist_id)
        .order_by(PlaylistItem.sort_order)
    )).all()


def _to_item_detail(item: PlaylistItem, media: Media, artist: Artist | None) -> PlaylistItemDetail:
    return PlaylistItemDetail(
        item_id=item.id,
        media_id=media.id,
        title=media.title,
        artist_name=artist.name if artist else None,
        cover_url=f"/api/library/media/{media.id}/cover",
        duration_seconds=media.duration_seconds,
        type=media.type.value.lower(),
        sort_order=item.sort_order,
    )


# ---------------------------------------------------------------------------
# Playlist CRUD
# ---------------------------------------------------------------------------

@router.get("", response_model=list[PlaylistMeta])
async def list_playlists(
    db: AsyncSession = Depends(get_db),
    _: User = Depends(require_role("advanced")),
):
    subq = (
        select(PlaylistItem.playlist_id, func.count(PlaylistItem.id).label("track_count"))
        .group_by(PlaylistItem.playlist_id)
        .subquery()
    )
    rows = (await db.execute(
        select(Playlist, subq.c.track_count)
        .outerjoin(subq, Playlist.id == subq.c.playlist_id)
        .order_by(Playlist.updated_at.desc())
    )).all()
    return [
        PlaylistMeta(
            id=p.id,
            name=p.name,
            track_count=track_count or 0,
            updated_at=p.updated_at.isoformat(),
        )
        for p, track_count in rows
    ]


@router.post("", status_code=201)
async def create_playlist(
    body: CreatePlaylistRequest,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(require_role("admin")),
):
    playlist = Playlist(name=body.name, created_by_user_id=current_user.id)
    db.add(playlist)
    await db.commit()
    await db.refresh(playlist)
    return {"id": playlist.id}


@router.get("/{playlist_id}", response_model=PlaylistDetail)
async def get_playlist(
    playlist_id: int,
    db: AsyncSession = Depends(get_db),
    _: User = Depends(require_role("advanced")),
):
    playlist = await _get_playlist_or_404(db, playlist_id)
    rows = await _ordered_items_with_media(db, playlist_id)
    return PlaylistDetail(
        id=playlist.id,
        name=playlist.name,
        items=[_to_item_detail(item, media, artist) for item, media, artist in rows],
    )


@router.patch("/{playlist_id}", response_model=PlaylistMeta)
async def rename_playlist(
    playlist_id: int,
    body: RenamePlaylistRequest,
    db: AsyncSession = Depends(get_db),
    _: User = Depends(require_role("admin")),
):
    playlist = await _get_playlist_or_404(db, playlist_id)
    playlist.name = body.name
    await db.commit()
    await db.refresh(playlist)
    count = (await db.execute(
        select(func.count(PlaylistItem.id)).where(PlaylistItem.playlist_id == playlist_id)
    )).scalar_one()
    return PlaylistMeta(id=playlist.id, name=playlist.name, track_count=count, updated_at=playlist.updated_at.isoformat())


@router.delete("/{playlist_id}", status_code=204)
async def delete_playlist(
    playlist_id: int,
    db: AsyncSession = Depends(get_db),
    _: User = Depends(require_role("admin")),
):
    playlist = await _get_playlist_or_404(db, playlist_id)
    await db.delete(playlist)
    await db.commit()


# ---------------------------------------------------------------------------
# Playlist items
# ---------------------------------------------------------------------------

@router.post("/{playlist_id}/items", response_model=PlaylistItemDetail, status_code=201)
async def add_playlist_item(
    playlist_id: int,
    body: AddItemRequest,
    db: AsyncSession = Depends(get_db),
    _: User = Depends(require_role("admin")),
):
    playlist = await _get_playlist_or_404(db, playlist_id)
    media = await db.get(Media, body.media_id)
    if media is None or media.is_bumper:
        raise HTTPException(404, "Media not found")

    existing = (await db.execute(
        select(PlaylistItem).where(
            PlaylistItem.playlist_id == playlist_id, PlaylistItem.media_id == body.media_id
        )
    )).scalar_one_or_none()
    if existing is not None:
        raise HTTPException(409, "Track already in this playlist")

    max_order = (await db.execute(
        select(func.max(PlaylistItem.sort_order)).where(PlaylistItem.playlist_id == playlist_id)
    )).scalar_one_or_none() or 0.0

    item = PlaylistItem(playlist_id=playlist_id, media_id=body.media_id, sort_order=max_order + 1.0)
    db.add(item)
    playlist.updated_at = func.now()
    await db.commit()
    await db.refresh(item)

    artist = await db.get(Artist, media.artist_id) if media.artist_id else None
    return _to_item_detail(item, media, artist)


@router.patch("/{playlist_id}/items/{item_id}", response_model=PlaylistItemDetail)
async def reorder_playlist_item(
    playlist_id: int,
    item_id: int,
    body: ReorderItemRequest,
    db: AsyncSession = Depends(get_db),
    _: User = Depends(require_role("admin")),
):
    item = await db.get(PlaylistItem, item_id)
    if item is None or item.playlist_id != playlist_id:
        raise HTTPException(404, "Playlist item not found")
    item.sort_order = body.sort_order

    playlist = await _get_playlist_or_404(db, playlist_id)
    playlist.updated_at = func.now()
    await db.commit()
    await db.refresh(item)

    media = await db.get(Media, item.media_id)
    artist = await db.get(Artist, media.artist_id) if media.artist_id else None
    return _to_item_detail(item, media, artist)


@router.delete("/{playlist_id}/items/{item_id}", status_code=204)
async def remove_playlist_item(
    playlist_id: int,
    item_id: int,
    db: AsyncSession = Depends(get_db),
    _: User = Depends(require_role("admin")),
):
    item = await db.get(PlaylistItem, item_id)
    if item is None or item.playlist_id != playlist_id:
        raise HTTPException(404, "Playlist item not found")
    await db.delete(item)

    playlist = await _get_playlist_or_404(db, playlist_id)
    playlist.updated_at = func.now()
    await db.commit()


# ---------------------------------------------------------------------------
# Preview / Enqueue (mirrors smart-playlist flow in history.py)
# ---------------------------------------------------------------------------

@router.get("/{playlist_id}/preview", response_model=list[PlaylistItemDetail])
async def preview_playlist(
    playlist_id: int,
    count: int | None = Query(None),
    shuffle: bool = Query(False),
    db: AsyncSession = Depends(get_db),
    _: User = Depends(require_role("advanced")),
):
    if count is not None and count not in _VALID_COUNTS:
        raise HTTPException(422, f"count must be one of {sorted(_VALID_COUNTS)} or omitted for all")

    await _get_playlist_or_404(db, playlist_id)
    rows = await _ordered_items_with_media(db, playlist_id)
    details = [_to_item_detail(item, media, artist) for item, media, artist in rows]

    if shuffle:
        random.shuffle(details)
    if count is not None:
        details = details[:count]
    return details


@router.post("/{playlist_id}/enqueue")
async def enqueue_playlist(
    playlist_id: int,
    body: EnqueuePlaylistRequest,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(require_role("advanced")),
):
    if body.count is not None and body.count not in _VALID_COUNTS:
        raise HTTPException(422, f"count must be one of {sorted(_VALID_COUNTS)} or omitted for all")

    await _get_playlist_or_404(db, playlist_id)
    rows = await _ordered_items_with_media(db, playlist_id)
    media_ids = [media.id for _, media, _ in rows]

    if body.shuffle:
        random.shuffle(media_ids)
    if body.count is not None:
        media_ids = media_ids[:body.count]

    for media_id in media_ids:
        await queue_manager.enqueue(media_id, user_id=current_user.id, source="playlist")

    await queue_manager.rebalance_bumpers(session=db)
    await ws_manager.broadcast({"event": "queue_updated"})
    return {"enqueued": len(media_ids)}
