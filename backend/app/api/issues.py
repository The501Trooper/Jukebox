from datetime import datetime, timezone
from pathlib import Path

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.dependencies import require_role
from app.db.models import Album, Artist, Media, MediaFile, User
from app.db.session import get_db
from app.services import queue_manager
from app.services import scanner as scanner_service
from app.services.ffmpeg_player import ffmpeg_player
from app.ws.state import manager as ws_manager

router = APIRouter(tags=["issues"])


@router.post("/api/media/{media_id}/report-issue", status_code=204)
async def report_issue(media_id: int, db: AsyncSession = Depends(get_db), _: User = Depends(require_role("basic"))):
    """Flag the active file for a media item as problematic.

    The file is excluded from future playback/listings (via
    Media.is_missing recomputation). If this media item is currently
    playing, the queue skips to the next item.
    """
    media_obj = await db.get(Media, media_id)
    if media_obj is None:
        raise HTTPException(status_code=404, detail="Media not found")

    media_file = (await db.execute(
        select(MediaFile)
        .where(
            MediaFile.media_id == media_id,
            MediaFile.is_missing == False,  # noqa: E712
            MediaFile.has_issue == False,  # noqa: E712
        )
        .order_by(MediaFile.media_root_id)
        .limit(1)
    )).scalar_one_or_none()
    if media_file is None:
        raise HTTPException(status_code=404, detail="No active file found for this media item")

    media_file.has_issue = True
    media_file.issue_reported_at = datetime.now(timezone.utc)
    await scanner_service._recompute_missing(db, media_id)
    await db.commit()

    now_playing = ffmpeg_player.now_playing
    if now_playing is not None and now_playing.media_id == media_id:
        await queue_manager.skip()

    await ws_manager.broadcast({"event": "queue_updated"})


@router.get("/api/admin/problem-files")
async def list_problem_files(db: AsyncSession = Depends(get_db), _: User = Depends(require_role("admin"))):
    """List all media files currently flagged as problematic.

    A flagged file can outlive its Media row (older purges deleted the row and
    left the file behind), so it's listed by filename rather than hidden.
    """
    rows = (await db.execute(
        select(MediaFile, Media, Artist, Album)
        .outerjoin(Media, MediaFile.media_id == Media.id)
        .outerjoin(Artist, Media.artist_id == Artist.id)
        .outerjoin(Album, Media.album_id == Album.id)
        .where(MediaFile.has_issue == True)  # noqa: E712
        .order_by(MediaFile.issue_reported_at.desc())
    )).all()

    return [
        {
            "media_file_id": media_file.id,
            "media_id": media_file.media_id,
            "file_path": media_file.file_path,
            "title": media.title if media else Path(media_file.file_path).stem,
            "artist_name": artist.name if artist else None,
            "album_title": album.title if album else None,
            "type": media.type.value.lower() if media else None,
            "reported_at": media_file.issue_reported_at,
        }
        for media_file, media, artist, album in rows
    ]


@router.delete("/api/admin/problem-files/{media_file_id}", status_code=204)
async def clear_problem_file(media_file_id: int, db: AsyncSession = Depends(get_db), _: User = Depends(require_role("admin"))):
    """Remove the problem flag from a media file."""
    media_file = await db.get(MediaFile, media_file_id)
    if media_file is None:
        raise HTTPException(status_code=404, detail="Media file not found")

    # With no Media row left, drop the file row so the next scan re-adds the
    # file; the scanner skips any existing row whose Media row is gone.
    if await db.get(Media, media_file.media_id) is None:
        await db.delete(media_file)
        await db.commit()
        return

    media_file.has_issue = False
    media_file.issue_reported_at = None
    await scanner_service._recompute_missing(db, media_file.media_id)
    await db.commit()
