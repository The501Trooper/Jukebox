import pytest
from httpx import AsyncClient

from app.api.admin import _sanitize_youtube_audio_url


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


def test_audio_url_passes_through_non_youtube():
    assert _sanitize_youtube_audio_url("https://example.com/a.mp3") == ("https://example.com/a.mp3", False)
