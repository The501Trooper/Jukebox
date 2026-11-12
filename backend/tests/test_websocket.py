"""
Tests for WebSocket state broadcasts.

Uses starlette's synchronous TestClient for WebSocket connections.
"""
import pytest
from unittest.mock import AsyncMock

from sqlalchemy.ext.asyncio import async_sessionmaker

from starlette.testclient import TestClient

from app.db.models import QueueStatus
from app.db.session import get_db
from app.main import app
from tests.conftest import seed_library


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------

def _make_sync_client(db_engine):
    factory = async_sessionmaker(db_engine, expire_on_commit=False)

    async def override_get_db():
        async with factory() as session:
            yield session

    app.dependency_overrides[get_db] = override_get_db
    return TestClient(app)


# ---------------------------------------------------------------------------
# Connection manager unit tests
# ---------------------------------------------------------------------------

@pytest.mark.asyncio
async def test_manager_connect_disconnect():
    from app.ws.state import ConnectionManager
    from unittest.mock import AsyncMock, MagicMock

    mgr = ConnectionManager()
    ws = MagicMock()
    ws.accept = AsyncMock()
    ws.send_json = AsyncMock()

    await mgr.connect(ws)
    assert mgr.has_clients

    mgr.disconnect(ws)
    assert not mgr.has_clients


@pytest.mark.asyncio
async def test_manager_broadcast_skips_dead_connections():
    """Dead connections (send_json raises) are silently removed."""
    from app.ws.state import ConnectionManager
    from unittest.mock import AsyncMock, MagicMock

    mgr = ConnectionManager()
    live = MagicMock()
    live.accept = AsyncMock()
    live.send_json = AsyncMock()

    dead = MagicMock()
    dead.accept = AsyncMock()
    dead.send_json = AsyncMock(side_effect=RuntimeError("closed"))

    await mgr.connect(live)
    await mgr.connect(dead)

    await mgr.broadcast({"event": "test"})

    live.send_json.assert_called_once()
    assert dead not in mgr._connections  # removed after failure


@pytest.mark.asyncio
async def test_manager_broadcast_noop_without_clients():
    """broadcast() does nothing (no error) when there are no clients."""
    from app.ws.state import ConnectionManager

    mgr = ConnectionManager()
    await mgr.broadcast({"event": "test"})  # must not raise


# ---------------------------------------------------------------------------
# WebSocket endpoint — connection acceptance
# ---------------------------------------------------------------------------

def test_ws_connect_accepted(db_engine):
    client = _make_sync_client(db_engine)
    with client.websocket_connect("/ws/state") as ws:
        # connection accepted; server does not immediately send anything
        pass  # clean close
    app.dependency_overrides.clear()


# ---------------------------------------------------------------------------
# queue_updated broadcast
# ---------------------------------------------------------------------------

@pytest.mark.asyncio
async def test_queue_updated_broadcast_on_enqueue(db_engine):
    """POST /api/queue must broadcast queue_updated to WS clients."""
    from app.auth import core as auth_core
    from app.db.models import User, UserRole
    from app.ws.state import manager
    from httpx import AsyncClient, ASGITransport

    received: list[dict] = []

    async def mock_broadcast(msg):
        received.append(msg)

    factory = async_sessionmaker(db_engine, expire_on_commit=False)

    # seed a media item and an admin user
    async with factory() as session:
        data = await seed_library(session)
        audio_id = data["audio"][0].id
        admin = User(username="wsadmin", first_name="WS", pin_hash="x", role=UserRole.admin, is_active=True)
        session.add(admin)
        await session.commit()
        await session.refresh(admin)
        token = auth_core.create_token(admin.id, admin.role.value)

    async def override_get_db():
        async with factory() as session:
            yield session

    app.dependency_overrides[get_db] = override_get_db
    original_broadcast = manager.broadcast
    manager.broadcast = mock_broadcast
    try:
        async with AsyncClient(
            transport=ASGITransport(app=app),
            base_url="http://test",
            cookies={"jukebox_token": token},
        ) as ac:
            r = await ac.post("/api/queue", json={"media_id": audio_id})
        assert r.status_code == 201
    finally:
        manager.broadcast = original_broadcast
        app.dependency_overrides.clear()

    assert any(m.get("event") == "queue_updated" for m in received)


# ---------------------------------------------------------------------------
# now-playing endpoint
# ---------------------------------------------------------------------------

@pytest.mark.asyncio
async def test_now_playing_empty(client):
    r = await client.get("/api/now-playing")
    assert r.status_code == 200
    assert r.json() is None


@pytest.mark.asyncio
async def test_now_playing_returns_playing_item(admin_client, db_session, monkeypatch):
    """now-playing returns the item the playback loop is playing."""
    import time

    from app.db.models import QueueItem
    from app.services.ffmpeg_player import TrackInfo, ffmpeg_player

    data = await seed_library(db_session)
    audio_id = data["audio"][0].id

    # Enqueue (item starts as PENDING)
    r = await admin_client.post("/api/queue", json={"media_id": audio_id})
    item_id = r.json()["id"]

    # Manually promote to PLAYING and start it (simulates what the playback loop does)
    item = await db_session.get(QueueItem, item_id)
    item.status = QueueStatus.PLAYING
    await db_session.commit()
    monkeypatch.setattr(ffmpeg_player, "_current", TrackInfo(item_id, audio_id, 200.0, time.monotonic()))

    r = await admin_client.get("/api/now-playing")
    assert r.status_code == 200
    body = r.json()
    assert body is not None
    assert body["media_id"] == audio_id
    assert body["type"] in ("audio", "video")
    assert "duration_seconds" in body
    assert body["cover_url"].startswith("/api/library/media/")
