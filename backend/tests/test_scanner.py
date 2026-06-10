import os

import pytest
from sqlalchemy import select

from app.db.models import Album, Artist, Media, MediaFile, MediaRoot, MediaType
from app.services.scanner import (
    MediaMetadata,
    _first_artist,
    _recompute_missing,
    get_active_file_path,
    repair_split_artists,
    scan_root,
)


@pytest.mark.parametrize(
    "raw, expected",
    [
        ("AC/DC", "AC/DC"),
        ("Artist A / Artist B", "Artist A"),
        ("Artist A; Artist B; Artist C", "Artist A"),
        ("Artist A feat. Artist B", "Artist A"),
        ("Artist A featuring Artist B", "Artist A"),
        ("Artist A ft. Artist B", "Artist A"),
        ("Solo Artist", "Solo Artist"),
    ],
)
def test_first_artist(raw, expected):
    assert _first_artist(raw) == expected


@pytest.mark.asyncio
async def test_repair_split_artists_merges_back_together(db_session):
    root = MediaRoot(path="/media/music", label="Music", enabled=True)
    db_session.add(root)
    await db_session.flush()

    ac = Artist(name="AC")
    dc = Artist(name="DC")
    db_session.add_all([ac, dc])
    await db_session.flush()

    thunderstruck = Media(title="Thunderstruck", type=MediaType.AUDIO, artist_id=ac.id)
    back_in_black = Media(title="Back in Black", type=MediaType.AUDIO, artist_id=dc.id)
    db_session.add_all([thunderstruck, back_in_black])
    await db_session.flush()

    db_session.add_all([
        MediaFile(media_id=thunderstruck.id, media_root_id=root.id, file_path="/media/music/thunderstruck.mp3"),
        MediaFile(media_id=back_in_black.id, media_root_id=root.id, file_path="/media/music/back-in-black.mp3"),
    ])
    await db_session.flush()

    await repair_split_artists(db_session, [(["AC", "DC"], "AC/DC")])
    await db_session.commit()

    from sqlalchemy import select

    artists = (await db_session.execute(select(Artist))).scalars().all()
    names = {a.name for a in artists}
    assert names == {"AC/DC"}

    merged = artists[0]
    media_rows = (await db_session.execute(
        select(Media).where(Media.artist_id == merged.id)
    )).scalars().all()
    assert {m.title for m in media_rows} == {"Thunderstruck", "Back in Black"}


@pytest.mark.asyncio
async def test_get_active_file_path_picks_lowest_root_id(db_session):
    media = Media(title="Song", type=MediaType.AUDIO)
    db_session.add(media)
    await db_session.flush()

    root1 = MediaRoot(path="/r1", label="R1", enabled=True)
    root2 = MediaRoot(path="/r2", label="R2", enabled=True)
    db_session.add_all([root1, root2])
    await db_session.flush()

    db_session.add_all([
        MediaFile(media_id=media.id, media_root_id=root2.id, file_path="/r2/song.mp3", is_missing=False),
        MediaFile(media_id=media.id, media_root_id=root1.id, file_path="/r1/song.mp3", is_missing=False),
    ])
    await db_session.flush()

    assert await get_active_file_path(db_session, media.id) == "/r1/song.mp3"


@pytest.mark.asyncio
async def test_get_active_file_path_skips_missing(db_session):
    media = Media(title="Song", type=MediaType.AUDIO)
    db_session.add(media)
    await db_session.flush()

    root1 = MediaRoot(path="/r1", label="R1", enabled=True)
    root2 = MediaRoot(path="/r2", label="R2", enabled=True)
    db_session.add_all([root1, root2])
    await db_session.flush()

    db_session.add_all([
        MediaFile(media_id=media.id, media_root_id=root1.id, file_path="/r1/song.mp3", is_missing=True),
        MediaFile(media_id=media.id, media_root_id=root2.id, file_path="/r2/song.mp3", is_missing=False),
    ])
    await db_session.flush()

    assert await get_active_file_path(db_session, media.id) == "/r2/song.mp3"


@pytest.mark.asyncio
async def test_recompute_missing_only_when_all_files_missing(db_session):
    media = Media(title="Song", type=MediaType.AUDIO, is_missing=False)
    db_session.add(media)
    await db_session.flush()

    root = MediaRoot(path="/r1", label="R1", enabled=True)
    db_session.add(root)
    await db_session.flush()

    f1 = MediaFile(media_id=media.id, media_root_id=root.id, file_path="/r1/a.mp3", is_missing=True)
    f2 = MediaFile(media_id=media.id, media_root_id=root.id, file_path="/r1/b.mp3", is_missing=False)
    db_session.add_all([f1, f2])
    await db_session.flush()

    await _recompute_missing(db_session, media.id)
    await db_session.flush()
    await db_session.refresh(media)
    assert media.is_missing is False

    f2.is_missing = True
    await db_session.flush()
    await _recompute_missing(db_session, media.id)
    await db_session.flush()
    await db_session.refresh(media)
    assert media.is_missing is True

    f1.is_missing = False
    await db_session.flush()
    await _recompute_missing(db_session, media.id)
    await db_session.flush()
    await db_session.refresh(media)
    assert media.is_missing is False


@pytest.mark.asyncio
async def test_scan_root_dedups_across_roots(db_session, tmp_path, monkeypatch):
    artist = Artist(name="Dup Artist")
    db_session.add(artist)
    await db_session.flush()

    album = Album(artist_id=artist.id, title="Dup Album")
    db_session.add(album)
    await db_session.flush()

    root1_dir = tmp_path / "root1"
    root2_dir = tmp_path / "root2"
    root1_dir.mkdir()
    root2_dir.mkdir()
    (root1_dir / "song.mp3").write_bytes(b"")
    (root2_dir / "song.mp3").write_bytes(b"")

    root1 = MediaRoot(path=str(root1_dir), label="Root1", enabled=True)
    root2 = MediaRoot(path=str(root2_dir), label="Root2", enabled=True)
    db_session.add_all([root1, root2])
    await db_session.flush()

    async def fake_process_audio(session, file_path, covers_dir):
        return MediaMetadata(
            title="Dup Song",
            type=MediaType.AUDIO,
            artist_id=artist.id,
            album_id=album.id,
            track_number=1,
            duration_seconds=200.0,
        )

    import app.services.scanner as scanner_module
    monkeypatch.setattr(scanner_module, "_process_audio", fake_process_audio)

    covers_dir = str(tmp_path / "covers")
    await scan_root(db_session, root1, covers_dir)
    await scan_root(db_session, root2, covers_dir)

    media_rows = (await db_session.execute(
        select(Media).where(Media.title == "Dup Song")
    )).scalars().all()
    assert len(media_rows) == 1
    media_id = media_rows[0].id

    files = (await db_session.execute(
        select(MediaFile).where(MediaFile.media_id == media_id)
    )).scalars().all()
    assert {f.file_path for f in files} == {
        os.path.join(str(root1_dir), "song.mp3"),
        os.path.join(str(root2_dir), "song.mp3"),
    }
    assert all(not f.is_missing for f in files)

    # Remove root2's copy and rescan: its MediaFile is marked missing, but
    # the Media row stays available because root1's copy still exists.
    os.remove(root2_dir / "song.mp3")
    await scan_root(db_session, root2, covers_dir)

    await db_session.refresh(media_rows[0])
    assert media_rows[0].is_missing is False
    assert await get_active_file_path(db_session, media_id) == os.path.join(str(root1_dir), "song.mp3")

    # Remove root1's copy too: now the Media row becomes fully missing.
    os.remove(root1_dir / "song.mp3")
    await scan_root(db_session, root1, covers_dir)

    await db_session.refresh(media_rows[0])
    assert media_rows[0].is_missing is True
    assert await get_active_file_path(db_session, media_id) is None
