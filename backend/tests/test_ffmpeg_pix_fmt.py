"""
The HLS stream must always be 4:2:0 H.264 (High profile at most).

Cover art JPEGs are often yuvj444p, and libx264 keeps the input's chroma
format unless told otherwise — producing "High 4:4:4 Predictive", which
hardware decoders (TVs, phones) can't play: the stream fails and the track
is silent. Same risk for 10-bit video sources (High 10). Runs the real
commands from `_build_cmd` against tiny generated inputs.
"""
import json
import shutil
import subprocess

import pytest

from app.services import ffmpeg_player as ffmpeg_player_module
from app.services.ffmpeg_player import FFmpegPlayer

needs_ffmpeg = pytest.mark.skipif(
    not (shutil.which("ffmpeg") and shutil.which("ffprobe")),
    reason="ffmpeg/ffprobe not available",
)


def _run(args: list[str]) -> None:
    subprocess.run(args, check=True, capture_output=True)


def _first_segment_video(hls_dir) -> dict:
    seg = sorted(hls_dir.glob("stream*.ts"))[0]
    out = subprocess.run(
        ["ffprobe", "-v", "error", "-select_streams", "v:0",
         "-show_entries", "stream=pix_fmt,profile", "-of", "json", str(seg)],
        check=True, capture_output=True, text=True,
    )
    return json.loads(out.stdout)["streams"][0]


@pytest.fixture
def player(tmp_path, monkeypatch):
    hls = tmp_path / "hls"
    hls.mkdir()
    monkeypatch.setattr(ffmpeg_player_module.settings, "hls_dir", str(hls))
    return FFmpegPlayer()


@needs_ffmpeg
def test_444_cover_art_encodes_as_420(player, tmp_path):
    cover = tmp_path / "cover.jpg"
    audio = tmp_path / "track.flac"
    _run(["ffmpeg", "-y", "-f", "lavfi", "-i", "testsrc=s=320x320:d=1",
          "-frames:v", "1", "-pix_fmt", "yuvj444p", str(cover)])
    _run(["ffmpeg", "-y", "-f", "lavfi", "-i", "sine=f=440:d=1", str(audio)])

    _run(player._build_cmd(str(audio), "AUDIO", str(cover)))

    v = _first_segment_video(tmp_path / "hls")
    # yuvj420p = 4:2:0 tagged full-range (JPEG); what ordinary 4:2:0 covers
    # have always produced, and fine for every decoder.
    assert v["pix_fmt"] in ("yuv420p", "yuvj420p")
    assert v["profile"] == "High"


@needs_ffmpeg
def test_444_video_source_encodes_as_420(player, tmp_path):
    video = tmp_path / "clip.mkv"
    _run(["ffmpeg", "-y", "-f", "lavfi", "-i", "testsrc=s=320x240:d=1",
          "-f", "lavfi", "-i", "sine=f=440:d=1",
          "-c:v", "libx264", "-pix_fmt", "yuv444p", "-c:a", "aac", str(video)])

    _run(player._build_cmd(str(video), "VIDEO", None))

    v = _first_segment_video(tmp_path / "hls")
    assert v["pix_fmt"] == "yuv420p"
    assert v["profile"] == "High"
