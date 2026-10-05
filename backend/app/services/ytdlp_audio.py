"""yt-dlp audio-only downloads (single tracks + YouTube Music albums)."""
import asyncio
import glob
import json
import logging
import os
import re
import shutil
import tempfile
from collections import Counter
from dataclasses import dataclass, field

from mutagen import File as MutagenFile

from app.config import settings
from app.db.session import AsyncSessionLocal
from app.services import scanner as scanner_service
from app.services.app_config import get_config_value
from app.services.scanner import _first_artist
from app.services.ytdlp_service import _ensure_media_root, _resolve_download_path, _sanitize_for_path
from app.ws.state import manager

log = logging.getLogger(__name__)

_TOPIC_SUFFIX = " - Topic"
_ALBUM_TITLE_PREFIX_RE = re.compile(r"^Album\s*[-–]\s*")
_MAX_COMPONENT_LEN = 150

AUDIO_ARCHIVE_FILENAME = "archive-audio.txt"
_INFO_SUFFIX = ".info.json"
_NON_AUDIO_EXTS = {".json", ".jpg", ".jpeg", ".png", ".webp", ".part", ".ytdl"}
# Center-crop the (often 16:9) YouTube thumbnail to a square before embedding.
_SQUARE_COVER_PPA = (
    "ThumbnailsConvertor+FFmpeg_o:-c:v mjpeg -qmin 1 -qscale:v 1 "
    "-vf crop=\"'if(gt(ih,iw),iw,ih)':'if(gt(iw,ih),ih,iw)'\""
)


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


def _build_ytdlp_audio_cmd(url: str, staging_dir: str, audio_format: str, is_album: bool) -> list[str]:
    cmd = [
        "yt-dlp",
        "-f", "bestaudio[ext=m4a]/bestaudio",
        "-x", "--audio-format", audio_format,
        "--embed-thumbnail", "--convert-thumbnails", "jpg",
        "--ppa", _SQUARE_COVER_PPA,
        "--embed-metadata",
        "--write-info-json", "--no-write-playlist-metafiles",
        "--referer", "https://www.youtube.com/",
        # YouTube's player JS needs a JS runtime to deobfuscate signatures.
        "--js-runtimes", "deno",
        "--remote-components", "ejs:github",
    ]
    cmd += ["--yes-playlist", "--ignore-errors"] if is_album else ["--no-playlist"]
    if settings.ytdlp_cookies_path:
        cmd += ["--cookies", os.path.join(settings.ytdlp_cookies_path, "cookies.txt")]
    if settings.ytdlp_archive_path:
        cmd += ["--download-archive", os.path.join(settings.ytdlp_archive_path, AUDIO_ARCHIVE_FILENAME)]
    cmd += ["-o", os.path.join(staging_dir, "%(id)s.%(ext)s"), url]
    return cmd


async def _run_ytdlp(cmd: list[str]) -> tuple[int, str, str]:
    """Run yt-dlp and return (returncode, stdout, stderr)."""
    proc = await asyncio.create_subprocess_exec(
        *cmd, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE,
    )
    out, err = await proc.communicate()
    return proc.returncode, out.decode(errors="replace"), err.decode(errors="replace")


def _collect_staged_downloads(staging_dir: str) -> list[tuple[str, dict]]:
    """Pair each <id>.info.json with its extracted audio file; info-only entries are dropped."""
    downloads = []
    for info_path in sorted(glob.glob(os.path.join(glob.escape(staging_dir), f"*{_INFO_SUFFIX}"))):
        stem = info_path[: -len(_INFO_SUFFIX)]
        audio = [
            p for p in glob.glob(f"{glob.escape(stem)}.*")
            if os.path.splitext(p)[1].lower() not in _NON_AUDIO_EXTS
        ]
        if not audio:
            continue
        with open(info_path, encoding="utf-8") as f:
            downloads.append((audio[0], json.load(f)))
    return downloads


def _ytdlp_error_lines(output: str) -> list[str]:
    return [line[len("ERROR: "):].strip() for line in output.splitlines() if line.startswith("ERROR: ")]


@dataclass
class FinalizeResult:
    added: list[str] = field(default_factory=list)
    skipped: list[str] = field(default_factory=list)
    album: str | None = None
    artist: str | None = None


def _finalize_downloads(downloads: list[tuple[str, dict]], download_path: str, is_album: bool) -> FinalizeResult:
    """Tag each staged file and move it into the library; skip files whose destination exists."""
    result = FinalizeResult()
    album_artist = _choose_album_artist([info for _, info in downloads]) if is_album else None
    for audio_path, info in sorted(downloads, key=lambda d: d[1].get("playlist_index") or 0):
        tags = _audio_tags_from_info(info, album_artist=album_artist, is_album=is_album)
        result.album = result.album or tags.album
        result.artist = result.artist or tags.albumartist
        dest = _audio_dest_path(download_path, tags, os.path.splitext(audio_path)[1])
        if os.path.exists(dest):
            log.info("Audio download skipped, destination exists: %s", dest)
            result.skipped.append(tags.title)
            continue
        _write_audio_tags(audio_path, tags)
        os.makedirs(os.path.dirname(dest), exist_ok=True)
        shutil.move(audio_path, dest)
        result.added.append(tags.title)
    return result


async def run_audio_download(url: str, is_album: bool) -> None:
    """Full pipeline: yt-dlp → tag → move into library → scan → broadcast."""
    download_path = _resolve_download_path()
    # System temp, not under download_path, so a concurrent scan never sees half-processed files.
    staging_dir = tempfile.mkdtemp(prefix="jukebox-ytdlp-")
    async with AsyncSessionLocal() as session:
        try:
            audio_format = await get_config_value(session, "ytdlp_audio_format")
            cmd = _build_ytdlp_audio_cmd(url, staging_dir, audio_format, is_album)
            log.info("Starting yt-dlp (audio): %s", " ".join(cmd))
            returncode, stdout, stderr = await _run_ytdlp(cmd)

            downloads = _collect_staged_downloads(staging_dir)
            if not downloads:
                if "has already been recorded in the archive" in stdout + stderr:
                    raise RuntimeError("Already in the audio download archive — nothing new to download.")
                raise RuntimeError(f"yt-dlp failed (exit {returncode}):\n{stderr[-1000:]}")

            result = await asyncio.to_thread(_finalize_downloads, downloads, download_path, is_album)
            if result.added:
                root = await _ensure_media_root(session, download_path)
                await scanner_service.scan_root(session, root, settings.covers_dir)

            await manager.broadcast({
                "event": "ytdlp_complete",
                "mode": "audio",
                "status": "success",
                "added": len(result.added),
                "skipped": len(result.skipped),
                "errors": _ytdlp_error_lines(stderr),
                "album": result.album,
                "artist": result.artist,
            })
            log.info("yt-dlp audio download complete: %d added, %d skipped", len(result.added), len(result.skipped))

        except Exception as exc:
            log.error("yt-dlp audio download failed: %s", exc)
            await manager.broadcast({"event": "ytdlp_complete", "mode": "audio", "status": "error", "message": str(exc)})
        finally:
            shutil.rmtree(staging_dir, ignore_errors=True)
