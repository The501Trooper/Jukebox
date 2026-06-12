"""
Tests for FFmpegPlayer's stall watchdog (see services/ffmpeg_player.py).

These tests exercise `_watchdog` and `_latest_segment_mtime` directly against
a real (but trivial) subprocess, rather than spawning real FFmpeg — this keeps
the tests fast and independent of media files / ffmpeg availability.
"""
import asyncio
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

    (tmp_path / "stream00001.ts").write_bytes(b"data")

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


def test_latest_segment_mtime_empty(player):
    assert player._latest_segment_mtime() is None


def test_latest_segment_mtime_returns_max(player, tmp_path):
    old = tmp_path / "stream00001.ts"
    new = tmp_path / "stream00002.ts"
    old.write_bytes(b"old")
    new.write_bytes(b"new")

    now = time.time()
    import os
    os.utime(old, (now - 100, now - 100))
    os.utime(new, (now, now))

    assert player._latest_segment_mtime() == pytest.approx(now, abs=1.0)
