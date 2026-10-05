"""Convert downloaded files into the admin's preferred audio/video formats."""
import logging
import os
import shutil

from app.config import settings

log = logging.getLogger(__name__)

AUDIO_EXTS = {".m4a", ".mp3", ".opus", ".ogg", ".flac", ".wav", ".aac"}
VIDEO_EXTS = {".mkv", ".mp4", ".webm", ".mov", ".avi", ".m4v"}
_FASTSTART_EXTS = {"mp4", "mov"}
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
        "-map_metadata", "0",
        dst,
    ]
