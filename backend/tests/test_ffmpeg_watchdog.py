"""
Tests for FFmpegPlayer's stall watchdog (see services/ffmpeg_player.py).

These tests exercise `_watchdog` and `_latest_segment_mtime` directly against
a real (but trivial) subprocess, rather than spawning real FFmpeg — this keeps
the tests fast and independent of media files / ffmpeg availability.
"""
import asyncio
import os
import sys
import time

import pytest

from app.services import ffmpeg_player as ffmpeg_player_module
from app.services.ffmpeg_player import FFmpegPlayer


@pytest.fixture
def player(tmp_path, monkeypatch):
    """A fresh FFmpegPlayer instance pointed at an isolated HLS directory."""
    monkeypatch.setattr(ffmpeg_player_module.settings, "hls_dir", str(tmp_path))
    return FFmpegPlayer()


async def _spawn_sleeper(seconds: float = 10.0) -> asyncio.subprocess.Process:
    """A long-running, harmless subprocess standing in for a wedged FFmpeg."""
    return await asyncio.create_subprocess_exec(
        sys.executable, "-c", f"import time; time.sleep({seconds})",
    )


@pytest.mark.asyncio
async def test_watchdog_kills_stalled_process(player, monkeypatch):
    """No HLS segments are ever written -> watchdog kills the process after STALL_TIMEOUT."""
    monkeypatch.setattr(ffmpeg_player_module, "STALL_GRACE_PERIOD", 0.0)
    monkeypatch.setattr(ffmpeg_player_module, "STALL_TIMEOUT", 0.1)
    monkeypatch.setattr(ffmpeg_player_module, "STALL_CHECK_INTERVAL", 0.05)

    proc = await _spawn_sleeper()
    player._process = proc

    try:
        await asyncio.wait_for(player._watchdog(time.time()), timeout=5.0)
    finally:
        if proc.returncode is None:
            proc.kill()
        await proc.wait()

    assert player._stall_event.is_set()
    assert proc.returncode is not None


@pytest.mark.asyncio
async def test_watchdog_respects_grace_period(player, monkeypatch):
    """Within the grace period, a quiet HLS dir should not trigger a kill yet."""
    monkeypatch.setattr(ffmpeg_player_module, "STALL_GRACE_PERIOD", 60.0)
    monkeypatch.setattr(ffmpeg_player_module, "STALL_TIMEOUT", 0.1)
    monkeypatch.setattr(ffmpeg_player_module, "STALL_CHECK_INTERVAL", 0.05)

    proc = await _spawn_sleeper()
    player._process = proc

    try:
        watchdog_task = asyncio.create_task(player._watchdog(time.time()))
        await asyncio.sleep(0.3)
        assert not watchdog_task.done()
        assert not player._stall_event.is_set()
        assert proc.returncode is None
    finally:
        watchdog_task.cancel()
        proc.kill()
        await proc.wait()


@pytest.mark.asyncio
async def test_watchdog_does_not_fire_while_segments_are_fresh(player, monkeypatch, tmp_path):
    """A recently-written segment resets staleness even after the grace period."""
    monkeypatch.setattr(ffmpeg_player_module, "STALL_GRACE_PERIOD", 0.0)
    monkeypatch.setattr(ffmpeg_player_module, "STALL_TIMEOUT", 0.5)
    monkeypatch.setattr(ffmpeg_player_module, "STALL_CHECK_INTERVAL", 0.05)

    (tmp_path / "stream.m3u8").write_bytes(b"#EXTM3U")

    proc = await _spawn_sleeper()
    player._process = proc

    try:
        watchdog_task = asyncio.create_task(player._watchdog(time.time()))
        await asyncio.sleep(0.3)
        assert not watchdog_task.done()
        assert not player._stall_event.is_set()
        assert proc.returncode is None
    finally:
        watchdog_task.cancel()
        proc.kill()
        await proc.wait()


@pytest.mark.asyncio
async def test_watchdog_does_not_fire_while_paused(player, monkeypatch):
    """No segments written and stall timeout exceeded, but player is paused -> no kill."""
    monkeypatch.setattr(ffmpeg_player_module, "STALL_GRACE_PERIOD", 0.0)
    monkeypatch.setattr(ffmpeg_player_module, "STALL_TIMEOUT", 0.1)
    monkeypatch.setattr(ffmpeg_player_module, "STALL_CHECK_INTERVAL", 0.05)

    proc = await _spawn_sleeper()
    player._process = proc
    player._paused = True

    try:
        watchdog_task = asyncio.create_task(player._watchdog(time.time()))
        await asyncio.sleep(0.3)
        assert not watchdog_task.done()
        assert not player._stall_event.is_set()
        assert proc.returncode is None
    finally:
        watchdog_task.cancel()
        proc.kill()
        await proc.wait()


@pytest.mark.asyncio
async def test_watchdog_grace_period_after_resume(player, monkeypatch):
    """After resume, a stale pre-pause segment mtime shouldn't immediately trigger a stall."""
    monkeypatch.setattr(ffmpeg_player_module, "STALL_GRACE_PERIOD", 0.2)
    monkeypatch.setattr(ffmpeg_player_module, "STALL_TIMEOUT", 0.1)
    monkeypatch.setattr(ffmpeg_player_module, "STALL_CHECK_INTERVAL", 0.05)

    proc = await _spawn_sleeper()
    player._process = proc

    # Simulate: track started long ago, was paused, just resumed.
    started_at = time.time() - 100
    player._resumed_at = time.time()

    try:
        watchdog_task = asyncio.create_task(player._watchdog(started_at))
        await asyncio.sleep(0.1)  # within the fresh post-resume grace period
        assert not player._stall_event.is_set()
        assert proc.returncode is None
    finally:
        watchdog_task.cancel()
        proc.kill()
        await proc.wait()


@pytest.mark.skipif(sys.platform == "win32", reason="SIGSTOP/SIGCONT are POSIX-only")
@pytest.mark.asyncio
async def test_run_track_restarts_with_seek_offset_on_resume(player, monkeypatch):
    """
    Resuming a SIGSTOPped track must not simply SIGCONT the existing FFmpeg
    process (its `-re` real-time clock doesn't account for suspended time and
    would race through the rest of the file). Instead, run_track() should
    kill the suspended process and respawn a fresh one seeked (`-ss`) to the
    position where playback was paused.
    """
    monkeypatch.setattr(ffmpeg_player_module, "STALL_CHECK_INTERVAL", 60.0)

    calls = []

    def fake_build_cmd(file_path, media_type, cover_art_path, seek_offset=0.0):
        calls.append(seek_offset)
        return [sys.executable, "-c", "import time; time.sleep(10)"]

    monkeypatch.setattr(player, "_build_cmd", fake_build_cmd)

    run_task = asyncio.create_task(player.run_track(1, 1, "fake.flac", "AUDIO", None, 10.0))
    try:
        await asyncio.sleep(0.2)
        first_pid = player._process.pid

        player.paused = True
        await asyncio.sleep(0.2)
        assert player.paused is True

        player.paused = False  # requests a restart, doesn't SIGCONT
        await asyncio.sleep(0.3)

        assert player.paused is False
        assert player._process is not None
        assert player._process.pid != first_pid

        assert calls[0] == 0.0
        assert calls[1] > 0.0
    finally:
        player._skip_event.set()
        if player._process is not None and player._process.returncode is None:
            player._process.kill()
        await asyncio.wait_for(run_task, timeout=5.0)


def test_latest_segment_mtime_empty(player):
    assert player._latest_segment_mtime() is None


def test_latest_segment_mtime_tracks_playlist(player, tmp_path):
    """FFmpeg rewrites stream.m3u8 per segment, so its mtime is what counts —
    stale leftover segments from earlier tracks must not be consulted."""
    now = time.time()
    leftover = tmp_path / "stream00001.ts"
    leftover.write_bytes(b"old")
    os.utime(leftover, (now + 500, now + 500))

    playlist = tmp_path / "stream.m3u8"
    playlist.write_bytes(b"#EXTM3U")
    os.utime(playlist, (now - 30, now - 30))

    assert player._latest_segment_mtime() == pytest.approx(now - 30, abs=1.0)


def test_update_segment_counter_handles_six_digit_names(player, tmp_path):
    """stream%05d.ts grows past 5 digits after segment 99999 — the counter
    must keep advancing instead of resyncing to the last 5-digit name."""
    (tmp_path / "stream99999.ts").write_bytes(b"x")
    (tmp_path / "stream100000.ts").write_bytes(b"x")
    (tmp_path / "stream100001.ts").write_bytes(b"x")

    player._update_segment_counter()

    assert player._segment_counter == 100002


def test_update_segment_counter_prunes_old_segments(player, tmp_path, monkeypatch):
    """Leftovers far behind the newest segment are deleted; recent ones stay."""
    monkeypatch.setattr(ffmpeg_player_module, "SEGMENT_RETAIN_COUNT", 5)
    for num in range(20):
        (tmp_path / f"stream{num:05d}.ts").write_bytes(b"x")
    (tmp_path / "stream.m3u8").write_bytes(b"#EXTM3U")

    player._update_segment_counter()

    remaining = sorted(p.name for p in tmp_path.iterdir())
    assert remaining == [
        "stream.m3u8",
        "stream00015.ts", "stream00016.ts", "stream00017.ts",
        "stream00018.ts", "stream00019.ts",
    ]
    assert player._segment_counter == 20


def test_update_segment_counter_empty_dir_keeps_counter(player):
    player._segment_counter = 42
    player._update_segment_counter()
    assert player._segment_counter == 42
