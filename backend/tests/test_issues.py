"""
Tests for reporting problem files and how reports interact with the
missing-media purge.
"""
import pytest

from sqlalchemy import delete, func, select

from app.db.models import Media, MediaFile, Playlist, PlaylistItem
from tests.conftest import seed_library


async def _file_for(db_session, media_id: int) -> MediaFile:
    return (await db_session.execute(
        select(MediaFile).where(MediaFile.media_id == media_id)
    )).scalar_one()


@pytest.mark.asyncio
async def test_reported_file_is_listed(admin_client, db_session):
    data = await seed_library(db_session)
    video = data["video"][0]

    r = await admin_client.post(f"/api/media/{video.id}/report-issue")
    assert r.status_code == 204

    files = (await admin_client.get("/api/admin/problem-files")).json()
    assert [f["media_id"] for f in files] == [video.id]
    assert files[0]["title"] == video.title
    assert files[0]["type"] == "video"


@pytest.mark.asyncio
async def test_purge_keeps_reported_media(admin_client, db_session):
    data = await seed_library(db_session)
    track = data["audio"][0]
    await admin_client.post(f"/api/media/{track.id}/report-issue")

    assert (await admin_client.get("/api/admin/missing-count")).json()["count"] == 0
    assert (await admin_client.post("/api/admin/missing/purge")).json()["removed"] == 0

    assert (await db_session.execute(select(Media.id).where(Media.id == track.id))).scalar_one_or_none() == track.id
    files = (await admin_client.get("/api/admin/problem-files")).json()
    assert [f["media_id"] for f in files] == [track.id]


@pytest.mark.asyncio
async def test_clearing_report_makes_gone_file_purgeable(admin_client, db_session):
    data = await seed_library(db_session)
    track = data["audio"][0]
    await admin_client.post(f"/api/media/{track.id}/report-issue")

    media_file = await _file_for(db_session, track.id)
    media_file.is_missing = True
    await db_session.commit()
    assert (await admin_client.get("/api/admin/missing-count")).json()["count"] == 0

    r = await admin_client.delete(f"/api/admin/problem-files/{media_file.id}")
    assert r.status_code == 204
    assert (await admin_client.get("/api/admin/missing-count")).json()["count"] == 1


@pytest.mark.asyncio
async def test_purge_removes_file_and_playlist_rows(admin_client, db_session):
    data = await seed_library(db_session)
    track = data["audio"][0]
    track.is_missing = True
    playlist = Playlist(name="P")
    db_session.add(playlist)
    await db_session.flush()
    db_session.add(PlaylistItem(playlist_id=playlist.id, media_id=track.id, sort_order=1.0))
    await db_session.commit()

    assert (await admin_client.post("/api/admin/missing/purge")).json()["removed"] == 1

    for model in (MediaFile, PlaylistItem):
        count = (await db_session.execute(
            select(func.count()).select_from(model).where(model.media_id == track.id)
        )).scalar_one()
        assert count == 0


@pytest.mark.asyncio
async def test_reported_file_without_media_row_is_listed_and_clearable(admin_client, db_session):
    data = await seed_library(db_session)
    track = data["audio"][0]
    track_id = track.id
    await admin_client.post(f"/api/media/{track_id}/report-issue")
    media_file = await _file_for(db_session, track_id)
    media_file_id, file_path = media_file.id, media_file.file_path

    # State left behind by purges before they excluded reported media
    await db_session.execute(delete(Media).where(Media.id == track_id))
    await db_session.commit()

    files = (await admin_client.get("/api/admin/problem-files")).json()
    assert len(files) == 1
    assert files[0]["media_file_id"] == media_file_id
    assert files[0]["file_path"] == file_path
    assert files[0]["title"] == file_path.rsplit("/", 1)[1].rsplit(".", 1)[0]
    assert files[0]["type"] is None

    r = await admin_client.delete(f"/api/admin/problem-files/{media_file_id}")
    assert r.status_code == 204
    assert (await admin_client.get("/api/admin/problem-files")).json() == []
    db_session.expire_all()
    remaining = (await db_session.execute(
        select(func.count()).select_from(MediaFile).where(MediaFile.id == media_file_id)
    )).scalar_one()
    assert remaining == 0
