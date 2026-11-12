"""
MP3s with no Xing/Info/VBRI header get an exact length from their frame count.

Without the header, the length is estimated from the first frame's bitrate. For
a VBR file that starts quietly (a low-bitrate first frame) that's far too long:
Black Sabbath's "Technical Ecstasy" listed "Dirty Women" (7:15) at 46 minutes.
"""
import shutil
import subprocess

import pytest
from mutagen import File as MutagenFile

from app.services.scanner import _count_mp3_duration, _mp3_without_length_header

needs_ffmpeg = pytest.mark.skipif(
    not (shutil.which("ffmpeg") and shutil.which("ffprobe")),
    reason="ffmpeg/ffprobe not available",
)


def _vbr_mp3(path, xing: bool) -> None:
    # 3 s of silence, then 12 s of noise: the first frames are the smallest.
    subprocess.run(
        ["ffmpeg", "-y", "-filter_complex",
         "aevalsrc=0:d=3:s=44100[a];anoisesrc=d=12:r=44100[b];[a][b]concat=n=2:v=0:a=1",
         "-c:a", "libmp3lame", "-q:a", "2", "-write_xing", "1" if xing else "0", str(path)],
        check=True, capture_output=True,
    )


@needs_ffmpeg
def test_headerless_vbr_mp3_gets_its_real_length(tmp_path):
    path = tmp_path / "headerless.mp3"
    _vbr_mp3(path, xing=False)
    tags = MutagenFile(str(path))

    assert _mp3_without_length_header(tags)
    assert tags.info.length > 25  # the estimate this replaces
    assert _count_mp3_duration(str(path)) == pytest.approx(15.0, abs=0.1)


@needs_ffmpeg
def test_mp3_with_header_keeps_mutagen_length(tmp_path):
    path = tmp_path / "xing.mp3"
    _vbr_mp3(path, xing=True)

    assert not _mp3_without_length_header(MutagenFile(str(path)))


def test_non_mp3_is_not_checked():
    assert not _mp3_without_length_header(None)
