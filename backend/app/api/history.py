import random
from datetime import datetime, timedelta, timezone

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel
from sqlalchemy import func, literal, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.dependencies import get_optional_user, require_role
from app.db.models import Album, Artist, Media, MediaType, PlayHistory, User
from app.db.session import get_db
from app.services import queue_manager
from app.ws.state import manager as ws_manager

router = APIRouter(tags=["history"])

_VALID_COUNTS = {5, 10, 15, 25, 50}

# ---------------------------------------------------------------------------
# Per-user history endpoints
# ---------------------------------------------------------------------------

class HistoryEntry(BaseModel):
    media_id: int
    title: str
    artist_name: str | None
    cover_url: str
    play_count: int
    last_played_at: str


@router.get("/api/history/recent", response_model=list[HistoryEntry])
async def recent_history(
    limit: int = Query(20, ge=1, le=100),
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(require_role("basic")),
):
    """Return the current user's most recently played tracks."""
    subq = (
        select(
            PlayHistory.media_id,
            func.max(PlayHistory.played_at).label("last_played_at"),
            func.count(PlayHistory.id).label("play_count"),
        )
        .where(PlayHistory.user_id == current_user.id)
        .group_by(PlayHistory.media_id)
        .subquery()
    )
    rows = (await db.execute(
        select(Media, Artist, subq.c.play_count, subq.c.last_played_at)
        .join(subq, Media.id == subq.c.media_id)
        .outerjoin(Artist, Media.artist_id == Artist.id)
        .order_by(subq.c.last_played_at.desc())
        .limit(limit)
    )).all()
    return [
        HistoryEntry(
            media_id=media.id,
            title=media.title,
            artist_name=artist.name if artist else None,
            cover_url=f"/api/library/media/{media.id}/cover",
            play_count=play_count,
            last_played_at=last_played_at.isoformat() if last_played_at else "",
        )
        for media, artist, play_count, last_played_at in rows
    ]


@router.get("/api/history/top", response_model=list[HistoryEntry])
async def top_history(
    limit: int = Query(20, ge=1, le=100),
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(require_role("basic")),
):
    """Return the current user's most-played tracks ranked by play count."""
    subq = (
        select(
            PlayHistory.media_id,
            func.max(PlayHistory.played_at).label("last_played_at"),
            func.count(PlayHistory.id).label("play_count"),
        )
        .where(PlayHistory.user_id == current_user.id)
        .group_by(PlayHistory.media_id)
        .subquery()
    )
    rows = (await db.execute(
        select(Media, Artist, subq.c.play_count, subq.c.last_played_at)
        .join(subq, Media.id == subq.c.media_id)
        .outerjoin(Artist, Media.artist_id == Artist.id)
        .order_by(subq.c.play_count.desc(), subq.c.last_played_at.desc())
        .limit(limit)
    )).all()
    return [
        HistoryEntry(
            media_id=media.id,
            title=media.title,
            artist_name=artist.name if artist else None,
            cover_url=f"/api/library/media/{media.id}/cover",
            play_count=play_count,
            last_played_at=last_played_at.isoformat() if last_played_at else "",
        )
        for media, artist, play_count, last_played_at in rows
    ]


# ---------------------------------------------------------------------------
# Smart Playlists — jukebox-wide (global) stats
# ---------------------------------------------------------------------------

SMART_PLAYLISTS: dict[str, dict] = {
    "top_songs": {
        "name": "Top Songs",
        "description": "The most played tracks on this jukebox, from most to least played.",
    },
    "rare_gems": {
        "name": "Rare Gems",
        "description": "Songs that have been played here before, but not heard in over 30 days.",
    },
    "unplayed": {
        "name": "Unplayed",
        "description": "Tracks that haven't been played yet, in random order.",
    },
}


class SmartPlaylistMeta(BaseModel):
    id: str
    name: str
    description: str


class SmartPlaylistEntry(BaseModel):
    media_id: int
    title: str
    artist_name: str | None
    cover_url: str
    play_count: int
    last_played_at: str


class EnqueueSmartPlaylistRequest(BaseModel):
    count: int
    shuffle: bool = False


def _media_type_filter(media_type: str) -> list:
    filters = [Media.is_bumper == False]  # noqa: E712
    if media_type == "audio":
        filters.append(Media.type == MediaType.AUDIO)
    elif media_type == "video":
        filters.append(Media.type == MediaType.VIDEO)
    return filters


async def _query_top_songs(db: AsyncSession, count: int, media_type: str = "all") -> list[tuple]:
    """Global: tracks ordered by total play count descending."""
    subq = (
        select(
            PlayHistory.media_id,
            func.max(PlayHistory.played_at).label("last_played_at"),
            func.count(PlayHistory.id).label("play_count"),
        )
        .group_by(PlayHistory.media_id)
        .subquery()
    )
    return (await db.execute(
        select(Media, Artist, subq.c.play_count, subq.c.last_played_at)
        .join(subq, Media.id == subq.c.media_id)
        .outerjoin(Artist, Media.artist_id == Artist.id)
        .where(*_media_type_filter(media_type))
        .order_by(subq.c.play_count.desc(), subq.c.last_played_at.desc())
        .limit(count)
    )).all()


async def _query_rare_gems(db: AsyncSession, count: int, media_type: str = "all") -> list[tuple]:
    """Global: tracks played before but not in the last 30 days, oldest first."""
    cutoff = datetime.now(timezone.utc) - timedelta(days=30)
    subq = (
        select(
            PlayHistory.media_id,
            func.max(PlayHistory.played_at).label("last_played_at"),
            func.count(PlayHistory.id).label("play_count"),
        )
        .group_by(PlayHistory.media_id)
        .having(func.max(PlayHistory.played_at) < cutoff)
        .subquery()
    )
    return (await db.execute(
        select(Media, Artist, subq.c.play_count, subq.c.last_played_at)
        .join(subq, Media.id == subq.c.media_id)
        .outerjoin(Artist, Media.artist_id == Artist.id)
        .where(*_media_type_filter(media_type))
        .order_by(subq.c.last_played_at.asc())
        .limit(count)
    )).all()


async def _query_unplayed(db: AsyncSession, count: int, media_type: str = "all") -> list[tuple]:
    """Global: tracks with no play history at all, in random order."""
    return (await db.execute(
        select(Media, Artist, literal(0).label("play_count"), literal(None).label("last_played_at"))
        .outerjoin(PlayHistory, Media.id == PlayHistory.media_id)
        .outerjoin(Artist, Media.artist_id == Artist.id)
        .where(PlayHistory.media_id.is_(None), *_media_type_filter(media_type))
        .order_by(func.random())
        .limit(count)
    )).all()


_QUERY_MAP = {
    "top_songs": _query_top_songs,
    "rare_gems": _query_rare_gems,
    "unplayed": _query_unplayed,
}


def _rows_to_entries(rows: list[tuple]) -> list[SmartPlaylistEntry]:
    return [
        SmartPlaylistEntry(
            media_id=media.id,
            title=media.title,
            artist_name=artist.name if artist else None,
            cover_url=f"/api/library/media/{media.id}/cover",
            play_count=play_count,
            last_played_at=last_played_at.isoformat() if last_played_at else "",
        )
        for media, artist, play_count, last_played_at in rows
    ]


@router.get("/api/smart-playlists", response_model=list[SmartPlaylistMeta])
async def list_smart_playlists():
    """Return available smart playlists. No auth required."""
    return [
        SmartPlaylistMeta(id=pid, name=meta["name"], description=meta["description"])
        for pid, meta in SMART_PLAYLISTS.items()
    ]


@router.get("/api/smart-playlists/{playlist_id}/preview", response_model=list[SmartPlaylistEntry])
async def preview_smart_playlist(
    playlist_id: str,
    count: int = Query(10),
    type: str = Query("all", pattern="^(audio|video|all)$"),
    db: AsyncSession = Depends(get_db),
    _: User = Depends(require_role("advanced")),
):
    if playlist_id not in SMART_PLAYLISTS:
        raise HTTPException(404, "Smart playlist not found")
    if count not in _VALID_COUNTS:
        raise HTTPException(422, f"count must be one of {sorted(_VALID_COUNTS)}")
    rows = await _QUERY_MAP[playlist_id](db, count, type)
    return _rows_to_entries(rows)


@router.post("/api/smart-playlists/{playlist_id}/enqueue")
async def enqueue_smart_playlist(
    playlist_id: str,
    body: EnqueueSmartPlaylistRequest,
    type: str = Query("all", pattern="^(audio|video|all)$"),
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(require_role("advanced")),
):
    if playlist_id not in SMART_PLAYLISTS:
        raise HTTPException(404, "Smart playlist not found")
    if body.count not in _VALID_COUNTS:
        raise HTTPException(422, f"count must be one of {sorted(_VALID_COUNTS)}")

    rows = await _QUERY_MAP[playlist_id](db, body.count, type)
    media_ids = [media.id for media, *_ in rows]

    if body.shuffle:
        random.shuffle(media_ids)

    for media_id in media_ids:
        await queue_manager.enqueue(media_id, user_id=current_user.id, source="smart_playlist")

    await queue_manager.rebalance_bumpers(session=db)
    await ws_manager.broadcast({"event": "queue_updated"})
    return {"enqueued": len(media_ids)}
