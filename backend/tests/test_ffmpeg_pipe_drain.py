"""
Regression test for the FFmpeg output-pipe deadlock.

run_track() spawns FFmpeg with its stdout/stderr routed to a pipe, but the
original code never read that pipe until *after* the process exited. A process
that writes more output than the pipe + asyncio StreamReader buffer can hold
blocks on write() and never exits — freezing the playback loop on that track
until the stall watchdog kills it mid-song (observed in production as "longer
songs / music videos get cut off").

run_track() must continuously drain the output pipe during playback so the
subprocess can always make progress, while keeping a bounded rolling tail of
that output for the existing error-logging.
"""
import asyncio
import sys

import pytest

from app.services import ffmpeg_player as ffmpeg_player_module
from app.services.ffmpeg_player import FFmpegPlayer


@pytest.fixture
def player(tmp_path, monkeypatch):
    monkeypatch.setattr(ffmpeg_player_module.settings, "hls_dir", str(tmp_path))
    return FFmpegPlayer()


# Floods stdout with far more than any pipe + StreamReader buffer can hold,
# then writes a marker and exits cleanly. If the parent never drains the pipe,
# this child blocks on write() and never reaches the exit — so run_track hangs.
_FLOOD_CHILD = (
    "import sys; "
    "sys.stdout.buffer.write(b'X' * (10 * 1024 * 1024)); "
    "sys.stdout.buffer.write(b'ENDMARKER'); "
    "sys.stdout.buffer.flush()"
)


@pytest.mark.asyncio
async def test_run_track_drains_output_pipe(player, monkeypatch):
    # Keep the stall watchdog out of the way so this isolates pipe draining.
    monkeypatch.setattr(ffmpeg_player_module, "STALL_CHECK_INTERVAL", 60.0)

    def fake_build_cmd(file_path, media_type, cover_art_path, seek_offset=0.0):
        return [sys.executable, "-c", _FLOOD_CHILD]

    monkeypatch.setattr(player, "_build_cmd", fake_build_cmd)

    try:
        completed = await asyncio.wait_for(
            player.run_track(1, 1, "fake.mp4", "VIDEO", None, 10.0),
            timeout=8.0,
        )
    except asyncio.TimeoutError:
        if player._process is not None and player._process.returncode is None:
            player._process.kill()
        pytest.fail(
            "run_track() hung: the child flooded its output pipe and blocked on "
            "write() because the pipe was never drained during playback."
        )

    # Completed naturally (not skipped/stalled) and the rolling tail captured
    # the end of the output for error-logging.
    assert completed is True
    assert b"ENDMARKER" in b"".join(player._output_tail)
