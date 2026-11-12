"""
Tests for /api/now-playing and /api/playback/* endpoints.
"""
import asyncio
import os
import signal
import sys
import time
from unittest.mock import MagicMock

import pytest

from app.db.models import QueueItem, QueueStatus
from app.services.ffmpeg_player import TrackInfo, ffmpeg_player
from tests.conftest import seed_library


@pytest.fixture(autouse=True)
def _reset_ffmpeg_player_state():
    """The FFmpegPlayer singleton's state persists across tests — reset it."""
    ffmpeg_player.paused = False
    ffmpeg_player._current = None
    yield
    ffmpeg_player.paused = False
    ffmpeg_player._current = None


def _start_track(item: QueueItem) -> None:
    """Make the player report `item` as its current track, as run_track does."""
    ffmpeg_player._current = TrackInfo(
        queue_item_id=item.id, media_id=item.media_id, duration=200.0, started_at=time.monotonic(),
    )


# ---------------------------------------------------------------------------
# GET /api/now-playing
# ---------------------------------------------------------------------------

@pytest.mark.asyncio
async def test_now_playing_empty(client):
    r = await client.get("/api/now-playing")
    assert r.status_code == 200
    assert r.json() is None


@pytest.mark.asyncio
async def test_now_playing_with_playing_item(client, db_session):
    data = await seed_library(db_session)
    audio = data["audio"][0]

    item = QueueItem(media_id=audio.id, sort_order=1.0, status=QueueStatus.PLAYING)
    db_session.add(item)
    await db_session.commit()
    _start_track(item)

    r = await client.get("/api/now-playing")
    assert r.status_code == 200
    body = r.json()
    assert body["media_id"] == audio.id
    assert body["title"] == audio.title
    assert body["type"] == "audio"
    assert body["paused"] is False
    assert body["is_bumper"] is False
    assert "position" in body


@pytest.mark.asyncio
async def test_now_playing_flags_bumper(client, db_session):
    """/player hides the title card while a bumper plays, so it needs the flag."""
    data = await seed_library(db_session)
    bumper = data["audio"][0]
    bumper.is_bumper = True
    item = QueueItem(media_id=bumper.id, sort_order=1.0, status=QueueStatus.PLAYING)
    db_session.add(item)
    await db_session.commit()
    _start_track(item)

    r = await client.get("/api/now-playing")
    assert r.json()["is_bumper"] is True


@pytest.mark.asyncio
async def test_now_playing_ignores_stale_playing_row(client, db_session):
    """A PLAYING row left by a lost write isn't playing: clients told otherwise
    loaded the old playlist as if it were live."""
    data = await seed_library(db_session)
    db_session.add(QueueItem(media_id=data["audio"][0].id, sort_order=1.0, status=QueueStatus.PLAYING))
    await db_session.commit()

    r = await client.get("/api/now-playing")
    assert r.json() is None


@pytest.mark.asyncio
async def test_now_playing_survives_deleted_row(client, db_session):
    """The player's track is reported even if its queue row is gone."""
    data = await seed_library(db_session)
    audio = data["audio"][0]
    item = QueueItem(media_id=audio.id, sort_order=1.0, status=QueueStatus.PLAYING)
    db_session.add(item)
    await db_session.commit()
    _start_track(item)
    await db_session.delete(item)
    await db_session.commit()

    r = await client.get("/api/now-playing")
    assert r.json()["media_id"] == audio.id


# ---------------------------------------------------------------------------
# POST /api/playback/skip
# ---------------------------------------------------------------------------

@pytest.mark.asyncio
async def test_skip_requires_advanced(basic_client):
    r = await basic_client.post("/api/playback/skip")
    assert r.status_code == 403


@pytest.mark.asyncio
async def test_skip_guest_forbidden(client):
    r = await client.post("/api/playback/skip")
    assert r.status_code == 403


@pytest.mark.asyncio
async def test_skip_as_advanced(advanced_client):
    r = await advanced_client.post("/api/playback/skip")
    assert r.status_code == 204


@pytest.mark.asyncio
async def test_skip_as_admin(admin_client):
    r = await admin_client.post("/api/playback/skip")
    assert r.status_code == 204


# ---------------------------------------------------------------------------
# POST /api/playback/pause and /resume
# ---------------------------------------------------------------------------

@pytest.mark.asyncio
async def test_pause_requires_advanced(basic_client):
    r = await basic_client.post("/api/playback/pause")
    assert r.status_code == 403


@pytest.mark.asyncio
async def test_pause_sets_paused_flag(advanced_client):
    assert ffmpeg_player.paused is False
    r = await advanced_client.post("/api/playback/pause")
    assert r.status_code == 204
    assert ffmpeg_player.paused is True


@pytest.mark.asyncio
async def test_resume_clears_paused_flag(advanced_client):
    ffmpeg_player.paused = True
    r = await advanced_client.post("/api/playback/resume")
    assert r.status_code == 204
    assert ffmpeg_player.paused is False


@pytest.mark.asyncio
async def test_resume_requires_advanced(basic_client):
    r = await basic_client.post("/api/playback/resume")
    assert r.status_code == 403


# ---------------------------------------------------------------------------
# POST /api/playback/volume
# ---------------------------------------------------------------------------

@pytest.mark.asyncio
async def test_set_volume_requires_advanced(basic_client):
    r = await basic_client.post("/api/playback/volume", json={"level": 50})
    assert r.status_code == 403


@pytest.mark.asyncio
async def test_set_volume_success(advanced_client):
    r = await advanced_client.post("/api/playback/volume", json={"level": 50})
    assert r.status_code == 204


@pytest.mark.asyncio
async def test_set_volume_bounds(advanced_client):
    r_low = await advanced_client.post("/api/playback/volume", json={"level": -1})
    assert r_low.status_code == 422

    r_high = await advanced_client.post("/api/playback/volume", json={"level": 101})
    assert r_high.status_code == 422

    r_ok_min = await advanced_client.post("/api/playback/volume", json={"level": 0})
    assert r_ok_min.status_code == 204

    r_ok_max = await advanced_client.post("/api/playback/volume", json={"level": 100})
    assert r_ok_max.status_code == 204


# ---------------------------------------------------------------------------
# True pause: SIGSTOP/SIGCONT (FFmpegPlayer.paused setter)
# ---------------------------------------------------------------------------

@pytest.mark.skipif(sys.platform == "win32", reason="SIGSTOP/SIGCONT are POSIX-only")
class TestTruePause:
    def test_pause_sends_sigstop(self, monkeypatch):
        mock_proc = MagicMock()
        mock_proc.returncode = None
        mock_proc.pid = 12345
        ffmpeg_player._process = mock_proc

        sent = []
        monkeypatch.setattr(os, "kill", lambda pid, sig: sent.append((pid, sig)))

        try:
            ffmpeg_player.paused = True
            assert sent == [(12345, signal.SIGSTOP)]
            assert ffmpeg_player.paused is True
        finally:
            ffmpeg_player._process = None

    def test_resume_requests_restart_without_sigcont(self, monkeypatch):
        """Resume must NOT SIGCONT a SIGSTOPped `-re` FFmpeg — its real-time
        pacing clock doesn't account for suspended time, so SIGCONT alone
        causes it to race through the rest of the file. Instead, resume sets
        `_restart_event` so run_track() can restart FFmpeg fresh with `-ss`,
        and `_paused` stays True until that restart actually happens."""
        mock_proc = MagicMock()
        mock_proc.returncode = None
        mock_proc.pid = 12345
        ffmpeg_player._process = mock_proc
        ffmpeg_player._paused = True
        ffmpeg_player._paused_at = time.monotonic()
        ffmpeg_player._restart_event.clear()

        sent = []
        monkeypatch.setattr(os, "kill", lambda pid, sig: sent.append((pid, sig)))

        try:
            ffmpeg_player.paused = False
            assert sent == []  # no SIGCONT sent
            assert ffmpeg_player.paused is True  # stays paused until run_track restarts
            assert ffmpeg_player._restart_event.is_set()
        finally:
            ffmpeg_player._process = None
            ffmpeg_player._paused = False
            ffmpeg_player._paused_at = None
            ffmpeg_player._restart_event.clear()

    def test_resume_with_no_process_clears_paused_immediately(self, monkeypatch):
        """If nothing is actively playing, resume just clears local bookkeeping."""
        ffmpeg_player._process = None
        ffmpeg_player._paused = True
        ffmpeg_player._paused_at = time.monotonic()
        ffmpeg_player._restart_event.clear()

        ffmpeg_player.paused = False
        assert ffmpeg_player.paused is False
        assert ffmpeg_player._paused_at is None
        assert not ffmpeg_player._restart_event.is_set()

    def test_pause_noop_when_no_process(self, monkeypatch):
        ffmpeg_player._process = None
        sent = []
        monkeypatch.setattr(os, "kill", lambda pid, sig: sent.append((pid, sig)))

        ffmpeg_player.paused = True  # should not raise
        assert sent == []
        assert ffmpeg_player.paused is True

    def test_pause_noop_when_process_exited(self, monkeypatch):
        mock_proc = MagicMock()
        mock_proc.returncode = 0  # already exited
        mock_proc.pid = 12345
        ffmpeg_player._process = mock_proc

        sent = []
        monkeypatch.setattr(os, "kill", lambda pid, sig: sent.append((pid, sig)))

        try:
            ffmpeg_player.paused = True
            assert sent == []
        finally:
            ffmpeg_player._process = None

    def test_pause_handles_process_lookup_error(self, monkeypatch):
        mock_proc = MagicMock()
        mock_proc.returncode = None
        mock_proc.pid = 12345
        ffmpeg_player._process = mock_proc

        def _raise(pid, sig):
            raise ProcessLookupError()

        monkeypatch.setattr(os, "kill", _raise)

        try:
            ffmpeg_player.paused = True  # should not raise
            assert ffmpeg_player.paused is True
        finally:
            ffmpeg_player._process = None


@pytest.mark.skipif(sys.platform == "win32", reason="SIGSTOP/SIGCONT are POSIX-only")
@pytest.mark.asyncio
async def test_skip_while_paused_terminates_process():
    """A SIGSTOPped process must still be terminated by skip()."""
    proc = await asyncio.create_subprocess_exec(
        sys.executable, "-c", "import time; time.sleep(10)",
    )
    ffmpeg_player._process = proc
    ffmpeg_player._paused = True
    os.kill(proc.pid, signal.SIGSTOP)

    try:
        await ffmpeg_player.skip()
        await asyncio.wait_for(proc.wait(), timeout=2.0)
        assert proc.returncode is not None
    finally:
        ffmpeg_player._process = None
        ffmpeg_player._paused = False
        ffmpeg_player._skip_event.clear()
        if proc.returncode is None:
            proc.kill()
            await proc.wait()
