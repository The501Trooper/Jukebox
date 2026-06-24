"""
Tests for /api/history/* and /api/smart-playlists/* endpoints.
"""
from datetime import datetime, timedelta, timezone
from unittest.mock import AsyncMock, patch

import pytest

from app.db.models import PlayHistory
from tests.conftest import seed_library


async def _add_play(db_session, media_id: int, user_id: int | None, played_at=None):
    db_session.add(PlayHistory(
        media_id=media_id,
        user_id=user_id,
        played_at=played_at or datetime.now(timezone.utc),
    ))
    await db_session.commit()


# ---------------------------------------------------------------------------
# GET /api/history/recent and /api/history/top
# ---------------------------------------------------------------------------

@pytest.mark.asyncio
async def test_history_recent_requires_auth(client):
    r = await client.get("/api/history/recent")
    assert r.status_code == 403


@pytest.mark.asyncio
async def test_history_recent_returns_own_plays_only(basic_client, advanced_client, db_session):
    data = await seed_library(db_session)
    track1, track2 = data["audio"][0], data["audio"][1]

    await _add_play(db_session, track1.id, basic_client.user_id)
    await _add_play(db_session, track2.id, advanced_client.user_id)

    r = await basic_client.get("/api/history/recent")
    assert r.status_code == 200
    ids = [entry["media_id"] for entry in r.json()]
    assert track1.id in ids
    assert track2.id not in ids


@pytest.mark.asyncio
async def test_history_top_orders_by_play_count(basic_client, db_session):
    data = await seed_library(db_session)
    track1, track2 = data["audio"][0], data["audio"][1]

    # track1 played twice, track2 once
    await _add_play(db_session, track1.id, basic_client.user_id)
    await _add_play(db_session, track1.id, basic_client.user_id)
    await _add_play(db_session, track2.id, basic_client.user_id)

    r = await basic_client.get("/api/history/top")
    assert r.status_code == 200
    entries = r.json()
    assert entries[0]["media_id"] == track1.id
    assert entries[0]["play_count"] == 2


# ---------------------------------------------------------------------------
# GET /api/smart-playlists
# ---------------------------------------------------------------------------

@pytest.mark.asyncio
async def test_list_smart_playlists_no_auth_required(client):
    r = await client.get("/api/smart-playlists")
    assert r.status_code == 200
    ids = [p["id"] for p in r.json()]
    assert set(ids) == {"top_songs", "rare_gems", "unplayed"}


# ---------------------------------------------------------------------------
# GET /api/smart-playlists/{id}/preview
# ---------------------------------------------------------------------------

@pytest.mark.asyncio
async def test_preview_requires_auth(client):
    r = await client.get("/api/smart-playlists/top_songs/preview")
    assert r.status_code == 403


@pytest.mark.asyncio
async def test_preview_requires_advanced_role(basic_client):
    r = await basic_client.get("/api/smart-playlists/top_songs/preview", params={"count": 10})
    assert r.status_code == 403


@pytest.mark.asyncio
async def test_preview_unknown_playlist(advanced_client):
    r = await advanced_client.get("/api/smart-playlists/nonexistent/preview", params={"count": 10})
    assert r.status_code == 404


@pytest.mark.asyncio
async def test_preview_invalid_count(advanced_client):
    r = await advanced_client.get("/api/smart-playlists/top_songs/preview", params={"count": 7})
    assert r.status_code == 422


@pytest.mark.asyncio
async def test_preview_top_songs(advanced_client, db_session):
    data = await seed_library(db_session)
    track1, track2 = data["audio"][0], data["audio"][1]

    await _add_play(db_session, track1.id, advanced_client.user_id)
    await _add_play(db_session, track1.id, advanced_client.user_id)
    await _add_play(db_session, track2.id, advanced_client.user_id)

    r = await advanced_client.get("/api/smart-playlists/top_songs/preview", params={"count": 10})
    assert r.status_code == 200
    entries = r.json()
    assert entries[0]["media_id"] == track1.id
    assert entries[0]["play_count"] == 2


@pytest.mark.asyncio
async def test_preview_rare_gems(advanced_client, db_session):
    data = await seed_library(db_session)
    track1, track2 = data["audio"][0], data["audio"][1]

    old = datetime.now(timezone.utc) - timedelta(days=40)
    recent = datetime.now(timezone.utc) - timedelta(days=1)
    await _add_play(db_session, track1.id, advanced_client.user_id, played_at=old)
    await _add_play(db_session, track2.id, advanced_client.user_id, played_at=recent)

    r = await advanced_client.get("/api/smart-playlists/rare_gems/preview", params={"count": 10})
    assert r.status_code == 200
    ids = [entry["media_id"] for entry in r.json()]
    assert track1.id in ids
    assert track2.id not in ids


@pytest.mark.asyncio
async def test_preview_unplayed(advanced_client, db_session):
    data = await seed_library(db_session)
    track1, track2 = data["audio"][0], data["audio"][1]

    await _add_play(db_session, track1.id, advanced_client.user_id)

    r = await advanced_client.get("/api/smart-playlists/unplayed/preview", params={"count": 50})
    assert r.status_code == 200
    ids = [entry["media_id"] for entry in r.json()]
    assert track1.id not in ids
    assert track2.id in ids


@pytest.mark.asyncio
async def test_preview_type_filter(advanced_client, db_session):
    data = await seed_library(db_session)
    video = data["video"][0]
    await _add_play(db_session, video.id, advanced_client.user_id)

    r = await advanced_client.get("/api/smart-playlists/top_songs/preview", params={"count": 10, "type": "audio"})
    assert r.status_code == 200
    ids = [entry["media_id"] for entry in r.json()]
    assert video.id not in ids


# ---------------------------------------------------------------------------
# POST /api/smart-playlists/{id}/enqueue
# ---------------------------------------------------------------------------

@pytest.mark.asyncio
async def test_enqueue_smart_playlist_unknown_playlist(advanced_client):
    r = await advanced_client.post("/api/smart-playlists/nonexistent/enqueue", json={"count": 10})
    assert r.status_code == 404


@pytest.mark.asyncio
async def test_enqueue_smart_playlist_invalid_count(advanced_client):
    r = await advanced_client.post("/api/smart-playlists/top_songs/enqueue", json={"count": 7})
    assert r.status_code == 422


@pytest.mark.asyncio
async def test_enqueue_smart_playlist_success(advanced_client, db_session):
    data = await seed_library(db_session)
    track1, track2 = data["audio"][0], data["audio"][1]
    await _add_play(db_session, track1.id, advanced_client.user_id)
    await _add_play(db_session, track2.id, advanced_client.user_id)

    # queue_manager.enqueue opens its own AsyncSessionLocal (bound to the real
    # configured DB, not the in-memory test DB), so we patch it to avoid
    # writing to a stray jukebox.db file and to assert on call contract.
    with patch("app.api.history.queue_manager.enqueue", new_callable=AsyncMock) as mock_enqueue:
        r = await advanced_client.post("/api/smart-playlists/top_songs/enqueue", json={"count": 10})

    assert r.status_code == 200
    body = r.json()
    assert body["enqueued"] == 2
    assert mock_enqueue.call_count == 2
    for call in mock_enqueue.call_args_list:
        assert call.kwargs["source"] == "smart_playlist"
        assert call.kwargs["user_id"] == advanced_client.user_id


@pytest.mark.asyncio
async def test_enqueue_smart_playlist_requires_auth(client):
    r = await client.post("/api/smart-playlists/top_songs/enqueue", json={"count": 10})
    assert r.status_code == 403
