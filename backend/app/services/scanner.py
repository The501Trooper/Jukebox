"""
Library scanner: walks enabled media_roots, extracts metadata with Mutagen (audio)
and ffprobe (video), upserts into SQLite, removes stale records.

Run directly for a one-shot scan:
    python -m app.services.scanner [/path/to/media ...]
"""
import asyncio
import hashlib
import logging
import os
import re
import subprocess
import sys
import time
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path

from mutagen import File as MutagenFile
from mutagen.mp3 import BitrateMode, MPEGInfo
from sqlalchemy import func, select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models import Album, Artist, Media, MediaFile, MediaRoot, MediaType, ScanDirectory
from app.db.session import AsyncSessionLocal
from app.services.genre_categorizer import categorize as categorize_genre

logger = logging.getLogger(__name__)

AUDIO_EXTENSIONS = {
    ".mp3", ".flac", ".m4a", ".ogg", ".wav", ".aac", ".opus", ".wv",
    ".mp2", ".wma", ".aiff", ".aif", ".alac", ".ape", ".mka",
    ".m4b", ".tta", ".spx", ".dsf", ".ra", ".amr",
}

VIDEO_EXTENSIONS = {
    ".mp4", ".mkv", ".avi", ".mov", ".webm", ".m4v",
    ".mpeg", ".mpg", ".mpe", ".ts", ".mts", ".m2ts",
    ".vob", ".wmv", ".flv", ".3gp", ".3g2", ".ogv",
    ".divx", ".rm", ".rmvb", ".f4v", ".asf",
}

# Folder names (lowercase) the scanner never enters: a sync app's version
# history (_SYNCAPP/Versioning added 98 duplicates), recycle bins and NAS
# system folders. Not "anything starting with a dot": real album folders do
# ("..And There Was Guitar!").
SKIPPED_DIRS = {
    "_syncapp", "#recycle", "@eadir", "$recycle.bin", "system volume information",
    ".sync", ".stfolder", ".stversions", ".trash", ".trashes",
}


# ---------------------------------------------------------------------------
# ffprobe helpers
# ---------------------------------------------------------------------------

def _ffprobe(path: str) -> dict:
    """Return the first audio/video stream info dict from ffprobe, or {}."""
    try:
        import json
        result = subprocess.run(
            [
                "ffprobe", "-v", "quiet",
                "-print_format", "json",
                "-show_streams", "-show_format",
                path,
            ],
            capture_output=True,
            timeout=30,
        )
        data = json.loads(result.stdout)
        return data
    except Exception as exc:
        logger.warning("ffprobe failed for %s: %s", path, exc)
        return {}


def _file_mtimes(paths: list[str]) -> dict[str, float]:
    """mtime of each path that can be stat'ed (blocking: call in a thread)."""
    out: dict[str, float] = {}
    for path in paths:
        try:
            out[path] = os.path.getmtime(path)
        except OSError:
            pass
    return out


def _mp3_without_length_header(tags) -> bool:
    """An MP3 with no Xing/Info/VBRI header. Mutagen (and ffprobe) then
    estimate its length from the first frame's bitrate, which is wrong for a
    VBR file: one such album listed its 4–7 minute songs at up to 46 minutes."""
    info = getattr(tags, "info", None)
    return isinstance(info, MPEGInfo) and info.bitrate_mode == BitrateMode.UNKNOWN


def _count_mp3_duration(path: str) -> float | None:
    """Exact MP3 length from its frame count (demux only, no decoding)."""
    try:
        import json
        result = subprocess.run(
            [
                "ffprobe", "-v", "error", "-select_streams", "a:0", "-count_packets",
                "-show_entries", "stream=nb_read_packets,sample_rate", "-of", "json",
                path,
            ],
            capture_output=True,
            timeout=120,
        )
        stream = json.loads(result.stdout)["streams"][0]
        sample_rate = int(stream["sample_rate"])
        frames = int(stream["nb_read_packets"])
    except Exception as exc:
        logger.warning("Counting MP3 frames failed for %s: %s", path, exc)
        return None
    if sample_rate <= 0 or frames <= 0:
        return None
    # Samples per frame: 1152 for MPEG-1 (32–48 kHz), 576 for MPEG-2/2.5.
    return frames * (1152 if sample_rate >= 32000 else 576) / sample_rate


def _probe_duration(probe: dict) -> float | None:
    try:
        return float(probe["format"]["duration"])
    except (KeyError, TypeError, ValueError):
        return None


def _probe_video_dims(probe: dict) -> tuple[int | None, int | None]:
    for stream in probe.get("streams", []):
        if stream.get("codec_type") == "video":
            return stream.get("width"), stream.get("height")
    return None, None


# ---------------------------------------------------------------------------
# Cover art extraction
# ---------------------------------------------------------------------------

def _extract_cover_art(tags, file_path: str, covers_dir: str) -> str | None:
    """Extract embedded cover art from audio tags. Returns relative path or None."""
    if tags is None:
        return None
    pictures: list[bytes] = []

    # ID3 (MP3)
    if hasattr(tags, "getall"):
        for frame in tags.getall("APIC"):
            pictures.append(frame.data)

    # FLAC / Vorbis Comments
    if hasattr(tags, "pictures"):
        for pic in tags.pictures:
            pictures.append(pic.data)

    # MP4 / M4A
    if "covr" in (tags.tags or {}):
        for img in tags.tags["covr"]:
            pictures.append(bytes(img))

    if not pictures:
        return None

    img_data = pictures[0]
    digest = hashlib.sha1(img_data).hexdigest()[:16]
    ext = _guess_image_ext(img_data)
    out_name = f"{digest}{ext}"
    out_path = os.path.join(covers_dir, out_name)

    if not os.path.exists(out_path):
        os.makedirs(covers_dir, exist_ok=True)
        with open(out_path, "wb") as f:
            f.write(img_data)

    return out_name


def _guess_image_ext(data: bytes) -> str:
    if data[:3] == b"\xff\xd8\xff":
        return ".jpg"
    if data[:8] == b"\x89PNG\r\n\x1a\n":
        return ".png"
    return ".jpg"


# ---------------------------------------------------------------------------
# Folder image fallback (no embedded art found)
# ---------------------------------------------------------------------------

IMAGE_EXTENSIONS = {".jpg", ".jpeg", ".png", ".webp"}

_COVER_STEMS = [
    "cover", "folder", "album", "front", "albumart",
    "album art", "artwork", "art", "back", "disc", "cd",
]


def _find_folder_image(dir_path: str) -> str | None:
    """Return the path to a cover image in dir_path, or None."""
    try:
        entries = os.listdir(dir_path)
    except OSError:
        return None

    lower_map = {e.lower(): e for e in entries}

    for stem in _COVER_STEMS:
        for ext in (".jpg", ".jpeg", ".png", ".webp"):
            candidate = stem + ext
            if candidate in lower_map:
                return os.path.join(dir_path, lower_map[candidate])

    images = [
        os.path.join(dir_path, lower_map[e])
        for e in lower_map
        if Path(e).suffix.lower() in IMAGE_EXTENSIONS
    ]
    return images[0] if len(images) == 1 else None


def _copy_folder_image(image_path: str, covers_dir: str) -> str | None:
    """Copy a standalone cover image into covers_dir with a content-hash name.
    Returns the relative filename (e.g. 'a3f9c1.jpg') or None on failure."""
    try:
        with open(image_path, "rb") as f:
            data = f.read()
    except OSError:
        return None

    digest = hashlib.sha1(data).hexdigest()[:16]
    ext = Path(image_path).suffix.lower() or ".jpg"
    out_name = f"{digest}{ext}"
    out_path = os.path.join(covers_dir, out_name)

    if not os.path.exists(out_path):
        os.makedirs(covers_dir, exist_ok=True)
        with open(out_path, "wb") as f:
            f.write(data)

    return out_name


# ---------------------------------------------------------------------------
# Multi-artist normalisation
# ---------------------------------------------------------------------------

# Ordered by specificity — longer patterns before shorter ones so "; " beats ";".
_ARTIST_SPLIT_RE = re.compile(
    r"\s*;\s*"                  # semicolons:   "A; B; C"
    r"|\s+/\s+"                 # slash:        "A / B"  (NOT "AC/DC" — needs surrounding spaces)
    r"|\s+feat(?:\.|uring)\s+"  # feat.:        "A feat. B" / "A featuring B"
    r"|\s+ft\.\s+",             # ft.:          "A ft. B"
    re.IGNORECASE,
)


def _is_music_video_folder(name: str) -> bool:
    """True if a directory name looks like a music-video folder (e.g. 'Music Videos')."""
    n = name.lower()
    return "usic" in n and "ideo" in n


def _first_artist(name: str) -> str:
    """Return only the first credited artist from a compound artist tag value."""
    parts = _ARTIST_SPLIT_RE.split(name, maxsplit=1)
    return parts[0].strip() or name.strip()


def _normalize_artist_name(name: str) -> str:
    """Canonical dedup key: lowercase, non-alphanumeric → space, whitespace collapsed."""
    key = name.lower()
    key = re.sub(r"[^a-z0-9]", " ", key)
    key = re.sub(r"\s+", " ", key).strip()
    return key


def _name_richness(name: str) -> tuple[int, int]:
    """Score preferring more uppercase + more special characters (higher = better display name)."""
    capitals = sum(1 for c in name if c.isupper())
    specials = sum(1 for c in name if not c.isalnum() and not c.isspace())
    return (capitals + specials, capitals)


# ---------------------------------------------------------------------------
# Tag parsing helpers
# ---------------------------------------------------------------------------

def _str_tag(tags, *keys: str) -> str | None:
    """Try multiple tag key names; return first non-empty string found."""
    if tags is None:
        return None
    for key in keys:
        val = tags.get(key)
        if val:
            if isinstance(val, list):
                val = val[0]
            s = str(val).strip()
            if s:
                return s
    return None


def _int_tag(tags, *keys: str) -> int | None:
    raw = _str_tag(tags, *keys)
    if raw is None:
        return None
    m = re.match(r"(\d+)", raw)
    return int(m.group(1)) if m else None


# ---------------------------------------------------------------------------
# DB upsert helpers
# ---------------------------------------------------------------------------

async def _get_or_create_artist(session: AsyncSession, name: str) -> Artist:
    key = _normalize_artist_name(name)
    result = await session.execute(select(Artist).where(Artist.name_key == key))
    artist = result.scalar_one_or_none()
    if artist is None:
        artist = Artist(name=name, name_key=key)
        session.add(artist)
        await session.flush()
    else:
        # Upgrade display name if incoming variation is "richer" (more caps/specials)
        if _name_richness(name) > _name_richness(artist.name):
            artist.name = name
    return artist


async def _get_or_create_album(
    session: AsyncSession,
    artist: Artist,
    title: str,
    release_year: int | None,
    cover_art_path: str | None,
) -> Album:
    result = await session.execute(
        select(Album).where(Album.artist_id == artist.id, Album.title == title)
    )
    album = result.scalar_one_or_none()
    if album is None:
        album = Album(
            artist_id=artist.id,
            title=title,
            release_year=release_year,
            cover_art_path=cover_art_path,
        )
        session.add(album)
        await session.flush()
    elif cover_art_path and not album.cover_art_path:
        album.cover_art_path = cover_art_path
    return album


# ---------------------------------------------------------------------------
# Per-file processing
# ---------------------------------------------------------------------------

@dataclass
class MediaMetadata:
    """Metadata extracted from a single file, not yet attached to a Media row."""
    title: str
    type: MediaType
    artist_id: int | None
    album_id: int | None
    duration_seconds: float | None = None
    track_number: int | None = None
    width: int | None = None
    height: int | None = None
    cover_art_path: str | None = None
    genre: str | None = None
    genre_category: str | None = None
    year: int | None = None


async def _process_audio(
    session: AsyncSession,
    file_path: str,
    covers_dir: str,
) -> MediaMetadata | None:
    try:
        tags = await asyncio.to_thread(MutagenFile, file_path, easy=True)
        raw_tags = await asyncio.to_thread(MutagenFile, file_path)  # for cover art
    except Exception as exc:
        logger.warning("Mutagen failed for %s: %s", file_path, exc)
        tags = None
        raw_tags = None

    stem = Path(file_path).stem
    title = (_str_tag(tags, "title") or stem)
    raw_artist = _str_tag(tags, "albumartist", "artist") or "Unknown Artist"
    artist_name = _first_artist(raw_artist)
    album_title = _str_tag(tags, "album")
    track_number = _int_tag(tags, "tracknumber")
    release_year = _int_tag(tags, "date", "year")
    genre = _str_tag(tags, "genre")

    cover_rel = await asyncio.to_thread(_extract_cover_art, raw_tags, file_path, covers_dir)

    # Fallback: look for a cover image in the same folder
    if cover_rel is None:
        folder_image = _find_folder_image(str(Path(file_path).parent))
        if folder_image:
            cover_rel = await asyncio.to_thread(_copy_folder_image, folder_image, covers_dir)

    # Read duration from the non-easy object (easy=True drops .info when there are no ID3 tags)
    duration: float | None = None
    for t in (raw_tags, tags):
        if t and hasattr(t, "info") and t.info and hasattr(t.info, "length"):
            try:
                duration = float(t.info.length)
                break
            except (TypeError, ValueError):
                pass
    if _mp3_without_length_header(raw_tags):
        duration = await asyncio.to_thread(_count_mp3_duration, file_path) or duration

    artist = await _get_or_create_artist(session, artist_name)
    album: Album | None = None
    if album_title:
        album = await _get_or_create_album(session, artist, album_title, release_year, cover_rel)

    return MediaMetadata(
        title=title,
        type=MediaType.AUDIO,
        artist_id=artist.id,
        album_id=album.id if album else None,
        duration_seconds=duration,
        track_number=track_number,
        cover_art_path=cover_rel,
        genre=genre,
        genre_category=categorize_genre(genre),
        year=release_year,
    )


async def _process_video(
    session: AsyncSession,
    file_path: str,
    media_root: MediaRoot,
    covers_dir: str,
) -> MediaMetadata | None:
    probe = await asyncio.to_thread(_ffprobe, file_path)
    duration = _probe_duration(probe)
    width, height = _probe_video_dims(probe)
    stem = Path(file_path).stem
    parent = Path(file_path).parent
    parent_name = parent.name

    # Artist: prefer embedded tags, then "Artist - Title" filename parsing for
    # music-video folders, then fall back to parent folder name.
    fmt_tags = probe.get("format", {}).get("tags", {})
    raw_artist = (
        fmt_tags.get("album_artist") or fmt_tags.get("ALBUM_ARTIST")
        or fmt_tags.get("artist") or fmt_tags.get("ARTIST")
    )

    if not raw_artist and _is_music_video_folder(parent_name) and " - " in stem:
        # Parse "Artist - Title" from filename; ignore folder name as artist
        raw_artist, stem = stem.split(" - ", 1)

    title = stem

    if not raw_artist:
        # Use immediate parent directory name, unless it IS the media root
        if str(parent) != media_root.path:
            raw_artist = parent_name
    artist: Artist | None = None
    if raw_artist:
        artist = await _get_or_create_artist(session, _first_artist(raw_artist))

    genre = fmt_tags.get("genre") or fmt_tags.get("GENRE")
    year_raw = (
        fmt_tags.get("date") or fmt_tags.get("DATE")
        or fmt_tags.get("year") or fmt_tags.get("YEAR")
    )
    year_match = re.match(r"(\d{4})", year_raw) if year_raw else None
    year = int(year_match.group(1)) if year_match else None

    # Only extract thumbnail if the file actually has a video stream
    cover_art_path: str | None = None
    has_video_stream = any(
        s.get("codec_type") == "video"
        for s in probe.get("streams", [])
    )
    if has_video_stream:
        cover_art_path = await asyncio.to_thread(
            _extract_video_thumbnail, file_path, duration, covers_dir
        )

    return MediaMetadata(
        title=title,
        type=MediaType.VIDEO,
        artist_id=artist.id if artist else None,
        album_id=None,
        duration_seconds=duration,
        width=width,
        height=height,
        cover_art_path=cover_art_path,
        genre=genre,
        genre_category=categorize_genre(genre),
        year=year,
    )


# ---------------------------------------------------------------------------
# Video thumbnail extraction
# ---------------------------------------------------------------------------

def _extract_video_thumbnail(file_path: str, duration: float | None, covers_dir: str) -> str | None:
    """Extract a poster frame from a video file using ffmpeg.

    Returns the relative filename (e.g. 'vid_abc123.jpg') or None on failure.
    Uses a deterministic filename based on the file path so re-scans skip work.
    """
    offset = min(max((duration or 0) * 0.1, 2.0), 30.0)
    digest = hashlib.sha1(file_path.encode()).hexdigest()[:16]
    out_name = f"vid_{digest}.jpg"
    out_path = os.path.join(covers_dir, out_name)

    if os.path.exists(out_path):
        return out_name  # already extracted

    os.makedirs(covers_dir, exist_ok=True)
    try:
        result = subprocess.run(
            [
                "ffmpeg", "-y",
                "-ss", str(offset),
                "-i", file_path,
                "-vframes", "1",
                "-vf", "scale=320:-1",
                "-f", "image2",
                out_path,
            ],
            capture_output=True,
            timeout=30,
        )
        return out_name if result.returncode == 0 and os.path.exists(out_path) else None
    except Exception as exc:
        logger.warning("Thumbnail extraction failed for %s: %s", file_path, exc)
        return None


# ---------------------------------------------------------------------------
# FTS5 index helpers
# ---------------------------------------------------------------------------

async def _fts_upsert(
    session: AsyncSession,
    media_id: int,
    title: str,
    artist_name: str | None,
    album_title: str | None,
) -> None:
    """Insert or replace a row in the media_fts FTS5 index."""
    await session.execute(
        text("DELETE FROM media_fts WHERE media_id = :id"),
        {"id": media_id},
    )
    await session.execute(
        text(
            "INSERT INTO media_fts(media_id, title, artist_name, album_title) "
            "VALUES (:id, :title, :artist, :album)"
        ),
        {
            "id": media_id,
            "title": title,
            "artist": artist_name or "",
            "album": album_title or "",
        },
    )


async def _fts_delete(session: AsyncSession, media_ids: list[int]) -> None:
    """Remove rows from the media_fts FTS5 index."""
    for mid in media_ids:
        await session.execute(
            text("DELETE FROM media_fts WHERE media_id = :id"),
            {"id": mid},
        )


async def get_active_file_path(session: AsyncSession, media_id: int) -> str | None:
    """Return the file path to play for a media row: the first non-missing,
    non-problematic MediaFile, ordered by media_root_id (root-add order)."""
    return (await session.execute(
        select(MediaFile.file_path)
        .where(
            MediaFile.media_id == media_id,
            MediaFile.is_missing == False,  # noqa: E712
            MediaFile.has_issue == False,  # noqa: E712
        )
        .order_by(MediaFile.media_root_id)
        .limit(1)
    )).scalar_one_or_none()


# ---------------------------------------------------------------------------
# Main scan logic
# ---------------------------------------------------------------------------

def _apply_metadata(media_obj: Media, meta: MediaMetadata, overwrite: bool) -> None:
    """Copy extracted metadata onto a Media row.

    If `overwrite` is True (re-scanning the same file), all fields are
    refreshed. Otherwise (a newly-discovered file that matched an existing
    Media row in another root), only NULL fields are backfilled — the title/
    artist/album/track_number are the dedupe key and are assumed equal.
    """
    if overwrite:
        media_obj.title = meta.title
        media_obj.artist_id = meta.artist_id
        media_obj.album_id = meta.album_id
        media_obj.duration_seconds = meta.duration_seconds
        media_obj.track_number = meta.track_number
        media_obj.width = meta.width
        media_obj.height = meta.height
        media_obj.genre = meta.genre
        media_obj.genre_category = meta.genre_category
        media_obj.year = meta.year
    else:
        if media_obj.duration_seconds is None:
            media_obj.duration_seconds = meta.duration_seconds
        if media_obj.width is None:
            media_obj.width = meta.width
        if media_obj.height is None:
            media_obj.height = meta.height
        if media_obj.genre is None:
            media_obj.genre = meta.genre
            media_obj.genre_category = meta.genre_category
        if media_obj.year is None:
            media_obj.year = meta.year

    # Only set cover_art_path if we got one and didn't have one before
    if meta.cover_art_path and not media_obj.cover_art_path:
        media_obj.cover_art_path = meta.cover_art_path

    media_obj.last_scanned_at = datetime.now(timezone.utc)


async def _recompute_missing(session: AsyncSession, media_id: int) -> None:
    """Recompute Media.is_missing as True iff every MediaFile is unusable
    (missing from disk or flagged as having an issue), and keep the FTS
    index in sync with the result."""
    media_obj = await session.get(Media, media_id)
    if media_obj is None:
        return

    rows = (await session.execute(
        select(MediaFile.is_missing, MediaFile.has_issue).where(MediaFile.media_id == media_id)
    )).all()
    file_flags = [is_missing or has_issue for is_missing, has_issue in rows]
    new_missing = bool(file_flags) and all(file_flags)

    if new_missing == media_obj.is_missing:
        return

    media_obj.is_missing = new_missing
    if new_missing:
        await _fts_delete(session, [media_id])
    else:
        artist_name = (await session.get(Artist, media_obj.artist_id)).name if media_obj.artist_id else None
        album_title = (await session.get(Album, media_obj.album_id)).title if media_obj.album_id else None
        await _fts_upsert(session, media_id, media_obj.title, artist_name, album_title)


async def _lookup_existing_media_files(
    session: AsyncSession, media_root: MediaRoot, paths: list[str]
) -> dict[str, MediaFile]:
    """Look up MediaFile rows matching `paths` for one media root.

    Some CIFS/NAS shares yield filenames with bytes that aren't valid UTF-8;
    os.walk decodes those with surrogateescape, producing strings that
    SQLite/aiosqlite can't bind as a query parameter (UnicodeEncodeError).
    Such a path could never have been successfully inserted into the DB in
    the first place (the per-file insert path already rolls back and skips
    on the same error), so there's no existing row to find for it — filter
    it out before querying rather than letting it crash the batch lookup.
    """
    if not paths:
        return {}
    safe_paths = []
    for path in paths:
        try:
            path.encode("utf-8")
        except UnicodeEncodeError:
            continue
        safe_paths.append(path)
    if not safe_paths:
        return {}
    existing = await session.execute(
        select(MediaFile).where(
            MediaFile.media_root_id == media_root.id,
            MediaFile.file_path.in_(safe_paths),
        )
    )
    return {mf.file_path: mf for mf in existing.scalars().all()}


_root_locks: dict[int, asyncio.Lock] = {}


def root_lock(root_id: int) -> asyncio.Lock:
    """Per-media-root lock. Held for a whole scan, and by the format converter
    while it swaps a converted file in and updates its row, so a scan never
    sees a half-swapped file or races the row update."""
    return _root_locks.setdefault(root_id, asyncio.Lock())


async def scan_root(session: AsyncSession, media_root: MediaRoot, covers_dir: str, force: bool = False, fast: bool = False) -> int:
    """Scan one media_root under its root lock. See _scan_root_unlocked."""
    async with root_lock(media_root.id):
        return await _scan_root_unlocked(session, media_root, covers_dir, force=force, fast=fast)


async def _scan_root_unlocked(session: AsyncSession, media_root: MediaRoot, covers_dir: str, force: bool = False, fast: bool = False) -> int:
    """Scan one media_root. Returns count of upserted files.

    If `force` is True, re-extract metadata for every file even if it has
    not changed since the last scan (used by the "Refresh Metadata" action).

    If `fast` is True, also skip walking into a directory's files entirely
    when its entry count and mtime haven't changed since the last scan (see
    ScanDirectory). This catches added/removed/renamed files but not an
    existing file silently overwritten in place with the same name. Ignored
    when `force` is True.
    """
    root_id = media_root.id
    root_path_str = media_root.path
    root_path = Path(root_path_str)
    if not root_path.exists():
        logger.warning("Media root does not exist: %s", root_path)
        return 0

    try:
        from app.ws.state import manager as ws_manager
        await ws_manager.broadcast({
            "event": "library_scan_started",
            "root_id": root_id,
            "label": media_root.label,
        })
    except Exception:
        pass

    # Existing MediaFile rows are looked up per-directory below (not preloaded
    # for the whole root) to keep memory proportional to one directory's file
    # count rather than the entire library.
    seen_paths: set[str] = set()
    upserted = 0
    changed_media_ids: set[int] = set()
    folders_scanned = 0
    last_progress_broadcast = time.monotonic()

    scan_dirs_map: dict[str, ScanDirectory] = {}
    if fast and not force:
        existing_dirs = await session.execute(
            select(ScanDirectory).where(ScanDirectory.media_root_id == root_id)
        )
        scan_dirs_map = {sd.relative_path: sd for sd in existing_dirs.scalars().all()}

    # Another root nested inside this one (e.g. /media/library2/Bumpers inside
    # /media/library2) owns its files. Walking into it failed every scan with
    # "UNIQUE constraint failed: media_files.file_path" for each of its files.
    nested_roots = {
        os.path.normpath(p) for p in (await session.execute(
            select(MediaRoot.path).where(MediaRoot.id != root_id)
        )).scalars()
    }

    # Walking and stat'ing a NAS share blocks, so every filesystem call here
    # runs in a worker thread. On the event loop it froze the whole server
    # for the minutes a post-restart scan takes: API calls and WebSocket
    # events (pause, resume) were held up by 1–3 s.
    walker = os.walk(root_path)
    while True:
        step = await asyncio.to_thread(next, walker, None)
        if step is None:
            break
        dirpath, _dirs, filenames = step
        # Don't descend into sync-app version history, recycle bins, NAS
        # system folders or other roots (in place, so os.walk skips them).
        _dirs[:] = [
            d for d in _dirs
            if d.lower() not in SKIPPED_DIRS and os.path.normpath(os.path.join(dirpath, d)) not in nested_roots
        ]
        # Hidden files are never media we want: format-converter temp files
        # (".<stem>.converting.<ext>"), macOS "._*" resource forks, etc.
        filenames = [f for f in filenames if not f.startswith(".")]
        folders_scanned += 1
        if time.monotonic() - last_progress_broadcast > 1.0:
            last_progress_broadcast = time.monotonic()
            try:
                from app.ws.state import manager as ws_manager
                await ws_manager.broadcast({
                    "event": "library_scan_progress",
                    "root_id": root_id,
                    "folders_scanned": folders_scanned,
                    "files_upserted": upserted,
                })
            except Exception:
                pass

        if fast and not force:
            relative_path = os.path.relpath(dirpath, root_path)
            try:
                dir_stat = await asyncio.to_thread(os.stat, dirpath)
            except OSError:
                dir_stat = None

            if dir_stat is not None:
                entry_count = len(filenames)
                dir_mtime = datetime.fromtimestamp(dir_stat.st_mtime, tz=timezone.utc)
                existing_dir = scan_dirs_map.get(relative_path)

                if (
                    existing_dir is not None
                    and existing_dir.entry_count == entry_count
                    and dir_mtime <= existing_dir.dir_mtime.replace(tzinfo=timezone.utc)
                ):
                    # Directory unchanged since last scan — skip statting
                    # every file in it, just mark them all seen so the
                    # missing-file pass below doesn't flag them.
                    for filename in filenames:
                        suffix = Path(filename).suffix.lower()
                        if suffix in AUDIO_EXTENSIONS or suffix in VIDEO_EXTENSIONS:
                            seen_paths.add(str(Path(dirpath) / filename))
                    continue

                if existing_dir is not None:
                    existing_dir.entry_count = entry_count
                    existing_dir.dir_mtime = dir_mtime
                    existing_dir.last_scanned_at = datetime.now(timezone.utc)
                else:
                    existing_dir = ScanDirectory(
                        media_root_id=root_id,
                        relative_path=relative_path,
                        entry_count=entry_count,
                        dir_mtime=dir_mtime,
                        last_scanned_at=datetime.now(timezone.utc),
                    )
                    session.add(existing_dir)
                    scan_dirs_map[relative_path] = existing_dir

        # Batch-lookup existing MediaFile rows for just this directory's
        # media files, instead of preloading the whole root up front.
        dir_full_paths = [
            str(Path(dirpath) / filename)
            for filename in filenames
            if Path(filename).suffix.lower() in AUDIO_EXTENSIONS
            or Path(filename).suffix.lower() in VIDEO_EXTENSIONS
        ]
        existing_map = await _lookup_existing_media_files(session, media_root, dir_full_paths)
        # One worker-thread trip per folder for the known files' mtimes.
        mtimes = await asyncio.to_thread(_file_mtimes, [p for p in dir_full_paths if p in existing_map])

        for filename in sorted(filenames, key=str.lower):
            suffix = Path(filename).suffix.lower()
            full_path = str(Path(dirpath) / filename)

            if suffix in AUDIO_EXTENSIONS:
                media_type = MediaType.AUDIO
            elif suffix in VIDEO_EXTENSIONS:
                media_type = MediaType.VIDEO
            else:
                continue

            seen_paths.add(full_path)

            # Check if already scanned and unchanged
            existing_file = existing_map.get(full_path)
            if existing_file is not None:
                if existing_file.is_missing:
                    existing_file.is_missing = False
                    changed_media_ids.add(existing_file.media_id)
                mtime = mtimes.get(full_path)
                if existing_file.last_scanned_at and not force and mtime is not None:
                    file_mtime = datetime.fromtimestamp(mtime, tz=timezone.utc)
                    if existing_file.last_scanned_at.replace(tzinfo=timezone.utc) >= file_mtime:
                        continue

            logger.info("Scanning %s", full_path)
            try:
                if media_type == MediaType.AUDIO:
                    meta = await _process_audio(session, full_path, covers_dir)
                else:
                    meta = await _process_video(session, full_path, media_root, covers_dir)

                if meta is None:
                    continue

                if existing_file is not None:
                    # Re-scan of a known file: update its Media row in place
                    media_obj = await session.get(Media, existing_file.media_id)
                    if media_obj is None:
                        continue
                    _apply_metadata(media_obj, meta, overwrite=True)
                    media_obj.is_bumper = media_obj.is_bumper or media_root.is_bumper_root
                    existing_file.last_scanned_at = datetime.now(timezone.utc)
                else:
                    # Newly-discovered path: dedupe against an existing Media row
                    media_obj = (await session.execute(
                        select(Media).where(
                            Media.type == meta.type,
                            Media.artist_id == meta.artist_id,
                            Media.album_id == meta.album_id,
                            Media.title == meta.title,
                            Media.track_number == meta.track_number,
                        )
                    )).scalar_one_or_none()

                    if media_obj is not None:
                        _apply_metadata(media_obj, meta, overwrite=False)
                        media_obj.is_bumper = media_obj.is_bumper or media_root.is_bumper_root
                    else:
                        media_obj = Media(
                            title=meta.title,
                            type=meta.type,
                            artist_id=meta.artist_id,
                            album_id=meta.album_id,
                            duration_seconds=meta.duration_seconds,
                            track_number=meta.track_number,
                            width=meta.width,
                            height=meta.height,
                            cover_art_path=meta.cover_art_path,
                            genre=meta.genre,
                            genre_category=meta.genre_category,
                            year=meta.year,
                            last_scanned_at=datetime.now(timezone.utc),
                            is_bumper=media_root.is_bumper_root,
                        )
                        session.add(media_obj)
                        await session.flush()  # get media_obj.id

                    new_file = MediaFile(
                        media_id=media_obj.id,
                        media_root_id=media_root.id,
                        file_path=full_path,
                        is_missing=False,
                        last_scanned_at=datetime.now(timezone.utc),
                    )
                    session.add(new_file)
                    await session.flush()
                    existing_map[full_path] = new_file

                changed_media_ids.add(media_obj.id)

                # Update FTS index
                artist_name = (await session.get(Artist, media_obj.artist_id)).name if media_obj.artist_id else None
                album_title = (await session.get(Album, media_obj.album_id)).title if media_obj.album_id else None
                await _fts_upsert(session, media_obj.id, media_obj.title, artist_name, album_title)

                upserted += 1

                # Commit every file so a scan never holds the write lock
                # across file I/O. SQLite has one writer: every 100, then
                # every 10 files, still held it past the 10 s busy_timeout
                # on a slow NAS, so queue adds, finished-track writes and
                # logins failed with "database is locked".
                await session.commit()

            except Exception as exc:
                logger.error("Error processing %s: %s", full_path, exc, exc_info=True)
                # A failed flush/commit (e.g. a filename with bytes that
                # can't be encoded as UTF-8 for SQLite, common on CIFS/NAS
                # shares) leaves the session in a "pending rollback" state.
                # Without rolling back here, every subsequent file in this
                # scan would fail with PendingRollbackError, silently
                # truncating the scan at whatever file triggered the first
                # error.
                await session.rollback()
                # rollback() expires every object in the session; refresh
                # media_root so subsequent attribute access (media_root.id,
                # media_root.path, etc.) doesn't trigger an unawaited lazy
                # load ("greenlet_spawn has not been called").
                await session.refresh(media_root)
                # Re-sync in-memory state with the now-rolled-back session:
                # any not-yet-committed MediaFile rows added since the last
                # commit were discarded, so drop them from existing_map too.
                # Re-query is scoped to this directory's files only.
                existing_map = await _lookup_existing_media_files(session, media_root, dir_full_paths)
                if fast and not force:
                    existing_dirs = await session.execute(
                        select(ScanDirectory).where(ScanDirectory.media_root_id == root_id)
                    )
                    scan_dirs_map = {sd.relative_path: sd for sd in existing_dirs.scalars().all()}

        # Changes without an upsert (a ScanDirectory row, a file found again)
        # are flushed by the next directory's lookup, and that write lock
        # then lasted until the next commit, which could be minutes of
        # walking unchanged folders away (5.5 min after a restart). Always
        # commit: autoflush may already have emptied session.dirty, and a
        # commit with nothing written costs next to nothing.
        await session.commit()

    # Mark MediaFile rows for files no longer on disk as missing (soft-delete).
    # Query only id/path/media_id columns (not full ORM hydration of every
    # MediaFile row in the root) to find which ones are stale, then fetch
    # just those specific rows to update.
    lightweight = await session.execute(
        select(MediaFile.id, MediaFile.file_path, MediaFile.media_id).where(
            MediaFile.media_root_id == root_id
        )
    )
    stale_ids = [row.id for row in lightweight if row.file_path not in seen_paths]
    if stale_ids:
        stale_files = (await session.execute(
            select(MediaFile).where(MediaFile.id.in_(stale_ids))
        )).scalars().all()
        for mf in stale_files:
            mf.is_missing = True
            changed_media_ids.add(mf.media_id)
        logger.info("Marked %d files as missing in root %s", len(stale_files), media_root.path)

    # Recompute is_missing for every Media row whose files changed this scan
    for media_id in changed_media_ids:
        await _recompute_missing(session, media_id)

    media_root.last_scanned_at = datetime.now(timezone.utc)
    await session.commit()

    try:
        from app.ws.state import manager as ws_manager
        total = (await session.execute(
            select(func.count()).select_from(MediaFile).where(MediaFile.media_root_id == root_id)
        )).scalar_one()
        await ws_manager.broadcast({
            "event": "library_scan_complete",
            "root_id": root_id,
            "added": upserted,
            "total": total,
        })
    except Exception:
        pass

    return upserted


async def _merge_artist_into(session: AsyncSession, source: Artist, target_name: str) -> None:
    """Move all media/albums from `source` to an artist named `target_name`
    (creating it if needed), then delete `source`."""
    # Find or create the target artist
    target = (await session.execute(
        select(Artist).where(Artist.name == target_name)
    )).scalar_one_or_none()

    if target is None:
        target = Artist(name=target_name, image_path=source.image_path)
        session.add(target)
        await session.flush()

    logger.info(
        "Merging artist '%s' → '%s' (id %d → %d)",
        source.name, target.name, source.id, target.id,
    )

    # Re-attribute media rows
    media_rows = (await session.execute(
        select(Media).where(Media.artist_id == source.id)
    )).scalars().all()
    for m in media_rows:
        m.artist_id = target.id

    # Re-attribute albums (update artist_id; merge if title already exists under target)
    album_rows = (await session.execute(
        select(Album).where(Album.artist_id == source.id)
    )).scalars().all()
    for alb in album_rows:
        existing_target_album = (await session.execute(
            select(Album).where(Album.artist_id == target.id, Album.title == alb.title)
        )).scalar_one_or_none()

        if existing_target_album is None:
            alb.artist_id = target.id
        else:
            # Move media from this album to the target album, then delete
            dup_media = (await session.execute(
                select(Media).where(Media.album_id == alb.id)
            )).scalars().all()
            for m in dup_media:
                m.album_id = existing_target_album.id
                m.artist_id = target.id
            if not existing_target_album.cover_art_path and alb.cover_art_path:
                existing_target_album.cover_art_path = alb.cover_art_path
            await session.flush()
            await session.delete(alb)

    await session.flush()
    # Delete the now-empty source artist
    await session.delete(source)


async def _cleanup_compound_artists(session: AsyncSession) -> None:
    """Re-attribute media from compound-name artists to single-name artists.

    Any Artist row whose name splits into more than one part is treated as
    compound. Its media are moved to the first-name artist (created if absent),
    and the now-empty compound row is deleted.
    """
    result = await session.execute(select(Artist))
    all_artists = result.scalars().all()

    for artist in all_artists:
        first = _first_artist(artist.name)
        if first == artist.name:
            continue  # not compound — nothing to do

        await _merge_artist_into(session, artist, first)

    await session.flush()


async def _deduplicate_artists_by_key(session: AsyncSession) -> None:
    """Merge artist rows that share the same name_key (case/special-char variants).

    Backfills name_key for any rows that predate the migration, then groups by
    key. Within each group the richest display name wins; the rest are merged in.
    """
    # Backfill name_key for legacy rows that don't have it yet. Only hydrate
    # full Artist objects for rows actually needing the backfill, not the
    # whole table.
    needs_backfill = (await session.execute(
        select(Artist.id).where(Artist.name_key.is_(None))
    )).scalars().all()
    if needs_backfill:
        rows = (await session.execute(
            select(Artist).where(Artist.id.in_(needs_backfill))
        )).scalars().all()
        for artist in rows:
            artist.name_key = _normalize_artist_name(artist.name)
        await session.flush()

    # Group by normalized key using lightweight (id, name, name_key) rows —
    # avoids hydrating every Artist row in the table just to group them.
    lightweight = (await session.execute(
        select(Artist.id, Artist.name, Artist.name_key)
    )).all()

    from collections import defaultdict
    groups: dict[str, list] = defaultdict(list)
    for row in lightweight:
        groups[row.name_key or _normalize_artist_name(row.name)].append(row)

    for key, group in groups.items():
        if len(group) < 2:
            continue
        # Sort richest first; that row becomes the canonical display name
        group.sort(key=lambda a: _name_richness(a.name), reverse=True)
        keeper = group[0]
        for dup_row in group[1:]:
            logger.info(
                "Deduplicating artist %r (id=%d) → %r (id=%d)",
                dup_row.name, dup_row.id, keeper.name, keeper.id,
            )
            # Only fetch the full Artist object for rows that actually need merging.
            duplicate = await session.get(Artist, dup_row.id)
            if duplicate is not None:
                await _merge_artist_into(session, duplicate, keeper.name)
        # Ensure keeper holds the best display name (already sorted above)

    await session.flush()


async def repair_split_artists(session: AsyncSession, repairs: list[tuple[list[str], str]]) -> None:
    """Merge artists that were previously incorrectly split (e.g. "AC" + "DC")
    back into a single correctly-named artist (e.g. "AC/DC").

    `repairs` is a list of (wrong_names, correct_name) pairs. Any Artist row
    whose name is in `wrong_names` is merged into `correct_name`.
    """
    for wrong_names, correct_name in repairs:
        result = await session.execute(select(Artist).where(Artist.name.in_(wrong_names)))
        for artist in result.scalars().all():
            await _merge_artist_into(session, artist, correct_name)

    await session.flush()


async def scan_all(covers_dir: str | None = None, force: bool = False, fast: bool = False) -> dict[int, int]:
    """Scan all enabled media_roots. Returns {root_id: files_upserted}."""
    from app.config import settings as cfg
    if covers_dir is None:
        covers_dir = cfg.covers_dir

    async with AsyncSessionLocal() as session:
        result = await session.execute(
            select(MediaRoot).where(MediaRoot.enabled == True)  # noqa: E712
        )
        roots = result.scalars().all()
        counts: dict[int, int] = {}
        for root in roots:
            count = await scan_root(session, root, covers_dir, force=force, fast=fast)
            counts[root.id] = count
            logger.info("Scanned root %s: %d files upserted", root.path, count)

        # Merge compound-name artists, then deduplicate case/special-char variants
        await _cleanup_compound_artists(session)
        await _deduplicate_artists_by_key(session)
        return counts


# ---------------------------------------------------------------------------
# CLI entry point
# ---------------------------------------------------------------------------

async def _cli_main(paths: list[str]) -> None:
    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(name)s: %(message)s")
    from app.config import settings as cfg

    async with AsyncSessionLocal() as session:
        for path in paths:
            path = os.path.abspath(path)
            result = await session.execute(select(MediaRoot).where(MediaRoot.path == path))
            root = result.scalar_one_or_none()
            if root is None:
                root = MediaRoot(path=path, label=Path(path).name, enabled=True)
                session.add(root)
                await session.flush()

            count = await scan_root(session, root, cfg.covers_dir)
            print(f"Scanned {path}: {count} files upserted")

        # Print summary
        result = await session.execute(select(Media))
        all_media = result.scalars().all()
        audio = [m for m in all_media if m.type == MediaType.AUDIO]
        video = [m for m in all_media if m.type == MediaType.VIDEO]
        print(f"\nDB totals: {len(audio)} audio, {len(video)} video")

        result = await session.execute(select(Artist))
        artists = result.scalars().all()
        result = await session.execute(select(Album))
        albums = result.scalars().all()
        print(f"           {len(artists)} artists, {len(albums)} albums")


if __name__ == "__main__":
    targets = sys.argv[1:] if len(sys.argv) > 1 else []
    if not targets:
        print("Usage: python -m app.services.scanner /path/to/media [...]")
        sys.exit(1)
    asyncio.run(_cli_main(targets))
