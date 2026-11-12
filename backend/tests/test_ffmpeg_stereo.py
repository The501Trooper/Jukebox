"""
The HLS stream's audio must always be stereo.

AAC can't signal 5.1(side) in its ADTS header (channel_config=0), so browsers
reject the audio SourceBuffer: black screen, no sound. Runs the real commands
from `_build_cmd` against tiny generated inputs.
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


def _first_segment_audio(hls_dir) -> dict:
    seg = sorted(hls_dir.glob("stream*.ts"))[0]
    out = subprocess.run(
        ["ffprobe", "-v", "error", "-select_streams", "a:0",
         "-show_entries", "stream=channels,channel_layout", "-of", "json", str(seg)],
        check=True, capture_output=True, text=True,
    )
    return json.loads(out.stdout)["streams"][0]


@pytest.fixture
def player(tmp_path, monkeypatch):
    hls = tmp_path / "hls"
    hls.mkdir()
    monkeypatch.setattr(ffmpeg_player_module.settings, "hls_dir", str(hls))
    return FFmpegPlayer()


@pytest.fixture
def cover(tmp_path):
    path = tmp_path / "cover.jpg"
    _run(["ffmpeg", "-y", "-f", "lavfi", "-i", "testsrc=s=320x320:d=1", "-frames:v", "1", str(path)])
    return str(path)


SURROUND = ["-f", "lavfi", "-i", "anullsrc=cl=5.1(side):r=44100", "-t", "1", "-c:a", "ac3"]


@needs_ffmpeg
def test_surround_video_encodes_as_stereo(player, tmp_path):
    video = tmp_path / "clip.mkv"
    _run(["ffmpeg", "-y", "-f", "lavfi", "-i", "testsrc=s=320x240:d=1", *SURROUND, "-c:v", "libx264", str(video)])

    _run(player._build_cmd(str(video), "VIDEO", None))

    assert _first_segment_audio(tmp_path / "hls")["channels"] == 2


@needs_ffmpeg
def test_surround_audio_with_cover_encodes_as_stereo(player, tmp_path, cover):
    audio = tmp_path / "track.mka"
    _run(["ffmpeg", "-y", *SURROUND, str(audio)])

    _run(player._build_cmd(str(audio), "AUDIO", cover))

    assert _first_segment_audio(tmp_path / "hls")["channels"] == 2


@needs_ffmpeg
def test_surround_audio_without_cover_encodes_as_stereo(player, tmp_path):
    audio = tmp_path / "track.mka"
    _run(["ffmpeg", "-y", *SURROUND, str(audio)])

    _run(player._build_cmd(str(audio), "AUDIO", None))

    assert _first_segment_audio(tmp_path / "hls")["channels"] == 2


def test_holding_pause_is_false_once_a_resume_is_in_flight(player):
    # `paused` stays True until run_track() restarts FFmpeg. A client re-syncing
    # in that window must not be told playback is still paused.
    player._paused = True
    assert player.holding_pause is True

    player._restart_event.set()
    assert player.paused is True
    assert player.holding_pause is False
