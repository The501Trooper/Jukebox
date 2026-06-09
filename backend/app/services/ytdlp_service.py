"""yt-dlp download orchestration for the music video downloader feature."""
import asyncio
import glob
import logging
import os
import shutil
import tempfile

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import settings
from app.db.models import MediaRoot
from app.db.session import AsyncSessionLocal
from app.services import scanner as scanner_service
from app.ws.state import manager

log = logging.getLogger(__name__)


_DEFAULT_DOWNLOAD_PATH = "/data/downloads"


def _resolve_download_path() -> str:
    """Return the configured download path, defaulting to /data/downloads."""
    return settings.ytdlp_download_path or _DEFAULT_DOWNLOAD_PATH


def _build_ytdlp_cmd(url: str, artist: str, title: str, download_path: str) -> list[str]:
    cmd = [
        "yt-dlp",
        "--embed-thumbnail",
        "-f", "bestvideo[height>=1080]+bestaudio",
        "--referer", "https://www.youtube.com/",
        "--merge-output-format", "mkv",
    ]
    if settings.ytdlp_cookies_path:
        cmd += ["--cookies", os.path.join(settings.ytdlp_cookies_path, "cookies.txt")]
    if settings.ytdlp_archive_path:
        cmd += ["--download-archive", os.path.join(settings.ytdlp_archive_path, "archive.txt")]
    output_template = os.path.join(download_path, artist, f"{title}.%(ext)s")
    cmd += ["-o", output_template, url]
    return cmd


async def _run_subprocess(cmd: list[str]) -> tuple[int, str]:
    """Run a subprocess and return (returncode, stderr)."""
    proc = await asyncio.create_subprocess_exec(
        *cmd,
        stdout=asyncio.subprocess.PIPE,
        stderr=asyncio.subprocess.PIPE,
    )
    _, stderr_bytes = await proc.communicate()
    return proc.returncode, stderr_bytes.decode(errors="replace")


def _find_downloaded_file(download_path: str, artist: str, title: str) -> str | None:
    """Locate the file yt-dlp wrote (any extension)."""
    pattern = os.path.join(download_path, artist, f"{title}.*")
    matches = [f for f in glob.glob(pattern) if not f.endswith(".part")]
    return matches[0] if matches else None


def _move_to_music_videos(file_path: str, download_path: str, artist: str, title: str) -> str:
    """Move downloaded file to {download_path}/{artist}/Music Videos/{title}.ext"""
    _, ext = os.path.splitext(file_path)
    dest_dir = os.path.join(download_path, artist, "Music Videos")
    os.makedirs(dest_dir, exist_ok=True)
    dest_path = os.path.join(dest_dir, f"{title}{ext}")
    shutil.move(file_path, dest_path)
    return dest_path


async def _embed_metadata(file_path: str, artist: str, title: str) -> None:
    """Re-mux the video with artist/title metadata using ffmpeg -c copy."""
    _, ext = os.path.splitext(file_path)
    fd, tmp_path = tempfile.mkstemp(suffix=ext, dir=os.path.dirname(file_path))
    os.close(fd)
    try:
        cmd = [
            settings.ffmpeg_bin, "-y",
            "-i", file_path,
            "-metadata", f"artist={artist}",
            "-metadata", f"title={title}",
            "-c", "copy",
            tmp_path,
        ]
        returncode, stderr = await _run_subprocess(cmd)
        if returncode != 0:
            log.warning("ffmpeg metadata embed failed (non-fatal): %s", stderr[-500:])
            os.unlink(tmp_path)
            return
        os.replace(tmp_path, file_path)
    except Exception:
        if os.path.exists(tmp_path):
            os.unlink(tmp_path)
        raise


async def _ensure_media_root(session: AsyncSession, download_path: str) -> MediaRoot:
    """Ensure a MediaRoot row exists for download_path; create it if needed."""
    result = await session.execute(select(MediaRoot).where(MediaRoot.path == download_path))
    root = result.scalar_one_or_none()
    if root is None:
        root = MediaRoot(path=download_path, label="Downloads", enabled=True)
        session.add(root)
        await session.commit()
        await session.refresh(root)
    return root


async def run_download(url: str, artist: str, title: str) -> None:
    """Full pipeline: download → move → embed metadata → scan → broadcast."""
    async with AsyncSessionLocal() as session:
        try:
            download_path = _resolve_download_path()
            os.makedirs(os.path.join(download_path, artist), exist_ok=True)

            cmd = _build_ytdlp_cmd(url, artist, title, download_path)
            log.info("Starting yt-dlp: %s", " ".join(cmd))
            returncode, stderr = await _run_subprocess(cmd)

            if returncode != 0:
                # Check if it was skipped by the archive (exit 0 not guaranteed on all versions)
                if "has already been recorded in the archive" in stderr:
                    raise RuntimeError("Video is already in the download archive and was skipped.")
                raise RuntimeError(f"yt-dlp failed (exit {returncode}):\n{stderr[-1000:]}")

            file_path = _find_downloaded_file(download_path, artist, title)
            if file_path is None:
                raise RuntimeError(f"yt-dlp reported success but no output file found for '{title}'")

            file_path = _move_to_music_videos(file_path, download_path, artist, title)
            await _embed_metadata(file_path, artist, title)

            root = await _ensure_media_root(session, download_path)
            await scanner_service.scan_root(session, root, settings.covers_dir)

            await manager.broadcast({"event": "ytdlp_complete", "status": "success", "title": title, "artist": artist})
            log.info("yt-dlp download complete: %s / %s", artist, title)

        except Exception as exc:
            log.error("yt-dlp download failed: %s", exc)
            await manager.broadcast({"event": "ytdlp_complete", "status": "error", "message": str(exc)})
