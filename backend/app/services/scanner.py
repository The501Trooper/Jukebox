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
from datetime import datetime, timezone
from pathlib import Path

from mutagen import File as MutagenFile
from sqlalchemy import delete, select, text, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models import Album, Artist, Media, MediaFile, MediaRoot, MediaType
from app.db.session import AsyncSessionLocal

logger = logging.getLogger(__name__)

AUDIO_EXTENSIONS = {".mp3", ".flac", ".m4a", ".ogg", ".wav", ".aac", ".opus", ".wv"}
VIDEO_EXTENSIONS = {".mp4", ".mkv", ".avi", ".mov", ".webm", ".m4v"}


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
# Genre canonicalization
# ---------------------------------------------------------------------------

_genre_map: dict[str, str] | None = None


def _load_genre_map() -> dict[str, str]:
    global _genre_map
    if _genre_map is not None:
        return _genre_map
    import yaml
    map_path = os.path.join(os.path.dirname(__file__), "..", "data", "genre_map.yaml")
    try:
        with open(map_path, encoding="utf-8") as f:
            raw: dict[str, list[str]] = yaml.safe_load(f) or {}
        _genre_map = {alias.lower(): canonical for canonical, aliases in raw.items() for alias in aliases}
    except Exception:
        _genre_map = {}
    return _genre_map


def _canonical_genre(raw: str | None) -> str | None:
    if not raw:
        return None
    mapping = _load_genre_map()
    # Try exact lowercase match first, then strip trailing numbers/parens (e.g. "Rock (123)")
    key = raw.strip().lower()
    if key in mapping:
        return mapping[key]
    # Partial: strip anything after first '(' or digit cluster
    clean = re.sub(r"\s*[\(\d].*$", "", key).strip()
    return mapping.get(clean)


# ---------------------------------------------------------------------------
# Multi-artist normalisation
# ---------------------------------------------------------------------------

# Ordered by specificity — longer patterns before shorter ones so "; " beats ";".
_ARTIST_SPLIT_RE = re.compile(
    r"\s*;\s*"                  # semicolons:   "A; B; C"
    r"|\s+/\s+"                 # slash:        "A / B"  (not "AC/DC")
    r"|\s+feat(?:\.|uring)\s+"  # feat.:        "A feat. B" / "A featuring B"
    r"|\s+ft\.\s+",             # ft.:          "A ft. B"
    re.IGNORECASE,
)


def _first_artist(name: str) -> str:
    """Return only the first credited artist from a compound artist tag value."""
    parts = _ARTIST_SPLIT_RE.split(name, maxsplit=1)
    return parts[0].strip() or name.strip()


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
    result = await session.execute(select(Artist).where(Artist.name == name))
    artist = result.scalar_one_or_none()
    if artist is None:
        artist = Artist(name=name)
        session.add(artist)
        await session.flush()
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

async def _process_audio(
    session: AsyncSession,
    file_path: str,
    media_root: MediaRoot,
    covers_dir: str,
) -> Media | None:
    try:
        tags = await asyncio.to_thread(MutagenFile, file_path, easy=True)
        raw_tags = await asyncio.to_thread(MutagenFile, file_path)  # for cover art
    except Exception as exc:
        logger.warning("Mutagen failed for %s: %s", file_path, exc)
        tags = None
        raw_tags = None

    stem = Path(file_path).stem
    title = (_str_tag(tags, "title") or stem)
    raw_artist = _str_tag(tags, "artist", "albumartist") or "Unknown Artist"
    artist_name = _first_artist(raw_artist)
    album_title = _str_tag(tags, "album")
    track_number = _int_tag(tags, "tracknumber")
    release_year = _int_tag(tags, "date", "year")
    genre = _canonical_genre(_str_tag(tags, "genre"))

    cover_rel = await asyncio.to_thread(_extract_cover_art, raw_tags, file_path, covers_dir)

    # Read duration from the non-easy object (easy=True drops .info when there are no ID3 tags)
    duration: float | None = None
    for t in (raw_tags, tags):
        if t and hasattr(t, "info") and t.info and hasattr(t.info, "length"):
            try:
                duration = float(t.info.length)
                break
            except (TypeError, ValueError):
                pass

    artist = await _get_or_create_artist(session, artist_name)
    album: Album | None = None
    if album_title:
        album = await _get_or_create_album(session, artist, album_title, release_year, cover_rel)

    return Media(
        title=title,
        file_path=file_path,
        type=MediaType.AUDIO,
        artist_id=artist.id,
        album_id=album.id if album else None,
        media_root_id=media_root.id,
        duration_seconds=duration,
        track_number=track_number,
        release_year=release_year,
        genre=genre,
        last_scanned_at=datetime.now(timezone.utc),
    )


async def _process_video(
    session: AsyncSession,
    file_path: str,
    media_root: MediaRoot,
    covers_dir: str,
) -> Media | None:
    probe = await asyncio.to_thread(_ffprobe, file_path)
    duration = _probe_duration(probe)
    width, height = _probe_video_dims(probe)
    title = Path(file_path).stem

    # Artist/genre/year: prefer embedded tags, fall back to parent folder name
    fmt_tags = probe.get("format", {}).get("tags", {})
    raw_artist = (
        fmt_tags.get("artist") or fmt_tags.get("ARTIST")
        or fmt_tags.get("album_artist") or fmt_tags.get("ALBUM_ARTIST")
    )
    video_genre = fmt_tags.get("genre") or fmt_tags.get("GENRE") or None
    video_year_raw = fmt_tags.get("date") or fmt_tags.get("DATE") or fmt_tags.get("year") or fmt_tags.get("YEAR")
    video_year: int | None = None
    if video_year_raw:
        import re as _re
        m = _re.match(r"(\d{4})", str(video_year_raw))
        video_year = int(m.group(1)) if m else None
    if not raw_artist:
        # Use immediate parent directory name, unless it IS the media root
        parent = Path(file_path).parent
        if str(parent) != media_root.path:
            raw_artist = parent.name
    artist: Artist | None = None
    if raw_artist:
        artist = await _get_or_create_artist(session, _first_artist(raw_artist))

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

    return Media(
        title=title,
        file_path=file_path,
        type=MediaType.VIDEO,
        artist_id=artist.id if artist else None,
        media_root_id=media_root.id,
        duration_seconds=duration,
        width=width,
        height=height,
        cover_art_path=cover_art_path,
        genre=video_genre,
        release_year=video_year,
        last_scanned_at=datetime.now(timezone.utc),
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


# ---------------------------------------------------------------------------
# Main scan logic
# ---------------------------------------------------------------------------

async def scan_root(session: AsyncSession, media_root: MediaRoot, covers_dir: str) -> int:
    """Scan one media_root. Returns count of upserted files."""
    root_path = Path(media_root.path)
    if not root_path.exists():
        logger.warning("Media root does not exist: %s", root_path)
        return 0

    # Collect all known MediaFile rows for this root (for removal detection)
    existing_mf = await session.execute(
        select(MediaFile.id, MediaFile.file_path, MediaFile.media_id)
        .where(MediaFile.media_root_id == media_root.id)
    )
    # file_path → (mediafile_id, media_id)
    existing_map: dict[str, tuple[int, int]] = {
        row.file_path: (row.id, row.media_id) for row in existing_mf
    }
    seen_paths: set[str] = set()
    upserted = 0

    for dirpath, _dirs, filenames in os.walk(root_path):
        for filename in sorted(filenames):
            suffix = Path(filename).suffix.lower()
            full_path = str(Path(dirpath) / filename)

            if suffix in AUDIO_EXTENSIONS:
                media_type = MediaType.AUDIO
            elif suffix in VIDEO_EXTENSIONS:
                media_type = MediaType.VIDEO
            else:
                continue

            seen_paths.add(full_path)

            # Check if already scanned via MediaFile
            mf_entry = existing_map.get(full_path)
            if mf_entry is not None:
                mf_id, media_id = mf_entry
                mf_obj = await session.get(MediaFile, mf_id)
                if mf_obj:
                    if mf_obj.is_missing:
                        mf_obj.is_missing = False
                    if mf_obj.last_scanned_at:
                        try:
                            mtime = os.path.getmtime(full_path)
                            file_mtime = datetime.fromtimestamp(mtime, tz=timezone.utc)
                            if mf_obj.last_scanned_at.replace(tzinfo=timezone.utc) >= file_mtime:
                                continue
                        except OSError:
                            pass

            logger.info("Scanning %s", full_path)
            try:
                if media_type == MediaType.AUDIO:
                    new_media = await _process_audio(session, full_path, media_root, covers_dir)
                else:
                    new_media = await _process_video(session, full_path, media_root, covers_dir)

                if new_media is None:
                    continue

                final_media_id: int | None = None

                if mf_entry is not None:
                    # Update existing Media record
                    _mf_id, existing_id = mf_entry
                    existing_obj = await session.get(Media, existing_id)
                    if existing_obj:
                        existing_obj.title = new_media.title
                        existing_obj.artist_id = new_media.artist_id
                        existing_obj.album_id = new_media.album_id
                        existing_obj.duration_seconds = new_media.duration_seconds
                        existing_obj.track_number = new_media.track_number
                        existing_obj.release_year = new_media.release_year
                        existing_obj.genre = new_media.genre
                        existing_obj.width = new_media.width
                        existing_obj.height = new_media.height
                        existing_obj.last_scanned_at = new_media.last_scanned_at
                        if new_media.cover_art_path and not existing_obj.cover_art_path:
                            existing_obj.cover_art_path = new_media.cover_art_path
                        existing_obj.is_missing = False
                        final_media_id = existing_id
                    # Update MediaFile timestamp
                    mf_obj2 = await session.get(MediaFile, _mf_id)
                    if mf_obj2:
                        mf_obj2.last_scanned_at = new_media.last_scanned_at
                        mf_obj2.is_missing = False
                else:
                    # New file: try dedup match by (title, artist_id, album_id, duration±1s)
                    dup_media = await _find_duplicate_media(session, new_media)
                    if dup_media is not None:
                        logger.info(
                            "Dedup: %s matches existing media_id=%d — adding MediaFile only",
                            full_path, dup_media.id,
                        )
                        final_media_id = dup_media.id
                    else:
                        # Genuinely new track — create Media row
                        session.add(new_media)
                        await session.flush()
                        final_media_id = new_media.id
                        # Keep Media.file_path in sync (first known path)
                        new_media.file_path = full_path

                    # Create MediaFile row for this physical path
                    mf = MediaFile(
                        media_id=final_media_id,
                        media_root_id=media_root.id,
                        file_path=full_path,
                        is_missing=False,
                        last_scanned_at=datetime.now(timezone.utc),
                    )
                    session.add(mf)
                    await session.flush()

                # Update FTS index
                if final_media_id is not None:
                    artist_name = (await session.get(Artist, new_media.artist_id)).name if new_media.artist_id else None
                    album_title = (await session.get(Album, new_media.album_id)).title if new_media.album_id else None
                    await _fts_upsert(session, final_media_id, new_media.title, artist_name, album_title)

                upserted += 1

            except Exception as exc:
                logger.error("Error processing %s: %s", full_path, exc, exc_info=True)

    # Mark MediaFile rows for files no longer on disk as missing
    stale_mf_ids = [mfid for path, (mfid, _mid) in existing_map.items() if path not in seen_paths]
    stale_media_ids = list({_mid for path, (_mfid, _mid) in existing_map.items() if path not in seen_paths})
    if stale_mf_ids:
        await session.execute(
            update(MediaFile).where(MediaFile.id.in_(stale_mf_ids)).values(is_missing=True)
        )
        logger.info("Marked %d MediaFile rows as missing in root %s", len(stale_mf_ids), media_root.path)

    # Recompute Media.is_missing: missing iff ALL its media_files are missing
    if stale_media_ids:
        await _recompute_media_missing(session, stale_media_ids)

    media_root.last_scanned_at = datetime.now(timezone.utc)
    await session.commit()
    return upserted


async def _find_duplicate_media(session: AsyncSession, candidate: Media) -> Media | None:
    """Return an existing Media row that matches candidate by title + artist + album + duration ±1s."""
    if candidate.duration_seconds is None:
        return None
    dur_min = candidate.duration_seconds - 1.0
    dur_max = candidate.duration_seconds + 1.0
    filters = [
        Media.title == candidate.title,
        Media.type == candidate.type,
        Media.duration_seconds >= dur_min,
        Media.duration_seconds <= dur_max,
        Media.is_missing == False,  # noqa: E712
    ]
    if candidate.artist_id is not None:
        filters.append(Media.artist_id == candidate.artist_id)
    if candidate.album_id is not None:
        filters.append(Media.album_id == candidate.album_id)

    result = (await session.execute(select(Media).where(*filters).limit(1))).scalar_one_or_none()
    return result


async def _recompute_media_missing(session: AsyncSession, media_ids: list[int]) -> None:
    """Set Media.is_missing = True iff ALL associated MediaFile rows are missing."""
    from sqlalchemy import and_, exists as sa_exists
    for mid in media_ids:
        has_available = (await session.execute(
            select(MediaFile.id)
            .where(MediaFile.media_id == mid, MediaFile.is_missing == False)  # noqa: E712
            .limit(1)
        )).scalar_one_or_none()
        media_obj = await session.get(Media, mid)
        if media_obj:
            media_obj.is_missing = has_available is None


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

        # Find or create the target single-name artist
        target = (await session.execute(
            select(Artist).where(Artist.name == first)
        )).scalar_one_or_none()

        if target is None:
            target = Artist(name=first, image_path=artist.image_path)
            session.add(target)
            await session.flush()

        logger.info(
            "Merging compound artist '%s' → '%s' (id %d → %d)",
            artist.name, target.name, artist.id, target.id,
        )

        # Re-attribute media rows
        media_rows = (await session.execute(
            select(Media).where(Media.artist_id == artist.id)
        )).scalars().all()
        for m in media_rows:
            m.artist_id = target.id

        # Re-attribute albums (update artist_id; merge if title already exists under target)
        album_rows = (await session.execute(
            select(Album).where(Album.artist_id == artist.id)
        )).scalars().all()
        for alb in album_rows:
            existing_target_album = (await session.execute(
                select(Album).where(Album.artist_id == target.id, Album.title == alb.title)
            )).scalar_one_or_none()

            if existing_target_album is None:
                alb.artist_id = target.id
            else:
                # Move media from this album to the target album, then delete
                await session.execute(
                    select(Media).where(Media.album_id == alb.id)
                )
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
        # Delete the now-empty compound artist
        await session.delete(artist)

    await session.flush()


async def scan_all(covers_dir: str | None = None) -> dict[int, int]:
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
            count = await scan_root(session, root, covers_dir)
            counts[root.id] = count
            logger.info("Scanned root %s: %d files upserted", root.path, count)
            try:
                from app.ws.state import manager as ws_manager
                total = (await session.execute(
                    select(Media).where(Media.media_root_id == root.id)
                )).scalars().all()
                await ws_manager.broadcast({
                    "event": "library_scan_complete",
                    "root_id": root.id,
                    "added": count,
                    "total": len(total),
                })
            except Exception:
                pass

        # Merge any compound-name artists that exist from previous scans
        await _cleanup_compound_artists(session)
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
