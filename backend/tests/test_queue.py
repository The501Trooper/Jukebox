"""
Tests for queue CRUD endpoints and queue manager logic.
FFmpeg is not started in tests — all items remain PENDING after enqueue.
"""
import pytest

from tests.conftest import seed_library


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------

async def _add_media(db_session):
    """Seed library and return (media_id_audio, media_id_video)."""
    data = await seed_library(db_session)
    audio_id = data["audio"][0].id
    video_id = data["video"][0].id
    return audio_id, video_id


# ---------------------------------------------------------------------------
# GET /api/queue
# ---------------------------------------------------------------------------

@pytest.mark.asyncio
async def test_get_queue_empty(client):
    r = await client.get("/api/queue")
    assert r.status_code == 200
    assert r.json() == []


@pytest.mark.asyncio
async def test_get_queue_returns_pending_and_playing(admin_client, db_session):
    audio_id, _ = await _add_media(db_session)
    await admin_client.post("/api/queue", json={"media_id": audio_id})

    r = await admin_client.get("/api/queue")
    assert r.status_code == 200
    items = r.json()
    assert len(items) == 1
    assert items[0]["media_id"] == audio_id


# ---------------------------------------------------------------------------
# POST /api/queue
# ---------------------------------------------------------------------------

@pytest.mark.asyncio
async def test_enqueue_audio(admin_client, db_session):
    audio_id, _ = await _add_media(db_session)
    r = await admin_client.post("/api/queue", json={"media_id": audio_id})
    assert r.status_code == 201
    body = r.json()
    assert body["media_id"] == audio_id
    assert body["sort_order"] == 1.0


@pytest.mark.asyncio
async def test_enqueue_two_items_sort_order(admin_client, db_session):
    audio_id, video_id = await _add_media(db_session)
    r1 = await admin_client.post("/api/queue", json={"media_id": audio_id})
    r2 = await admin_client.post("/api/queue", json={"media_id": video_id})
    assert r1.json()["sort_order"] < r2.json()["sort_order"]
    assert r2.json()["sort_order"] == 2.0


@pytest.mark.asyncio
async def test_enqueue_nonexistent_media(admin_client):
    r = await admin_client.post("/api/queue", json={"media_id": 9999})
    assert r.status_code == 404


@pytest.mark.asyncio
async def test_enqueued_item_is_pending(admin_client, db_session):
    """Enqueued items are PENDING until the playback loop promotes them."""
    audio_id, _ = await _add_media(db_session)
    r = await admin_client.post("/api/queue", json={"media_id": audio_id})
    assert r.json()["status"] == "pending"


@pytest.mark.asyncio
async def test_enqueue_duplicate_pending_is_refused(admin_client, db_session):
    audio_id, _ = await _add_media(db_session)
    assert (await admin_client.post("/api/queue", json={"media_id": audio_id})).status_code == 201
    r = await admin_client.post("/api/queue", json={"media_id": audio_id})
    assert r.status_code == 409
    assert r.json()["detail"] == "Song is already in the queue"
    assert len((await admin_client.get("/api/queue")).json()) == 1


@pytest.mark.asyncio
async def test_enqueue_duplicate_of_playing_is_refused(admin_client, db_session):
    from app.db.models import QueueItem, QueueStatus
    audio_id, _ = await _add_media(db_session)
    db_session.add(QueueItem(media_id=audio_id, sort_order=1.0, status=QueueStatus.PLAYING))
    await db_session.commit()
    r = await admin_client.post("/api/queue", json={"media_id": audio_id})
    assert r.status_code == 409


@pytest.mark.asyncio
async def test_enqueue_again_after_it_played(admin_client, db_session):
    from app.db.models import QueueItem, QueueStatus
    audio_id, _ = await _add_media(db_session)
    db_session.add(QueueItem(media_id=audio_id, sort_order=1.0, status=QueueStatus.PLAYED))
    await db_session.commit()
    r = await admin_client.post("/api/queue", json={"media_id": audio_id})
    assert r.status_code == 201


@pytest.mark.asyncio
async def test_guest_duplicate_does_not_use_up_allowance(client, db_session):
    """A refused duplicate must not count toward the guest's hourly limit (default 3)."""
    data = await seed_library(db_session)
    ids = [m.id for m in data["audio"]][:3]
    assert len(ids) == 3
    assert (await client.post("/api/queue", json={"media_id": ids[0]})).status_code == 201
    for _ in range(3):
        assert (await client.post("/api/queue", json={"media_id": ids[0]})).status_code == 409
    assert (await client.post("/api/queue", json={"media_id": ids[1]})).status_code == 201
    assert (await client.post("/api/queue", json={"media_id": ids[2]})).status_code == 201


# ---------------------------------------------------------------------------
# PATCH /api/queue/{id}
# ---------------------------------------------------------------------------

@pytest.mark.asyncio
async def test_reorder_item(admin_client, db_session):
    audio_id, video_id = await _add_media(db_session)
    r1 = await admin_client.post("/api/queue", json={"media_id": audio_id})
    r2 = await admin_client.post("/api/queue", json={"media_id": video_id})

    item2_id = r2.json()["id"]
    r = await admin_client.patch(f"/api/queue/{item2_id}", json={"sort_order": 0.5})
    assert r.status_code == 200
    assert r.json()["sort_order"] == 0.5

    # Verify order via GET
    queue_r = await admin_client.get("/api/queue")
    ids = [i["id"] for i in queue_r.json()]
    assert ids[0] == item2_id  # moved to front


@pytest.mark.asyncio
async def test_reorder_nonexistent(admin_client):
    r = await admin_client.patch("/api/queue/9999", json={"sort_order": 1.0})
    assert r.status_code == 404


# ---------------------------------------------------------------------------
# DELETE /api/queue/{id}
# ---------------------------------------------------------------------------

@pytest.mark.asyncio
async def test_delete_item(admin_client, db_session):
    audio_id, _ = await _add_media(db_session)
    r = await admin_client.post("/api/queue", json={"media_id": audio_id})
    item_id = r.json()["id"]

    del_r = await admin_client.delete(f"/api/queue/{item_id}")
    assert del_r.status_code == 204

    queue_r = await admin_client.get("/api/queue")
    assert queue_r.json() == []


@pytest.mark.asyncio
async def test_delete_playing_item_skips_it(admin_client, db_session, monkeypatch):
    """Removing the playing item means "don't play this": FFmpeg used to play on
    while the queue showed nothing playing."""
    import time

    from app.services import queue_manager
    from app.services.ffmpeg_player import TrackInfo, ffmpeg_player

    audio_id, video_id = await _add_media(db_session)
    playing_id = (await admin_client.post("/api/queue", json={"media_id": audio_id})).json()["id"]
    pending_id = (await admin_client.post("/api/queue", json={"media_id": video_id})).json()["id"]
    skips = []

    async def fake_skip():
        skips.append(True)

    monkeypatch.setattr(queue_manager, "skip", fake_skip)
    monkeypatch.setattr(ffmpeg_player, "_current", TrackInfo(playing_id, audio_id, 200.0, time.monotonic()))

    assert (await admin_client.delete(f"/api/queue/{pending_id}")).status_code == 204
    assert skips == []
    assert (await admin_client.delete(f"/api/queue/{playing_id}")).status_code == 204
    assert skips == [True]


@pytest.mark.asyncio
async def test_retire_stale_playing_rows(db_session):
    """Only one track plays at a time; any other PLAYING row is a leftover from a
    lost write or a restart, and would also block re-adding that song."""
    from app.db.models import QueueItem, QueueStatus
    from app.main import _retire_stale_playing

    audio_id, video_id = await _add_media(db_session)
    stale = QueueItem(media_id=audio_id, sort_order=1.0, status=QueueStatus.PLAYING)
    current = QueueItem(media_id=video_id, sort_order=2.0, status=QueueStatus.PLAYING)
    db_session.add_all([stale, current])
    await db_session.commit()

    assert await _retire_stale_playing(db_session, keep_id=current.id) == 1
    await db_session.commit()
    assert stale.status == QueueStatus.PLAYED
    assert current.status == QueueStatus.PLAYING


@pytest.mark.asyncio
async def test_delete_nonexistent(admin_client):
    r = await admin_client.delete("/api/queue/9999")
    assert r.status_code == 404


# ---------------------------------------------------------------------------
# DELETE /api/queue (bulk clear)
# ---------------------------------------------------------------------------

@pytest.mark.asyncio
async def test_clear_queue_removes_pending_items(admin_client, db_session):
    audio_id, video_id = await _add_media(db_session)
    await admin_client.post("/api/queue", json={"media_id": audio_id})
    await admin_client.post("/api/queue", json={"media_id": video_id})

    r = await admin_client.delete("/api/queue")
    assert r.status_code == 204

    queue_r = await admin_client.get("/api/queue")
    assert queue_r.json() == []


# ---------------------------------------------------------------------------
# Queue manager: renormalization
# ---------------------------------------------------------------------------

@pytest.mark.asyncio
async def test_renormalization_on_reorder(admin_client, db_session):
    """Many reorders that bring sort_orders very close should trigger renorm."""
    audio_id, video_id = await _add_media(db_session)

    r1 = await admin_client.post("/api/queue", json={"media_id": audio_id})
    r2 = await admin_client.post("/api/queue", json={"media_id": video_id})

    item2_id = r2.json()["id"]
    # Set sort_order extremely close to item1 to force renorm
    r = await admin_client.patch(f"/api/queue/{item2_id}", json={"sort_order": 1.0000000001})
    assert r.status_code == 200

    # After renorm, sort_orders should be whole numbers again
    queue_r = await admin_client.get("/api/queue")
    orders = [i["sort_order"] for i in queue_r.json()]
    assert all(abs(o - round(o)) < 0.001 for o in orders), f"Expected whole numbers, got {orders}"


# ---------------------------------------------------------------------------
# GET /api/queue/guest-allowance
# ---------------------------------------------------------------------------

@pytest.mark.asyncio
async def test_guest_allowance_counts_down_without_consuming(client, db_session):
    """Reading the allowance doesn't use a slot; each guest enqueue does."""
    audio_id, _ = await _add_media(db_session)

    r = await client.get("/api/queue/guest-allowance")
    assert r.status_code == 200
    assert r.json() == {"limit": 3, "remaining": 3}
    assert (await client.get("/api/queue/guest-allowance")).json()["remaining"] == 3

    assert (await client.post("/api/queue", json={"media_id": audio_id})).status_code == 201
    assert (await client.get("/api/queue/guest-allowance")).json() == {"limit": 3, "remaining": 2}


@pytest.mark.asyncio
async def test_guest_allowance_reaches_zero(client, db_session):
    data = await seed_library(db_session)
    # Distinct songs: the same one twice is refused as a duplicate (409)
    audio_ids = [m.id for m in data["audio"]][:3]
    for media_id in audio_ids:
        assert (await client.post("/api/queue", json={"media_id": media_id})).status_code == 201
    assert (await client.get("/api/queue/guest-allowance")).json()["remaining"] == 0
    video_id = data["video"][0].id
    assert (await client.post("/api/queue", json={"media_id": video_id})).status_code == 429
    assert (await client.get("/api/queue/guest-allowance")).json()["remaining"] == 0


@pytest.mark.asyncio
async def test_guest_allowance_signed_in_is_unlimited(basic_client):
    """Signed-in users aren't rate-limited, so there's no allowance to show."""
    r = await basic_client.get("/api/queue/guest-allowance")
    assert r.json() == {"limit": None, "remaining": None}
