"""
Tests for /api/admin/* endpoints.

Background-task-driven endpoints (scan, enrich, enrich-metadata,
update-metadata, ytdlp) are tested for HTTP contract (auth, status codes,
validation) with their underlying work mocked out — they spawn subprocesses
or call external services that don't belong in a unit test.
"""
from unittest.mock import AsyncMock, Mock, patch

import pytest

from sqlalchemy import func, select

from app.config import settings
from app.db.models import (
    Album, Artist, Media, MediaFile, MediaRoot, PlayHistory, QueueItem, QueueStatus, User,
)
from tests.conftest import seed_library


# ---------------------------------------------------------------------------
# Media roots CRUD
# ---------------------------------------------------------------------------

@pytest.mark.asyncio
async def test_list_media_roots(client, db_session):
    await seed_library(db_session)
    r = await client.get("/api/admin/media-roots")
    assert r.status_code == 200
    assert len(r.json()) == 1


@pytest.mark.asyncio
async def test_add_media_root_requires_admin(basic_client):
    r = await basic_client.post("/api/admin/media-roots", json={"path": "/media/x", "label": "X"})
    assert r.status_code == 403


@pytest.mark.asyncio
async def test_add_media_root_success(admin_client):
    r = await admin_client.post("/api/admin/media-roots", json={"path": "/media/x", "label": "X"})
    assert r.status_code == 201
    assert r.json()["path"] == "/media/x"


@pytest.mark.asyncio
async def test_add_media_root_duplicate_path(admin_client):
    await admin_client.post("/api/admin/media-roots", json={"path": "/media/x", "label": "X"})
    r = await admin_client.post("/api/admin/media-roots", json={"path": "/media/x", "label": "Y"})
    assert r.status_code == 409


@pytest.mark.asyncio
async def test_delete_media_root_not_found(admin_client):
    r = await admin_client.delete("/api/admin/media-roots/9999")
    assert r.status_code == 404


@pytest.mark.asyncio
async def test_delete_media_root_flags_orphaned_media_missing(admin_client, db_session):
    data = await seed_library(db_session)
    root = data["root"]
    track = data["audio"][0]
    assert track.is_missing is False

    r = await admin_client.delete(f"/api/admin/media-roots/{root.id}")
    assert r.status_code == 204

    await db_session.refresh(track)
    assert track.is_missing is True

    roots = await admin_client.get("/api/admin/media-roots")
    assert roots.json() == []


# ---------------------------------------------------------------------------
# Directory browser
# ---------------------------------------------------------------------------

@pytest.mark.asyncio
async def test_browse_directories_requires_admin(basic_client):
    r = await basic_client.get("/api/admin/browse-directories")
    assert r.status_code == 403


@pytest.mark.asyncio
async def test_browse_directories_lists_subdirs(admin_client, tmp_path, monkeypatch):
    (tmp_path / "library1").mkdir()
    (tmp_path / "library2").mkdir()
    (tmp_path / "not_a_dir.txt").write_text("x")
    monkeypatch.setattr(settings, "media_browse_root", str(tmp_path))

    r = await admin_client.get("/api/admin/browse-directories")
    assert r.status_code == 200
    body = r.json()
    names = [d["name"] for d in body["directories"]]
    assert "library1" in names
    assert "library2" in names
    assert "not_a_dir.txt" not in names


@pytest.mark.asyncio
async def test_browse_directories_rejects_path_outside_root(admin_client, tmp_path, monkeypatch):
    browse_root = tmp_path / "media"
    browse_root.mkdir()
    outside = tmp_path / "outside"
    outside.mkdir()
    monkeypatch.setattr(settings, "media_browse_root", str(browse_root))

    r = await admin_client.get("/api/admin/browse-directories", params={"path": str(outside)})
    assert r.status_code == 400


@pytest.mark.asyncio
async def test_browse_directories_nonexistent(admin_client, tmp_path, monkeypatch):
    monkeypatch.setattr(settings, "media_browse_root", str(tmp_path))
    missing = tmp_path / "does_not_exist"

    r = await admin_client.get("/api/admin/browse-directories", params={"path": str(missing)})
    assert r.status_code == 404


# ---------------------------------------------------------------------------
# Scan trigger + status
# ---------------------------------------------------------------------------

@pytest.mark.asyncio
async def test_trigger_scan_requires_admin(basic_client):
    r = await basic_client.post("/api/admin/scan")
    assert r.status_code == 403


@pytest.mark.asyncio
async def test_trigger_scan_success(admin_client):
    with patch("app.api.admin._run_scan", new=Mock()) as mock_run:
        r = await admin_client.post("/api/admin/scan")
    assert r.status_code == 202
    assert r.json()["root_id"] is None
    mock_run.assert_called_once()


@pytest.mark.asyncio
async def test_trigger_scan_unknown_root(admin_client):
    with patch("app.api.admin._run_scan", new=Mock()):
        r = await admin_client.post("/api/admin/scan", params={"root_id": 9999})
    assert r.status_code == 404


@pytest.mark.asyncio
async def test_scan_status(client, db_session):
    await seed_library(db_session)
    r = await client.get("/api/admin/scan/status")
    assert r.status_code == 200
    entry = r.json()[0]
    assert entry["audio_count"] == 5
    assert entry["video_count"] == 3


# ---------------------------------------------------------------------------
# Missing media count + purge
# ---------------------------------------------------------------------------

@pytest.mark.asyncio
async def test_missing_count_requires_admin(basic_client):
    r = await basic_client.get("/api/admin/missing-count")
    assert r.status_code == 403


@pytest.mark.asyncio
async def test_missing_count_and_purge(admin_client, db_session):
    data = await seed_library(db_session)
    track1, track2 = data["audio"][0], data["audio"][1]
    track1.is_missing = True
    await db_session.commit()

    # queue + history entries referencing the missing track, to verify cascade
    db_session.add(QueueItem(media_id=track1.id, sort_order=1.0, status=QueueStatus.PENDING))
    db_session.add(PlayHistory(media_id=track1.id, user_id=None))
    await db_session.commit()

    r = await admin_client.get("/api/admin/missing-count")
    assert r.status_code == 200
    assert r.json()["count"] == 1

    purge_r = await admin_client.post("/api/admin/missing/purge")
    assert purge_r.status_code == 200
    assert purge_r.json()["removed"] == 1

    # The non-missing track should remain
    remaining = await admin_client.get("/api/admin/missing-count")
    assert remaining.json()["count"] == 0

    remaining_ids = (await db_session.execute(select(Media.id))).scalars().all()
    assert track1.id not in remaining_ids
    assert track2.id in remaining_ids


# ---------------------------------------------------------------------------
# App config
# ---------------------------------------------------------------------------

@pytest.mark.asyncio
async def test_get_config_requires_admin(basic_client):
    r = await basic_client.get("/api/admin/config")
    assert r.status_code == 403


@pytest.mark.asyncio
async def test_get_config_default(admin_client):
    r = await admin_client.get("/api/admin/config")
    assert r.status_code == 200
    assert r.json()["guest_queue_limit_per_hour"] == 3


@pytest.mark.asyncio
async def test_update_config_persists(admin_client):
    r = await admin_client.patch("/api/admin/config", json={"guest_queue_limit_per_hour": 10})
    assert r.status_code == 204

    get_r = await admin_client.get("/api/admin/config")
    assert get_r.json()["guest_queue_limit_per_hour"] == 10


# ---------------------------------------------------------------------------
# Data management (table counts + clear)
# ---------------------------------------------------------------------------

@pytest.mark.asyncio
async def test_list_table_counts_requires_admin(basic_client):
    r = await basic_client.get("/api/admin/data")
    assert r.status_code == 403


@pytest.mark.asyncio
async def test_list_table_counts(admin_client, db_session):
    await seed_library(db_session)
    r = await admin_client.get("/api/admin/data")
    assert r.status_code == 200
    counts = {entry["table"]: entry["row_count"] for entry in r.json()}
    assert counts["media"] == 8
    assert counts["artists"] == 2
    assert counts["media_roots"] == 1


@pytest.mark.asyncio
async def test_clear_single_table(admin_client, db_session):
    await seed_library(db_session)

    r = await admin_client.delete("/api/admin/data/media_files")
    assert r.status_code == 200
    body = r.json()
    assert body["table"] == "media_files"
    assert body["rows_deleted"] == 8

    counts_r = await admin_client.get("/api/admin/data")
    counts = {entry["table"]: entry["row_count"] for entry in counts_r.json()}
    assert counts["media_files"] == 0
    assert counts["media"] == 8  # untouched


@pytest.mark.asyncio
async def test_clear_all_tables(admin_client, db_session):
    await seed_library(db_session)

    r = await admin_client.post("/api/admin/data/clear-all")
    assert r.status_code == 200
    results = {entry["table"]: entry["rows_deleted"] for entry in r.json()}
    assert results["media"] == 8
    assert results["artists"] == 2
    assert results["users"] == 1  # clear-all also removes the admin's own account

    # admin_client's own user is now gone — verify directly via the DB
    for model in (Media, Artist, Album, MediaRoot, MediaFile, User):
        count = (await db_session.execute(select(func.count()).select_from(model))).scalar_one()
        assert count == 0


# ---------------------------------------------------------------------------
# Enrichment / metadata update / ytdlp — HTTP contract only
# ---------------------------------------------------------------------------

@pytest.mark.asyncio
async def test_trigger_enrich_requires_admin(basic_client):
    r = await basic_client.post("/api/admin/enrich")
    assert r.status_code == 403


@pytest.mark.asyncio
async def test_trigger_enrich_success(admin_client):
    with patch("app.api.admin._run_enrich", new=Mock()) as mock_run:
        r = await admin_client.post("/api/admin/enrich")
    assert r.status_code == 202
    mock_run.assert_called_once()


@pytest.mark.asyncio
async def test_enrich_status(admin_client):
    with patch(
        "app.services.enrichment.get_enrich_status",
        new=AsyncMock(return_value={"last_run": None, "found": 0, "skipped": 0, "failed": 0, "total_checked": 0}),
    ):
        r = await admin_client.get("/api/admin/enrich/status")
    assert r.status_code == 200
    assert r.json()["found"] == 0


@pytest.mark.asyncio
async def test_trigger_enrich_metadata_success(admin_client):
    with patch("app.api.admin._run_enrich_metadata", new=Mock()) as mock_run:
        r = await admin_client.post("/api/admin/enrich-metadata")
    assert r.status_code == 202
    mock_run.assert_called_once()


@pytest.mark.asyncio
async def test_trigger_update_metadata_success(admin_client):
    with patch("app.api.admin._run_update_metadata", new=Mock()) as mock_run:
        r = await admin_client.post("/api/admin/update-metadata")
    assert r.status_code == 202
    mock_run.assert_called_once()


@pytest.mark.asyncio
async def test_ytdlp_requires_advanced(basic_client):
    r = await basic_client.post("/api/admin/ytdlp", json={"url": "x", "artist": "a", "title": "t"})
    assert r.status_code == 403


@pytest.mark.asyncio
async def test_ytdlp_validation(advanced_client):
    r = await advanced_client.post("/api/admin/ytdlp", json={"url": "", "artist": "a", "title": "t"})
    assert r.status_code == 422


@pytest.mark.asyncio
async def test_ytdlp_success(advanced_client):
    with patch("app.api.admin.ytdlp_service.run_download", new=Mock()) as mock_run:
        r = await advanced_client.post("/api/admin/ytdlp", json={
            "url": "https://youtube.com/watch?v=dQw4w9WgXcQ", "artist": "Artist", "title": "Title",
        })
    assert r.status_code == 202
    mock_run.assert_called_once()


# ---------------------------------------------------------------------------
# Backup / restore / upload
# ---------------------------------------------------------------------------

@pytest.mark.asyncio
async def test_backup_requires_admin(basic_client):
    r = await basic_client.post("/api/admin/backup")
    assert r.status_code == 403


@pytest.mark.asyncio
async def test_backup_create_list_restore(admin_client, tmp_path, monkeypatch):
    db_path = tmp_path / "jukebox.db"
    covers_dir = tmp_path / "covers"
    covers_dir.mkdir()
    backup_dir = tmp_path / "backups"

    monkeypatch.setattr(settings, "db_path", str(db_path))
    monkeypatch.setattr(settings, "covers_dir", str(covers_dir))
    monkeypatch.setattr(settings, "backup_path", str(backup_dir))

    # Create an empty sqlite file to back up
    import sqlite3
    sqlite3.connect(str(db_path)).close()

    create_r = await admin_client.post("/api/admin/backup")
    assert create_r.status_code == 201
    filename = create_r.json()["filename"]

    list_r = await admin_client.get("/api/admin/backups")
    assert list_r.status_code == 200
    assert any(b["filename"] == filename for b in list_r.json())

    restore_r = await admin_client.post("/api/admin/backup/restore", json={"filename": filename})
    assert restore_r.status_code == 200


@pytest.mark.asyncio
async def test_backup_restore_not_found(admin_client, tmp_path, monkeypatch):
    monkeypatch.setattr(settings, "backup_path", str(tmp_path))

    r = await admin_client.post("/api/admin/backup/restore", json={"filename": "nonexistent.db"})
    assert r.status_code == 404


@pytest.mark.asyncio
async def test_backup_restore_path_traversal(admin_client, tmp_path, monkeypatch):
    monkeypatch.setattr(settings, "backup_path", str(tmp_path))

    r = await admin_client.post("/api/admin/backup/restore", json={"filename": "../evil.db"})
    assert r.status_code == 400


@pytest.mark.asyncio
async def test_backup_upload_rejects_non_db(admin_client, tmp_path, monkeypatch):
    monkeypatch.setattr(settings, "backup_path", str(tmp_path))

    r = await admin_client.post(
        "/api/admin/backup/upload",
        files={"file": ("notadb.txt", b"hello", "text/plain")},
    )
    assert r.status_code == 422


@pytest.mark.asyncio
async def test_backup_upload_success(admin_client, tmp_path, monkeypatch):
    monkeypatch.setattr(settings, "backup_path", str(tmp_path))

    r = await admin_client.post(
        "/api/admin/backup/upload",
        files={"file": ("uploaded.db", b"fake-db-bytes", "application/octet-stream")},
    )
    assert r.status_code == 201
    assert r.json()["filename"] == "uploaded.db"
