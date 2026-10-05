"""Convert downloaded files into the admin's preferred audio/video formats."""
import asyncio
import contextlib
import logging
import os
import re
import shutil
from dataclasses import dataclass, field

from sqlalchemy import select, update

from app.config import settings
from app.db.models import MediaFile, MediaRoot
from app.db.session import AsyncSessionLocal
from app.services import scanner
from app.services.app_config import get_config_value
from app.services.ffmpeg_player import ffmpeg_player
from app.services.ytdlp_service import _resolve_download_path
from app.ws.state import manager

log = logging.getLogger(__name__)

AUDIO_EXTS = {".m4a", ".mp3", ".opus", ".ogg", ".flac", ".wav", ".aac"}
VIDEO_EXTS = {".mkv", ".mp4", ".webm", ".mov", ".avi", ".m4v"}
_FASTSTART_EXTS = {"mp4", "mov"}
# Ogg containers keep tags on the audio stream, not globally.
_STREAM_TAGGED_EXTS = {".opus", ".ogg"}
_TEMP_NAME_RE = re.compile(r"^\..+\.converting\.[^.]+$")
_IS_POSIX = os.name == "posix"


def classify(path: str) -> str | None:
    ext = os.path.splitext(path)[1].lower()
    if ext in AUDIO_EXTS:
        return "audio"
    if ext in VIDEO_EXTS:
        return "video"
    return None


def target_path(path: str, target_ext: str) -> str:
    return f"{os.path.splitext(path)[0]}.{target_ext}"


def temp_path(final_path: str) -> str:
    folder, name = os.path.split(final_path)
    stem, ext = os.path.splitext(name)
    return os.path.join(folder, f".{stem}.converting{ext}")


def _low_priority_prefix() -> list[str]:
    """Keep re-encodes from starving the live HLS encoder (POSIX only)."""
    return ["nice", "-n", "19"] if _IS_POSIX and shutil.which("nice") else []


def _faststart(target_ext: str) -> list[str]:
    return ["-movflags", "+faststart"] if target_ext in _FASTSTART_EXTS else []


def build_remux_cmd(src: str, dst: str, target_ext: str) -> list[str]:
    return [
        settings.ffmpeg_bin, "-y", "-v", "error", "-i", src,
        # Capital V skips an embedded cover picture, which can't go into every container.
        "-map", "0:V:0", "-map", "0:a:0",
        "-c", "copy", "-map_metadata", "0",
        *_faststart(target_ext),
        dst,
    ]


def build_video_reencode_cmd(src: str, dst: str, target_ext: str) -> list[str]:
    if target_ext == "webm":
        codecs = ["-c:v", "libvpx-vp9", "-crf", "32", "-b:v", "0", "-row-mt", "1",
                  "-c:a", "libopus", "-b:a", "160k"]
    else:
        codecs = ["-c:v", "libx264", "-preset", "veryfast", "-crf", "20", "-pix_fmt", "yuv420p",
                  "-c:a", "aac", "-b:a", "192k"]
    return [
        *_low_priority_prefix(),
        settings.ffmpeg_bin, "-y", "-v", "error", "-i", src,
        "-map", "0:V:0", "-map", "0:a:0",
        *codecs,
        "-threads", "2", "-map_metadata", "0",
        *_faststart(target_ext),
        dst,
    ]


def build_audio_cmd(src: str, dst: str, target_ext: str) -> list[str]:
    if target_ext == "mp3":
        codec = ["-c:a", "libmp3lame", "-q:a", "0", "-id3v2_version", "3"]
    else:
        codec = ["-c:a", "aac", "-b:a", "256k"]
    return [
        settings.ffmpeg_bin, "-y", "-v", "error", "-i", src,
        "-map", "0:a:0", "-map", "0:v?",
        *codec,
        "-c:v", "copy", "-disposition:v", "attached_pic",
        "-map_metadata", _metadata_source(src),
        dst,
    ]


def _metadata_source(src: str) -> str:
    return "0:s:a:0" if os.path.splitext(src)[1].lower() in _STREAM_TAGGED_EXTS else "0"


DURATION_TOLERANCE = 1.0


class ConversionError(RuntimeError):
    pass


async def _run(cmd: list[str]) -> tuple[int, str]:
    proc = await asyncio.create_subprocess_exec(
        *cmd, stdout=asyncio.subprocess.DEVNULL, stderr=asyncio.subprocess.PIPE,
    )
    _, err = await proc.communicate()
    return proc.returncode, err.decode(errors="replace")


async def probe_duration(path: str) -> float | None:
    proc = await asyncio.create_subprocess_exec(
        "ffprobe", "-v", "error", "-show_entries", "format=duration",
        "-of", "default=noprint_wrappers=1:nokey=1", path,
        stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.DEVNULL,
    )
    out, _ = await proc.communicate()
    if proc.returncode != 0:
        return None
    try:
        return float(out.decode().strip())
    except ValueError:
        return None


def _unlink_quietly(path: str) -> None:
    try:
        os.unlink(path)
    except FileNotFoundError:
        pass


async def convert_file(src: str, kind: str, target_ext: str, *, record=None, guard=None) -> str:
    """Convert src into target_ext beside it, replacing the original. Returns the outcome.

    After the new file is verified it is swapped in under `guard` (an async
    lock, e.g. the media root's scan lock) and `record(dst)` is awaited to
    persist the new path. Only then is the original deleted. If `record`
    fails, the new file is removed and the original is left untouched.
    """
    dst = target_path(src, target_ext)
    tmp = temp_path(dst)
    try:
        src_duration = await probe_duration(src)
        if src_duration is None:
            raise ConversionError("source file could not be read")

        if kind == "audio":
            rc, err = await _run(build_audio_cmd(src, tmp, target_ext))
            outcome = "audio"
        else:
            rc, err = await _run(build_remux_cmd(src, tmp, target_ext))
            outcome = "remuxed"
            if rc != 0:
                log.info("Remux of %s to %s failed, re-encoding: %s", src, target_ext, err[-300:])
                _unlink_quietly(tmp)
                rc, err = await _run(build_video_reencode_cmd(src, tmp, target_ext))
                outcome = "reencoded"
        if rc != 0:
            raise ConversionError(f"ffmpeg failed: {err[-300:].strip()}")

        new_duration = await probe_duration(tmp)
        if new_duration is None:
            raise ConversionError("converted file could not be read")
        if abs(new_duration - src_duration) > DURATION_TOLERANCE:
            raise ConversionError(f"duration mismatch ({src_duration:.1f}s → {new_duration:.1f}s)")

        async with guard if guard is not None else contextlib.nullcontext():
            os.replace(tmp, dst)
            if record is not None:
                try:
                    await record(dst)
                except BaseException:
                    _unlink_quietly(dst)
                    raise
    except BaseException:
        _unlink_quietly(tmp)
        raise

    try:
        os.unlink(src)
    except OSError as exc:
        log.warning("Converted %s but could not delete the original: %s", src, exc)
    return outcome


_running = False


def is_running() -> bool:
    return _running


def _root_variants(download_root: str) -> list[str]:
    base = download_root.rstrip("/\\") or download_root
    return [base, base + "/"]


async def find_candidates(session, download_root: str, video_ext: str, audio_ext: str) -> list[MediaFile]:
    rows = (await session.execute(
        select(MediaFile)
        .join(MediaRoot, MediaFile.media_root_id == MediaRoot.id)
        .where(MediaRoot.path.in_(_root_variants(download_root)), MediaFile.is_missing == False)  # noqa: E712
        .order_by(MediaFile.id)
    )).scalars().all()
    wanted = {"video": f".{video_ext}", "audio": f".{audio_ext}"}
    return [
        mf for mf in rows
        if (kind := classify(mf.file_path)) and os.path.splitext(mf.file_path)[1].lower() != wanted[kind]
    ]


async def _preferred_formats(session) -> tuple[str, str]:
    return (
        await get_config_value(session, "ytdlp_preferred_format"),
        await get_config_value(session, "ytdlp_audio_format"),
    )


async def preview(session) -> dict:
    video_ext, audio_ext = await _preferred_formats(session)
    found = await find_candidates(session, _resolve_download_path(), video_ext, audio_ext)
    audio = sum(1 for mf in found if classify(mf.file_path) == "audio")
    return {"audio": audio, "video": len(found) - audio, "total": len(found), "running": _running}


def _remove_stale_temps(download_root: str) -> None:
    """Delete temp files left behind by an interrupted conversion."""
    for dirpath, _dirs, filenames in os.walk(download_root):
        for filename in filenames:
            if _TEMP_NAME_RE.match(filename):
                _unlink_quietly(os.path.join(dirpath, filename))


def try_start() -> bool:
    global _running
    if _running:
        return False
    _running = True
    return True


@dataclass
class ConvertSummary:
    remuxed: int = 0
    reencoded: int = 0
    audio: int = 0
    skipped: int = 0
    failed: int = 0
    errors: list[str] = field(default_factory=list)

    def record(self, outcome: str) -> None:
        setattr(self, outcome, getattr(self, outcome) + 1)

    def skip(self, name: str, reason: str) -> None:
        self.skipped += 1
        self.errors.append(f"{name}: {reason}")

    def fail(self, name: str, reason: object) -> None:
        self.failed += 1
        self.errors.append(f"{name}: {reason}")

    def event(self) -> dict:
        return {
            "event": "ytdlp_convert_complete",
            "converted": self.remuxed + self.reencoded + self.audio,
            "remuxed": self.remuxed,
            "reencoded": self.reencoded,
            "audio": self.audio,
            "skipped": self.skipped,
            "failed": self.failed,
            "errors": self.errors,
        }


async def run_conversion() -> None:
    """Convert every candidate file; caller must have called try_start()."""
    global _running
    summary = ConvertSummary()
    try:
        async with AsyncSessionLocal() as session:
            video_ext, audio_ext = await _preferred_formats(session)
            download_root = _resolve_download_path()
            await asyncio.to_thread(_remove_stale_temps, download_root)
            found = await find_candidates(session, download_root, video_ext, audio_ext)
            # Plain tuples: ORM rows expire on rollback and can't lazy-load in async code.
            candidates = [(mf.id, mf.media_id, mf.media_root_id, mf.file_path) for mf in found]
            total = len(candidates)
            for done, (file_id, media_id, root_id, path) in enumerate(candidates, start=1):
                name = os.path.basename(path)
                kind = classify(path)
                target_ext = video_ext if kind == "video" else audio_ext
                dst = target_path(path, target_ext)
                now = ffmpeg_player.now_playing
                if now is not None and now.media_id == media_id:
                    summary.skip(name, "currently playing")
                elif os.path.exists(dst):
                    summary.skip(name, f"{os.path.basename(dst)} already exists")
                else:
                    async def record(new_path: str, file_id: int = file_id) -> None:
                        try:
                            await session.execute(
                                update(MediaFile).where(MediaFile.id == file_id).values(file_path=new_path)
                            )
                            await session.commit()
                        except BaseException:
                            await session.rollback()
                            raise

                    try:
                        outcome = await convert_file(
                            path, kind, target_ext, record=record, guard=scanner.root_lock(root_id),
                        )
                        summary.record(outcome)
                    except Exception as exc:
                        log.error("Conversion failed for %s: %s", path, exc)
                        summary.fail(name, exc)
                await manager.broadcast({"event": "ytdlp_convert_progress", "done": done, "total": total, "current": name})
    except Exception as exc:
        log.error("Format conversion job failed: %s", exc)
        summary.fail("conversion", exc)
    finally:
        _running = False
        await manager.broadcast(summary.event())
