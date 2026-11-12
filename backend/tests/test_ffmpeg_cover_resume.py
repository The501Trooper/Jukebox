"""
Cover art pre-rendering, seek-restart timestamps and failed runs.

- GIF data under a .jpg name failed instantly ("Option loop not found"), and
  4–13 MP covers held the encoder below real time. Covers are now pre-rendered
  once to a 1280x720 JPEG.
- A resume restarts FFmpeg seeked to the paused position. Its timestamps used to
  start at zero again, so paused players stalled until the stall watchdog reset
  the stream. They now continue the track's timeline.
- A run where FFmpeg exits non-zero isn't a completed play.
"""
import asyncio
import json
import shutil
import subprocess
import sys

import pytest

from app.services import ffmpeg_player as ffmpeg_player_module
from app.services.ffmpeg_player import FFmpegPlayer

needs_ffmpeg = pytest.mark.skipif(
    not (shutil.which("ffmpeg") and shutil.which("ffprobe")),
    reason="ffmpeg/ffprobe not available",
)


def _run(args: list[str]) -> None:
    subprocess.run(args, check=True, capture_output=True)


def _probe(path, entries: str, stream: str = "v:0") -> dict:
    out = subprocess.run(
        ["ffprobe", "-v", "error", "-select_streams", stream,
         "-show_entries", entries, "-of", "json", str(path)],
        check=True, capture_output=True, text=True,
    )
    return json.loads(out.stdout)["streams"][0]


def _first_segment(hls_dir):
    return sorted(hls_dir.glob("stream*.ts"))[0]


@pytest.fixture
def player(tmp_path, monkeypatch):
    hls = tmp_path / "hls"
    hls.mkdir()
    monkeypatch.setattr(ffmpeg_player_module.settings, "hls_dir", str(hls))
    monkeypatch.setattr(ffmpeg_player_module, "COVER_CACHE_DIR", tmp_path / "cover-cache")
    return FFmpegPlayer()


@needs_ffmpeg
async def test_gif_cover_named_jpg_plays(player, tmp_path):
    gif = tmp_path / "cover.jpg"
    _run(["ffmpeg", "-y", "-f", "lavfi", "-i", "testsrc=s=300x300:d=1", "-frames:v", "1", "-f", "gif", str(gif)])
    audio = tmp_path / "track.m4a"
    _run(["ffmpeg", "-y", "-f", "lavfi", "-i", "sine=d=1", "-c:a", "aac", str(audio)])

    cover = await player._prepare_cover(str(gif))

    assert cover is not None
    assert _probe(cover, "stream=codec_name,width,height") == {"codec_name": "mjpeg", "width": 1280, "height": 720}
    _run(player._build_cmd(str(audio), "AUDIO", cover))
    assert _first_segment(tmp_path / "hls").exists()


@needs_ffmpeg
async def test_large_cover_is_rendered_once(player, tmp_path, monkeypatch):
    big = tmp_path / "big.jpg"
    _run(["ffmpeg", "-y", "-f", "lavfi", "-i", "testsrc=s=3600x3600:d=1", "-frames:v", "1", str(big)])

    first = await player._prepare_cover(str(big))
    assert _probe(first, "stream=width,height") == {"width": 1280, "height": 720}

    async def no_subprocess(*args, **kwargs):
        raise AssertionError("a cached cover must not be rendered again")

    monkeypatch.setattr(asyncio, "create_subprocess_exec", no_subprocess)
    assert await player._prepare_cover(str(big)) == first


@needs_ffmpeg
async def test_unreadable_cover_falls_back_to_no_cover(player, tmp_path):
    junk = tmp_path / "junk.jpg"
    junk.write_bytes(b"not an image")

    assert await player._prepare_cover(str(junk)) is None
    assert await player._prepare_cover(str(tmp_path / "missing.jpg")) is None


@needs_ffmpeg
@pytest.mark.parametrize("media_type", ["AUDIO", "VIDEO"])
def test_seek_restart_continues_the_track_timeline(player, tmp_path, media_type):
    src = tmp_path / ("clip.mp4" if media_type == "VIDEO" else "track.m4a")
    if media_type == "VIDEO":
        _run(["ffmpeg", "-y", "-f", "lavfi", "-i", "testsrc=s=320x240:r=25:d=12",
              "-f", "lavfi", "-i", "sine=d=12", "-c:v", "libx264", "-bf", "2", "-c:a", "aac", str(src)])
    else:
        _run(["ffmpeg", "-y", "-f", "lavfi", "-i", "sine=d=12", "-c:a", "aac", str(src)])

    cmd = [c for c in player._build_cmd(str(src), media_type, None, seek_offset=10.0) if c != "-re"]
    _run(cmd)

    start = float(_probe(_first_segment(tmp_path / "hls"), "stream=start_time", "a:0")["start_time"])
    # Unseeked output starts at ~1.4 s (the MPEG-TS mux delay), so this segment
    # belongs ~10 s further on, not back at the start.
    assert 11.0 < start < 12.0


async def test_failed_ffmpeg_run_is_not_completed(player, monkeypatch):
    monkeypatch.setattr(
        player, "_build_cmd",
        lambda *a, **k: [sys.executable, "-c", "import sys, time; time.sleep(0.3); sys.exit(1)"],
    )

    completed = await player.run_track(1, 1, "fake.flac", "AUDIO", None, 10.0)

    assert completed is False
    assert player.last_position is not None and player.last_position > 0


@pytest.mark.skipif(sys.platform == "win32", reason="POSIX signals")
async def test_skip_kills_instead_of_terminating(player, monkeypatch):
    """On SIGTERM FFmpeg writes a final playlist, which left stream.m3u8 empty
    or ending in EXT-X-ENDLIST between tracks. A skip must SIGKILL it."""
    monkeypatch.setattr(
        player, "_build_cmd",
        # Ignores SIGTERM, so only a SIGKILL ends it within the test.
        lambda *a, **k: [sys.executable, "-c",
                         "import signal, time; signal.signal(signal.SIGTERM, signal.SIG_IGN); time.sleep(30)"],
    )
    task = asyncio.create_task(player.run_track(1, 1, "fake.flac", "AUDIO", None, 60.0))
    await asyncio.sleep(0.3)
    proc = player._process

    await player.skip()

    assert await asyncio.wait_for(task, timeout=3.0) is False
    assert proc.returncode == -9


async def test_clean_exit_is_completed_and_records_position(player, monkeypatch):
    monkeypatch.setattr(
        player, "_build_cmd", lambda *a, **k: [sys.executable, "-c", "import time; time.sleep(0.3)"],
    )

    assert await player.run_track(1, 1, "fake.flac", "AUDIO", None, 10.0) is True
    assert 0.2 < player.last_position < 2.0
