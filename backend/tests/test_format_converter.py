import os

import pytest

from app.services import format_converter
from app.services.format_converter import (
    build_audio_cmd,
    build_remux_cmd,
    build_video_reencode_cmd,
    classify,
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
