import asyncio
from contextlib import asynccontextmanager
import logging
import os
from pathlib import Path

from fastapi import FastAPI, WebSocket
from sqlalchemy import select
from starlette.websockets import WebSocketDisconnect

from app.api.admin import router as admin_router
from app.api.config import router as config_router
from app.api.auth import router as auth_router
from app.api.history import router as history_router
from app.api.issues import router as issues_router
from app.api.library import router as library_router
from app.api.playback import router as playback_router
from app.api.playlists import router as playlists_router
from app.api.queue import router as queue_router
from app.auth.core import get_or_create_secret_key, hash_pin
from app.db.models import Album, Artist, Media, MediaRoot, PlayHistory, QueueItem, QueueStatus, User, UserRole
from app.db.session import AsyncSessionLocal
from app.services import queue_manager, scanner as scanner_service
from app.services.ffmpeg_player import ffmpeg_player
from app.ws.state import manager as ws_manager

logging.basicConfig(level=logging.INFO, format="%(levelname)s %(name)s: %(message)s")
logger = logging.getLogger(__name__)


# _finish_track retries: a long library scan can hold SQLite's write lock past
# busy_timeout, and a lost write used to leave the row stuck as PLAYING.
FINISH_TRACK_ATTEMPTS = 6
FINISH_TRACK_RETRY_DELAY = 10.0


async def _retire_stale_playing(session, keep_id: int | None = None) -> int:
    """Mark PLAYING rows other than `keep_id` as PLAYED; return how many.

    Only one track plays at a time, so any other PLAYING row is left over from
    a lost write or a restart mid-track. The duplicate check in POST /api/queue
    counts PLAYING rows, so a stale one would also block re-adding that song.
    """
    stale = (await session.execute(
        select(QueueItem).where(QueueItem.status == QueueStatus.PLAYING)
    )).scalars().all()
    count = 0
    for row in stale:
        if row.id != keep_id:
            row.status = QueueStatus.PLAYED
            count += 1
    return count


async def _playback_loop() -> None:
    """Drive FFmpeg for each queued track in order."""
    try:
        async with AsyncSessionLocal() as session:
            if await _retire_stale_playing(session):
                logger.warning("Retired a PLAYING queue row left over from before startup")
                await session.commit()
    except Exception:
        # The first track start retires it too.
        logger.exception("Could not retire stale PLAYING rows at startup")

    while True:
        # Fetch next pending item (with media + album for cover art)
        async with AsyncSessionLocal() as session:
            row = (await session.execute(
                select(QueueItem, Media, Album, Artist)
                .join(Media, QueueItem.media_id == Media.id)
                .outerjoin(Album, Media.album_id == Album.id)
                .outerjoin(Artist, Media.artist_id == Artist.id)
                .where(QueueItem.status == QueueStatus.PENDING)
                .order_by(QueueItem.sort_order)
                .limit(1)
            )).one_or_none()

        if row is None:
            queue_manager._queue_event.clear()
            try:
                await asyncio.wait_for(queue_manager._queue_event.wait(), timeout=1.0)
            except asyncio.TimeoutError:
                pass
            continue

        queue_item, media, album, artist = row

        # Skip queue items whose file has gone missing
        active_file_path: str | None = None
        if media.is_missing:
            logger.warning("Skipping missing media: %s", media.title)
        else:
            async with AsyncSessionLocal() as session:
                active_file_path = await scanner_service.get_active_file_path(session, media.id)
            if active_file_path is None:
                logger.warning("No available file for media: %s", media.title)

        if active_file_path is None:
            async with AsyncSessionLocal() as session:
                item = await session.get(QueueItem, queue_item.id)
                if item is not None:
                    item.status = QueueStatus.PLAYED
                    await session.commit()
            await ws_manager.broadcast({"event": "queue_updated"})
            continue

        # Build full path to cover art (if present)
        cover_art_path = None
        if album and album.cover_art_path:
            from app.config import settings
            cover_art_path = str(Path(settings.covers_dir) / album.cover_art_path)

        # Mark PLAYING
        async with AsyncSessionLocal() as session:
            item = await session.get(QueueItem, queue_item.id)
            if item is None:
                continue  # deleted while we were querying
            item.status = QueueStatus.PLAYING
            if await _retire_stale_playing(session, keep_id=item.id):
                logger.warning("Retired a stale PLAYING queue row")
            await session.commit()

        await ws_manager.broadcast({
            "event": "now_playing_changed",
            "media": {
                "id": media.id,
                "title": media.title,
                "artist_name": artist.name if artist else None,
                "album_title": album.title if album else None,
                "type": media.type.value.lower(),
                "duration_seconds": media.duration_seconds,
                "cover_url": f"/api/library/media/{media.id}/cover",
                "is_bumper": media.is_bumper,
            },
        })
        await ws_manager.broadcast({"event": "queue_updated"})

        # Run FFmpeg (blocks until track ends or is skipped)
        completed = await ffmpeg_player.run_track(
            queue_item_id=queue_item.id,
            media_id=media.id,
            file_path=active_file_path,
            media_type=media.type.value,
            cover_art_path=cover_art_path,
            duration=media.duration_seconds or 0.0,
        )

        play_duration = ffmpeg_player.last_position

        # Fire-and-forget: mark PLAYED + record history without blocking next
        # track start. Retried, because a lost write would leave the row PLAYING.
        async def _finish_track(
            _item_id: int,
            _media_id: int,
            _user_id,
            _completed: bool,
            _play_duration,
        ) -> None:
            for attempt in range(1, FINISH_TRACK_ATTEMPTS + 1):
                try:
                    async with AsyncSessionLocal() as s:
                        it = await s.get(QueueItem, _item_id)
                        if it is not None and it.status == QueueStatus.PLAYING:
                            it.status = QueueStatus.PLAYED
                        s.add(PlayHistory(
                            media_id=_media_id,
                            user_id=_user_id,
                            completed=_completed,
                            play_duration_seconds=round(_play_duration, 1) if _play_duration else None,
                        ))
                        await s.commit()
                    return
                except Exception:
                    if attempt == FINISH_TRACK_ATTEMPTS:
                        logger.exception("Could not record the end of queue item %d", _item_id)
                        return
                    logger.warning(
                        "Recording the end of queue item %d failed (attempt %d), retrying",
                        _item_id, attempt, exc_info=True,
                    )
                    await asyncio.sleep(FINISH_TRACK_RETRY_DELAY)

        # Kiosk plays go to global stats only (user_id=None in history)
        history_user_id = queue_item.enqueued_by_user_id
        if history_user_id is not None and history_user_id == _kiosk_user_id:
            history_user_id = None

        asyncio.create_task(_finish_track(
            queue_item.id, media.id, history_user_id,
            completed, play_duration,
        ))

        # Check whether the queue has a next item — broadcast goes out in the background.
        async def _post_track_broadcast() -> None:
            async with AsyncSessionLocal() as s:
                nxt = (await s.execute(
                    select(QueueItem)
                    .where(QueueItem.status == QueueStatus.PENDING)
                    .limit(1)
                )).scalar_one_or_none()
            if nxt is None:
                await ws_manager.broadcast({"event": "now_playing_changed", "media": None})
            await ws_manager.broadcast({"event": "queue_updated"})

        asyncio.create_task(_post_track_broadcast())


async def _supervise_playback_loop() -> None:
    """Restart the playback loop if it raises (e.g. `database is locked`),
    instead of losing playback until the container restarts."""
    while True:
        try:
            await _playback_loop()
        except Exception:
            logger.exception("Playback loop crashed; restarting in 2 s")
            await asyncio.sleep(2)


async def _playback_tick_loop() -> None:
    """Broadcast playback_tick to all WebSocket clients every second."""
    while True:
        if ws_manager.has_clients:
            track = ffmpeg_player.now_playing
            if track is not None:
                position = ffmpeg_player.get_position() or 0.0
                await ws_manager.broadcast({
                    "event": "playback_tick",
                    "media_id": track.media_id,
                    "position": round(position, 1),
                    "duration": track.duration,
                })
        await asyncio.sleep(1)


_kiosk_user_id: int | None = None


async def _bootstrap_kiosk() -> None:
    """Ensure the built-in kiosk account exists (username=kiosk, pin=0000, role=Advanced)."""
    global _kiosk_user_id
    async with AsyncSessionLocal() as session:
        user = (await session.execute(
            select(User).where(User.username == "kiosk")
        )).scalar_one_or_none()

        if user is None:
            user = User(
                username="kiosk",
                first_name="Jukebox",
                pin_hash=hash_pin("0000"),
                role=UserRole.advanced,
                is_active=True,
            )
            session.add(user)
            await session.commit()
            await session.refresh(user)
            logger.info("Kiosk user created")
        else:
            # Ensure first_name and role are always correct
            user.first_name = "Jukebox"
            user.role = UserRole.advanced
            user.is_active = True
            await session.commit()

        _kiosk_user_id = user.id


async def _bootstrap_admin() -> None:
    """Create or update the admin user from env vars JUKEBOX_ADMIN_USERNAME/PIN."""
    from app.config import settings
    from sqlalchemy import select

    if not settings.admin_username or not settings.admin_pin:
        return

    async with AsyncSessionLocal() as session:
        user = (await session.execute(
            select(User).where(User.username == settings.admin_username)
        )).scalar_one_or_none()

        if user is None:
            session.add(User(
                username=settings.admin_username,
                pin_hash=hash_pin(settings.admin_pin),
                role=UserRole.admin,
            ))
            logger.info("Admin user '%s' created", settings.admin_username)
        else:
            user.pin_hash = hash_pin(settings.admin_pin)
            user.role = UserRole.admin
            user.is_active = True
            logger.info("Admin user '%s' updated", settings.admin_username)

        await session.commit()


async def _deduplicate_artists_on_startup() -> None:
    """Fix any pre-existing artist name duplicates without requiring a full rescan."""
    async with AsyncSessionLocal() as session:
        await scanner_service._deduplicate_artists_by_key(session)
        await session.commit()


async def _auto_configure_media() -> None:
    """Register MEDIA_PATHS env var entries as media roots and trigger an initial scan."""
    raw = os.environ.get("MEDIA_PATHS", "").strip()
    if not raw:
        return
    paths = [p.strip() for p in raw.split(",") if p.strip()]
    async with AsyncSessionLocal() as session:
        for path in paths:
            existing = (await session.execute(
                select(MediaRoot).where(MediaRoot.path == path)
            )).scalar_one_or_none()
            if not existing:
                label = path.rstrip("/").split("/")[-1]
                session.add(MediaRoot(path=path, label=label, enabled=True))
        await session.commit()
    logger.info("Auto-configured media paths: %s", paths)

    accessible = []
    for path in paths:
        if os.path.isdir(path):
            accessible.append(path)
        else:
            logger.warning(
                "Media path '%s' is not accessible at startup "
                "(network drive offline or path does not exist). "
                "Skipping initial scan for this root — use Admin → Scan to retry.",
                path,
            )

    if not accessible:
        return
    try:
        await scanner_service.scan_all()
        logger.info("Initial library scan complete.")
    except Exception as exc:
        logger.warning("Initial library scan failed: %s", exc)


@asynccontextmanager
async def lifespan(app: FastAPI):
    logger.info("Jukebox backend starting up")
    await get_or_create_secret_key()
    await _bootstrap_kiosk()
    await _bootstrap_admin()
    asyncio.create_task(_deduplicate_artists_on_startup())
    asyncio.create_task(_auto_configure_media())
    playback = asyncio.create_task(_supervise_playback_loop())
    ticker = asyncio.create_task(_playback_tick_loop())
    yield
    logger.info("Jukebox backend shutting down")
    playback.cancel()
    ticker.cancel()
    await ffmpeg_player.skip()


app = FastAPI(title="Jukebox", lifespan=lifespan)

app.include_router(auth_router)
app.include_router(config_router)
app.include_router(history_router)
app.include_router(issues_router)
app.include_router(playback_router)
app.include_router(admin_router)
app.include_router(library_router)
app.include_router(queue_router)
app.include_router(playlists_router)


@app.get("/api/health")
async def health():
    return {"status": "ok"}


@app.websocket("/ws/state")
async def ws_state(websocket: WebSocket):
    """Real-time state feed. Server pushes JSON; clients do not send messages."""
    await ws_manager.connect(websocket)
    try:
        while True:
            await websocket.receive_text()
    except WebSocketDisconnect:
        ws_manager.disconnect(websocket)
    except Exception:
        ws_manager.disconnect(websocket)
