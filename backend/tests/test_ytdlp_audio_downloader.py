import json
import os
import shutil
import subprocess
from unittest.mock import AsyncMock, Mock, patch

import pytest
from httpx import AsyncClient
from mutagen import File as MutagenFile

from app.api.admin import _sanitize_youtube_audio_url
from app.services import ytdlp_audio
from app.services.ytdlp_audio import (
    AudioTags,
    _build_ytdlp_audio_cmd,
    _collect_staged_downloads,
    _finalize_downloads,
    _ytdlp_error_lines,
    _audio_dest_path,
    _audio_tags_from_info,
    _choose_album_artist,
    _primary_artist,
    _write_audio_tags,
)


# ---------------------------------------------------------------------------
# Admin config — ytdlp_audio_format
# ---------------------------------------------------------------------------

@pytest.mark.asyncio
async def test_admin_config_includes_audio_format_default(admin_client: AsyncClient):
    resp = await admin_client.get("/api/admin/config")
    assert resp.status_code == 200
    assert resp.json()["ytdlp_audio_format"] == "m4a"


@pytest.mark.asyncio
async def test_admin_config_updates_audio_format(admin_client: AsyncClient):
    resp = await admin_client.patch("/api/admin/config", json={"ytdlp_audio_format": "mp3"})
    assert resp.status_code == 204
    resp = await admin_client.get("/api/admin/config")
    assert resp.json()["ytdlp_audio_format"] == "mp3"


@pytest.mark.asyncio
async def test_admin_config_rejects_invalid_audio_format(admin_client: AsyncClient):
    resp = await admin_client.patch("/api/admin/config", json={"ytdlp_audio_format": "opus"})
    assert resp.status_code == 422


# ---------------------------------------------------------------------------
# Audio URL sanitization
# ---------------------------------------------------------------------------

def test_audio_url_single_track():
    assert _sanitize_youtube_audio_url("https://music.youtube.com/watch?v=dQw4w9WgXcQ&si=x") == \
        ("https://www.youtube.com/watch?v=dQw4w9WgXcQ", False)


def test_audio_url_track_inside_album_is_single():
    url = "https://music.youtube.com/watch?v=dQw4w9WgXcQ&list=OLAK5uy_kTpYkqf1abc"
    assert _sanitize_youtube_audio_url(url) == ("https://www.youtube.com/watch?v=dQw4w9WgXcQ", False)


def test_audio_url_album_list():
    url = "https://music.youtube.com/playlist?list=OLAK5uy_kTpYkqf1abc-_9&si=zz"
    assert _sanitize_youtube_audio_url(url) == \
        ("https://music.youtube.com/playlist?list=OLAK5uy_kTpYkqf1abc-_9", True)


def test_audio_url_album_list_on_www_host():
    url = "https://www.youtube.com/playlist?list=OLAK5uy_kTpYkqf1abc"
    assert _sanitize_youtube_audio_url(url) == \
        ("https://music.youtube.com/playlist?list=OLAK5uy_kTpYkqf1abc", True)


def test_audio_url_album_browse():
    url = "https://music.youtube.com/browse/MPREb_AbCdEf12345"
    assert _sanitize_youtube_audio_url(url) == ("https://music.youtube.com/browse/MPREb_AbCdEf12345", True)


@pytest.mark.parametrize("url", [
    "https://www.youtube.com/playlist?list=PLAbc123",
    "https://music.youtube.com/playlist?list=RDCLAK5uy_abc",
    "https://music.youtube.com/browse/VLPLAbc123",
    "https://music.youtube.com/playlist?list=OLAK5uy_bad%2Fchars",
])
def test_audio_url_rejects_playlists(url):
    with pytest.raises(ValueError, match="Playlists aren't supported"):
        _sanitize_youtube_audio_url(url)


@pytest.mark.parametrize("url", ["https://example.com/a.mp3", "--exec=touch /tmp/pwned"])
def test_audio_url_rejects_non_youtube(url):
    with pytest.raises(ValueError, match="Only YouTube"):
        _sanitize_youtube_audio_url(url)


@pytest.mark.parametrize("url", [
    "https://m.youtube.com/playlist?list=PLAbc123",
    "youtube.com/playlist?list=PLAbc123",
])
def test_audio_url_rejects_mobile_and_schemeless_playlists(url):
    with pytest.raises(ValueError, match="Playlists aren't supported"):
        _sanitize_youtube_audio_url(url)


def test_audio_url_accepts_mobile_and_schemeless_single():
    assert _sanitize_youtube_audio_url("https://m.youtube.com/watch?v=dQw4w9WgXcQ") == \
        ("https://www.youtube.com/watch?v=dQw4w9WgXcQ", False)
    assert _sanitize_youtube_audio_url("youtube.com/watch?v=dQw4w9WgXcQ") == \
        ("https://www.youtube.com/watch?v=dQw4w9WgXcQ", False)


# ---------------------------------------------------------------------------
# Tag derivation
# ---------------------------------------------------------------------------

def test_primary_artist_prefers_artists_list():
    assert _primary_artist({"artists": ["Daft Punk", "Pharrell"], "artist": "Daft Punk, Pharrell"}) == "Daft Punk"


def test_primary_artist_strips_topic_suffix():
    assert _primary_artist({"uploader": "Daft Punk - Topic"}) == "Daft Punk"


def test_primary_artist_reduces_semicolon_compound():
    assert _primary_artist({"artist": "A; B"}) == "A"


def test_primary_artist_unknown():
    assert _primary_artist({}) == "Unknown Artist"


def test_choose_album_artist_majority_wins_over_featured():
    infos = [
        {"playlist_index": 2, "artists": ["Guest", "Main"]},
        {"playlist_index": 1, "artists": ["Main"]},
        {"playlist_index": 3, "artists": ["Main", "Guest"]},
    ]
    assert _choose_album_artist(infos) == "Main"


def test_choose_album_artist_tie_uses_first_track():
    infos = [{"playlist_index": 2, "artists": ["B"]}, {"playlist_index": 1, "artists": ["A"]}]
    assert _choose_album_artist(infos) == "A"


def test_tags_single_with_album():
    info = {"track": "Get Lucky", "title": "Daft Punk - Get Lucky (Official Audio)",
            "artists": ["Daft Punk", "Pharrell Williams"], "album": "Random Access Memories",
            "release_year": 2013, "track_number": 8, "playlist_index": None}
    assert _audio_tags_from_info(info) == AudioTags(
        title="Get Lucky", artist="Daft Punk", albumartist="Daft Punk",
        album="Random Access Memories", tracknumber=8, year=2013,
    )


def test_tags_single_without_album_or_track():
    info = {"title": "Some Song", "uploader": "Indie - Topic", "upload_date": "20210305"}
    assert _audio_tags_from_info(info) == AudioTags(
        title="Some Song", artist="Indie", albumartist="Indie", album=None, tracknumber=None, year=2021,
    )


def test_tags_album_uses_playlist_index_and_album_artist():
    info = {"track": "Lose Yourself to Dance", "artists": ["Pharrell Williams", "Daft Punk"],
            "album": "Random Access Memories", "playlist_index": 6, "track_number": 99,
            "release_date": "20130517"}
    tags = _audio_tags_from_info(info, album_artist="Daft Punk", is_album=True)
    assert tags.artist == "Pharrell Williams"
    assert tags.albumartist == "Daft Punk"
    assert tags.tracknumber == 6
    assert tags.year == 2013


def test_tags_album_falls_back_to_playlist_title():
    info = {"title": "T", "artists": ["A"], "playlist_index": 1, "playlist_title": "Album - Discovery"}
    assert _audio_tags_from_info(info, album_artist="A", is_album=True).album == "Discovery"


# ---------------------------------------------------------------------------
# Destination path
# ---------------------------------------------------------------------------

def _tags(**kw):
    base = dict(title="Get Lucky", artist="Daft Punk", albumartist="Daft Punk",
                album="Random Access Memories", tracknumber=8, year=2013)
    base.update(kw)
    return AudioTags(**base)


def test_dest_path_album(tmp_path):
    assert _audio_dest_path(str(tmp_path), _tags(), ".m4a") == \
        os.path.join(str(tmp_path), "Daft Punk", "Random Access Memories", "08 - Get Lucky.m4a")


def test_dest_path_album_without_track_number(tmp_path):
    assert _audio_dest_path(str(tmp_path), _tags(tracknumber=None), ".m4a").endswith(
        os.path.join("Random Access Memories", "Get Lucky.m4a"))


def test_dest_path_single_goes_to_singles(tmp_path):
    assert _audio_dest_path(str(tmp_path), _tags(album=None), ".mp3") == \
        os.path.join(str(tmp_path), "Daft Punk", "Singles", "Get Lucky.mp3")


def test_dest_path_sanitizes_unsafe_components(tmp_path):
    path = _audio_dest_path(str(tmp_path), _tags(albumartist="AC/DC", album="..", title="What?. "), ".m4a")
    assert path == os.path.join(str(tmp_path), "AC_DC", "Unknown Album", "08 - What_.m4a")


@pytest.mark.parametrize("text", ["x" * 400, "日本語" * 100, "Ñandú " * 80])
def test_dest_path_components_fit_255_bytes(tmp_path, text):
    path = _audio_dest_path(str(tmp_path), _tags(albumartist=text, album=text, title=text), ".m4a")
    rel = os.path.relpath(path, str(tmp_path))
    parts = rel.split(os.sep)
    assert len(parts) == 3
    for part in parts:
        assert len(part.encode("utf-8")) <= 255
        assert part.encode("utf-8").decode("utf-8") == part  # no split multibyte chars
    assert parts[2].startswith("08 - ") and parts[2].endswith(".m4a")


# ---------------------------------------------------------------------------
# Tag writing (needs ffmpeg to generate fixtures)
# ---------------------------------------------------------------------------

_HAS_FFMPEG = shutil.which("ffmpeg") is not None


def _make_audio(path, codec_args):
    subprocess.run(
        ["ffmpeg", "-y", "-loglevel", "error", "-f", "lavfi", "-i", "anullsrc=r=44100:cl=mono",
         "-t", "0.5", *codec_args, "-metadata", "album=Stale Album", "-metadata", "track=7", str(path)],
        check=True,
    )


@pytest.mark.skipif(not _HAS_FFMPEG, reason="ffmpeg not available")
@pytest.mark.parametrize("ext,codec_args", [(".m4a", ["-c:a", "aac"]), (".mp3", ["-c:a", "libmp3lame"])])
def test_write_audio_tags_round_trip(tmp_path, ext, codec_args):
    path = tmp_path / f"t{ext}"
    _make_audio(path, codec_args)
    _write_audio_tags(str(path), _tags())
    tags = MutagenFile(str(path), easy=True)
    assert tags["title"] == ["Get Lucky"]
    assert tags["artist"] == ["Daft Punk"]
    assert tags["albumartist"] == ["Daft Punk"]
    assert tags["album"] == ["Random Access Memories"]
    assert tags["tracknumber"][0].split("/")[0] == "8"
    assert tags["date"] == ["2013"]


@pytest.mark.skipif(not _HAS_FFMPEG, reason="ffmpeg not available")
def test_write_audio_tags_removes_stale_album_for_singles(tmp_path):
    path = tmp_path / "t.m4a"
    _make_audio(path, ["-c:a", "aac"])
    _write_audio_tags(str(path), _tags(album=None, tracknumber=None, year=None))
    tags = MutagenFile(str(path), easy=True)
    assert "album" not in tags
    assert "tracknumber" not in tags
    assert "date" not in tags


def test_write_audio_tags_rejects_non_audio(tmp_path):
    path = tmp_path / "x.m4a"
    path.write_bytes(b"not audio")
    with pytest.raises(RuntimeError):
        _write_audio_tags(str(path), _tags())


# ---------------------------------------------------------------------------
# Command builder
# ---------------------------------------------------------------------------

def test_build_audio_cmd_single(tmp_path, monkeypatch):
    monkeypatch.setattr(ytdlp_audio.settings, "ytdlp_cookies_path", "")
    monkeypatch.setattr(ytdlp_audio.settings, "ytdlp_archive_path", "/arch")
    cmd = _build_ytdlp_audio_cmd("https://www.youtube.com/watch?v=abc", str(tmp_path), "m4a", is_album=False)
    assert cmd[0] == "yt-dlp"
    assert cmd[cmd.index("-f") + 1] == "bestaudio[ext=m4a]/bestaudio"
    assert "-x" in cmd and cmd[cmd.index("--audio-format") + 1] == "m4a"
    assert "--embed-thumbnail" in cmd and "--embed-metadata" in cmd and "--write-info-json" in cmd
    assert "--no-playlist" in cmd and "--yes-playlist" not in cmd
    assert cmd[cmd.index("--download-archive") + 1] == os.path.join("/arch", "archive-audio.txt")
    assert cmd[cmd.index("-o") + 1] == os.path.join(str(tmp_path), "%(id)s.%(ext)s")
    assert "--cookies" not in cmd
    assert cmd[-1] == "https://www.youtube.com/watch?v=abc"


def test_build_audio_cmd_album_mp3(tmp_path, monkeypatch):
    monkeypatch.setattr(ytdlp_audio.settings, "ytdlp_cookies_path", "/c")
    monkeypatch.setattr(ytdlp_audio.settings, "ytdlp_archive_path", "")
    cmd = _build_ytdlp_audio_cmd("https://music.youtube.com/playlist?list=OLAK5uy_x", str(tmp_path), "mp3", is_album=True)
    assert cmd[cmd.index("--audio-format") + 1] == "mp3"
    assert "--yes-playlist" in cmd and "--ignore-errors" in cmd and "--no-playlist" not in cmd
    assert cmd[cmd.index("--cookies") + 1] == os.path.join("/c", "cookies.txt")
    assert "--download-archive" not in cmd


# ---------------------------------------------------------------------------
# Staging / finalize
# ---------------------------------------------------------------------------

def _stage(staging, vid, info, ext=".m4a", payload=b"audio"):
    (staging / f"{vid}{ext}").write_bytes(payload)
    (staging / f"{vid}.info.json").write_text(json.dumps(info), encoding="utf-8")


def test_collect_staged_downloads_pairs_info_with_audio(tmp_path):
    _stage(tmp_path, "aaa", {"id": "aaa"})
    (tmp_path / "bbb.info.json").write_text("{}", encoding="utf-8")  # failed track: info only
    (tmp_path / "ccc.jpg").write_bytes(b"thumb")
    result = _collect_staged_downloads(str(tmp_path))
    assert result == [(str(tmp_path / "aaa.m4a"), {"id": "aaa"})]


def test_ytdlp_error_lines():
    out = "[youtube] x: Downloading\nERROR: [youtube] bbb: Video unavailable\nWARNING: meh\n"
    assert _ytdlp_error_lines(out) == ["[youtube] bbb: Video unavailable"]


def test_finalize_album_moves_and_skips_existing(tmp_path):
    staging = tmp_path / "stage"
    staging.mkdir()
    dl = tmp_path / "dl"
    _stage(staging, "t1", {"track": "One", "artists": ["Main"], "album": "LP", "playlist_index": 1})
    _stage(staging, "t2", {"track": "Two", "artists": ["Guest", "Main"], "album": "LP", "playlist_index": 2})
    existing = dl / "Main" / "LP" / "02 - Two.m4a"
    existing.parent.mkdir(parents=True)
    existing.write_bytes(b"original")

    downloads = _collect_staged_downloads(str(staging))
    with patch("app.services.ytdlp_audio._write_audio_tags") as write_tags:
        result = _finalize_downloads(downloads, str(dl), is_album=True)

    assert result.added == ["One"] and result.skipped == ["Two"]
    assert result.album == "LP" and result.artist == "Main"
    assert (dl / "Main" / "LP" / "01 - One.m4a").read_bytes() == b"audio"
    assert existing.read_bytes() == b"original"
    write_tags.assert_called_once()


# ---------------------------------------------------------------------------
# run_audio_download (subprocess, DB, scan, broadcast mocked)
# ---------------------------------------------------------------------------

class _FakeSessionCtx:
    async def __aenter__(self):
        return object()

    async def __aexit__(self, *exc):
        return False


@pytest.fixture
def pipeline(tmp_path, monkeypatch):
    dl = tmp_path / "dl"
    staging = tmp_path / "stage"
    staging.mkdir()
    monkeypatch.setattr(ytdlp_audio, "_resolve_download_path", lambda: str(dl))
    monkeypatch.setattr(ytdlp_audio.tempfile, "mkdtemp", lambda **kw: str(staging))
    monkeypatch.setattr(ytdlp_audio, "AsyncSessionLocal", lambda: _FakeSessionCtx())
    monkeypatch.setattr(ytdlp_audio, "get_config_value", AsyncMock(return_value="m4a"))
    monkeypatch.setattr(ytdlp_audio, "_write_audio_tags", lambda path, tags: None)
    monkeypatch.setattr(ytdlp_audio, "_ensure_media_root", AsyncMock(return_value=object()))
    scan = AsyncMock()
    monkeypatch.setattr(ytdlp_audio.scanner_service, "scan_root", scan)
    broadcast = AsyncMock()
    monkeypatch.setattr(ytdlp_audio.manager, "broadcast", broadcast)
    return {"dl": dl, "staging": staging, "scan": scan, "broadcast": broadcast, "monkeypatch": monkeypatch}


def _fake_ytdlp(pipeline, returncode, stdout="", stderr="", stage=None):
    async def run(cmd):
        if stage:
            stage(pipeline["staging"])
        return returncode, stdout, stderr
    pipeline["monkeypatch"].setattr(ytdlp_audio, "_run_ytdlp", run)


@pytest.mark.asyncio
async def test_run_audio_download_partial_album_failure_is_success(pipeline):
    def stage(s):
        _stage(s, "t1", {"track": "One", "artists": ["Main"], "album": "LP", "playlist_index": 1})
    _fake_ytdlp(pipeline, 1, stderr="ERROR: [youtube] t2: Video unavailable\n", stage=stage)

    await ytdlp_audio.run_audio_download("https://music.youtube.com/playlist?list=OLAK5uy_x", True)

    msg = pipeline["broadcast"].await_args.args[0]
    assert msg["event"] == "ytdlp_complete" and msg["mode"] == "audio" and msg["status"] == "success"
    assert msg["added"] == 1 and msg["skipped"] == 0
    assert msg["errors"] == ["[youtube] t2: Video unavailable"]
    assert msg["album"] == "LP" and msg["artist"] == "Main"
    pipeline["scan"].assert_awaited_once()
    assert not pipeline["staging"].exists()


@pytest.mark.asyncio
async def test_run_audio_download_all_archived_reports_nothing_new(pipeline):
    _fake_ytdlp(pipeline, 0, stdout="[download] abc: has already been recorded in the archive\n")
    await ytdlp_audio.run_audio_download("https://www.youtube.com/watch?v=abc", False)
    msg = pipeline["broadcast"].await_args.args[0]
    assert msg["status"] == "error" and msg["mode"] == "audio"
    assert "audio download archive" in msg["message"]
    pipeline["scan"].assert_not_awaited()


@pytest.mark.asyncio
async def test_run_audio_download_hard_failure(pipeline):
    _fake_ytdlp(pipeline, 1, stderr="ERROR: Sign in to confirm you're not a bot\n")
    await ytdlp_audio.run_audio_download("https://www.youtube.com/watch?v=abc", False)
    msg = pipeline["broadcast"].await_args.args[0]
    assert msg["status"] == "error"
    assert "Sign in to confirm" in msg["message"]
    assert not pipeline["staging"].exists()


@pytest.mark.asyncio
async def test_run_audio_download_only_skips_does_not_scan(pipeline):
    existing = pipeline["dl"] / "A" / "Singles" / "Song.m4a"
    existing.parent.mkdir(parents=True)
    existing.write_bytes(b"original")
    _fake_ytdlp(pipeline, 0, stage=lambda s: _stage(s, "abc", {"title": "Song", "artists": ["A"]}))

    await ytdlp_audio.run_audio_download("https://www.youtube.com/watch?v=abc", False)

    msg = pipeline["broadcast"].await_args.args[0]
    assert msg["status"] == "success" and msg["added"] == 0 and msg["skipped"] == 1
    assert existing.read_bytes() == b"original"
    pipeline["scan"].assert_not_awaited()
    assert not pipeline["staging"].exists()


# ---------------------------------------------------------------------------
# Endpoint
# ---------------------------------------------------------------------------

@pytest.mark.asyncio
async def test_endpoint_audio_single_needs_no_artist_or_title(advanced_client):
    with patch("app.api.admin.ytdlp_audio.run_audio_download", new=Mock()) as run:
        r = await advanced_client.post("/api/admin/ytdlp", json={
            "url": "https://music.youtube.com/watch?v=dQw4w9WgXcQ", "mode": "audio"})
    assert r.status_code == 202
    run.assert_called_once_with("https://www.youtube.com/watch?v=dQw4w9WgXcQ", False)


@pytest.mark.asyncio
async def test_endpoint_audio_album(advanced_client):
    with patch("app.api.admin.ytdlp_audio.run_audio_download", new=Mock()) as run:
        r = await advanced_client.post("/api/admin/ytdlp", json={
            "url": "https://music.youtube.com/playlist?list=OLAK5uy_abc", "mode": "audio"})
    assert r.status_code == 202
    run.assert_called_once_with("https://music.youtube.com/playlist?list=OLAK5uy_abc", True)


@pytest.mark.asyncio
async def test_endpoint_audio_rejects_playlist(advanced_client):
    r = await advanced_client.post("/api/admin/ytdlp", json={
        "url": "https://www.youtube.com/playlist?list=PLabc", "mode": "audio"})
    assert r.status_code == 422
    assert "Playlists aren't supported" in r.json()["detail"]


@pytest.mark.asyncio
async def test_endpoint_audio_requires_url(advanced_client):
    r = await advanced_client.post("/api/admin/ytdlp", json={"url": "  ", "mode": "audio"})
    assert r.status_code == 422


@pytest.mark.asyncio
async def test_endpoint_video_still_requires_artist_and_title(advanced_client):
    r = await advanced_client.post("/api/admin/ytdlp", json={
        "url": "https://www.youtube.com/watch?v=dQw4w9WgXcQ", "mode": "video"})
    assert r.status_code == 422


@pytest.mark.asyncio
async def test_endpoint_video_rejects_album_url(advanced_client):
    r = await advanced_client.post("/api/admin/ytdlp", json={
        "url": "https://music.youtube.com/playlist?list=OLAK5uy_abc", "artist": "A", "title": "T"})
    assert r.status_code == 422


@pytest.mark.asyncio
async def test_endpoint_rejects_unknown_mode(advanced_client):
    r = await advanced_client.post("/api/admin/ytdlp", json={
        "url": "https://www.youtube.com/watch?v=dQw4w9WgXcQ", "mode": "podcast"})
    assert r.status_code == 422


@pytest.mark.asyncio
async def test_endpoint_audio_requires_advanced(basic_client):
    r = await basic_client.post("/api/admin/ytdlp", json={
        "url": "https://www.youtube.com/watch?v=dQw4w9WgXcQ", "mode": "audio"})
    assert r.status_code == 403


# ---------------------------------------------------------------------------
# Final-review fixes
# ---------------------------------------------------------------------------

def test_build_audio_cmd_separates_url_from_options(tmp_path):
    cmd = _build_ytdlp_audio_cmd("--exec=touch /tmp/x", str(tmp_path), "m4a", is_album=False)
    assert cmd[-2:] == ["--", "--exec=touch /tmp/x"]


def test_build_video_cmd_separates_url_from_options(tmp_path):
    from app.services.ytdlp_service import _build_ytdlp_cmd
    cmd = _build_ytdlp_cmd("--exec=touch /tmp/x", "A", "T", str(tmp_path))
    assert cmd[-2:] == ["--", "--exec=touch /tmp/x"]


def test_finalize_continues_after_per_file_failure(tmp_path):
    staging = tmp_path / "stage"
    staging.mkdir()
    dl = tmp_path / "dl"
    _stage(staging, "t1", {"id": "t1", "extractor_key": "Youtube", "track": "One", "artists": ["Main"], "album": "LP", "playlist_index": 1})
    _stage(staging, "t2", {"id": "t2", "extractor_key": "Youtube", "track": "Two", "artists": ["Main"], "album": "LP", "playlist_index": 2})

    def write_tags(path, tags):
        if tags.title == "One":
            raise RuntimeError("Unsupported audio file")

    with patch("app.services.ytdlp_audio._write_audio_tags", side_effect=write_tags):
        result = _finalize_downloads(_collect_staged_downloads(str(staging)), str(dl), is_album=True)

    assert result.added == ["Two"]
    assert result.failed_ids == ["youtube t1"]
    assert len(result.errors) == 1 and "One" in result.errors[0] and "Unsupported audio file" in result.errors[0]
    assert (dl / "Main" / "LP" / "02 - Two.m4a").exists()
    assert not (dl / "Main" / "LP" / "01 - One.m4a").exists()


def test_finalize_failed_copy_leaves_no_partial_file(tmp_path):
    staging = tmp_path / "stage"
    staging.mkdir()
    dl = tmp_path / "dl"
    _stage(staging, "t1", {"id": "t1", "title": "Song", "artists": ["A"]})

    def broken_copy(src, dst, *a, **kw):
        with open(dst, "wb") as f:
            f.write(b"half")
        raise OSError(5, "Input/output error")

    with patch("app.services.ytdlp_audio._write_audio_tags"), \
            patch("app.services.ytdlp_audio.shutil.copyfile", side_effect=broken_copy):
        result = _finalize_downloads(_collect_staged_downloads(str(staging)), str(dl), is_album=False)

    assert result.added == [] and result.failed_ids == ["youtube t1"]
    singles = dl / "A" / "Singles"
    assert not singles.exists() or list(singles.iterdir()) == []


def test_forget_archived_removes_only_failed_ids(tmp_path):
    archive = tmp_path / "archive-audio.txt"
    archive.write_text("youtube aaa\nyoutube bbb\nyoutube ccc\n", encoding="utf-8")
    ytdlp_audio._forget_archived(str(archive), ["youtube bbb"])
    assert archive.read_text(encoding="utf-8") == "youtube aaa\nyoutube ccc\n"


def test_forget_archived_missing_file_is_noop(tmp_path):
    ytdlp_audio._forget_archived(str(tmp_path / "nope.txt"), ["youtube bbb"])


@pytest.mark.asyncio
async def test_run_audio_download_finalize_failure_scans_and_frees_archive(pipeline, tmp_path):
    arch_dir = tmp_path / "arch"
    arch_dir.mkdir()
    (arch_dir / "archive-audio.txt").write_text("youtube t1\nyoutube t2\n", encoding="utf-8")
    pipeline["monkeypatch"].setattr(ytdlp_audio.settings, "ytdlp_archive_path", str(arch_dir))

    def write_tags(path, tags):
        if tags.title == "One":
            raise RuntimeError("Unsupported audio file")
    pipeline["monkeypatch"].setattr(ytdlp_audio, "_write_audio_tags", write_tags)

    def stage(s):
        _stage(s, "t1", {"id": "t1", "extractor_key": "Youtube", "track": "One", "artists": ["Main"], "album": "LP", "playlist_index": 1})
        _stage(s, "t2", {"id": "t2", "extractor_key": "Youtube", "track": "Two", "artists": ["Main"], "album": "LP", "playlist_index": 2})
    _fake_ytdlp(pipeline, 0, stage=stage)

    await ytdlp_audio.run_audio_download("https://music.youtube.com/playlist?list=OLAK5uy_x", True)

    msg = pipeline["broadcast"].await_args.args[0]
    assert msg["status"] == "success" and msg["added"] == 1
    assert any("Unsupported audio file" in e for e in msg["errors"])
    pipeline["scan"].assert_awaited_once()
    assert (arch_dir / "archive-audio.txt").read_text(encoding="utf-8") == "youtube t2\n"
    assert not pipeline["staging"].exists()


@pytest.mark.asyncio
async def test_run_audio_download_all_tracks_fail_finalize_is_error(pipeline):
    def write_tags(path, tags):
        raise RuntimeError("Unsupported audio file")
    pipeline["monkeypatch"].setattr(ytdlp_audio, "_write_audio_tags", write_tags)
    _fake_ytdlp(pipeline, 0, stage=lambda s: _stage(s, "abc", {"id": "abc", "title": "Song", "artists": ["A"]}))

    await ytdlp_audio.run_audio_download("https://www.youtube.com/watch?v=abc", False)

    msg = pipeline["broadcast"].await_args.args[0]
    assert msg["status"] == "error" and "Unsupported audio file" in msg["message"]
    pipeline["scan"].assert_not_awaited()
