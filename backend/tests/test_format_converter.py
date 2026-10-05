import asyncio
import os
import shutil
import subprocess
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock, patch

import pytest
from mutagen import File as MutagenFile
from sqlalchemy import select
from sqlalchemy.ext.asyncio import async_sessionmaker

from app.db.models import Media, MediaFile, MediaRoot, MediaType
from app.services import format_converter, scanner
from app.services.format_converter import (
    ConversionError,
    build_audio_cmd,
    build_remux_cmd,
    build_video_reencode_cmd,
    classify,
    convert_file,
    find_candidates,
    preview,
    probe_duration,
    target_path,
    temp_path,
)


@pytest.fixture(autouse=True)
def _fresh_root_locks():
    """asyncio.Locks bind to the loop that first waits on them; tests use many loops."""
    scanner._root_locks.clear()
    yield
    scanner._root_locks.clear()


# ---------------------------------------------------------------------------
# Pure helpers
# ---------------------------------------------------------------------------

@pytest.mark.parametrize("path,kind", [
    ("/d/a/song.M4A", "audio"), ("/d/a/song.mp3", "audio"), ("/d/a/s.opus", "audio"),
    ("/d/v/clip.mkv", "video"), ("/d/v/clip.WEBM", "video"), ("/d/v/clip.m4v", "video"),
    ("/d/x/cover.jpg", None), ("/d/x/notes", None),
])
def test_classify(path, kind):
    assert classify(path) == kind


def test_target_path_swaps_extension():
    assert target_path(os.path.join("a", "b", "Song.v1.mkv"), "mp4") == os.path.join("a", "b", "Song.v1.mp4")


def test_temp_path_is_hidden_and_keeps_extension():
    assert temp_path(os.path.join("a", "b", "Song.mp4")) == os.path.join("a", "b", ".Song.converting.mp4")


# ---------------------------------------------------------------------------
# Command builders
# ---------------------------------------------------------------------------

def test_remux_cmd_copies_main_streams_only():
    cmd = build_remux_cmd("in.mkv", "out.mp4", "mp4")
    assert cmd[0] == format_converter.settings.ffmpeg_bin
    assert cmd[cmd.index("-i") + 1] == "in.mkv"
    joined = " ".join(cmd)
    assert "-map 0:V:0 -map 0:a:0" in joined
    assert "-c copy" in joined and "-map_metadata 0" in joined
    assert "-movflags +faststart" in joined
    assert cmd[-1] == "out.mp4"


def test_remux_cmd_mkv_has_no_faststart():
    assert "-movflags" not in build_remux_cmd("in.webm", "out.mkv", "mkv")


def test_reencode_cmd_h264_low_priority_on_posix(monkeypatch):
    monkeypatch.setattr(format_converter, "_IS_POSIX", True)
    monkeypatch.setattr(format_converter.shutil, "which", lambda name: "/usr/bin/nice")
    cmd = build_video_reencode_cmd("in.webm", "out.mp4", "mp4")
    assert cmd[:3] == ["nice", "-n", "19"]
    joined = " ".join(cmd)
    assert "-c:v libx264 -preset veryfast -crf 20 -pix_fmt yuv420p" in joined
    assert "-c:a aac -b:a 192k" in joined
    assert "-threads 2" in joined
    assert cmd[-1] == "out.mp4"


def test_reencode_cmd_webm_uses_vp9_opus_without_nice_on_windows(monkeypatch):
    monkeypatch.setattr(format_converter, "_IS_POSIX", False)
    cmd = build_video_reencode_cmd("in.mp4", "out.webm", "webm")
    assert cmd[0] == format_converter.settings.ffmpeg_bin
    joined = " ".join(cmd)
    assert "-c:v libvpx-vp9 -crf 32 -b:v 0 -row-mt 1" in joined
    assert "-c:a libopus -b:a 160k" in joined
    assert "-movflags" not in joined


def test_audio_cmd_mp3_keeps_cover_and_tags():
    joined = " ".join(build_audio_cmd("in.m4a", "out.mp3", "mp3"))
    assert "-map 0:a:0 -map 0:v?" in joined
    assert "-c:a libmp3lame -q:a 0" in joined
    assert "-c:v copy -disposition:v attached_pic" in joined
    assert "-id3v2_version 3" in joined
    assert "-map_metadata 0" in joined


def test_audio_cmd_m4a_uses_aac():
    joined = " ".join(build_audio_cmd("in.mp3", "out.m4a", "m4a"))
    assert "-c:a aac -b:a 256k" in joined
    assert "-id3v2_version" not in joined


# ---------------------------------------------------------------------------
# convert_file (real ffmpeg)
# ---------------------------------------------------------------------------

_HAS_FFMPEG = shutil.which("ffmpeg") is not None and shutil.which("ffprobe") is not None
needs_ffmpeg = pytest.mark.skipif(not _HAS_FFMPEG, reason="ffmpeg/ffprobe not available")


def _ffmpeg(*args):
    subprocess.run(["ffmpeg", "-y", "-loglevel", "error", *args], check=True)


def _make_h264_mkv(path):
    _ffmpeg("-f", "lavfi", "-i", "testsrc=size=160x120:rate=25:duration=2",
            "-f", "lavfi", "-i", "sine=frequency=440:duration=2",
            "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", str(path))


def _make_tagged_audio(path, tmp_path):
    cover = tmp_path / "cover.jpg"
    _ffmpeg("-f", "lavfi", "-i", "color=c=red:size=64x64", "-frames:v", "1", str(cover))
    codec = ["-c:a", "aac"] if str(path).endswith(".m4a") else ["-c:a", "libmp3lame", "-id3v2_version", "3"]
    _ffmpeg("-f", "lavfi", "-i", "sine=frequency=440:duration=2", "-i", str(cover),
            "-map", "0:a", "-map", "1:v", *codec, "-c:v", "mjpeg", "-disposition:v", "attached_pic",
            "-metadata", "title=Get Lucky", "-metadata", "artist=Daft Punk",
            "-metadata", "album_artist=Daft Punk", "-metadata", "album=RAM", str(path))


def _has_cover(path) -> bool:
    raw = MutagenFile(str(path))
    tags = raw.tags or {}
    if hasattr(tags, "getall"):
        return bool(tags.getall("APIC"))
    return bool(tags.get("covr"))


@needs_ffmpeg
def test_probe_duration_reads_length(tmp_path):
    src = tmp_path / "a.mkv"
    _make_h264_mkv(src)
    assert abs(asyncio.run(probe_duration(str(src))) - 2.0) < 0.2


def test_probe_duration_unreadable_is_none(tmp_path):
    bad = tmp_path / "bad.mp4"
    bad.write_bytes(b"nope")
    assert asyncio.run(probe_duration(str(bad))) is None


@needs_ffmpeg
def test_convert_mkv_to_mp4_remuxes(tmp_path):
    src = tmp_path / "Clip.mkv"
    _make_h264_mkv(src)
    assert asyncio.run(convert_file(str(src), "video", "mp4")) == "remuxed"
    assert not src.exists()
    assert (tmp_path / "Clip.mp4").exists()
    assert not (tmp_path / ".Clip.converting.mp4").exists()


@needs_ffmpeg
def test_convert_h264_to_webm_falls_back_to_reencode(tmp_path):
    src = tmp_path / "Clip.mkv"
    _make_h264_mkv(src)
    assert asyncio.run(convert_file(str(src), "video", "webm")) == "reencoded"
    out = tmp_path / "Clip.webm"
    assert out.exists() and not src.exists()
    probe = subprocess.run(["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries",
                            "stream=codec_name", "-of", "default=nw=1:nk=1", str(out)],
                           capture_output=True, text=True).stdout.strip()
    assert probe == "vp9"


@needs_ffmpeg
@pytest.mark.parametrize("src_ext,dst_ext", [("m4a", "mp3"), ("mp3", "m4a")])
def test_convert_audio_keeps_tags_and_cover(tmp_path, src_ext, dst_ext):
    src = tmp_path / f"Song.{src_ext}"
    _make_tagged_audio(src, tmp_path)
    assert asyncio.run(convert_file(str(src), "audio", dst_ext)) == "audio"
    out = tmp_path / f"Song.{dst_ext}"
    assert out.exists() and not src.exists()
    tags = MutagenFile(str(out), easy=True)
    assert tags["title"] == ["Get Lucky"]
    assert tags["artist"] == ["Daft Punk"]
    assert tags["albumartist"] == ["Daft Punk"]
    assert tags["album"] == ["RAM"]
    assert _has_cover(out)


@needs_ffmpeg
def test_convert_duration_mismatch_keeps_original(tmp_path, monkeypatch):
    src = tmp_path / "Clip.mkv"
    _make_h264_mkv(src)
    monkeypatch.setattr(format_converter, "probe_duration", AsyncMock(side_effect=[2.0, 0.4]))
    with pytest.raises(ConversionError, match="duration"):
        asyncio.run(convert_file(str(src), "video", "mp4"))
    assert src.exists()
    assert not (tmp_path / "Clip.mp4").exists()
    assert not (tmp_path / ".Clip.converting.mp4").exists()


@needs_ffmpeg
def test_convert_unreadable_source_raises_and_cleans_up(tmp_path):
    src = tmp_path / "Broken.mkv"
    src.write_bytes(b"not a video")
    with pytest.raises(ConversionError):
        asyncio.run(convert_file(str(src), "video", "mp4"))
    assert src.exists()
    assert list(tmp_path.iterdir()) == [src]


# ---------------------------------------------------------------------------
# Candidates / preview (DB)
# ---------------------------------------------------------------------------

async def _seed(db_session, root_path, files):
    """files: list of (file_path, is_missing). Returns the MediaRoot."""
    root = MediaRoot(path=root_path, label="Downloads", enabled=True)
    db_session.add(root)
    await db_session.flush()
    for i, (path, missing) in enumerate(files):
        media = Media(title=f"t{i}", type=MediaType.AUDIO)
        db_session.add(media)
        await db_session.flush()
        db_session.add(MediaFile(media_id=media.id, media_root_id=root.id, file_path=path, is_missing=missing))
    await db_session.commit()
    return root


@pytest.mark.asyncio
async def test_find_candidates_filters_format_missing_and_other_roots(db_session):
    await _seed(db_session, "/media/downloads", [
        ("/media/downloads/A/x.mkv", False),     # video, not mp4 -> candidate
        ("/media/downloads/A/y.mp4", False),     # already preferred video
        ("/media/downloads/A/z.mp3", False),     # audio, not m4a -> candidate
        ("/media/downloads/A/w.m4a", False),     # already preferred audio
        ("/media/downloads/A/gone.webm", True),  # missing
        ("/media/downloads/A/cover.jpg", False), # not media
    ])
    await _seed(db_session, "/media/library1", [("/media/library1/B/q.mkv", False)])

    found = await find_candidates(db_session, "/media/downloads/", "mp4", "m4a")
    assert [mf.file_path for mf in found] == ["/media/downloads/A/x.mkv", "/media/downloads/A/z.mp3"]


@pytest.mark.asyncio
async def test_find_candidates_root_stored_with_trailing_slash(db_session):
    await _seed(db_session, "/media/downloads/", [("/media/downloads/x.webm", False)])
    found = await find_candidates(db_session, "/media/downloads", "mkv", "m4a")
    assert [mf.file_path for mf in found] == ["/media/downloads/x.webm"]


@pytest.mark.asyncio
async def test_preview_counts(db_session, monkeypatch):
    await _seed(db_session, "/media/downloads", [
        ("/media/downloads/a.mkv", False), ("/media/downloads/b.webm", False), ("/media/downloads/c.mp3", False),
    ])
    monkeypatch.setattr(format_converter, "_resolve_download_path", lambda: "/media/downloads")
    # Defaults: video -> mkv, audio -> m4a, so a.mkv is already in format.
    assert await preview(db_session) == {"audio": 1, "video": 1, "total": 2, "running": False}


# ---------------------------------------------------------------------------
# run_conversion (convert_file faked; DB real)
# ---------------------------------------------------------------------------

@pytest.fixture
def orchestrator(db_engine, monkeypatch, tmp_path):
    root = tmp_path / "downloads"
    root.mkdir()
    monkeypatch.setattr(format_converter, "AsyncSessionLocal", async_sessionmaker(db_engine, expire_on_commit=False))
    monkeypatch.setattr(format_converter, "_resolve_download_path", lambda: str(root))
    monkeypatch.setattr(format_converter, "ffmpeg_player", SimpleNamespace(now_playing=None))
    broadcast = AsyncMock()
    monkeypatch.setattr(format_converter.manager, "broadcast", broadcast)
    monkeypatch.setattr(format_converter, "_running", False)

    async def fake_convert(src, kind, target_ext, *, record=None, guard=None):
        dst = target_path(src, target_ext)
        os.replace(src, dst)
        await record(dst)
        return "remuxed" if kind == "video" else "audio"
    monkeypatch.setattr(format_converter, "convert_file", fake_convert)
    return {"root": root, "broadcast": broadcast, "monkeypatch": monkeypatch}


async def _seed_files(db_session, root, names):
    paths = []
    for name in names:
        p = root / name
        p.write_bytes(b"x")
        paths.append((str(p), False))
    await _seed(db_session, str(root), paths)


def _events(broadcast, name):
    return [c.args[0] for c in broadcast.await_args_list if c.args[0]["event"] == name]


@pytest.mark.asyncio
async def test_run_conversion_updates_rows_in_place_and_reports(orchestrator, db_session):
    root = orchestrator["root"]
    await _seed_files(db_session, root, ["a.webm", "b.mp3"])
    ids_before = [mf.id for mf in (await db_session.execute(select(MediaFile).order_by(MediaFile.id))).scalars()]

    assert format_converter.try_start()
    await format_converter.run_conversion()

    db_session.expire_all()
    rows = (await db_session.execute(select(MediaFile).order_by(MediaFile.id))).scalars().all()
    assert [mf.id for mf in rows] == ids_before
    assert [mf.file_path for mf in rows] == [str(root / "a.mkv"), str(root / "b.m4a")]
    progress = _events(orchestrator["broadcast"], "ytdlp_convert_progress")
    assert [(p["done"], p["total"], p["current"]) for p in progress] == [(1, 2, "a.webm"), (2, 2, "b.mp3")]
    complete = _events(orchestrator["broadcast"], "ytdlp_convert_complete")[0]
    assert complete == {"event": "ytdlp_convert_complete", "converted": 2, "remuxed": 1, "reencoded": 0,
                        "audio": 1, "skipped": 0, "failed": 0, "errors": []}
    assert not format_converter.is_running()


@pytest.mark.asyncio
async def test_run_conversion_skips_now_playing_and_collisions(orchestrator, db_session):
    root = orchestrator["root"]
    await _seed_files(db_session, root, ["playing.webm", "clash.webm"])
    (root / "clash.mkv").write_bytes(b"already here")
    playing_media_id = (await db_session.execute(
        select(MediaFile.media_id).where(MediaFile.file_path == str(root / "playing.webm")))).scalar_one()
    orchestrator["monkeypatch"].setattr(
        format_converter, "ffmpeg_player", SimpleNamespace(now_playing=SimpleNamespace(media_id=playing_media_id)))

    format_converter.try_start()
    await format_converter.run_conversion()

    complete = _events(orchestrator["broadcast"], "ytdlp_convert_complete")[0]
    assert complete["converted"] == 0 and complete["skipped"] == 2 and complete["failed"] == 0
    assert complete["errors"] == ["playing.webm: currently playing", "clash.webm: clash.mkv already exists"]
    assert (root / "playing.webm").exists() and (root / "clash.webm").exists()


@pytest.mark.asyncio
async def test_run_conversion_records_failure_and_continues(orchestrator, db_session):
    root = orchestrator["root"]
    await _seed_files(db_session, root, ["bad.webm", "good.webm"])

    async def flaky(src, kind, target_ext, *, record=None, guard=None):
        if src.endswith("bad.webm"):
            raise ConversionError("source file could not be read")
        dst = target_path(src, target_ext)
        os.replace(src, dst)
        await record(dst)
        return "reencoded"
    orchestrator["monkeypatch"].setattr(format_converter, "convert_file", flaky)

    format_converter.try_start()
    await format_converter.run_conversion()

    complete = _events(orchestrator["broadcast"], "ytdlp_convert_complete")[0]
    assert complete["failed"] == 1 and complete["reencoded"] == 1 and complete["converted"] == 1
    assert complete["errors"] == ["bad.webm: source file could not be read"]
    db_session.expire_all()
    paths = sorted(mf.file_path for mf in (await db_session.execute(select(MediaFile))).scalars())
    assert paths == [str(root / "bad.webm"), str(root / "good.mkv")]


@pytest.mark.asyncio
async def test_run_conversion_crash_still_clears_flag_and_completes(orchestrator):
    async def boom(*a, **kw):
        raise RuntimeError("db down")
    orchestrator["monkeypatch"].setattr(format_converter, "find_candidates", boom)

    assert format_converter.try_start()
    await format_converter.run_conversion()

    assert not format_converter.is_running()
    complete = _events(orchestrator["broadcast"], "ytdlp_convert_complete")[0]
    assert complete["failed"] == 1 and complete["errors"] == ["conversion: db down"]


def test_try_start_refuses_second_job(monkeypatch):
    monkeypatch.setattr(format_converter, "_running", False)
    assert format_converter.try_start() is True
    assert format_converter.try_start() is False


# ---------------------------------------------------------------------------
# Endpoints
# ---------------------------------------------------------------------------

@pytest.mark.asyncio
async def test_preview_endpoint(admin_client, monkeypatch):
    monkeypatch.setattr(format_converter, "preview", AsyncMock(return_value={"audio": 1, "video": 2, "total": 3, "running": False}))
    r = await admin_client.get("/api/admin/ytdlp/convert/preview")
    assert r.status_code == 200
    assert r.json() == {"audio": 1, "video": 2, "total": 3, "running": False}


@pytest.mark.asyncio
async def test_start_endpoint_starts_job(admin_client, monkeypatch):
    monkeypatch.setattr(format_converter, "_running", False)
    with patch("app.api.admin.format_converter.run_conversion", new=Mock()) as run:
        r = await admin_client.post("/api/admin/ytdlp/convert")
    assert r.status_code == 202
    run.assert_called_once_with()


@pytest.mark.asyncio
async def test_start_endpoint_409_when_running(admin_client, monkeypatch):
    monkeypatch.setattr(format_converter, "_running", True)
    with patch("app.api.admin.format_converter.run_conversion", new=Mock()) as run:
        r = await admin_client.post("/api/admin/ytdlp/convert")
    assert r.status_code == 409
    run.assert_not_called()


@pytest.mark.asyncio
@pytest.mark.parametrize("method,url", [("get", "/api/admin/ytdlp/convert/preview"), ("post", "/api/admin/ytdlp/convert")])
async def test_convert_endpoints_admin_only(advanced_client, method, url):
    r = await getattr(advanced_client, method)(url)
    assert r.status_code == 403


# ---------------------------------------------------------------------------
# Final-review fixes
# ---------------------------------------------------------------------------

def _make_tagged_opus(path):
    _ffmpeg("-f", "lavfi", "-i", "sine=frequency=440:duration=2", "-c:a", "libopus",
            "-metadata", "title=Get Lucky", "-metadata", "artist=Daft Punk",
            "-metadata", "album_artist=Daft Punk", "-metadata", "album=RAM", str(path))


@needs_ffmpeg
@pytest.mark.parametrize("dst_ext", ["mp3", "m4a"])
def test_convert_opus_keeps_tags(tmp_path, dst_ext):
    src = tmp_path / "Song.opus"
    _make_tagged_opus(src)
    asyncio.run(convert_file(str(src), "audio", dst_ext))
    tags = MutagenFile(str(tmp_path / f"Song.{dst_ext}"), easy=True)
    assert tags["title"] == ["Get Lucky"]
    assert tags["artist"] == ["Daft Punk"]
    assert tags["albumartist"] == ["Daft Punk"]
    assert tags["album"] == ["RAM"]


@needs_ffmpeg
def test_convert_record_failure_keeps_original(tmp_path):
    src = tmp_path / "Clip.mkv"
    _make_h264_mkv(src)

    async def record(dst):
        raise RuntimeError("database is locked")

    with pytest.raises(RuntimeError, match="database is locked"):
        asyncio.run(convert_file(str(src), "video", "mp4", record=record))
    assert list(tmp_path.iterdir()) == [src]


@needs_ffmpeg
def test_convert_records_before_deleting_original(tmp_path):
    src = tmp_path / "Clip.mkv"
    _make_h264_mkv(src)
    seen = {}

    async def record(dst):
        seen["dst_exists"] = os.path.exists(dst)
        seen["src_exists"] = src.exists()

    asyncio.run(convert_file(str(src), "video", "mp4", record=record))
    assert seen == {"dst_exists": True, "src_exists": True}
    assert not src.exists()


@needs_ffmpeg
def test_convert_original_delete_failure_is_not_a_failure(tmp_path, monkeypatch):
    src = tmp_path / "Clip.mkv"
    _make_h264_mkv(src)
    real_unlink = os.unlink

    def unlink(path, *a, **kw):
        if os.fspath(path) == str(src):
            raise PermissionError(13, "in use")
        return real_unlink(path, *a, **kw)
    monkeypatch.setattr(os, "unlink", unlink)

    assert asyncio.run(convert_file(str(src), "video", "mp4")) == "remuxed"
    assert (tmp_path / "Clip.mp4").exists()


@needs_ffmpeg
def test_convert_swap_waits_for_guard(tmp_path):
    src = tmp_path / "Clip.mkv"
    _make_h264_mkv(src)

    async def scenario():
        guard = asyncio.Lock()
        await guard.acquire()
        task = asyncio.create_task(convert_file(str(src), "video", "mp4", guard=guard))
        done, _ = await asyncio.wait({task}, timeout=5)
        assert not done
        assert not (tmp_path / "Clip.mp4").exists()
        assert src.exists()
        guard.release()
        assert await task == "remuxed"

    asyncio.run(scenario())
    assert (tmp_path / "Clip.mp4").exists() and not src.exists()


@needs_ffmpeg
@pytest.mark.asyncio
async def test_scanner_ignores_hidden_converting_files(db_session, tmp_path):
    root_dir = tmp_path / "downloads"
    root_dir.mkdir()
    _make_tagged_audio(root_dir / "Song.mp3", tmp_path)
    shutil.copy(root_dir / "Song.mp3", root_dir / ".Song.converting.m4a.mp3")
    root = MediaRoot(path=str(root_dir), label="Downloads", enabled=True)
    db_session.add(root)
    await db_session.commit()

    await scanner.scan_root(db_session, root, str(tmp_path / "covers"))

    paths = [mf.file_path for mf in (await db_session.execute(select(MediaFile))).scalars()]
    assert paths == [str(root_dir / "Song.mp3")]


@pytest.mark.asyncio
async def test_scan_root_holds_root_lock(db_session, tmp_path):
    root = MediaRoot(path=str(tmp_path), label="Downloads", enabled=True)
    db_session.add(root)
    await db_session.commit()
    lock = scanner.root_lock(root.id)
    assert scanner.root_lock(root.id) is lock

    await lock.acquire()
    try:
        with pytest.raises(asyncio.TimeoutError):
            await asyncio.wait_for(scanner.scan_root(db_session, root, str(tmp_path / "covers")), 0.3)
    finally:
        lock.release()
    await scanner.scan_root(db_session, root, str(tmp_path / "covers"))


@pytest.mark.asyncio
async def test_run_conversion_passes_root_lock_and_cleans_stale_temps(orchestrator, db_session):
    root = orchestrator["root"]
    await _seed_files(db_session, root, ["a.webm"])
    stale = root / "sub" / ".old.converting.mp4"
    stale.parent.mkdir()
    stale.write_bytes(b"leftover")
    keep = root / ".hidden-but-not-ours.mp3"
    keep.write_bytes(b"x")
    root_id = (await db_session.execute(select(MediaRoot.id))).scalar_one()
    guards = []

    async def spy(src, kind, target_ext, *, record=None, guard=None):
        guards.append(guard)
        dst = target_path(src, target_ext)
        os.replace(src, dst)
        await record(dst)
        return "remuxed"
    orchestrator["monkeypatch"].setattr(format_converter, "convert_file", spy)

    format_converter.try_start()
    await format_converter.run_conversion()

    assert guards == [scanner.root_lock(root_id)]
    assert not stale.exists()
    assert keep.exists()
