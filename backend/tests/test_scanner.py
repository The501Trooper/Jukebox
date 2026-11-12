import os
import shutil
import subprocess

import pytest
from sqlalchemy import select

from app.db.models import Album, Artist, Media, MediaFile, MediaRoot, MediaType, ScanDirectory
from app.services.scanner import (
    MediaMetadata,
    _copy_folder_image,
    _find_folder_image,
    _first_artist,
    _lookup_existing_media_files,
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
async def test_scan_root_skips_sync_and_system_folders(db_session, tmp_path, monkeypatch):
    """A sync app's version history (_SYNCAPP/Versioning) added 98 duplicates.
    Folders that merely start with dots are real albums and still scanned."""
    artist = Artist(name="Skip Artist")
    db_session.add(artist)
    await db_session.flush()

    root_dir = tmp_path / "root"
    for folder in ("_SYNCAPP/Versioning/2023-07-25 10-14/Band", "@eaDir", "#recycle", "..And There Was Guitar!"):
        (root_dir / folder).mkdir(parents=True)
        (root_dir / folder / "song.mp3").write_bytes(b"")
    root = MediaRoot(path=str(root_dir), label="Root", enabled=True)
    db_session.add(root)
    await db_session.flush()

    async def fake_process_audio(session, file_path, covers_dir):
        return MediaMetadata(title=file_path, type=MediaType.AUDIO, artist_id=artist.id, album_id=None)

    import app.services.scanner as scanner_module
    monkeypatch.setattr(scanner_module, "_process_audio", fake_process_audio)

    await scan_root(db_session, root, str(tmp_path / "covers"))

    paths = [mf.file_path for mf in (await db_session.execute(select(MediaFile))).scalars()]
    assert paths == [str(root_dir / "..And There Was Guitar!" / "song.mp3")]


@pytest.mark.asyncio
async def test_scan_root_leaves_nested_roots_to_themselves(db_session, tmp_path, monkeypatch):
    """/media/library2/Bumpers is its own root inside /media/library2. Walking
    into it failed every scan with a UNIQUE error on each of its files."""
    artist = Artist(name="Nested Artist")
    db_session.add(artist)
    await db_session.flush()

    outer_dir = tmp_path / "library2"
    (outer_dir / "Band").mkdir(parents=True)
    (outer_dir / "Bumpers").mkdir()
    (outer_dir / "Band" / "song.mp3").write_bytes(b"")
    (outer_dir / "Bumpers" / "ident.mp3").write_bytes(b"")
    outer = MediaRoot(path=str(outer_dir), label="Library", enabled=True)
    inner = MediaRoot(path=str(outer_dir / "Bumpers"), label="Bumpers", enabled=True)
    db_session.add_all([outer, inner])
    await db_session.flush()

    async def fake_process_audio(session, file_path, covers_dir):
        return MediaMetadata(title=file_path, type=MediaType.AUDIO, artist_id=artist.id, album_id=None)

    import app.services.scanner as scanner_module
    monkeypatch.setattr(scanner_module, "_process_audio", fake_process_audio)

    await scan_root(db_session, inner, str(tmp_path / "covers"))
    await scan_root(db_session, outer, str(tmp_path / "covers"))

    rows = {(mf.file_path, mf.media_root_id) for mf in (await db_session.execute(select(MediaFile))).scalars()}
    assert rows == {
        (str(outer_dir / "Band" / "song.mp3"), outer.id),
        (str(outer_dir / "Bumpers" / "ident.mp3"), inner.id),
    }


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


@pytest.mark.asyncio
async def test_lookup_existing_media_files_isolates_non_utf8_path(db_session, tmp_path):
    """CIFS/NAS shares can yield filenames with bytes that aren't valid UTF-8;
    os.walk decodes those with surrogateescape, producing a string SQLite
    can't bind as a query parameter. A batched lookup must not let one such
    path crash the whole directory's existing-file lookup — it should fall
    back to per-path queries and still resolve the good paths."""
    root_dir = tmp_path / "root"
    root_dir.mkdir()
    root = MediaRoot(path=str(root_dir), label="Root", enabled=True)
    db_session.add(root)
    await db_session.commit()

    good_path = str(root_dir / "good.mp3")
    bad_path = str(root_dir / "bad\udce9.mp3")  # lone surrogate, not UTF-8 encodable

    media = Media(title="Good Song", type=MediaType.AUDIO, duration_seconds=200.0)
    db_session.add(media)
    await db_session.commit()
    existing_file = MediaFile(media_id=media.id, media_root_id=root.id, file_path=good_path)
    db_session.add(existing_file)
    await db_session.commit()
    existing_file_id = existing_file.id

    result = await _lookup_existing_media_files(db_session, root, [good_path, bad_path])

    assert set(result.keys()) == {good_path}
    assert result[good_path].id == existing_file_id


# ---------------------------------------------------------------------------
# fast=true folder-level skip
# ---------------------------------------------------------------------------

def _fake_process_audio(artist_id, album_id, title="Song", track_number=1):
    async def _inner(session, file_path, covers_dir):
        return MediaMetadata(
            title=title,
            type=MediaType.AUDIO,
            artist_id=artist_id,
            album_id=album_id,
            track_number=track_number,
            duration_seconds=200.0,
        )
    return _inner


@pytest.mark.asyncio
async def test_fast_scan_skips_unchanged_directory(db_session, tmp_path, monkeypatch):
    import app.services.scanner as scanner_module

    artist = Artist(name="Artist")
    db_session.add(artist)
    await db_session.flush()

    root_dir = tmp_path / "root"
    root_dir.mkdir()
    (root_dir / "song.mp3").write_bytes(b"")

    root = MediaRoot(path=str(root_dir), label="Root", enabled=True)
    db_session.add(root)
    await db_session.flush()

    monkeypatch.setattr(scanner_module, "_process_audio", _fake_process_audio(artist.id, None))
    covers_dir = str(tmp_path / "covers")

    await scan_root(db_session, root, covers_dir, fast=True)
    media = (await db_session.execute(select(Media))).scalar_one()
    assert media.title == "Song"

    # Second fast scan with an unchanged directory shouldn't call
    # _process_audio at all — patch it to blow up if invoked.
    async def _boom(session, file_path, covers_dir):
        raise AssertionError("should not reprocess unchanged directory")
    monkeypatch.setattr(scanner_module, "_process_audio", _boom)

    await scan_root(db_session, root, covers_dir, fast=True)

    files = (await db_session.execute(select(MediaFile))).scalars().all()
    assert len(files) == 1
    assert files[0].is_missing is False


@pytest.mark.asyncio
async def test_fast_scan_rescans_on_new_file(db_session, tmp_path, monkeypatch):
    import app.services.scanner as scanner_module

    artist = Artist(name="Artist")
    db_session.add(artist)
    await db_session.flush()

    root_dir = tmp_path / "root"
    root_dir.mkdir()
    (root_dir / "song1.mp3").write_bytes(b"")

    root = MediaRoot(path=str(root_dir), label="Root", enabled=True)
    db_session.add(root)
    await db_session.flush()

    monkeypatch.setattr(scanner_module, "_process_audio", _fake_process_audio(artist.id, None, title="Song1"))
    covers_dir = str(tmp_path / "covers")
    await scan_root(db_session, root, covers_dir, fast=True)

    # entry_count changes (new file added) — directory must be rescanned.
    (root_dir / "song2.mp3").write_bytes(b"")
    monkeypatch.setattr(scanner_module, "_process_audio", _fake_process_audio(artist.id, None, title="Song2"))
    await scan_root(db_session, root, covers_dir, fast=True)

    titles = {m.title for m in (await db_session.execute(select(Media))).scalars().all()}
    assert titles == {"Song1", "Song2"}


@pytest.mark.asyncio
async def test_fast_scan_detects_missing_file_after_removal(db_session, tmp_path, monkeypatch):
    import app.services.scanner as scanner_module

    artist = Artist(name="Artist")
    db_session.add(artist)
    await db_session.flush()

    root_dir = tmp_path / "root"
    root_dir.mkdir()
    (root_dir / "song1.mp3").write_bytes(b"")
    (root_dir / "song2.mp3").write_bytes(b"")

    root = MediaRoot(path=str(root_dir), label="Root", enabled=True)
    db_session.add(root)
    await db_session.flush()

    call_count = {"n": 0}

    async def fake_process_audio(session, file_path, covers_dir):
        call_count["n"] += 1
        return MediaMetadata(
            title=os.path.basename(file_path),
            type=MediaType.AUDIO,
            artist_id=artist.id,
            album_id=None,
            track_number=call_count["n"],
        )

    monkeypatch.setattr(scanner_module, "_process_audio", fake_process_audio)
    covers_dir = str(tmp_path / "covers")
    await scan_root(db_session, root, covers_dir, fast=True)

    os.remove(root_dir / "song2.mp3")
    await scan_root(db_session, root, covers_dir, fast=True)

    files = (await db_session.execute(select(MediaFile))).scalars().all()
    missing = {f.file_path: f.is_missing for f in files}
    assert missing[str(root_dir / "song1.mp3")] is False
    assert missing[str(root_dir / "song2.mp3")] is True


@pytest.mark.asyncio
async def test_force_bypasses_fast_skip(db_session, tmp_path, monkeypatch):
    import app.services.scanner as scanner_module

    artist = Artist(name="Artist")
    db_session.add(artist)
    await db_session.flush()

    root_dir = tmp_path / "root"
    root_dir.mkdir()
    (root_dir / "song.mp3").write_bytes(b"")

    root = MediaRoot(path=str(root_dir), label="Root", enabled=True)
    db_session.add(root)
    await db_session.flush()

    monkeypatch.setattr(scanner_module, "_process_audio", _fake_process_audio(artist.id, None))
    covers_dir = str(tmp_path / "covers")
    await scan_root(db_session, root, covers_dir, fast=True)

    call_count = {"n": 0}

    async def counting_process_audio(session, file_path, covers_dir):
        call_count["n"] += 1
        return MediaMetadata(title="Song", type=MediaType.AUDIO, artist_id=artist.id, album_id=None)

    monkeypatch.setattr(scanner_module, "_process_audio", counting_process_audio)
    await scan_root(db_session, root, covers_dir, fast=True, force=True)

    assert call_count["n"] == 1


# ---------------------------------------------------------------------------
# Scan progress / lifecycle WS broadcasts
# ---------------------------------------------------------------------------

@pytest.mark.asyncio
async def test_scan_root_broadcasts_started_and_complete(db_session, tmp_path, monkeypatch):
    from app.ws.state import manager

    artist = Artist(name="Artist")
    db_session.add(artist)
    await db_session.flush()

    root_dir = tmp_path / "root"
    root_dir.mkdir()
    (root_dir / "song.mp3").write_bytes(b"")

    root = MediaRoot(path=str(root_dir), label="Root", enabled=True)
    db_session.add(root)
    await db_session.flush()

    import app.services.scanner as scanner_module
    monkeypatch.setattr(scanner_module, "_process_audio", _fake_process_audio(artist.id, None))

    received: list[dict] = []

    async def mock_broadcast(msg):
        received.append(msg)

    original_broadcast = manager.broadcast
    manager.broadcast = mock_broadcast
    try:
        covers_dir = str(tmp_path / "covers")
        await scan_root(db_session, root, covers_dir)
    finally:
        manager.broadcast = original_broadcast

    events = [m.get("event") for m in received]
    assert events[0] == "library_scan_started"
    assert events[-1] == "library_scan_complete"
    assert all(m.get("root_id") == root.id for m in received)

    complete_msg = received[-1]
    assert complete_msg["added"] == 1
    assert complete_msg["total"] == 1


# ---------------------------------------------------------------------------
# Folder image fallback
# ---------------------------------------------------------------------------

def test_find_folder_image_matches_priority_stem_case_insensitive(tmp_path):
    (tmp_path / "Folder.JPG").write_bytes(b"fake-jpeg-bytes")
    (tmp_path / "random.png").write_bytes(b"fake-png-bytes")

    found = _find_folder_image(str(tmp_path))
    assert found == str(tmp_path / "Folder.JPG")


def test_find_folder_image_ambiguous_with_multiple_unnamed_images(tmp_path):
    (tmp_path / "scan1.jpg").write_bytes(b"a")
    (tmp_path / "scan2.jpg").write_bytes(b"b")

    assert _find_folder_image(str(tmp_path)) is None


def test_find_folder_image_falls_back_to_single_unnamed_image(tmp_path):
    (tmp_path / "image.jpg").write_bytes(b"a")

    assert _find_folder_image(str(tmp_path)) == str(tmp_path / "image.jpg")


def test_find_folder_image_ignores_gif(tmp_path):
    (tmp_path / "cover.gif").write_bytes(b"a")

    assert _find_folder_image(str(tmp_path)) is None


def test_copy_folder_image_writes_content_hashed_file(tmp_path):
    image_path = tmp_path / "cover.jpg"
    image_path.write_bytes(b"some-image-bytes")
    covers_dir = str(tmp_path / "covers")

    out_name = _copy_folder_image(str(image_path), covers_dir)

    assert out_name is not None
    assert out_name.endswith(".jpg")
    assert os.path.exists(os.path.join(covers_dir, out_name))


def test_copy_folder_image_is_idempotent(tmp_path):
    image_path = tmp_path / "cover.jpg"
    image_path.write_bytes(b"some-image-bytes")
    covers_dir = str(tmp_path / "covers")

    first = _copy_folder_image(str(image_path), covers_dir)
    out_path = os.path.join(covers_dir, first)
    mtime_before = os.path.getmtime(out_path)

    second = _copy_folder_image(str(image_path), covers_dir)

    assert second == first
    assert os.path.getmtime(out_path) == mtime_before


def _ffmpeg_available() -> bool:
    return shutil.which("ffmpeg") is not None


@pytest.mark.skipif(not _ffmpeg_available(), reason="ffmpeg not available")
@pytest.mark.asyncio
async def test_scan_root_uses_folder_image_when_no_embedded_art(db_session, tmp_path):
    root_dir = tmp_path / "root"
    root_dir.mkdir()
    audio_path = root_dir / "song.mp3"
    subprocess.run(
        [
            "ffmpeg", "-y", "-f", "lavfi", "-i", "sine=frequency=440:duration=1",
            "-metadata", "album=Test Album", "-metadata", "artist=Test Artist",
            str(audio_path),
        ],
        capture_output=True,
        timeout=30,
        check=True,
    )
    (root_dir / "cover.jpg").write_bytes(b"\xff\xd8\xff" + b"fake-jpeg-data")

    root = MediaRoot(path=str(root_dir), label="Root", enabled=True)
    db_session.add(root)
    await db_session.flush()

    covers_dir = str(tmp_path / "covers")
    await scan_root(db_session, root, covers_dir)

    media = (await db_session.execute(select(Media))).scalars().first()
    assert media is not None
    assert media.album_id is not None

    album = (await db_session.execute(select(Album).where(Album.id == media.album_id))).scalar_one()
    assert album.cover_art_path is not None
    assert os.path.exists(os.path.join(covers_dir, album.cover_art_path))

    # Force-refresh: folder image fallback still applies on re-scan.
    album.cover_art_path = None
    await db_session.flush()
    await scan_root(db_session, root, covers_dir, force=True)

    await db_session.refresh(album)
    assert album.cover_art_path is not None
