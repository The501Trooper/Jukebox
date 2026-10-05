"""yt-dlp audio-only downloads (single tracks + YouTube Music albums)."""
import logging
import os
import re
from collections import Counter
from dataclasses import dataclass

from mutagen import File as MutagenFile

from app.services.scanner import _first_artist
from app.services.ytdlp_service import _sanitize_for_path

log = logging.getLogger(__name__)

_TOPIC_SUFFIX = " - Topic"
_ALBUM_TITLE_PREFIX_RE = re.compile(r"^Album\s*[-–]\s*")
_MAX_COMPONENT_LEN = 150


@dataclass
class AudioTags:
    title: str
    artist: str
    albumartist: str
    album: str | None
    tracknumber: int | None
    year: int | None


def _primary_artist(info: dict) -> str:
    """First credited artist for a track, from yt-dlp's info dict."""
    artists = info.get("artists")
    if isinstance(artists, list) and artists:
        raw = str(artists[0])
    else:
        raw = str(info.get("artist") or info.get("creator") or info.get("uploader") or info.get("channel") or "")
    if raw.endswith(_TOPIC_SUFFIX):
        raw = raw[: -len(_TOPIC_SUFFIX)]
    raw = raw.strip()
    return _first_artist(raw) if raw else "Unknown Artist"


def _choose_album_artist(infos: list[dict]) -> str:
    """Most frequent primary artist across an album's tracks; ties go to the earliest track."""
    ordered = sorted(infos, key=lambda i: i.get("playlist_index") or 0)
    counts = Counter(_primary_artist(i) for i in ordered)
    return counts.most_common(1)[0][0] if counts else "Unknown Artist"


def _year_from_info(info: dict) -> int | None:
    if isinstance(info.get("release_year"), int):
        return info["release_year"]
    for key in ("release_date", "upload_date"):
        value = str(info.get(key) or "")
        if len(value) >= 4 and value[:4].isdigit():
            return int(value[:4])
    return None


def _audio_tags_from_info(info: dict, album_artist: str | None = None, is_album: bool = False) -> AudioTags:
    artist = _primary_artist(info)
    album = (info.get("album") or "").strip() or None
    if album is None and is_album and info.get("playlist_title"):
        album = _ALBUM_TITLE_PREFIX_RE.sub("", str(info["playlist_title"])).strip() or None
    track = info.get("playlist_index") if is_album else info.get("track_number")
    return AudioTags(
        title=(info.get("track") or info.get("title") or "Unknown Title").strip(),
        artist=artist,
        albumartist=album_artist or artist,
        album=album,
        tracknumber=track if isinstance(track, int) and track > 0 else None,
        year=_year_from_info(info),
    )


def _safe_component(value: str, fallback: str) -> str:
    """Filesystem-safe single path component (no traversal, NAS-safe, length-capped)."""
    cleaned = _sanitize_for_path(value)[:_MAX_COMPONENT_LEN].rstrip(". ")
    return cleaned or fallback


def _audio_dest_path(download_path: str, tags: AudioTags, ext: str) -> str:
    artist_dir = _safe_component(tags.albumartist, "Unknown Artist")
    title = _safe_component(tags.title, "Unknown Title")
    if tags.album:
        album_dir = _safe_component(tags.album, "Unknown Album")
        name = f"{tags.tracknumber:02d} - {title}" if tags.tracknumber else title
    else:
        album_dir = "Singles"
        name = title
    return os.path.join(download_path, artist_dir, album_dir, f"{name}{ext}")


def _write_audio_tags(file_path: str, tags: AudioTags) -> None:
    """Overwrite the file's core tags so the scanner sees exactly these values."""
    try:
        audio = MutagenFile(file_path, easy=True)
    except Exception as exc:
        raise RuntimeError(f"Could not read audio file {file_path}: {exc}") from exc
    if audio is None:
        raise RuntimeError(f"Unsupported audio file: {file_path}")
    if audio.tags is None:
        audio.add_tags()

    values = {
        "title": tags.title,
        "artist": tags.artist,
        "albumartist": tags.albumartist,
        "album": tags.album,
        "tracknumber": str(tags.tracknumber) if tags.tracknumber else None,
        "date": str(tags.year) if tags.year else None,
    }
    for key, value in values.items():
        if value is not None:
            audio[key] = value
        elif key in audio:
            del audio[key]
    audio.save()
