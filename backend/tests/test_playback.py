"""
Tests for /api/now-playing and /api/playback/* endpoints.
"""
import pytest

from app.db.models import QueueItem, QueueStatus
from app.services.ffmpeg_player import ffmpeg_player
from tests.conftest import seed_library


@pytest.fixture(autouse=True)
def _reset_ffmpeg_player_state():
    """The FFmpegPlayer singleton's pause flag persists across tests — reset it."""
    ffmpeg_player.paused = False
    yield
    ffmpeg_player.paused = False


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

    db_session.add(QueueItem(media_id=audio.id, sort_order=1.0, status=QueueStatus.PLAYING))
    await db_session.commit()

    r = await client.get("/api/now-playing")
    assert r.status_code == 200
    body = r.json()
    assert body["media_id"] == audio.id
    assert body["title"] == audio.title
    assert body["type"] == "audio"
    assert body["paused"] is False
    assert "position" in body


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
