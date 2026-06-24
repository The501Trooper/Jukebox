"""
Tests for MTV-style bumper videos: queue_manager.rebalance_bumpers() and the
admin/queue endpoints that wire it in.
"""
from datetime import datetime, timedelta, timezone

import pytest

from app.db.models import AppConfig, Media, MediaRoot, MediaType, PlayHistory, QueueItem, QueueStatus
from app.services import queue_manager
from tests.conftest import seed_library


async def _set_config(db_session, key: str, value: str):
    db_session.add(AppConfig(key=key, value=value))
    await db_session.commit()


async def _add_bumper_root(db_session, is_bumper_root: bool = True) -> MediaRoot:
    root = MediaRoot(path="/media/bumpers", label="Bumpers", enabled=True, is_bumper_root=is_bumper_root)
    db_session.add(root)
    await db_session.flush()
    return root


async def _add_bumper_media(db_session, duration: float = 15.0, is_missing: bool = False) -> Media:
    media = Media(
        title="Bumper Clip",
        type=MediaType.VIDEO,
        duration_seconds=duration,
        is_bumper=True,
        is_missing=is_missing,
    )
    db_session.add(media)
    await db_session.flush()
    return media


async def _pending_queue(db_session) -> list[QueueItem]:
    from sqlalchemy import select
    rows = (await db_session.execute(
        select(QueueItem).where(QueueItem.status == QueueStatus.PENDING).order_by(QueueItem.sort_order)
    )).scalars().all()
    return list(rows)


# ---------------------------------------------------------------------------
# rebalance_bumpers() — unit tests against queue_manager directly
# ---------------------------------------------------------------------------

@pytest.mark.asyncio
async def test_rebalance_noop_when_disabled(db_session):
    data = await seed_library(db_session)
    await _add_bumper_root(db_session)
    await _add_bumper_media(db_session)
    await _set_config(db_session, "bumpers_enabled", "false")

    for track in data["audio"]:
        await queue_manager.enqueue(track.id, session=db_session)

    await queue_manager.rebalance_bumpers(session=db_session)

    items = await _pending_queue(db_session)
    assert all(i.enqueue_source != "bumper" for i in items)


@pytest.mark.asyncio
async def test_rebalance_noop_when_no_eligible_bumpers(db_session):
    """Bumpers enabled, root flagged, but no media is eligible (too short)."""
    data = await seed_library(db_session)
    await _add_bumper_root(db_session)
    await _add_bumper_media(db_session, duration=5.0)  # <= 10s, not eligible
    await _set_config(db_session, "bumpers_enabled", "true")
    await _set_config(db_session, "bumper_interval_songs", "1")

    for track in data["audio"]:
        await queue_manager.enqueue(track.id, session=db_session)

    await queue_manager.rebalance_bumpers(session=db_session)

    items = await _pending_queue(db_session)
    assert all(i.enqueue_source != "bumper" for i in items)


@pytest.mark.asyncio
async def test_rebalance_strips_every_n_songs(db_session):
    data = await seed_library(db_session)
    await _add_bumper_root(db_session)
    bumper = await _add_bumper_media(db_session, duration=20.0)
    await _set_config(db_session, "bumpers_enabled", "true")
    await _set_config(db_session, "bumper_interval_songs", "3")

    songs = data["audio"][:3] + data["video"]  # 6 real items total
    for track in songs:
        await queue_manager.enqueue(track.id, session=db_session)

    await queue_manager.rebalance_bumpers(session=db_session)

    items = await _pending_queue(db_session)
    # 6 songs, interval 3 -> bumper after song 3 and after song 6 = 2 bumpers
    bumper_items = [i for i in items if i.enqueue_source == "bumper"]
    assert len(bumper_items) == 2
    assert all(i.media_id == bumper.id for i in bumper_items)

    # Verify striping: positions 1-3 are songs, 4th is a bumper, 5-7 songs, 8th bumper
    sources = [i.enqueue_source for i in items]
    assert sources[3] == "bumper"
    assert sources[-1] == "bumper"


# ---------------------------------------------------------------------------
# Least-played-first selection
# ---------------------------------------------------------------------------

@pytest.mark.asyncio
async def test_rebalance_prefers_never_played_bumper(db_session):
    data = await seed_library(db_session)
    await _add_bumper_root(db_session)
    played = await _add_bumper_media(db_session, duration=20.0)
    never_played = await _add_bumper_media(db_session, duration=20.0)
    db_session.add(PlayHistory(media_id=played.id, played_at=datetime.now(timezone.utc)))
    await db_session.commit()

    await _set_config(db_session, "bumpers_enabled", "true")
    await _set_config(db_session, "bumper_interval_songs", "1")
    await queue_manager.enqueue(data["audio"][0].id, session=db_session)

    await queue_manager.rebalance_bumpers(session=db_session)

    items = await _pending_queue(db_session)
    bumper_items = [i for i in items if i.enqueue_source == "bumper"]
    assert len(bumper_items) == 1
    assert bumper_items[0].media_id == never_played.id


@pytest.mark.asyncio
async def test_rebalance_prefers_oldest_last_played_on_tied_count(db_session):
    data = await seed_library(db_session)
    await _add_bumper_root(db_session)
    recently_played = await _add_bumper_media(db_session, duration=20.0)
    long_ago_played = await _add_bumper_media(db_session, duration=20.0)
    now = datetime.now(timezone.utc)
    db_session.add_all([
        PlayHistory(media_id=recently_played.id, played_at=now - timedelta(minutes=5)),
        PlayHistory(media_id=long_ago_played.id, played_at=now - timedelta(days=30)),
    ])
    await db_session.commit()

    await _set_config(db_session, "bumpers_enabled", "true")
    await _set_config(db_session, "bumper_interval_songs", "1")
    await queue_manager.enqueue(data["audio"][0].id, session=db_session)

    await queue_manager.rebalance_bumpers(session=db_session)

    items = await _pending_queue(db_session)
    bumper_items = [i for i in items if i.enqueue_source == "bumper"]
    assert len(bumper_items) == 1
    assert bumper_items[0].media_id == long_ago_played.id


@pytest.mark.asyncio
async def test_rebalance_spreads_across_clips_within_one_pass(db_session):
    """Filling several slots in one rebalance call should not pick the same
    'currently least-played' clip for every slot when alternatives exist."""
    data = await seed_library(db_session)
    await _add_bumper_root(db_session)
    bumper_a = await _add_bumper_media(db_session, duration=20.0)
    bumper_b = await _add_bumper_media(db_session, duration=20.0)
    await _set_config(db_session, "bumpers_enabled", "true")
    await _set_config(db_session, "bumper_interval_songs", "1")

    songs = data["audio"][:3] + data["video"]  # 6 songs -> 6 bumper slots at interval 1
    for track in songs:
        await queue_manager.enqueue(track.id, session=db_session)

    await queue_manager.rebalance_bumpers(session=db_session)

    items = await _pending_queue(db_session)
    bumper_media_ids = [i.media_id for i in items if i.enqueue_source == "bumper"]
    assert len(bumper_media_ids) == 6
    # With two equally-eligible, never-played clips, a fair in-pass spread
    # should use both rather than picking one of them for every single slot.
    assert set(bumper_media_ids) == {bumper_a.id, bumper_b.id}
    assert bumper_media_ids.count(bumper_a.id) == 3
    assert bumper_media_ids.count(bumper_b.id) == 3


@pytest.mark.asyncio
async def test_rebalance_selection_random_on_full_tie(db_session, monkeypatch):
    """With identical PlayHistory stats across all eligible bumpers, selection
    must not crash and must still pick a valid eligible id."""
    data = await seed_library(db_session)
    await _add_bumper_root(db_session)
    bumper_a = await _add_bumper_media(db_session, duration=20.0)
    bumper_b = await _add_bumper_media(db_session, duration=20.0)
    await _set_config(db_session, "bumpers_enabled", "true")
    await _set_config(db_session, "bumper_interval_songs", "1")
    await queue_manager.enqueue(data["audio"][0].id, session=db_session)

    # Force the random tie-break to be deterministic for the assertion.
    monkeypatch.setattr(queue_manager.random, "choice", lambda seq: seq[0])

    await queue_manager.rebalance_bumpers(session=db_session)

    items = await _pending_queue(db_session)
    bumper_items = [i for i in items if i.enqueue_source == "bumper"]
    assert len(bumper_items) == 1
    assert bumper_items[0].media_id in {bumper_a.id, bumper_b.id}


@pytest.mark.asyncio
async def test_rebalance_deletes_stale_bumpers_first(db_session):
    data = await seed_library(db_session)
    await _add_bumper_root(db_session)
    bumper = await _add_bumper_media(db_session, duration=20.0)
    await _set_config(db_session, "bumpers_enabled", "true")
    await _set_config(db_session, "bumper_interval_songs", "1")

    await queue_manager.enqueue(data["audio"][0].id, session=db_session)
    await queue_manager.rebalance_bumpers(session=db_session)
    items = await _pending_queue(db_session)
    assert len([i for i in items if i.enqueue_source == "bumper"]) == 1

    # Disable bumpers — a rebalance should purge the stale bumper row.
    await db_session.execute(
        AppConfig.__table__.update().where(AppConfig.key == "bumpers_enabled").values(value="false")
    )
    await db_session.commit()
    await queue_manager.rebalance_bumpers(session=db_session)

    items = await _pending_queue(db_session)
    assert all(i.enqueue_source != "bumper" for i in items)
    # The real song is untouched
    assert any(i.media_id == data["audio"][0].id for i in items)


@pytest.mark.asyncio
async def test_rebalance_never_touches_playing_or_played(db_session):
    data = await seed_library(db_session)
    await _add_bumper_root(db_session)
    await _set_config(db_session, "bumpers_enabled", "false")

    playing_item = QueueItem(
        media_id=data["audio"][0].id, sort_order=1.0, status=QueueStatus.PLAYING, enqueue_source=None
    )
    played_bumper = QueueItem(
        media_id=data["audio"][1].id, sort_order=2.0, status=QueueStatus.PLAYED, enqueue_source="bumper"
    )
    db_session.add_all([playing_item, played_bumper])
    await db_session.commit()

    await queue_manager.rebalance_bumpers(session=db_session)

    await db_session.refresh(playing_item)
    await db_session.refresh(played_bumper)
    assert playing_item.status == QueueStatus.PLAYING
    assert playing_item.sort_order == 1.0
    assert played_bumper.status == QueueStatus.PLAYED
    assert played_bumper.enqueue_source == "bumper"


@pytest.mark.asyncio
async def test_rebalance_exception_safety(db_session, monkeypatch):
    data = await seed_library(db_session)
    await queue_manager.enqueue(data["audio"][0].id, session=db_session)

    async def _boom(*args, **kwargs):
        raise RuntimeError("boom")

    monkeypatch.setattr(queue_manager, "_eligible_bumper_media_ids", _boom)
    await _set_config(db_session, "bumpers_enabled", "true")
    await _add_bumper_root(db_session)

    # Must not raise.
    await queue_manager.rebalance_bumpers(session=db_session)

    items = await _pending_queue(db_session)
    assert len(items) == 1
    assert items[0].media_id == data["audio"][0].id


# ---------------------------------------------------------------------------
# GET /api/queue excludes bumpers (highest-risk regression: NULL filtering)
# ---------------------------------------------------------------------------

@pytest.mark.asyncio
async def test_queue_endpoint_excludes_bumpers_but_keeps_null_source(admin_client, db_session):
    data = await seed_library(db_session)
    bumper = await _add_bumper_media(db_session, duration=20.0)
    await db_session.commit()

    normal_item = QueueItem(media_id=data["audio"][0].id, sort_order=1.0, status=QueueStatus.PENDING, enqueue_source=None)
    bumper_item = QueueItem(media_id=bumper.id, sort_order=2.0, status=QueueStatus.PENDING, enqueue_source="bumper")
    db_session.add_all([normal_item, bumper_item])
    await db_session.commit()

    r = await admin_client.get("/api/queue")
    assert r.status_code == 200
    media_ids = [i["media_id"] for i in r.json()]
    assert data["audio"][0].id in media_ids
    assert bumper.id not in media_ids


# ---------------------------------------------------------------------------
# PATCH/DELETE reject direct manipulation of a bumper item
# ---------------------------------------------------------------------------

@pytest.mark.asyncio
async def test_reorder_bumper_item_rejected(admin_client, db_session):
    bumper = await _add_bumper_media(db_session, duration=20.0)
    item = QueueItem(media_id=bumper.id, sort_order=1.0, status=QueueStatus.PENDING, enqueue_source="bumper")
    db_session.add(item)
    await db_session.commit()
    await db_session.refresh(item)

    r = await admin_client.patch(f"/api/queue/{item.id}", json={"sort_order": 0.5})
    assert r.status_code == 403


@pytest.mark.asyncio
async def test_delete_bumper_item_rejected(admin_client, db_session):
    bumper = await _add_bumper_media(db_session, duration=20.0)
    item = QueueItem(media_id=bumper.id, sort_order=1.0, status=QueueStatus.PENDING, enqueue_source="bumper")
    db_session.add(item)
    await db_session.commit()
    await db_session.refresh(item)

    r = await admin_client.delete(f"/api/queue/{item.id}")
    assert r.status_code == 403


@pytest.mark.asyncio
async def test_enqueue_bumper_media_directly_rejected(admin_client, db_session):
    bumper = await _add_bumper_media(db_session, duration=20.0)
    await db_session.commit()

    r = await admin_client.post("/api/queue", json={"media_id": bumper.id})
    assert r.status_code == 404


# ---------------------------------------------------------------------------
# Single-bumper-root invariant
# ---------------------------------------------------------------------------

@pytest.mark.asyncio
async def test_single_bumper_root_invariant(admin_client, db_session):
    root_a = MediaRoot(path="/media/a", label="A", enabled=True)
    root_b = MediaRoot(path="/media/b", label="B", enabled=True)
    db_session.add_all([root_a, root_b])
    await db_session.commit()
    await db_session.refresh(root_a)
    await db_session.refresh(root_b)

    r1 = await admin_client.patch(f"/api/admin/media-roots/{root_a.id}", json={"is_bumper_root": True})
    assert r1.status_code == 200
    assert r1.json()["is_bumper_root"] is True

    r2 = await admin_client.patch(f"/api/admin/media-roots/{root_b.id}", json={"is_bumper_root": True})
    assert r2.status_code == 200
    assert r2.json()["is_bumper_root"] is True

    roots = await admin_client.get("/api/admin/media-roots")
    flagged = [r for r in roots.json() if r["is_bumper_root"]]
    assert len(flagged) == 1
    assert flagged[0]["id"] == root_b.id


# ---------------------------------------------------------------------------
# Scanner sets Media.is_bumper from a flagged root
# ---------------------------------------------------------------------------

@pytest.mark.asyncio
async def test_scanner_sets_is_bumper_from_flagged_root(db_session, monkeypatch, tmp_path):
    from app.services import scanner

    bumper_dir = tmp_path / "bumpers"
    bumper_dir.mkdir()
    fake_video = bumper_dir / "clip.mp4"
    fake_video.write_bytes(b"not a real video")

    root = MediaRoot(path=str(bumper_dir), label="Bumpers", enabled=True, is_bumper_root=True)
    db_session.add(root)
    await db_session.flush()

    async def _fake_process_video(session, file_path, media_root, covers_dir):
        return scanner.MediaMetadata(
            title="Clip",
            type=MediaType.VIDEO,
            artist_id=None,
            album_id=None,
            duration_seconds=15.0,
        )

    monkeypatch.setattr(scanner, "_process_video", _fake_process_video)

    await scanner.scan_root(db_session, root, str(tmp_path / "covers"))

    from sqlalchemy import select
    media = (await db_session.execute(select(Media).where(Media.title == "Clip"))).scalar_one()
    assert media.is_bumper is True
