import enum
import os
import re
from typing import Literal
from datetime import datetime
from urllib.parse import parse_qs, urlparse

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, UploadFile, File
from pydantic import BaseModel, Field, field_validator
from sqlalchemy import delete, func, select, text, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.dependencies import require_role
from app.config import settings
from app.db.models import (
    Album,
    AppConfig,
    Artist,
    Media,
    MediaFile,
    MediaRoot,
    MediaType,
    PlayHistory,
    PlaylistItem,
    QueueItem,
    User,
)
from app.db.session import get_db
from app.services import app_config as app_config_service
from app.services import backup_service
from app.services import enrichment as enrichment_service
from app.services import format_converter
from app.services import queue_manager
from app.services import scanner as scanner_service
from app.services import ytdlp_audio, ytdlp_service
from app.services.ytdlp_service import COOKIE_BROWSERS

router = APIRouter(prefix="/api/admin", tags=["admin"])


# ---------------------------------------------------------------------------
# Schemas
# ---------------------------------------------------------------------------

class MediaRootCreate(BaseModel):
    path: str
    label: str
    enabled: bool = True


class MediaRootResponse(BaseModel):
    id: int
    path: str
    label: str
    enabled: bool
    last_scanned_at: datetime | None
    is_bumper_root: bool

    model_config = {"from_attributes": True}


class MediaRootPatch(BaseModel):
    is_bumper_root: bool | None = None


class ScanStatusEntry(BaseModel):
    root_id: int
    path: str
    label: str
    enabled: bool
    last_scanned_at: datetime | None
    audio_count: int
    video_count: int


# ---------------------------------------------------------------------------
# Media roots CRUD
# ---------------------------------------------------------------------------

@router.get("/media-roots", response_model=list[MediaRootResponse])
async def list_media_roots(db: AsyncSession = Depends(get_db)):
    result = await db.execute(select(MediaRoot).order_by(MediaRoot.id))
    return result.scalars().all()


@router.post("/media-roots", response_model=MediaRootResponse, status_code=201)
async def add_media_root(
    body: MediaRootCreate,
    db: AsyncSession = Depends(get_db),
    _: User = Depends(require_role("admin")),
):
    existing = await db.execute(select(MediaRoot).where(MediaRoot.path == body.path))
    if existing.scalar_one_or_none():
        raise HTTPException(status_code=409, detail="A media root with this path already exists")
    root = MediaRoot(path=body.path, label=body.label, enabled=body.enabled)
    db.add(root)
    await db.commit()
    await db.refresh(root)
    return root


@router.patch("/media-roots/{root_id}", response_model=MediaRootResponse)
async def patch_media_root(
    root_id: int,
    body: MediaRootPatch,
    db: AsyncSession = Depends(get_db),
    _: User = Depends(require_role("admin")),
):
    root = await db.get(MediaRoot, root_id)
    if root is None:
        raise HTTPException(status_code=404, detail="Media root not found")

    if body.is_bumper_root is not None:
        if body.is_bumper_root:
            # Only one root may be flagged as the bumper root at a time.
            await db.execute(
                update(MediaRoot).where(MediaRoot.id != root_id).values(is_bumper_root=False)
            )
        root.is_bumper_root = body.is_bumper_root

    await db.commit()
    await db.refresh(root)

    if body.is_bumper_root is not None:
        await queue_manager.rebalance_bumpers(session=db)

    return root


@router.delete("/media-roots/{root_id}", status_code=204)
async def delete_media_root(
    root_id: int,
    db: AsyncSession = Depends(get_db),
    _: User = Depends(require_role("admin")),
):
    root = await db.get(MediaRoot, root_id)
    if root is None:
        raise HTTPException(status_code=404, detail="Media root not found")

    # media_files.media_root_id is NOT NULL, so the rows belonging to this
    # root must be removed before the root itself — otherwise SQLAlchemy's
    # default "set FK to NULL" cascade violates the NOT NULL constraint.
    affected_media_ids = (await db.execute(
        select(MediaFile.media_id).where(MediaFile.media_root_id == root_id).distinct()
    )).scalars().all()

    await db.execute(delete(MediaFile).where(MediaFile.media_root_id == root_id))

    for media_id in affected_media_ids:
        remaining = (await db.execute(
            select(func.count()).select_from(MediaFile).where(MediaFile.media_id == media_id)
        )).scalar_one()
        if remaining == 0:
            # No files left anywhere for this media item — flag it as
            # missing (existing is_missing/purge workflow cleans these up)
            # rather than deleting the row, which would orphan queue and
            # play-history entries.
            media_obj = await db.get(Media, media_id)
            if media_obj is not None and not media_obj.is_missing:
                media_obj.is_missing = True
                await scanner_service._fts_delete(db, [media_id])
        else:
            await scanner_service._recompute_missing(db, media_id)

    was_bumper_root = root.is_bumper_root
    await db.delete(root)
    await db.commit()

    if was_bumper_root:
        await queue_manager.rebalance_bumpers(session=db)


# ---------------------------------------------------------------------------
# Directory browser (for the Add Root folder picker)
# ---------------------------------------------------------------------------

class BrowseEntry(BaseModel):
    name: str
    path: str


class BrowseResult(BaseModel):
    path: str
    parent: str | None
    directories: list[BrowseEntry]


@router.get("/browse-directories", response_model=BrowseResult)
async def browse_directories(
    path: str | None = None,
    _: User = Depends(require_role("admin")),
):
    """List subdirectories under JUKEBOX_MEDIA_BROWSE_ROOT (default /media).

    Used by the Settings → Library "Add Root" folder picker so admins can
    navigate the paths actually mounted via docker-compose instead of typing
    a container path by hand.
    """
    browse_root = os.path.realpath(settings.media_browse_root)
    target = os.path.realpath(path) if path else browse_root

    if target != browse_root and not target.startswith(browse_root + os.sep):
        raise HTTPException(status_code=400, detail="Path is outside the allowed browse root")

    if not os.path.isdir(target):
        raise HTTPException(status_code=404, detail="Directory not found")

    directories = []
    with os.scandir(target) as entries:
        for entry in entries:
            if entry.name.startswith("."):
                continue
            if entry.is_dir(follow_symlinks=True):
                # Network shares (e.g. CIFS) can surface filenames with bytes
                # that aren't valid UTF-8; os.scandir decodes those with
                # surrogateescape, which can't be JSON-serialized. Replace
                # any unencodable characters so the listing doesn't 500.
                name = entry.name.encode("utf-8", "replace").decode("utf-8")
                entry_path = os.path.join(target, entry.name).encode("utf-8", "replace").decode("utf-8")
                directories.append(BrowseEntry(name=name, path=entry_path))
    directories.sort(key=lambda d: d.name.lower())

    parent = None if target == browse_root else os.path.dirname(target)

    return BrowseResult(path=target, parent=parent, directories=directories)


# ---------------------------------------------------------------------------
# Scan trigger + status
# ---------------------------------------------------------------------------

def _run_scan(root_id: int | None, force: bool = False, fast: bool = False) -> None:
    import asyncio
    from app.config import settings
    from app.db.session import AsyncSessionLocal

    async def _task():
        async with AsyncSessionLocal() as session:
            if root_id is not None:
                root = await session.get(MediaRoot, root_id)
                if root:
                    await scanner_service.scan_root(session, root, settings.covers_dir, force=force, fast=fast)
            else:
                await scanner_service.scan_all(settings.covers_dir, force=force, fast=fast)
        # A scan may have changed which bumpers are eligible (first scan of a
        # newly-flagged bumper root, or new/removed files in it).
        from app.services import queue_manager as qm
        await qm.rebalance_bumpers()

    asyncio.run(_task())


@router.post("/scan", status_code=202)
async def trigger_scan(
    background_tasks: BackgroundTasks,
    root_id: int | None = None,
    force: bool = False,
    fast: bool = False,
    db: AsyncSession = Depends(get_db),
    _: User = Depends(require_role("admin")),
):
    """Trigger an async library scan. Pass ?root_id= to scan a single root.

    Pass ?force=true to re-extract metadata for every file, even if it
    hasn't changed since the last scan (used by "Refresh Metadata").

    Pass ?fast=true to also skip walking into directories whose entry count
    and mtime haven't changed since the last scan — speeds up incremental
    scans on very large libraries (10,000+ files) or slow NAS/network
    shares, at the cost of not detecting a file silently overwritten in
    place with the same name. Ignored if force=true is also set.
    """
    if root_id is not None:
        root = await db.get(MediaRoot, root_id)
        if root is None:
            raise HTTPException(status_code=404, detail="Media root not found")
    background_tasks.add_task(_run_scan, root_id, force, fast)
    return {"status": "scan started", "root_id": root_id, "force": force, "fast": fast}


@router.get("/bumpers/status")
async def bumpers_status(
    db: AsyncSession = Depends(get_db),
    _: User = Depends(require_role("admin")),
):
    """Return the number of currently-eligible bumper videos (for a Settings UI hint)."""
    eligible_count = (await db.execute(
        select(func.count()).select_from(Media).where(
            Media.is_bumper == True,  # noqa: E712
            Media.is_missing == False,  # noqa: E712
            Media.duration_seconds.is_not(None),
            Media.duration_seconds > queue_manager.MIN_BUMPER_DURATION_SECONDS,
        )
    )).scalar_one()
    return {"eligible_count": eligible_count}


# Media.is_missing is also true when a file was reported as a problem (see
# scanner._recompute_missing). Those rows are managed from the Issues tab, so
# "missing" here excludes anything with a reported file.
_MISSING_FROM_DISK = (
    Media.is_missing == True,  # noqa: E712
    ~select(MediaFile.id).where(
        MediaFile.media_id == Media.id,
        MediaFile.has_issue == True,  # noqa: E712
    ).exists(),
)


@router.get("/missing-count")
async def missing_count(
    db: AsyncSession = Depends(get_db),
    _: User = Depends(require_role("admin")),
):
    """Return the number of media rows currently flagged as missing from disk."""
    count = (
        await db.execute(select(func.count()).select_from(Media).where(*_MISSING_FROM_DISK))
    ).scalar_one()
    return {"count": count}


@router.post("/missing/purge")
async def purge_missing(
    db: AsyncSession = Depends(get_db),
    _: User = Depends(require_role("admin")),
):
    """Permanently remove all media rows missing from disk, along with their files, queue, playlist and play history entries."""
    ids = (
        await db.execute(select(Media.id).where(*_MISSING_FROM_DISK))
    ).scalars().all()
    if not ids:
        return {"removed": 0}

    # SQLite doesn't enforce the ON DELETE CASCADE foreign keys (PRAGMA
    # foreign_keys is off), so dependent rows must be removed explicitly.
    await db.execute(delete(QueueItem).where(QueueItem.media_id.in_(ids)))
    await db.execute(delete(PlayHistory).where(PlayHistory.media_id.in_(ids)))
    await db.execute(delete(PlaylistItem).where(PlaylistItem.media_id.in_(ids)))
    await db.execute(delete(MediaFile).where(MediaFile.media_id.in_(ids)))
    await db.execute(delete(Media).where(Media.id.in_(ids)))
    await db.commit()
    return {"removed": len(ids)}


@router.get("/scan/status", response_model=list[ScanStatusEntry])
async def scan_status(db: AsyncSession = Depends(get_db)):
    roots_result = await db.execute(select(MediaRoot).order_by(MediaRoot.id))
    roots = roots_result.scalars().all()

    entries: list[ScanStatusEntry] = []
    for root in roots:
        audio_count = (
            await db.execute(
                select(func.count())
                .select_from(MediaFile)
                .join(Media, MediaFile.media_id == Media.id)
                .where(MediaFile.media_root_id == root.id, Media.type == MediaType.AUDIO)
            )
        ).scalar_one()
        video_count = (
            await db.execute(
                select(func.count())
                .select_from(MediaFile)
                .join(Media, MediaFile.media_id == Media.id)
                .where(MediaFile.media_root_id == root.id, Media.type == MediaType.VIDEO)
            )
        ).scalar_one()
        entries.append(
            ScanStatusEntry(
                root_id=root.id,
                path=root.path,
                label=root.label,
                enabled=root.enabled,
                last_scanned_at=root.last_scanned_at,
                audio_count=audio_count,
                video_count=video_count,
            )
        )
    return entries


# ---------------------------------------------------------------------------
# App config (admin only)
# ---------------------------------------------------------------------------

_get_config_value = app_config_service.get_config_value


class AppConfigResponse(BaseModel):
    guest_queue_limit_per_hour: int
    jukebox_name: str
    has_default_cover_art: bool
    bumpers_enabled: bool
    bumper_interval_songs: int
    ytdlp_preferred_format: str
    ytdlp_path_template: str
    ytdlp_audio_format: str
    ytdlp_cookies_browser: str
    wifi_network_name: str
    guest_address: str
    player_up_next_seconds: int
    kiosk_video_preview: bool
    player_name: str


_ALLOWED_YTDLP_FORMATS = {"mkv", "mp4", "webm", "mov"}
_ALLOWED_YTDLP_AUDIO_FORMATS = {"m4a", "mp3"}
_YTDLP_TEMPLATE_VAR_RE = re.compile(r'\{(\w+)\}')
_ALLOWED_YTDLP_TEMPLATE_VARS = {"artist", "title"}


class AppConfigUpdate(BaseModel):
    guest_queue_limit_per_hour: int | None = None
    jukebox_name: str | None = None
    bumpers_enabled: bool | None = None
    bumper_interval_songs: int | None = Field(None, ge=1)
    ytdlp_preferred_format: str | None = None
    ytdlp_path_template: str | None = None
    ytdlp_audio_format: str | None = None
    ytdlp_cookies_browser: str | None = None
    wifi_network_name: str | None = Field(None, max_length=64)
    guest_address: str | None = Field(None, max_length=255)
    # Seconds before a track ends that /player shows the Up Next card; 0 = off
    player_up_next_seconds: int | None = Field(None, ge=0, le=30)
    kiosk_video_preview: bool | None = None
    # What the Jukebox's "this screen is silent" cue calls the Player, e.g.
    # "Living Room TV". Blank → the frontend uses jukebox_name.
    player_name: str | None = Field(None, max_length=40)

    @field_validator("player_name")
    @classmethod
    def strip_player_name(cls, v: str | None) -> str | None:
        return v.strip() if v is not None else v

    @field_validator("wifi_network_name")
    @classmethod
    def strip_wifi_network_name(cls, v: str | None) -> str | None:
        return v.strip() if v is not None else v

    @field_validator("guest_address")
    @classmethod
    def normalize_guest_address(cls, v: str | None) -> str | None:
        # Stored as a bare host[:port] — the frontend always builds an
        # http:// URL from it, so drop any pasted scheme or path.
        if v is None:
            return v
        v = re.sub(r"^[a-zA-Z][a-zA-Z0-9+.-]*://", "", v.strip())
        v = v.split("/", 1)[0]
        if any(c.isspace() for c in v):
            raise ValueError("Address cannot contain spaces")
        return v

    @field_validator("jukebox_name")
    @classmethod
    def jukebox_name_not_empty(cls, v: str | None) -> str | None:
        if v is not None:
            v = v.strip()
            if not v:
                raise ValueError("jukebox_name cannot be empty")
        return v

    @field_validator("ytdlp_preferred_format")
    @classmethod
    def validate_ytdlp_format(cls, v: str | None) -> str | None:
        if v is not None and v not in _ALLOWED_YTDLP_FORMATS:
            raise ValueError(f"Must be one of: {', '.join(sorted(_ALLOWED_YTDLP_FORMATS))}")
        return v

    @field_validator("ytdlp_audio_format")
    @classmethod
    def validate_ytdlp_audio_format(cls, v: str | None) -> str | None:
        if v is not None and v not in _ALLOWED_YTDLP_AUDIO_FORMATS:
            raise ValueError(f"Must be one of: {', '.join(sorted(_ALLOWED_YTDLP_AUDIO_FORMATS))}")
        return v

    @field_validator("ytdlp_cookies_browser")
    @classmethod
    def validate_ytdlp_cookies_browser(cls, v: str | None) -> str | None:
        # "" = off (cookies.txt only)
        if v is not None and v not in ("", *COOKIE_BROWSERS):
            raise ValueError(f"Must be one of: (off), {', '.join(COOKIE_BROWSERS)}")
        return v

    @field_validator("ytdlp_path_template")
    @classmethod
    def validate_ytdlp_path_template(cls, v: str | None) -> str | None:
        if v is None:
            return v
        v = v.strip().lstrip("/")
        if not v:
            raise ValueError("Path template cannot be empty")
        if ".." in v:
            raise ValueError("Path template cannot contain '..'")
        unknown = set(_YTDLP_TEMPLATE_VAR_RE.findall(v)) - _ALLOWED_YTDLP_TEMPLATE_VARS
        if unknown:
            raise ValueError(
                f"Unknown variable(s): {', '.join(f'{{{u}}}' for u in sorted(unknown))}. "
                f"Allowed: {{artist}}, {{title}}"
            )
        return v


@router.get("/config", response_model=AppConfigResponse)
async def get_config(
    db: AsyncSession = Depends(get_db),
    _: User = Depends(require_role("admin")),
):
    default_cover = await _get_config_value(db, "default_cover_art")
    has_default = bool(default_cover and os.path.exists(os.path.join(settings.covers_dir, default_cover)))
    return AppConfigResponse(
        guest_queue_limit_per_hour=int(await _get_config_value(db, "guest_queue_limit_per_hour")),
        jukebox_name=await _get_config_value(db, "jukebox_name"),
        has_default_cover_art=has_default,
        bumpers_enabled=(await _get_config_value(db, "bumpers_enabled")) == "true",
        bumper_interval_songs=int(await _get_config_value(db, "bumper_interval_songs")),
        ytdlp_preferred_format=await _get_config_value(db, "ytdlp_preferred_format"),
        ytdlp_path_template=await _get_config_value(db, "ytdlp_path_template"),
        ytdlp_audio_format=await _get_config_value(db, "ytdlp_audio_format"),
        ytdlp_cookies_browser=await _get_config_value(db, "ytdlp_cookies_browser"),
        wifi_network_name=await _get_config_value(db, "wifi_network_name"),
        guest_address=await _get_config_value(db, "guest_address"),
        player_up_next_seconds=int(await _get_config_value(db, "player_up_next_seconds")),
        kiosk_video_preview=(await _get_config_value(db, "kiosk_video_preview")) == "true",
        player_name=await _get_config_value(db, "player_name"),
    )


@router.patch("/config", status_code=204)
async def update_config(
    body: AppConfigUpdate,
    db: AsyncSession = Depends(get_db),
    _: User = Depends(require_role("admin")),
):
    updates = body.model_dump(exclude_none=True)
    for key, value in updates.items():
        if isinstance(value, bool):
            value = "true" if value else "false"
        row = (await db.execute(select(AppConfig).where(AppConfig.key == key))).scalar_one_or_none()
        if row:
            row.value = str(value)
        else:
            db.add(AppConfig(key=key, value=str(value)))
    await db.commit()

    if "bumpers_enabled" in updates or "bumper_interval_songs" in updates:
        await queue_manager.rebalance_bumpers(session=db)


_ALLOWED_COVER_TYPES = {"image/jpeg", "image/png", "image/gif", "image/webp"}
_ALLOWED_COVER_EXTS = {".jpg", ".jpeg", ".png", ".gif", ".webp"}


@router.get("/config/default-cover")
async def get_default_cover(
    db: AsyncSession = Depends(get_db),
    _: User = Depends(require_role("admin")),
):
    import mimetypes
    filename = await _get_config_value(db, "default_cover_art")
    if not filename:
        raise HTTPException(status_code=404, detail="No default cover art set")
    full_path = os.path.join(settings.covers_dir, filename)
    if not os.path.exists(full_path):
        raise HTTPException(status_code=404, detail="Default cover art file not found")
    from fastapi.responses import FileResponse
    mime, _ = mimetypes.guess_type(full_path)
    return FileResponse(full_path, media_type=mime or "image/jpeg")


@router.post("/config/default-cover", status_code=204)
async def upload_default_cover(
    file: UploadFile = File(...),
    db: AsyncSession = Depends(get_db),
    _: User = Depends(require_role("admin")),
):
    import mimetypes
    ext = os.path.splitext(file.filename or "")[1].lower()
    content_type = file.content_type or ""
    if ext not in _ALLOWED_COVER_EXTS and content_type not in _ALLOWED_COVER_TYPES:
        raise HTTPException(status_code=400, detail="Only JPEG, PNG, GIF, or WebP images are accepted")
    if ext not in _ALLOWED_COVER_EXTS:
        ext = ".jpg"

    os.makedirs(settings.covers_dir, exist_ok=True)
    # Remove any previously stored default cover files with other extensions
    for old_ext in _ALLOWED_COVER_EXTS:
        old_path = os.path.join(settings.covers_dir, f"default_cover{old_ext}")
        if os.path.exists(old_path):
            os.remove(old_path)

    filename = f"default_cover{ext}"
    dest = os.path.join(settings.covers_dir, filename)
    data = await file.read()
    with open(dest, "wb") as f:
        f.write(data)

    row = (await db.execute(select(AppConfig).where(AppConfig.key == "default_cover_art"))).scalar_one_or_none()
    if row:
        row.value = filename
    else:
        db.add(AppConfig(key="default_cover_art", value=filename))
    await db.commit()


@router.delete("/config/default-cover", status_code=204)
async def delete_default_cover(
    db: AsyncSession = Depends(get_db),
    _: User = Depends(require_role("admin")),
):
    filename = await _get_config_value(db, "default_cover_art")
    if filename:
        full_path = os.path.join(settings.covers_dir, filename)
        if os.path.exists(full_path):
            os.remove(full_path)
    row = (await db.execute(select(AppConfig).where(AppConfig.key == "default_cover_art"))).scalar_one_or_none()
    if row:
        row.value = ""
        await db.commit()


# ---------------------------------------------------------------------------
# MusicBrainz enrichment
# ---------------------------------------------------------------------------

class EnrichStatus(BaseModel):
    last_run: str | None
    found: int
    skipped: int
    failed: int
    total_checked: int


def _run_enrich() -> None:
    import asyncio
    from app.config import settings
    asyncio.run(enrichment_service.enrich_missing_art(settings.covers_dir))


@router.post("/enrich", status_code=202)
async def trigger_enrich(
    background_tasks: BackgroundTasks,
    _: User = Depends(require_role("admin")),
):
    """Trigger MusicBrainz cover art enrichment for albums with no art."""
    background_tasks.add_task(_run_enrich)
    return {"status": "enrichment started"}


@router.get("/enrich/status", response_model=EnrichStatus)
async def enrich_status(_: User = Depends(require_role("admin"))):
    """Return the result of the last enrichment run."""
    return await enrichment_service.get_enrich_status()


class EnrichMetadataStatus(BaseModel):
    last_run: str | None
    updated: int
    skipped: int
    failed: int
    total_checked: int


def _run_enrich_metadata() -> None:
    import asyncio
    asyncio.run(enrichment_service.enrich_missing_metadata())


@router.post("/enrich-metadata", status_code=202)
async def trigger_enrich_metadata(
    background_tasks: BackgroundTasks,
    _: User = Depends(require_role("admin")),
):
    """Trigger MusicBrainz metadata enrichment (genre/year) for media missing them."""
    background_tasks.add_task(_run_enrich_metadata)
    return {"status": "metadata enrichment started"}


@router.get("/enrich-metadata/status", response_model=EnrichMetadataStatus)
async def enrich_metadata_status(_: User = Depends(require_role("admin"))):
    """Return the result of the last metadata enrichment run."""
    return await enrichment_service.get_enrich_metadata_status()


def _run_update_metadata() -> None:
    import asyncio
    from app.config import settings

    async def _task():
        await scanner_service.scan_all(settings.covers_dir, force=True)
        await enrichment_service.enrich_missing_metadata()
        await enrichment_service.enrich_missing_art(settings.covers_dir)

    asyncio.run(_task())


@router.post("/update-metadata", status_code=202)
async def trigger_update_metadata(
    background_tasks: BackgroundTasks,
    _: User = Depends(require_role("admin")),
):
    """Refresh metadata from files, then enrich missing genre/year and cover
    art from MusicBrainz, in that order."""
    background_tasks.add_task(_run_update_metadata)
    return {"status": "metadata update started"}


# ---------------------------------------------------------------------------
# yt-dlp downloader (video + audio)
# ---------------------------------------------------------------------------

class YtDlpDownloadRequest(BaseModel):
    url: str
    mode: Literal["video", "audio"] = "video"
    artist: str = ""
    title: str = ""


_YT_HOSTS = {"www.youtube.com", "youtube.com", "m.youtube.com", "music.youtube.com", "youtu.be"}
_YT_ID_RE = re.compile(r'^[A-Za-z0-9_-]{11}$')


def _sanitize_youtube_url(raw: str) -> str:
    """Return a clean single-video YouTube URL, or raise ValueError for playlists."""
    try:
        parsed = urlparse(raw.strip())
    except Exception:
        return raw

    if parsed.hostname not in _YT_HOSTS:
        return raw  # not YouTube — pass through

    qs = parse_qs(parsed.query)
    video_id: str | None = None

    v_list = qs.get("v")
    if v_list:
        video_id = v_list[0]
    elif parsed.hostname == "youtu.be":
        video_id = parsed.path.lstrip("/").split("/")[0]
    else:
        segments = [s for s in parsed.path.split("/") if s]
        if segments and segments[0] in ("shorts", "live", "embed") and len(segments) > 1:
            video_id = segments[1]

    if not video_id:
        raise ValueError("This looks like a playlist URL. Please provide a single video URL.")
    if not _YT_ID_RE.match(video_id):
        raise ValueError("Could not extract a valid YouTube video ID from this URL.")

    return f"https://www.youtube.com/watch?v={video_id}"


_ALBUM_LIST_PREFIX = "OLAK5uy_"
_ALBUM_BROWSE_PREFIX = "MPREb_"
_YT_LIST_ID_RE = re.compile(r'^[A-Za-z0-9_-]+$')
_AUDIO_PLAYLIST_ERROR = (
    "Playlists aren't supported. Paste a single track or a YouTube Music album link."
)


def _sanitize_youtube_audio_url(raw: str) -> tuple[str, bool]:
    """Return (clean URL, is_album) for audio downloads.

    Single tracks are canonicalised exactly like video downloads. YouTube Music
    album links (OLAK5uy_ list IDs or MPREb_ browse IDs) are accepted; any other
    playlist raises ValueError. Only YouTube hosts are accepted, so arbitrary
    text can never reach yt-dlp.
    """
    raw = raw.strip()
    if "://" not in raw:
        raw = f"https://{raw}"
    parsed = urlparse(raw)
    if parsed.hostname not in _YT_HOSTS:
        raise ValueError("Only YouTube and YouTube Music links are supported.")

    try:
        return _sanitize_youtube_url(raw), False
    except ValueError:
        pass

    list_id = (parse_qs(parsed.query).get("list") or [""])[0]
    if list_id.startswith(_ALBUM_LIST_PREFIX) and _YT_LIST_ID_RE.match(list_id):
        return f"https://music.youtube.com/playlist?list={list_id}", True

    segments = [s for s in parsed.path.split("/") if s]
    if (
        len(segments) >= 2
        and segments[0] == "browse"
        and segments[1].startswith(_ALBUM_BROWSE_PREFIX)
        and _YT_LIST_ID_RE.match(segments[1])
    ):
        return f"https://music.youtube.com/browse/{segments[1]}", True

    raise ValueError(_AUDIO_PLAYLIST_ERROR)


@router.post("/ytdlp", status_code=202)
async def start_ytdlp_download(
    body: YtDlpDownloadRequest,
    background_tasks: BackgroundTasks,
    _: User = Depends(require_role("advanced")),
):
    """Kick off a yt-dlp download in the background. Requires Advanced or Admin role."""
    url = body.url.strip()
    if body.mode == "audio":
        if not url:
            raise HTTPException(status_code=422, detail="url is required")
        try:
            url, is_album = _sanitize_youtube_audio_url(url)
        except ValueError as exc:
            raise HTTPException(status_code=422, detail=str(exc))
        background_tasks.add_task(ytdlp_audio.run_audio_download, url, is_album)
        return {"status": "started"}

    artist = body.artist.strip()
    title = body.title.strip()
    if not url or not artist or not title:
        raise HTTPException(status_code=422, detail="url, artist, and title are all required")
    try:
        url = _sanitize_youtube_url(url)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc))
    background_tasks.add_task(ytdlp_service.run_download, url, artist, title)
    return {"status": "started"}


# ---------------------------------------------------------------------------
# Convert downloads to preferred format
# ---------------------------------------------------------------------------

@router.get("/ytdlp/convert/preview")
async def preview_format_conversion(
    db: AsyncSession = Depends(get_db),
    _: User = Depends(require_role("admin")),
):
    """Count downloaded files that aren't in the preferred audio/video format."""
    return await format_converter.preview(db)


@router.post("/ytdlp/convert", status_code=202)
async def start_format_conversion(
    background_tasks: BackgroundTasks,
    _: User = Depends(require_role("admin")),
):
    """Convert downloaded files to the preferred formats in the background."""
    if not format_converter.try_start():
        raise HTTPException(status_code=409, detail="A conversion is already running")
    background_tasks.add_task(format_converter.run_conversion)
    return {"status": "started"}


# ---------------------------------------------------------------------------
# Backup / restore
# ---------------------------------------------------------------------------

class BackupEntry(BaseModel):
    filename: str
    size_bytes: int
    created_at: str


class RestoreRequest(BaseModel):
    filename: str


@router.post("/backup", response_model=BackupEntry, status_code=201)
async def create_backup(_: User = Depends(require_role("admin"))):
    """Create a hot backup of the database and cover art."""
    try:
        result = backup_service.create_backup(
            settings.db_path, settings.covers_dir, settings.backup_path
        )
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc))
    return result


@router.get("/backups", response_model=list[BackupEntry])
async def list_backups(_: User = Depends(require_role("admin"))):
    """List all available backups, newest first."""
    return backup_service.list_backups(settings.backup_path)


@router.post("/backup/restore", status_code=200)
async def restore_backup(
    body: RestoreRequest,
    _: User = Depends(require_role("admin")),
):
    """Restore a named backup. Restart the container after restoring."""
    try:
        backup_service.restore_backup(
            body.filename, settings.db_path, settings.covers_dir, settings.backup_path
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))
    except FileNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc))
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc))
    return {"status": "restored"}


@router.post("/backup/upload", response_model=BackupEntry, status_code=201)
async def upload_backup(
    file: UploadFile = File(...),
    _: User = Depends(require_role("admin")),
):
    """Upload an external .db backup file into the backup directory."""
    if not (file.filename or "").endswith(".db"):
        raise HTTPException(status_code=422, detail="Only .db files are accepted")
    data = await file.read()
    try:
        result = backup_service.save_uploaded_backup(data, file.filename or "upload.db", settings.backup_path)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc))
    except Exception as exc:
        raise HTTPException(status_code=500, detail=str(exc))
    return result


# ---------------------------------------------------------------------------
# Data management (clear tables)
# ---------------------------------------------------------------------------
#
# Mirrors scripts/reset-db.sh: wipes all rows from a table while keeping the
# schema intact. Listed here in dependency order (children before the
# parents they reference) so that POST /api/admin/data/clear-all leaves the
# database in a fully consistent empty state.

class TableName(str, enum.Enum):
    play_history = "play_history"
    queue = "queue"
    media_files = "media_files"
    media = "media"
    albums = "albums"
    artists = "artists"
    media_roots = "media_roots"
    app_config = "app_config"
    users = "users"


_TABLE_MODELS: dict[TableName, type] = {
    TableName.play_history: PlayHistory,
    TableName.queue: QueueItem,
    TableName.media_files: MediaFile,
    TableName.media: Media,
    TableName.albums: Album,
    TableName.artists: Artist,
    TableName.media_roots: MediaRoot,
    TableName.app_config: AppConfig,
    TableName.users: User,
}


class TableCount(BaseModel):
    table: TableName
    row_count: int


class ClearTableResult(BaseModel):
    table: TableName
    rows_deleted: int


async def _clear_table(db: AsyncSession, table: TableName) -> int:
    """Delete all rows from `table` and reset its autoincrement counter.

    Returns the number of rows deleted. Does not commit — callers commit
    once after one or more tables have been cleared.
    """
    model = _TABLE_MODELS[table]
    result = await db.execute(delete(model))

    has_sequence = (await db.execute(
        text("SELECT name FROM sqlite_master WHERE type='table' AND name='sqlite_sequence'")
    )).first()
    if has_sequence:
        await db.execute(text("DELETE FROM sqlite_sequence WHERE name = :name"), {"name": table.value})

    return result.rowcount or 0


@router.get("/data", response_model=list[TableCount])
async def list_table_counts(
    db: AsyncSession = Depends(get_db),
    _: User = Depends(require_role("admin")),
):
    """Return the current row count for every clearable table."""
    counts: list[TableCount] = []
    for table, model in _TABLE_MODELS.items():
        row_count = (await db.execute(select(func.count()).select_from(model))).scalar_one()
        counts.append(TableCount(table=table, row_count=row_count))
    return counts


@router.delete("/data/{table}", response_model=ClearTableResult)
async def clear_table(
    table: TableName,
    db: AsyncSession = Depends(get_db),
    _: User = Depends(require_role("admin")),
):
    """Delete all rows from a single table, keeping its schema intact.

    This only clears the selected table — it does not cascade to dependent
    tables (e.g. clearing `artists` will not touch `albums` or `media`).
    SQLite foreign-key enforcement is disabled for this app, so clearing a
    parent table out of order will not raise an error, but it can leave
    orphaned rows in dependent tables. To fully reset the database, either
    clear tables in this order — play_history, queue, media_files, media,
    albums, artists, media_roots, app_config, users — or use
    POST /api/admin/data/clear-all.

    WARNING: clearing `users` deletes all accounts, including the one used
    to make this request. You will be logged out, and no one will be able
    to log in until a new account is created (via self-registration) or the
    database is restored from a backup.
    """
    rows_deleted = await _clear_table(db, table)
    await db.commit()
    return ClearTableResult(table=table, rows_deleted=rows_deleted)


@router.post("/data/clear-all", response_model=list[ClearTableResult])
async def clear_all_tables(
    db: AsyncSession = Depends(get_db),
    _: User = Depends(require_role("admin")),
):
    """Delete all rows from every table, keeping the schema intact.

    Clears tables in dependency order (play_history, queue, media_files,
    media, albums, artists, media_roots, app_config, users) — equivalent to
    `scripts/reset-db.sh --with-users`.

    WARNING: this deletes all user accounts, including the one used to make
    this request. You will be logged out, and no one will be able to log in
    until a new account is created (via self-registration) or the database
    is restored from a backup.
    """
    results: list[ClearTableResult] = []
    for table in TableName:
        rows_deleted = await _clear_table(db, table)
        results.append(ClearTableResult(table=table, rows_deleted=rows_deleted))
    await db.commit()
    return results
