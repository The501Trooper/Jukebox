# Convert Downloads to Preferred Format Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** An admin-only "Convert downloads to preferred format" action in Settings → Downloader that converts every file under the yt-dlp download root into the preferred audio/video format, replacing originals safely.

**Architecture:** New `backend/app/services/format_converter.py` holds pure command builders, a per-file `convert_file()` (remux → re-encode fallback for video, re-encode for audio, ffprobe duration check, atomic swap), candidate discovery, and an orchestrator `run_conversion()` that runs as a FastAPI background task, skips the now-playing media and name collisions, updates `media_files.file_path` in place, and broadcasts progress over the existing WebSocket manager. Two admin endpoints expose a preview count and start the job (409 while running). The React Downloader tab gains a Maintenance section.

**Tech Stack:** FastAPI, SQLAlchemy async, ffmpeg/ffprobe, pytest-asyncio, React + Zustand, Playwright.

**Spec:** `docs/phases/ytdlp-convert-preferred-format-todo.md`

## Global Constraints

- Branch: `feature/ytdlp-convert-preferred-format/base`. Never commit to `main`. Never create a PR — push only when the user asks.
- Run tests before every commit.
- Scope = non-missing `media_files` rows whose `media_roots.path` equals the download root (`ytdlp_service._resolve_download_path()`, trailing `/` ignored).
- Audio exts `{.m4a, .mp3, .opus, .ogg, .flac, .wav, .aac}` → `ytdlp_audio_format`; video exts `{.mkv, .mp4, .webm, .mov, .avi, .m4v}` → `ytdlp_preferred_format`.
- Video: remux `-map 0:V:0 -map 0:a:0 -c copy -map_metadata 0` first; on non-zero exit re-encode with `nice -n 19` (POSIX only) and `-threads 2`; mp4/mkv/mov → `libx264 -preset veryfast -crf 20 -pix_fmt yuv420p` + `aac -b:a 192k`; webm → `libvpx-vp9 -crf 32 -b:v 0 -row-mt 1` + `libopus -b:a 160k`; mp4/mov add `-movflags +faststart`.
- Audio: mp3 → `libmp3lame -q:a 0`, `-id3v2_version 3`; m4a → `aac -b:a 256k`; both `-map 0:a:0 -map 0:v? -c:v copy -disposition:v attached_pic -map_metadata 0`.
- Temp file `.<stem>.converting.<ext>` beside the original; ffprobe duration must be within 1.0 s of the original; `os.replace` → delete original → update row in place. Any failure: delete temp, keep original, record error, continue.
- Skips: media currently playing (`ffmpeg_player.now_playing.media_id`), target path already exists.
- One job at a time → 409.
- Events: `ytdlp_convert_progress {done, total, current}`; `ytdlp_convert_complete {converted, remuxed, reencoded, audio, skipped, failed, errors}` with `converted = remuxed + reencoded + audio` and `errors` = `"<file name>: <reason>"` for every skip and failure.
- Admin only (both endpoints). Manual trigger only.
- Do NOT rebuild/restart the user's running Docker container without asking (it is production).

## Review Focus

1. Remux "succeeds" but produces a short/broken file (e.g. a stream that can't be copied cleanly) → duration check must reject it and fall through to error, original kept. Pinned in Task 2 (duration-mismatch test).
2. Audio m4a with an embedded cover converted to mp3 → cover and album-artist tag survive (the scanner groups by `albumartist`). Pinned in Task 2.
3. A file disappears or becomes unreadable between preview and conversion (NAS hiccup) → recorded as failed, job continues. Pinned in Task 4.
4. The job crashes mid-way (unexpected exception) → running flag still cleared and a complete event still sent, so the UI doesn't hang and the next POST isn't stuck on 409. Pinned in Task 4.
5. Download root configured with a trailing slash vs stored without (or vice versa) → candidates still found. Pinned in Task 3.

---

### Task 1: Pure helpers and command builders

**Files:**
- Create: `backend/app/services/format_converter.py`
- Test: `backend/tests/test_format_converter.py` (create)

**Interfaces:**
- Produces (module `app.services.format_converter`):
  - `AUDIO_EXTS: set[str]`, `VIDEO_EXTS: set[str]` (with leading dot)
  - `classify(path: str) -> str | None` → `"audio"`, `"video"` or `None`
  - `target_path(path: str, target_ext: str) -> str` (`target_ext` without dot)
  - `temp_path(final_path: str) -> str` → `<dir>/.<stem>.converting.<ext>`
  - `build_remux_cmd(src: str, dst: str, target_ext: str) -> list[str]`
  - `build_video_reencode_cmd(src: str, dst: str, target_ext: str) -> list[str]`
  - `build_audio_cmd(src: str, dst: str, target_ext: str) -> list[str]`
  - `_IS_POSIX: bool` module constant (patched in tests)

- [ ] **Step 1: Write the failing tests** — create `backend/tests/test_format_converter.py`:

```python
import os

import pytest

from app.services import format_converter
from app.services.format_converter import (
    build_audio_cmd,
    build_remux_cmd,
    build_video_reencode_cmd,
    classify,
    target_path,
    temp_path,
)


# ---------------------------------------------------------------------------
# Pure helpers
# ---------------------------------------------------------------------------

@pytest.mark.parametrize("path,kind", [
    ("/d/a/song.M4A", "audio"), ("/d/a/song.mp3", "audio"), ("/d/a/s.opus", "audio"),
    ("/d/v/clip.mkv", "video"), ("/d/v/clip.WEBM", "video"), ("/d/v/clip.m4v", "video"),
    ("/d/x/cover.jpg", None), ("/d/x/notes", None),
])
def test_classify(path, kind):
    assert classify(path) == kind


def test_target_path_swaps_extension():
    assert target_path(os.path.join("a", "b", "Song.v1.mkv"), "mp4") == os.path.join("a", "b", "Song.v1.mp4")


def test_temp_path_is_hidden_and_keeps_extension():
    assert temp_path(os.path.join("a", "b", "Song.mp4")) == os.path.join("a", "b", ".Song.converting.mp4")


# ---------------------------------------------------------------------------
# Command builders
# ---------------------------------------------------------------------------

def test_remux_cmd_copies_main_streams_only():
    cmd = build_remux_cmd("in.mkv", "out.mp4", "mp4")
    assert cmd[0] == format_converter.settings.ffmpeg_bin
    assert cmd[cmd.index("-i") + 1] == "in.mkv"
    joined = " ".join(cmd)
    assert "-map 0:V:0 -map 0:a:0" in joined
    assert "-c copy" in joined and "-map_metadata 0" in joined
    assert "-movflags +faststart" in joined
    assert cmd[-1] == "out.mp4"


def test_remux_cmd_mkv_has_no_faststart():
    assert "-movflags" not in build_remux_cmd("in.webm", "out.mkv", "mkv")


def test_reencode_cmd_h264_low_priority_on_posix(monkeypatch):
    monkeypatch.setattr(format_converter, "_IS_POSIX", True)
    monkeypatch.setattr(format_converter.shutil, "which", lambda name: "/usr/bin/nice")
    cmd = build_video_reencode_cmd("in.webm", "out.mp4", "mp4")
    assert cmd[:3] == ["nice", "-n", "19"]
    joined = " ".join(cmd)
    assert "-c:v libx264 -preset veryfast -crf 20 -pix_fmt yuv420p" in joined
    assert "-c:a aac -b:a 192k" in joined
    assert "-threads 2" in joined
    assert cmd[-1] == "out.mp4"


def test_reencode_cmd_webm_uses_vp9_opus_without_nice_on_windows(monkeypatch):
    monkeypatch.setattr(format_converter, "_IS_POSIX", False)
    cmd = build_video_reencode_cmd("in.mp4", "out.webm", "webm")
    assert cmd[0] == format_converter.settings.ffmpeg_bin
    joined = " ".join(cmd)
    assert "-c:v libvpx-vp9 -crf 32 -b:v 0 -row-mt 1" in joined
    assert "-c:a libopus -b:a 160k" in joined
    assert "-movflags" not in joined


def test_audio_cmd_mp3_keeps_cover_and_tags():
    joined = " ".join(build_audio_cmd("in.m4a", "out.mp3", "mp3"))
    assert "-map 0:a:0 -map 0:v?" in joined
    assert "-c:a libmp3lame -q:a 0" in joined
    assert "-c:v copy -disposition:v attached_pic" in joined
    assert "-id3v2_version 3" in joined
    assert "-map_metadata 0" in joined


def test_audio_cmd_m4a_uses_aac():
    joined = " ".join(build_audio_cmd("in.mp3", "out.m4a", "m4a"))
    assert "-c:a aac -b:a 256k" in joined
    assert "-id3v2_version" not in joined
```

- [ ] **Step 2: Run to verify failure**

Run: `cd backend && python -m pytest tests/test_format_converter.py -q`
Expected: FAIL — `ModuleNotFoundError: No module named 'app.services.format_converter'`.

- [ ] **Step 3: Implement** — create `backend/app/services/format_converter.py`:

```python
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
```

- [ ] **Step 4: Run to verify pass**

Run: `cd backend && python -m pytest tests/test_format_converter.py -q`
Expected: all PASS.

- [ ] **Step 5: Commit**

```bash
git add backend/app/services/format_converter.py backend/tests/test_format_converter.py
git commit -m "feat: format converter command builders"
```

---

### Task 2: `convert_file` with real ffmpeg

**Files:**
- Modify: `backend/app/services/format_converter.py`
- Test: `backend/tests/test_format_converter.py`

**Interfaces:**
- Consumes: Task 1 builders, `temp_path`, `target_path`.
- Produces:
  - `DURATION_TOLERANCE = 1.0`
  - `class ConversionError(RuntimeError)`
  - `async probe_duration(path: str) -> float | None`
  - `async convert_file(src: str, kind: str, target_ext: str) -> str` → `"remuxed" | "reencoded" | "audio"`; on success the original is deleted and `target_path(src, target_ext)` exists; on failure raises (`ConversionError` or `OSError`), temp removed, original untouched.

- [ ] **Step 1: Write the failing tests** — append to `backend/tests/test_format_converter.py` (add `import asyncio`, `import shutil`, `import subprocess`, `from unittest.mock import AsyncMock`, `from mutagen import File as MutagenFile`, and `ConversionError, convert_file, probe_duration` to the `format_converter` import):

```python
# ---------------------------------------------------------------------------
# convert_file (real ffmpeg)
# ---------------------------------------------------------------------------

_HAS_FFMPEG = shutil.which("ffmpeg") is not None and shutil.which("ffprobe") is not None
needs_ffmpeg = pytest.mark.skipif(not _HAS_FFMPEG, reason="ffmpeg/ffprobe not available")


def _ffmpeg(*args):
    subprocess.run(["ffmpeg", "-y", "-loglevel", "error", *args], check=True)


def _make_h264_mkv(path):
    _ffmpeg("-f", "lavfi", "-i", "testsrc=size=160x120:rate=25:duration=2",
            "-f", "lavfi", "-i", "sine=frequency=440:duration=2",
            "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", str(path))


def _make_tagged_audio(path, tmp_path):
    cover = tmp_path / "cover.jpg"
    _ffmpeg("-f", "lavfi", "-i", "color=c=red:size=64x64", "-frames:v", "1", str(cover))
    codec = ["-c:a", "aac"] if str(path).endswith(".m4a") else ["-c:a", "libmp3lame", "-id3v2_version", "3"]
    _ffmpeg("-f", "lavfi", "-i", "sine=frequency=440:duration=2", "-i", str(cover),
            "-map", "0:a", "-map", "1:v", *codec, "-c:v", "mjpeg", "-disposition:v", "attached_pic",
            "-metadata", "title=Get Lucky", "-metadata", "artist=Daft Punk",
            "-metadata", "album_artist=Daft Punk", "-metadata", "album=RAM", str(path))


def _has_cover(path) -> bool:
    raw = MutagenFile(str(path))
    tags = raw.tags or {}
    if hasattr(tags, "getall"):
        return bool(tags.getall("APIC"))
    return bool(tags.get("covr"))


@needs_ffmpeg
def test_probe_duration_reads_length(tmp_path):
    src = tmp_path / "a.mkv"
    _make_h264_mkv(src)
    assert abs(asyncio.run(probe_duration(str(src))) - 2.0) < 0.2


def test_probe_duration_unreadable_is_none(tmp_path):
    bad = tmp_path / "bad.mp4"
    bad.write_bytes(b"nope")
    assert asyncio.run(probe_duration(str(bad))) is None


@needs_ffmpeg
def test_convert_mkv_to_mp4_remuxes(tmp_path):
    src = tmp_path / "Clip.mkv"
    _make_h264_mkv(src)
    assert asyncio.run(convert_file(str(src), "video", "mp4")) == "remuxed"
    assert not src.exists()
    assert (tmp_path / "Clip.mp4").exists()
    assert not (tmp_path / ".Clip.converting.mp4").exists()


@needs_ffmpeg
def test_convert_h264_to_webm_falls_back_to_reencode(tmp_path):
    src = tmp_path / "Clip.mkv"
    _make_h264_mkv(src)
    assert asyncio.run(convert_file(str(src), "video", "webm")) == "reencoded"
    out = tmp_path / "Clip.webm"
    assert out.exists() and not src.exists()
    probe = subprocess.run(["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries",
                            "stream=codec_name", "-of", "default=nw=1:nk=1", str(out)],
                           capture_output=True, text=True).stdout.strip()
    assert probe == "vp9"


@needs_ffmpeg
@pytest.mark.parametrize("src_ext,dst_ext", [("m4a", "mp3"), ("mp3", "m4a")])
def test_convert_audio_keeps_tags_and_cover(tmp_path, src_ext, dst_ext):
    src = tmp_path / f"Song.{src_ext}"
    _make_tagged_audio(src, tmp_path)
    assert asyncio.run(convert_file(str(src), "audio", dst_ext)) == "audio"
    out = tmp_path / f"Song.{dst_ext}"
    assert out.exists() and not src.exists()
    tags = MutagenFile(str(out), easy=True)
    assert tags["title"] == ["Get Lucky"]
    assert tags["artist"] == ["Daft Punk"]
    assert tags["albumartist"] == ["Daft Punk"]
    assert tags["album"] == ["RAM"]
    assert _has_cover(out)


@needs_ffmpeg
def test_convert_duration_mismatch_keeps_original(tmp_path, monkeypatch):
    src = tmp_path / "Clip.mkv"
    _make_h264_mkv(src)
    monkeypatch.setattr(format_converter, "probe_duration", AsyncMock(side_effect=[2.0, 0.4]))
    with pytest.raises(ConversionError, match="duration"):
        asyncio.run(convert_file(str(src), "video", "mp4"))
    assert src.exists()
    assert not (tmp_path / "Clip.mp4").exists()
    assert not (tmp_path / ".Clip.converting.mp4").exists()


@needs_ffmpeg
def test_convert_unreadable_source_raises_and_cleans_up(tmp_path):
    src = tmp_path / "Broken.mkv"
    src.write_bytes(b"not a video")
    with pytest.raises(ConversionError):
        asyncio.run(convert_file(str(src), "video", "mp4"))
    assert src.exists()
    assert list(tmp_path.iterdir()) == [src]
```

- [ ] **Step 2: Run to verify failure**

Run: `cd backend && python -m pytest tests/test_format_converter.py -q`
Expected: FAIL — `ImportError: cannot import name 'ConversionError'`.

- [ ] **Step 3: Implement** — in `format_converter.py` add `import asyncio` to imports, then append:

```python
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


async def convert_file(src: str, kind: str, target_ext: str) -> str:
    """Convert src into target_ext beside it, replacing the original. Returns the outcome."""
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

        os.replace(tmp, dst)
        os.unlink(src)
        return outcome
    except BaseException:
        _unlink_quietly(tmp)
        raise
```

- [ ] **Step 4: Run to verify pass**

Run: `cd backend && python -m pytest tests/test_format_converter.py -q`
Expected: all PASS (none skipped locally — ffmpeg/ffprobe are installed).

- [ ] **Step 5: Commit**

```bash
git add backend/app/services/format_converter.py backend/tests/test_format_converter.py
git commit -m "feat: convert_file with remux fallback and duration check"
```

---

### Task 3: Candidate discovery + preview counts

**Files:**
- Modify: `backend/app/services/format_converter.py`
- Test: `backend/tests/test_format_converter.py`

**Interfaces:**
- Consumes: `classify`.
- Produces:
  - `async find_candidates(session, download_root: str, video_ext: str, audio_ext: str) -> list[MediaFile]` — ordered by `MediaFile.id`
  - `async preview(session) -> dict` → `{"audio": int, "video": int, "total": int, "running": bool}` (reads config + `_resolve_download_path()`)
  - `is_running() -> bool`

- [ ] **Step 1: Write the failing tests** — append (add `from app.db.models import Media, MediaFile, MediaRoot, MediaType` and `find_candidates, preview` to imports):

```python
# ---------------------------------------------------------------------------
# Candidates / preview (DB)
# ---------------------------------------------------------------------------

async def _seed(db_session, root_path, files):
    """files: list of (file_path, is_missing). Returns the MediaRoot."""
    root = MediaRoot(path=root_path, label="Downloads", enabled=True)
    db_session.add(root)
    await db_session.flush()
    for i, (path, missing) in enumerate(files):
        media = Media(title=f"t{i}", type=MediaType.AUDIO)
        db_session.add(media)
        await db_session.flush()
        db_session.add(MediaFile(media_id=media.id, media_root_id=root.id, file_path=path, is_missing=missing))
    await db_session.commit()
    return root


@pytest.mark.asyncio
async def test_find_candidates_filters_format_missing_and_other_roots(db_session):
    await _seed(db_session, "/media/downloads", [
        ("/media/downloads/A/x.mkv", False),     # video, not mp4 -> candidate
        ("/media/downloads/A/y.mp4", False),     # already preferred video
        ("/media/downloads/A/z.mp3", False),     # audio, not m4a -> candidate
        ("/media/downloads/A/w.m4a", False),     # already preferred audio
        ("/media/downloads/A/gone.webm", True),  # missing
        ("/media/downloads/A/cover.jpg", False), # not media
    ])
    await _seed(db_session, "/media/library1", [("/media/library1/B/q.mkv", False)])

    found = await find_candidates(db_session, "/media/downloads/", "mp4", "m4a")
    assert [mf.file_path for mf in found] == ["/media/downloads/A/x.mkv", "/media/downloads/A/z.mp3"]


@pytest.mark.asyncio
async def test_preview_counts(db_session, monkeypatch):
    await _seed(db_session, "/media/downloads", [
        ("/media/downloads/a.mkv", False), ("/media/downloads/b.webm", False), ("/media/downloads/c.mp3", False),
    ])
    monkeypatch.setattr(format_converter, "_resolve_download_path", lambda: "/media/downloads")
    # Defaults: video -> mkv, audio -> m4a, so a.mkv is already in format.
    assert await preview(db_session) == {"audio": 1, "video": 1, "total": 2, "running": False}
```

- [ ] **Step 2: Run to verify failure**

Run: `cd backend && python -m pytest tests/test_format_converter.py -q -k "candidates or preview"`
Expected: FAIL — `ImportError: cannot import name 'find_candidates'`.

- [ ] **Step 3: Implement** — in `format_converter.py` add imports:

```python
from sqlalchemy import select, update

from app.db.models import MediaFile, MediaRoot
from app.services.app_config import get_config_value
from app.services.ytdlp_service import _resolve_download_path
```

and append:

```python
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
```

- [ ] **Step 4: Run to verify pass**

Run: `cd backend && python -m pytest tests/test_format_converter.py -q`
Expected: all PASS.

- [ ] **Step 5: Commit**

```bash
git add backend/app/services/format_converter.py backend/tests/test_format_converter.py
git commit -m "feat: find conversion candidates under the download root"
```

---

### Task 4: Orchestrator `run_conversion`

**Files:**
- Modify: `backend/app/services/format_converter.py`
- Test: `backend/tests/test_format_converter.py`

**Interfaces:**
- Consumes: Tasks 2–3; `app.services.ffmpeg_player.ffmpeg_player.now_playing` (has `.media_id` or is `None`); `app.ws.state.manager.broadcast(dict)`; `app.db.session.AsyncSessionLocal`.
- Produces:
  - `try_start() -> bool` — sets the running flag, returns `False` if already running
  - `async run_conversion() -> None` — always clears the flag and always broadcasts `ytdlp_convert_complete`

- [ ] **Step 1: Write the failing tests** — append (add `from types import SimpleNamespace` and `from sqlalchemy.ext.asyncio import async_sessionmaker`):

```python
# ---------------------------------------------------------------------------
# run_conversion (convert_file faked; DB real)
# ---------------------------------------------------------------------------

@pytest.fixture
def orchestrator(db_engine, monkeypatch, tmp_path):
    root = tmp_path / "downloads"
    root.mkdir()
    monkeypatch.setattr(format_converter, "AsyncSessionLocal", async_sessionmaker(db_engine, expire_on_commit=False))
    monkeypatch.setattr(format_converter, "_resolve_download_path", lambda: str(root))
    monkeypatch.setattr(format_converter, "ffmpeg_player", SimpleNamespace(now_playing=None))
    broadcast = AsyncMock()
    monkeypatch.setattr(format_converter.manager, "broadcast", broadcast)
    monkeypatch.setattr(format_converter, "_running", False)

    async def fake_convert(src, kind, target_ext):
        dst = target_path(src, target_ext)
        os.replace(src, dst)
        return "remuxed" if kind == "video" else "audio"
    monkeypatch.setattr(format_converter, "convert_file", fake_convert)
    return {"root": root, "broadcast": broadcast, "monkeypatch": monkeypatch}


async def _seed_files(db_session, root, names):
    paths = []
    for name in names:
        p = root / name
        p.write_bytes(b"x")
        paths.append((str(p), False))
    await _seed(db_session, str(root), paths)


def _events(broadcast, name):
    return [c.args[0] for c in broadcast.await_args_list if c.args[0]["event"] == name]


@pytest.mark.asyncio
async def test_run_conversion_updates_rows_in_place_and_reports(orchestrator, db_session):
    root = orchestrator["root"]
    await _seed_files(db_session, root, ["a.webm", "b.mp3"])
    ids_before = [mf.id for mf in (await db_session.execute(select(MediaFile).order_by(MediaFile.id))).scalars()]

    assert format_converter.try_start()
    await format_converter.run_conversion()

    db_session.expire_all()
    rows = (await db_session.execute(select(MediaFile).order_by(MediaFile.id))).scalars().all()
    assert [mf.id for mf in rows] == ids_before
    assert [mf.file_path for mf in rows] == [str(root / "a.mkv"), str(root / "b.m4a")]
    progress = _events(orchestrator["broadcast"], "ytdlp_convert_progress")
    assert [(p["done"], p["total"], p["current"]) for p in progress] == [(1, 2, "a.webm"), (2, 2, "b.mp3")]
    complete = _events(orchestrator["broadcast"], "ytdlp_convert_complete")[0]
    assert complete == {"event": "ytdlp_convert_complete", "converted": 2, "remuxed": 1, "reencoded": 0,
                        "audio": 1, "skipped": 0, "failed": 0, "errors": []}
    assert not format_converter.is_running()


@pytest.mark.asyncio
async def test_run_conversion_skips_now_playing_and_collisions(orchestrator, db_session):
    root = orchestrator["root"]
    await _seed_files(db_session, root, ["playing.webm", "clash.webm"])
    (root / "clash.mkv").write_bytes(b"already here")
    playing_media_id = (await db_session.execute(
        select(MediaFile.media_id).where(MediaFile.file_path == str(root / "playing.webm")))).scalar_one()
    orchestrator["monkeypatch"].setattr(
        format_converter, "ffmpeg_player", SimpleNamespace(now_playing=SimpleNamespace(media_id=playing_media_id)))

    format_converter.try_start()
    await format_converter.run_conversion()

    complete = _events(orchestrator["broadcast"], "ytdlp_convert_complete")[0]
    assert complete["converted"] == 0 and complete["skipped"] == 2 and complete["failed"] == 0
    assert complete["errors"] == ["playing.webm: currently playing", "clash.webm: clash.mkv already exists"]
    assert (root / "playing.webm").exists() and (root / "clash.webm").exists()


@pytest.mark.asyncio
async def test_run_conversion_records_failure_and_continues(orchestrator, db_session):
    root = orchestrator["root"]
    await _seed_files(db_session, root, ["bad.webm", "good.webm"])

    async def flaky(src, kind, target_ext):
        if src.endswith("bad.webm"):
            raise ConversionError("source file could not be read")
        os.replace(src, target_path(src, target_ext))
        return "reencoded"
    orchestrator["monkeypatch"].setattr(format_converter, "convert_file", flaky)

    format_converter.try_start()
    await format_converter.run_conversion()

    complete = _events(orchestrator["broadcast"], "ytdlp_convert_complete")[0]
    assert complete["failed"] == 1 and complete["reencoded"] == 1 and complete["converted"] == 1
    assert complete["errors"] == ["bad.webm: source file could not be read"]


@pytest.mark.asyncio
async def test_run_conversion_crash_still_clears_flag_and_completes(orchestrator):
    async def boom(*a, **kw):
        raise RuntimeError("db down")
    orchestrator["monkeypatch"].setattr(format_converter, "find_candidates", boom)

    assert format_converter.try_start()
    await format_converter.run_conversion()

    assert not format_converter.is_running()
    complete = _events(orchestrator["broadcast"], "ytdlp_convert_complete")[0]
    assert complete["failed"] == 1 and complete["errors"] == ["conversion: db down"]


def test_try_start_refuses_second_job(monkeypatch):
    monkeypatch.setattr(format_converter, "_running", False)
    assert format_converter.try_start() is True
    assert format_converter.try_start() is False
```

Also add `from sqlalchemy import select` to the test imports.

- [ ] **Step 2: Run to verify failure**

Run: `cd backend && python -m pytest tests/test_format_converter.py -q -k "run_conversion or try_start"`
Expected: FAIL — `AttributeError: module 'app.services.format_converter' has no attribute 'AsyncSessionLocal'` (or `try_start`).

- [ ] **Step 3: Implement** — in `format_converter.py` add imports:

```python
from dataclasses import dataclass, field

from app.db.session import AsyncSessionLocal
from app.services.ffmpeg_player import ffmpeg_player
from app.ws.state import manager
```

and append:

```python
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
            found = await find_candidates(session, _resolve_download_path(), video_ext, audio_ext)
            # Plain tuples: ORM rows expire on rollback and can't lazy-load in async code.
            candidates = [(mf.id, mf.media_id, mf.file_path) for mf in found]
            total = len(candidates)
            for done, (file_id, media_id, path) in enumerate(candidates, start=1):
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
                    try:
                        outcome = await convert_file(path, kind, target_ext)
                        await session.execute(
                            update(MediaFile).where(MediaFile.id == file_id).values(file_path=dst)
                        )
                        await session.commit()
                        summary.record(outcome)
                    except Exception as exc:
                        log.error("Conversion failed for %s: %s", path, exc)
                        await session.rollback()
                        summary.fail(name, exc)
                await manager.broadcast({"event": "ytdlp_convert_progress", "done": done, "total": total, "current": name})
    except Exception as exc:
        log.error("Format conversion job failed: %s", exc)
        summary.fail("conversion", exc)
    finally:
        _running = False
        await manager.broadcast(summary.event())
```

- [ ] **Step 4: Run to verify pass**

Run: `cd backend && python -m pytest tests/test_format_converter.py -q`
Expected: all PASS.

- [ ] **Step 5: Commit**

```bash
git add backend/app/services/format_converter.py backend/tests/test_format_converter.py
git commit -m "feat: run_conversion orchestrator with skips and progress events"
```

---

### Task 5: Admin endpoints

**Files:**
- Modify: `backend/app/api/admin.py` (imports + new section after the yt-dlp downloader endpoint)
- Test: `backend/tests/test_format_converter.py`

**Interfaces:**
- Consumes: `format_converter.preview(session)`, `try_start()`, `run_conversion()`, `is_running()`.
- Produces: `GET /api/admin/ytdlp/convert/preview` → `200 {audio, video, total, running}`; `POST /api/admin/ytdlp/convert` → `202 {"status": "started"}` or `409`. Both admin only.

- [ ] **Step 1: Write the failing tests** — append (add `from unittest.mock import Mock, patch`):

```python
# ---------------------------------------------------------------------------
# Endpoints
# ---------------------------------------------------------------------------

@pytest.mark.asyncio
async def test_preview_endpoint(admin_client, monkeypatch):
    monkeypatch.setattr(format_converter, "preview", AsyncMock(return_value={"audio": 1, "video": 2, "total": 3, "running": False}))
    r = await admin_client.get("/api/admin/ytdlp/convert/preview")
    assert r.status_code == 200
    assert r.json() == {"audio": 1, "video": 2, "total": 3, "running": False}


@pytest.mark.asyncio
async def test_start_endpoint_starts_job(admin_client, monkeypatch):
    monkeypatch.setattr(format_converter, "_running", False)
    with patch("app.api.admin.format_converter.run_conversion", new=Mock()) as run:
        r = await admin_client.post("/api/admin/ytdlp/convert")
    assert r.status_code == 202
    run.assert_called_once_with()


@pytest.mark.asyncio
async def test_start_endpoint_409_when_running(admin_client, monkeypatch):
    monkeypatch.setattr(format_converter, "_running", True)
    with patch("app.api.admin.format_converter.run_conversion", new=Mock()) as run:
        r = await admin_client.post("/api/admin/ytdlp/convert")
    assert r.status_code == 409
    run.assert_not_called()


@pytest.mark.asyncio
@pytest.mark.parametrize("method,url", [("get", "/api/admin/ytdlp/convert/preview"), ("post", "/api/admin/ytdlp/convert")])
async def test_convert_endpoints_admin_only(advanced_client, method, url):
    r = await getattr(advanced_client, method)(url)
    assert r.status_code == 403
```

- [ ] **Step 2: Run to verify failure**

Run: `cd backend && python -m pytest tests/test_format_converter.py -q -k endpoint`
Expected: FAIL — 404/405 responses, `AttributeError` on `app.api.admin.format_converter`.

- [ ] **Step 3: Implement** — in `backend/app/api/admin.py`:
- Add `from app.services import format_converter` next to the other service imports.
- After `start_ytdlp_download` (before the `# Backup / restore` section) add:

```python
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
```

- [ ] **Step 4: Run the full backend suite**

Run: `cd backend && python -m pytest -q`
Expected: all pass (previous baseline 291 passed / 8 skipped, plus the new tests).

- [ ] **Step 5: Commit**

```bash
git add backend/app/api/admin.py backend/tests/test_format_converter.py
git commit -m "feat: admin endpoints to preview and start format conversion"
```

---

### Task 6: Frontend — Maintenance section

**Files:**
- Modify: `frontend/src/api/admin.ts`
- Modify: `frontend/src/store/uiStore.ts`
- Modify: `frontend/src/api/websocket.ts`
- Modify: `frontend/src/components/SettingsModal.tsx` (imports, new `ConvertMaintenance` component, render inside `DownloaderTab`)
- Test: `frontend/tests/downloader.spec.ts`

**Interfaces:**
- Consumes: Task 5 endpoints; events from Task 4.
- Produces: `apiGetConvertPreview()`, `apiStartConvert()`, `ConvertPreview` type; store `convertProgress`/`convertResult` + setters; UI text `"<n> downloaded file(s) aren't in your preferred formats (<v> video, <a> audio)."`, button **Convert…**, confirm region `role="alertdialog"` named `Confirm conversion` with button `Convert <n> files`.

- [ ] **Step 1: Write the failing Playwright test** — append inside `frontend/tests/downloader.spec.ts` (new `describe` block at the end of the file; add `openUserMenu` to the helpers import):

```ts
test.describe('Convert downloads to preferred format', () => {
  test('shows the count and starts a conversion after confirming', async ({ page }) => {
    await page.route('**/api/admin/ytdlp/convert/preview', (route) =>
      route.fulfill({ json: { audio: 5, video: 9, total: 14, running: false } }))
    let started = false
    await page.route('**/api/admin/ytdlp/convert', async (route) => {
      started = route.request().method() === 'POST'
      await route.fulfill({ status: 202, json: { status: 'started' } })
    })

    await loginAsAdmin(page)
    await openUserMenu(page)
    await page.getByRole('menuitem', { name: 'Settings' }).click()
    const settings = page.getByRole('dialog', { name: 'Settings' })
    await settings.getByRole('button', { name: 'Downloader', exact: true }).click()

    await expect(settings.getByText("14 downloaded files aren't in your preferred formats (9 video, 5 audio).")).toBeVisible()
    await settings.getByRole('button', { name: 'Convert…' }).click()
    const confirm = settings.getByRole('alertdialog', { name: 'Confirm conversion' })
    await expect(confirm.getByText(/Originals are replaced/)).toBeVisible()
    await confirm.getByRole('button', { name: 'Convert 14 files' }).click()
    await expect.poll(() => started).toBe(true)
    await expect(confirm).not.toBeVisible()
  })
})
```

- [ ] **Step 2: Run to verify failure** (dev backend on :8000 must be running: `cd backend && python -m uvicorn app.main:app --port 8000`)

Run: `cd frontend && npx playwright test tests/downloader.spec.ts`
Expected: the new test FAILS (text not found); existing 4 pass.

- [ ] **Step 3a: API, store, websocket**

`frontend/src/api/admin.ts` — after `apiTriggerUpdateMetadata` add:

```ts
// Convert downloads to preferred format
export interface ConvertPreview {
  audio: number
  video: number
  total: number
  running: boolean
}

export const apiGetConvertPreview = () =>
  request<ConvertPreview>('/api/admin/ytdlp/convert/preview')

export const apiStartConvert = () =>
  request<{ status: string }>('/api/admin/ytdlp/convert', { method: 'POST' })
```

`frontend/src/store/uiStore.ts` — next to `YtdlpResult` add:

```ts
export interface ConvertProgress {
  done: number
  total: number
  current: string
}

export interface ConvertResult {
  converted: number
  remuxed: number
  reencoded: number
  audio: number
  skipped: number
  failed: number
  errors: string[]
}
```

In `UiState` add `convertProgress: ConvertProgress | null`, `convertResult: ConvertResult | null`, `setConvertProgress: (p: ConvertProgress | null) => void`, `setConvertResult: (r: ConvertResult | null) => void`; initial values `convertProgress: null, convertResult: null`; setters `setConvertProgress: (convertProgress) => set({ convertProgress })`, `setConvertResult: (convertResult) => set({ convertResult })`.

`frontend/src/api/websocket.ts` — after the `ytdlp_complete` case add:

```ts
      case 'ytdlp_convert_progress':
        useUiStore.getState().setConvertProgress({
          done: msg.done as number,
          total: msg.total as number,
          current: msg.current as string,
        })
        break

      case 'ytdlp_convert_complete':
        useUiStore.getState().setConvertProgress(null)
        useUiStore.getState().setConvertResult({
          converted: msg.converted as number,
          remuxed: msg.remuxed as number,
          reencoded: msg.reencoded as number,
          audio: msg.audio as number,
          skipped: msg.skipped as number,
          failed: msg.failed as number,
          errors: (msg.errors as string[]) ?? [],
        })
        break
```

- [ ] **Step 3b: Component** — in `SettingsModal.tsx` add `apiGetConvertPreview, apiStartConvert, type ConvertPreview` to the `../api/admin` import. Above `function DownloaderTab()` add:

```tsx
function ConvertMaintenance({ formats }: { formats: string }) {
  const { convertProgress, convertResult, setConvertResult } = useUiStore()
  const [preview, setPreview] = useState<ConvertPreview | null>(null)
  const [confirming, setConfirming] = useState(false)
  const [startError, setStartError] = useState('')

  useEffect(() => {
    apiGetConvertPreview().then(setPreview).catch(() => setPreview(null))
  }, [formats, convertResult])

  const running = !!convertProgress || !!preview?.running
  const total = preview?.total ?? 0

  let summary = 'Checking…'
  if (running) summary = 'Conversion in progress…'
  else if (preview && total === 0) summary = 'All downloaded files are already in your preferred formats.'
  else if (preview) {
    summary = `${total} downloaded file${total === 1 ? '' : 's'} aren't in your preferred formats `
      + `(${preview.video} video, ${preview.audio} audio).`
  }

  async function start() {
    setConfirming(false)
    setStartError('')
    setConvertResult(null)
    try {
      await apiStartConvert()
      setPreview((p) => (p ? { ...p, running: true } : p))
    } catch (err: unknown) {
      setStartError(err instanceof Error ? err.message : 'Failed to start conversion')
    }
  }

  return (
    <div style={s.section}>
      <div style={s.sectionLabel}>Maintenance</div>
      <div style={s.row}>
        <div>
          <div style={s.fieldLabel}>Convert downloads to preferred format</div>
          <div style={s.fieldHint}>{summary}</div>
        </div>
        <button
          style={{ ...s.smallBtn, opacity: running || total === 0 ? 0.5 : 1 }}
          disabled={running || total === 0}
          onClick={() => setConfirming(true)}
        >
          Convert…
        </button>
      </div>

      {confirming && (
        <div role="alertdialog" aria-label="Confirm conversion" style={{ ...s.row, flexDirection: 'column', alignItems: 'stretch', gap: 8 }}>
          <div style={s.fieldHint}>
            Originals are replaced. Audio conversions are lossy. Videos that can't be remuxed are
            re-encoded at low priority and can take several minutes each.
          </div>
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 6 }}>
            <button style={s.smallBtn} onClick={() => setConfirming(false)}>Cancel</button>
            <button style={s.smallBtn} onClick={start}>Convert {total} files</button>
          </div>
        </div>
      )}

      {startError && <div style={s.errorText}>{startError}</div>}

      {convertProgress && (
        <div style={{ ...s.row, flexDirection: 'column', alignItems: 'stretch', gap: 4 }}>
          <progress value={convertProgress.done} max={convertProgress.total} aria-label="Conversion progress" style={{ width: '100%' }} />
          <div style={s.fieldHint}>{convertProgress.done}/{convertProgress.total} — {convertProgress.current}</div>
        </div>
      )}

      {convertResult && !convertProgress && (
        <div style={{ ...s.row, flexDirection: 'column', alignItems: 'stretch', gap: 4 }}>
          <div style={s.fieldHint}>
            Converted {convertResult.converted} ({convertResult.remuxed} remuxed, {convertResult.reencoded} re-encoded,{' '}
            {convertResult.audio} audio) · {convertResult.skipped} skipped · {convertResult.failed} failed
          </div>
          {convertResult.errors.length > 0 && (
            <div style={{ ...s.fieldHint, maxHeight: 90, overflowY: 'auto' }}>
              {convertResult.errors.map((e, i) => <div key={i}>{e}</div>)}
            </div>
          )}
        </div>
      )}
    </div>
  )
}
```

In `DownloaderTab`'s returned fragment, after the closing `</div>` of the existing `YouTube Downloader` section, add:

```tsx
      <ConvertMaintenance formats={`${format}/${audioFormat}`} />
```

- [ ] **Step 4: Type-check, build, Playwright**

Run: `cd frontend && npx tsc --noEmit -p . && npm run build && npx playwright test tests/downloader.spec.ts`
Expected: tsc clean, build OK, 5/5 downloader tests pass.

- [ ] **Step 5: Commit**

```bash
git add frontend/src frontend/tests/downloader.spec.ts
git commit -m "feat: Maintenance section to convert downloads to preferred format"
```

---

### Task 7: Docs

**Files:**
- Modify: `docs/api-reference.md` (after the `POST /api/admin/ytdlp` section), `docs/testing.md` (spec list line for `downloader.spec.ts`), `docs/phases/ytdlp-convert-preferred-format-todo.md` (tick boxes, Status), `CLAUDE.md` (Current Status bullet + Next up), `ROADMAP.md` (note implemented; leave `[ ]` until Docker verification)

- [ ] **Step 1: Write docs**

`docs/api-reference.md` — add:

```markdown
### GET /api/admin/ytdlp/convert/preview _(implemented — 2026-10)_
Count downloaded files (everything under the yt-dlp download root) that aren't in the preferred formats. Admin only.

**Response**
```json
{ "audio": 5, "video": 9, "total": 14, "running": false }
```

---

### POST /api/admin/ytdlp/convert _(implemented — 2026-10)_
Convert those files in the background. Admin only. `409` if a conversion is already running.

Video is remuxed losslessly when possible (`-c copy`), otherwise re-encoded at low priority (`nice -n 19`, 2 threads). Audio is always re-encoded (m4a ↔ mp3) with tags and cover art carried over. Each file is written to a hidden temp file, checked with ffprobe (duration within 1 s), swapped in, and the original is deleted; the `media_files` row is updated in place so play history, playlists and the queue keep working. The currently playing song and files whose target name already exists are skipped.

**Response:** `202 Accepted` — `{ "status": "started" }`

**WebSocket events**
```json
{ "event": "ytdlp_convert_progress", "done": 3, "total": 14, "current": "Song.webm" }
{ "event": "ytdlp_convert_complete", "converted": 12, "remuxed": 7, "reencoded": 1, "audio": 4, "skipped": 1, "failed": 1, "errors": ["Song.webm: currently playing", "Clip.mkv: duration mismatch (210.0s → 12.3s)"] }
```
```

`docs/testing.md` — extend the `downloader.spec.ts` bullet with: `; Settings → Downloader "Convert downloads to preferred format" count + confirm (preview/convert requests intercepted)`.

`docs/phases/ytdlp-convert-preferred-format-todo.md` — tick Backend/Frontend/Tests/Docs boxes; Status → `Implemented <date> — awaiting Docker verification`.

`CLAUDE.md` — add a Current Status bullet summarising: new `format_converter.py`, scope = download root, remux→low-priority re-encode, audio re-encode with tags/cover, temp + ffprobe duration check + in-place row update, skips (now playing, name collision), one job at a time (409), events, branch based on the audio-downloader branch. Update **Next up** to include Docker verification of both branches.

`ROADMAP.md` — append to the "Convert downloads to preferred format" item: `*Implemented <date> on feature/ytdlp-convert-preferred-format/base; Docker verification pending.*`

- [ ] **Step 2: Run full suites**

Run: `cd backend && python -m pytest -q` and `cd frontend && npx playwright test tests/downloader.spec.ts`
Expected: all pass.

- [ ] **Step 3: Commit**

```bash
git add docs ROADMAP.md CLAUDE.md
git commit -m "docs: convert downloads to preferred format"
```

Docker verification (rebuild + converting real files) is **not** part of this task: it replaces the user's running production container, so ask the user first.
