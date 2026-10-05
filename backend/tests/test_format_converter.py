import asyncio
import os
import shutil
import subprocess
from unittest.mock import AsyncMock

import pytest
from mutagen import File as MutagenFile

from app.db.models import Media, MediaFile, MediaRoot, MediaType
from app.services import format_converter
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
