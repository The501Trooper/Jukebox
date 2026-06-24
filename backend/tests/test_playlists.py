"""
Tests for /api/playlists/* endpoints (traditional playlists).
"""
from unittest.mock import AsyncMock, patch

import pytest

from app.db.models import Playlist, PlaylistItem
from tests.conftest import seed_library


async def _create_playlist(admin_client, name="My Playlist") -> int:
    r = await admin_client.post("/api/playlists", json={"name": name})
    assert r.status_code == 201
    return r.json()["id"]


# ---------------------------------------------------------------------------
# Role gating
# ---------------------------------------------------------------------------

@pytest.mark.asyncio
async def test_list_playlists_requires_advanced_role(basic_client):
    r = await basic_client.get("/api/playlists")
    assert r.status_code == 403


@pytest.mark.asyncio
async def test_list_playlists_requires_auth(client):
    r = await client.get("/api/playlists")
    assert r.status_code == 403


@pytest.mark.asyncio
async def test_advanced_can_list_but_not_create(advanced_client):
    r = await advanced_client.get("/api/playlists")
    assert r.status_code == 200

    r = await advanced_client.post("/api/playlists", json={"name": "Nope"})
    assert r.status_code == 403


@pytest.mark.asyncio
async def test_admin_can_create_playlist(admin_client):
    r = await admin_client.post("/api/playlists", json={"name": "Road Trip"})
    assert r.status_code == 201
    assert "id" in r.json()


# ---------------------------------------------------------------------------
# CRUD
# ---------------------------------------------------------------------------

@pytest.mark.asyncio
async def test_get_playlist_detail_empty(admin_client):
    pid = await _create_playlist(admin_client)
    r = await admin_client.get(f"/api/playlists/{pid}")
    assert r.status_code == 200
    body = r.json()
    assert body["name"] == "My Playlist"
    assert body["items"] == []


@pytest.mark.asyncio
async def test_get_playlist_not_found(admin_client):
    r = await admin_client.get("/api/playlists/999")
    assert r.status_code == 404


@pytest.mark.asyncio
async def test_rename_playlist(admin_client):
    pid = await _create_playlist(admin_client)
    r = await admin_client.patch(f"/api/playlists/{pid}", json={"name": "New Name"})
    assert r.status_code == 200
    assert r.json()["name"] == "New Name"


@pytest.mark.asyncio
async def test_rename_playlist_requires_admin(advanced_client, admin_client):
    pid = await _create_playlist(admin_client)
    r = await advanced_client.patch(f"/api/playlists/{pid}", json={"name": "Nope"})
    assert r.status_code == 403


@pytest.mark.asyncio
async def test_delete_playlist(admin_client):
    pid = await _create_playlist(admin_client)
    r = await admin_client.delete(f"/api/playlists/{pid}")
    assert r.status_code == 204

    r = await admin_client.get(f"/api/playlists/{pid}")
    assert r.status_code == 404


@pytest.mark.asyncio
async def test_delete_playlist_requires_admin(advanced_client, admin_client):
    pid = await _create_playlist(admin_client)
    r = await advanced_client.delete(f"/api/playlists/{pid}")
    assert r.status_code == 403


# ---------------------------------------------------------------------------
# Items
# ---------------------------------------------------------------------------

@pytest.mark.asyncio
async def test_add_item_to_playlist(admin_client, db_session):
    data = await seed_library(db_session)
    track1 = data["audio"][0]
    pid = await _create_playlist(admin_client)

    r = await admin_client.post(f"/api/playlists/{pid}/items", json={"media_id": track1.id})
    assert r.status_code == 201
    body = r.json()
    assert body["media_id"] == track1.id
    assert body["sort_order"] == 1.0


@pytest.mark.asyncio
async def test_add_item_requires_admin(advanced_client, admin_client, db_session):
    data = await seed_library(db_session)
    track1 = data["audio"][0]
    pid = await _create_playlist(admin_client)

    r = await advanced_client.post(f"/api/playlists/{pid}/items", json={"media_id": track1.id})
    assert r.status_code == 403


@pytest.mark.asyncio
async def test_add_duplicate_item_rejected(admin_client, db_session):
    data = await seed_library(db_session)
    track1 = data["audio"][0]
    pid = await _create_playlist(admin_client)

    r = await admin_client.post(f"/api/playlists/{pid}/items", json={"media_id": track1.id})
    assert r.status_code == 201

    r = await admin_client.post(f"/api/playlists/{pid}/items", json={"media_id": track1.id})
    assert r.status_code == 409


@pytest.mark.asyncio
async def test_add_item_unknown_media(admin_client):
    pid = await _create_playlist(admin_client)
    r = await admin_client.post(f"/api/playlists/{pid}/items", json={"media_id": 999})
    assert r.status_code == 404


@pytest.mark.asyncio
async def test_reorder_item(admin_client, db_session):
    data = await seed_library(db_session)
    track1, track2 = data["audio"][0], data["audio"][1]
    pid = await _create_playlist(admin_client)

    r1 = await admin_client.post(f"/api/playlists/{pid}/items", json={"media_id": track1.id})
    r2 = await admin_client.post(f"/api/playlists/{pid}/items", json={"media_id": track2.id})
    item1_id = r1.json()["item_id"]

    r = await admin_client.patch(f"/api/playlists/{pid}/items/{item1_id}", json={"sort_order": 5.0})
    assert r.status_code == 200
    assert r.json()["sort_order"] == 5.0

    detail = await admin_client.get(f"/api/playlists/{pid}")
    ordered_ids = [i["media_id"] for i in detail.json()["items"]]
    assert ordered_ids == [track2.id, track1.id]


@pytest.mark.asyncio
async def test_remove_item(admin_client, db_session):
    data = await seed_library(db_session)
    track1 = data["audio"][0]
    pid = await _create_playlist(admin_client)
    r = await admin_client.post(f"/api/playlists/{pid}/items", json={"media_id": track1.id})
    item_id = r.json()["item_id"]

    r = await admin_client.delete(f"/api/playlists/{pid}/items/{item_id}")
    assert r.status_code == 204

    detail = await admin_client.get(f"/api/playlists/{pid}")
    assert detail.json()["items"] == []


# ---------------------------------------------------------------------------
# Preview / Enqueue
# ---------------------------------------------------------------------------

@pytest.mark.asyncio
async def test_preview_requires_advanced(basic_client, admin_client):
    pid = await _create_playlist(admin_client)
    r = await basic_client.get(f"/api/playlists/{pid}/preview")
    assert r.status_code == 403


@pytest.mark.asyncio
async def test_preview_invalid_count(admin_client):
    pid = await _create_playlist(admin_client)
    r = await admin_client.get(f"/api/playlists/{pid}/preview", params={"count": 7})
    assert r.status_code == 422


@pytest.mark.asyncio
async def test_preview_defaults_to_all(admin_client, db_session):
    data = await seed_library(db_session)
    pid = await _create_playlist(admin_client)
    for t in data["audio"]:
        await admin_client.post(f"/api/playlists/{pid}/items", json={"media_id": t.id})

    r = await admin_client.get(f"/api/playlists/{pid}/preview")
    assert r.status_code == 200
    assert len(r.json()) == len(data["audio"])


@pytest.mark.asyncio
async def test_preview_with_count_and_shuffle(admin_client, db_session):
    data = await seed_library(db_session)
    pid = await _create_playlist(admin_client)
    for t in data["audio"]:
        await admin_client.post(f"/api/playlists/{pid}/items", json={"media_id": t.id})

    r = await admin_client.get(f"/api/playlists/{pid}/preview", params={"count": 5, "shuffle": True})
    assert r.status_code == 200
    assert len(r.json()) == min(5, len(data["audio"]))


@pytest.mark.asyncio
async def test_enqueue_playlist_all(admin_client, db_session):
    data = await seed_library(db_session)
    pid = await _create_playlist(admin_client)
    for t in data["audio"]:
        await admin_client.post(f"/api/playlists/{pid}/items", json={"media_id": t.id})

    with patch("app.api.playlists.queue_manager.enqueue", new_callable=AsyncMock) as mock_enqueue:
        r = await admin_client.post(f"/api/playlists/{pid}/enqueue", json={})

    assert r.status_code == 200
    assert r.json()["enqueued"] == len(data["audio"])
    for call in mock_enqueue.call_args_list:
        assert call.kwargs["source"] == "playlist"


@pytest.mark.asyncio
async def test_enqueue_playlist_invalid_count(admin_client):
    pid = await _create_playlist(admin_client)
    r = await admin_client.post(f"/api/playlists/{pid}/enqueue", json={"count": 7})
    assert r.status_code == 422


@pytest.mark.asyncio
async def test_enqueue_playlist_requires_advanced(basic_client, admin_client):
    pid = await _create_playlist(admin_client)
    r = await basic_client.post(f"/api/playlists/{pid}/enqueue", json={})
    assert r.status_code == 403
