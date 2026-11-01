"""yt-dlp download orchestration for the music video downloader feature."""
import asyncio
import glob
import logging
import os
import re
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
_DEFAULT_PATH_TEMPLATE = "{artist}/{artist} - {title}"
_FALLBACK_FORMATS = ["mkv", "mp4", "webm"]

_UNSAFE_PATH_CHARS = re.compile(r'[/\\:*?"<>|]')


def _resolve_download_path() -> str:
    """Return the configured download path, defaulting to /data/downloads."""
    return settings.ytdlp_download_path or _DEFAULT_DOWNLOAD_PATH


def _sanitize_for_path(value: str) -> str:
    """Strip characters that are invalid in filenames on common filesystems."""
    return _UNSAFE_PATH_CHARS.sub("_", value).strip()


def _render_path_template(template: str, artist: str, title: str) -> str:
    """Render the path template with sanitized artist and title values."""
    return template.format(
        artist=_sanitize_for_path(artist),
        title=_sanitize_for_path(title),
    )


# Chrome and Edge on Windows encrypt cookies with OS keys this Linux container
# can't read, so only Firefox (plain SQLite) is offered for now.
COOKIE_BROWSERS = ("firefox",)


def _cookies_txt_args() -> list[str]:
    if not settings.ytdlp_cookies_path:
        return []
    return ["--cookies", os.path.join(settings.ytdlp_cookies_path, "cookies.txt")]


def _cookie_attempts(browser: str) -> list[list[str]]:
    """Cookie options to try, in order: the admin's chosen browser, then cookies.txt.

    YouTube now often rejects exported cookies.txt files, so a live browser
    profile goes first. Always at least one (possibly empty) attempt.
    """
    attempts = []
    if browser in COOKIE_BROWSERS:
        spec = browser
        if settings.ytdlp_browser_profile:
            spec += f":{settings.ytdlp_browser_profile}"
        attempts.append(["--cookies-from-browser", spec])
    if settings.ytdlp_cookies_path:
        attempts.append(_cookies_txt_args())
    return attempts or [[]]


def _build_ytdlp_cmd(
    url: str,
    artist: str,
    title: str,
    download_path: str,
    path_template: str = _DEFAULT_PATH_TEMPLATE,
    preferred_format: str = "mkv",
    cookie_args: list[str] | None = None,
) -> list[str]:
    fallbacks = [preferred_format] + [f for f in _FALLBACK_FORMATS if f != preferred_format]
    merge_format = "/".join(fallbacks)

    cmd = [
        "yt-dlp",
        "--embed-thumbnail",
        # Falls back gracefully: YouTube doesn't always expose split
        # video+audio DASH formats for every client/video, which made the
        # strict "bestvideo[height>=1080]+bestaudio" selector hard-fail.
        "-f", "bestvideo[height>=1080]+bestaudio/best[height>=1080]/bestvideo+bestaudio/best",
        "--referer", "https://www.youtube.com/",
        "--merge-output-format", merge_format,
        # YouTube's player JS needs a JS runtime to deobfuscate signatures.
        "--js-runtimes", "deno",
        "--remote-components", "ejs:github",
    ]
    cmd += _cookies_txt_args() if cookie_args is None else cookie_args
    if settings.ytdlp_archive_path:
        cmd += ["--download-archive", os.path.join(settings.ytdlp_archive_path, "archive.txt")]
    subpath = _render_path_template(path_template, artist, title)
    output_template = os.path.join(download_path, f"{subpath}.%(ext)s")
    os.makedirs(os.path.dirname(output_template), exist_ok=True)
    # "--" stops yt-dlp from parsing a user-supplied URL as an option (e.g. "--exec=...").
    cmd += ["-o", output_template, "--", url]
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


def _find_downloaded_file(download_path: str, subpath: str) -> str | None:
    """Locate the file yt-dlp wrote (any extension)."""
    pattern = os.path.join(download_path, f"{subpath}.*")
    matches = [f for f in glob.glob(pattern) if not f.endswith(".part")]
    return matches[0] if matches else None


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
    """Full pipeline: download → embed metadata → scan → broadcast."""
    async with AsyncSessionLocal() as session:
        try:
            from app.services.app_config import get_config_value

            download_path = _resolve_download_path()
            path_template = await get_config_value(session, "ytdlp_path_template")
            preferred_format = await get_config_value(session, "ytdlp_preferred_format")

            browser = await get_config_value(session, "ytdlp_cookies_browser")

            for cookie_args in _cookie_attempts(browser):
                cmd = _build_ytdlp_cmd(url, artist, title, download_path, path_template, preferred_format, cookie_args)
                log.info("Starting yt-dlp: %s", " ".join(cmd))
                returncode, stderr = await _run_subprocess(cmd)
                if returncode == 0 or "has already been recorded in the archive" in stderr:
                    break
                log.warning("yt-dlp failed with %s; trying the next cookie source", cookie_args or "no cookies")

            if returncode != 0:
                # Check if it was skipped by the archive (exit 0 not guaranteed on all versions)
                if "has already been recorded in the archive" in stderr:
                    raise RuntimeError("Video is already in the download archive and was skipped.")
                raise RuntimeError(f"yt-dlp failed (exit {returncode}):\n{stderr[-1000:]}")

            subpath = _render_path_template(path_template, artist, title)
            file_path = _find_downloaded_file(download_path, subpath)
            if file_path is None:
                raise RuntimeError(f"yt-dlp reported success but no output file found for '{title}'")

            await _embed_metadata(file_path, artist, title)

            root = await _ensure_media_root(session, download_path)
            await scanner_service.scan_root(session, root, settings.covers_dir)

            await manager.broadcast({"event": "ytdlp_complete", "mode": "video", "status": "success", "title": title, "artist": artist})
            log.info("yt-dlp download complete: %s / %s", artist, title)

        except Exception as exc:
            log.error("yt-dlp download failed: %s", exc)
            await manager.broadcast({"event": "ytdlp_complete", "mode": "video", "status": "error", "message": str(exc)})
