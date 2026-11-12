import logging
from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.dependencies import require_role
from app.db.models import Album, Artist, Media, User
from app.db.session import get_db
from app.services.ffmpeg_player import ffmpeg_player
from app.services import queue_manager
from app.ws.state import manager as ws_manager

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/api", tags=["playback"])


@router.get("/now-playing")
async def now_playing(db: AsyncSession = Depends(get_db)):
    """Return the currently-playing media item, or null if nothing is playing.

    The player, not the queue table, says what's playing: a PLAYING row can
    outlive its track (a lost write), and the playing row can be deleted while
    FFmpeg runs. Clients that were told "playing" from a stale row loaded an
    old playlist as if it were live.
    """
    track = ffmpeg_player.now_playing
    if track is None:
        return None
    row = (await db.execute(
        select(Media, Album, Artist)
        .outerjoin(Album, Media.album_id == Album.id)
        .outerjoin(Artist, Media.artist_id == Artist.id)
        .where(Media.id == track.media_id)
    )).one_or_none()
    if row is None:
        return None
    media, album, artist = row
    position = ffmpeg_player.get_position() or 0.0
    return {
        "media_id": media.id,
        "title": media.title,
        "artist_name": artist.name if artist else None,
        "type": media.type.value.lower(),
        "duration_seconds": media.duration_seconds,
        "cover_url": f"/api/library/media/{media.id}/cover",
        "album_title": album.title if album else None,
        "is_bumper": media.is_bumper,
        "paused": ffmpeg_player.holding_pause,
        "position": round(position, 1),
    }


class VolumeRequest(BaseModel):
    level: float = Field(..., ge=0, le=100, description="Volume level 0–100")


@router.post("/playback/skip", status_code=204)
async def skip(_: User = Depends(require_role("advanced"))):
    """Skip to the next queued track."""
    await queue_manager.skip()
    await ws_manager.broadcast({"event": "queue_updated"})


@router.post("/playback/pause", status_code=204)
async def pause(_: User = Depends(require_role("advanced"))):
    """Suspend the FFmpeg subprocess (SIGSTOP) and notify clients to pause locally."""
    ffmpeg_player.paused = True
    logger.info("Broadcasting playback_paused event")
    await ws_manager.broadcast({"event": "playback_paused"})
    logger.info("playback_paused event sent")


@router.post("/playback/resume", status_code=204)
async def resume(_: User = Depends(require_role("advanced"))):
    """Restart the FFmpeg subprocess seeked to the paused position and notify
    clients to resume locally. (Not a plain SIGCONT — see ffmpeg_player.py.)"""
    ffmpeg_player.paused = False
    logger.info("Broadcasting playback_resumed event")
    await ws_manager.broadcast({"event": "playback_resumed"})
    logger.info("playback_resumed event sent")


@router.post("/playback/volume", status_code=204)
async def set_volume(body: VolumeRequest, _: User = Depends(require_role("advanced"))):
    """Broadcast volume change to all clients for immediate local effect."""
    await ws_manager.broadcast({"event": "volume_changed", "level": body.level})
