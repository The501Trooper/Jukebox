import pytest
from httpx import AsyncClient

from app.api.admin import _sanitize_youtube_url
from app.services.ytdlp_service import (
    _build_ytdlp_cmd,
    _find_downloaded_file,
    _render_path_template,
    _sanitize_for_path,
)


# ---------------------------------------------------------------------------
# Admin config — new fields
# ---------------------------------------------------------------------------

@pytest.mark.asyncio
async def test_admin_config_includes_ytdlp_defaults(admin_client: AsyncClient):
    resp = await admin_client.get("/api/admin/config")
    assert resp.status_code == 200
    data = resp.json()
    assert data["ytdlp_preferred_format"] == "mkv"
    assert data["ytdlp_path_template"] == "{artist}/{artist} - {title}"


@pytest.mark.asyncio
async def test_admin_config_updates_ytdlp_format(admin_client: AsyncClient):
    resp = await admin_client.patch("/api/admin/config", json={"ytdlp_preferred_format": "mp4"})
    assert resp.status_code == 204
    resp = await admin_client.get("/api/admin/config")
    assert resp.json()["ytdlp_preferred_format"] == "mp4"


@pytest.mark.asyncio
async def test_admin_config_rejects_invalid_ytdlp_format(admin_client: AsyncClient):
    resp = await admin_client.patch("/api/admin/config", json={"ytdlp_preferred_format": "flv"})
    assert resp.status_code == 422


@pytest.mark.asyncio
async def test_admin_config_updates_ytdlp_path_template(admin_client: AsyncClient):
    resp = await admin_client.patch("/api/admin/config", json={"ytdlp_path_template": "{title}"})
    assert resp.status_code == 204
    resp = await admin_client.get("/api/admin/config")
    assert resp.json()["ytdlp_path_template"] == "{title}"


@pytest.mark.asyncio
async def test_admin_config_rejects_unknown_template_var(admin_client: AsyncClient):
    resp = await admin_client.patch("/api/admin/config", json={"ytdlp_path_template": "{artist}/{year}"})
    assert resp.status_code == 422


@pytest.mark.asyncio
async def test_admin_config_rejects_path_traversal_template(admin_client: AsyncClient):
    resp = await admin_client.patch("/api/admin/config", json={"ytdlp_path_template": "../{title}"})
    assert resp.status_code == 422


@pytest.mark.asyncio
async def test_admin_config_rejects_empty_template(admin_client: AsyncClient):
    resp = await admin_client.patch("/api/admin/config", json={"ytdlp_path_template": "   "})
    assert resp.status_code == 422


# ---------------------------------------------------------------------------
# URL sanitization
# ---------------------------------------------------------------------------

def test_sanitize_strips_playlist_param():
    url = _sanitize_youtube_url("https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=PLAbc123&index=3")
    assert url == "https://www.youtube.com/watch?v=dQw4w9WgXcQ"


def test_sanitize_handles_youtu_be_short_link():
    url = _sanitize_youtube_url("https://youtu.be/dQw4w9WgXcQ?si=AbCdEf")
    assert url == "https://www.youtube.com/watch?v=dQw4w9WgXcQ"


def test_sanitize_handles_shorts():
    url = _sanitize_youtube_url("https://www.youtube.com/shorts/dQw4w9WgXcQ")
    assert url == "https://www.youtube.com/watch?v=dQw4w9WgXcQ"


def test_sanitize_passes_through_non_youtube():
    url = _sanitize_youtube_url("https://vimeo.com/12345")
    assert url == "https://vimeo.com/12345"


def test_sanitize_rejects_pure_playlist():
    with pytest.raises(ValueError):
        _sanitize_youtube_url("https://www.youtube.com/playlist?list=PLAbc123")


@pytest.mark.asyncio
async def test_ytdlp_endpoint_rejects_playlist_url(admin_client: AsyncClient):
    resp = await admin_client.post(
        "/api/admin/ytdlp",
        json={"url": "https://www.youtube.com/playlist?list=PLAbc123", "artist": "A", "title": "T"},
    )
    assert resp.status_code == 422


# ---------------------------------------------------------------------------
# Path template rendering / sanitization
# ---------------------------------------------------------------------------

def test_sanitize_for_path_replaces_slash():
    assert _sanitize_for_path("AC/DC") == "AC_DC"


def test_render_path_template_default():
    assert _render_path_template("{artist}/{artist} - {title}", "The Beatles", "Hey Jude") == \
        "The Beatles/The Beatles - Hey Jude"


def test_render_path_template_title_only():
    assert _render_path_template("{title}", "Anyone", "Solo Track") == "Solo Track"


def test_build_ytdlp_cmd_uses_template_and_format(tmp_path):
    cmd = _build_ytdlp_cmd(
        "https://www.youtube.com/watch?v=abc",
        "The Beatles",
        "Hey Jude",
        str(tmp_path),
        path_template="{artist}/{artist} - {title}",
        preferred_format="mp4",
    )
    assert "--merge-output-format" in cmd
    merge_idx = cmd.index("--merge-output-format")
    assert cmd[merge_idx + 1] == "mp4/mkv/webm"
    assert "-o" in cmd
    output_idx = cmd.index("-o")
    assert cmd[output_idx + 1].endswith("The Beatles - Hey Jude.%(ext)s")


def test_find_downloaded_file_uses_subpath(tmp_path):
    subdir = tmp_path / "The Beatles"
    subdir.mkdir()
    target = subdir / "The Beatles - Hey Jude.mkv"
    target.write_text("fake video data")

    found = _find_downloaded_file(str(tmp_path), "The Beatles/The Beatles - Hey Jude")
    assert found == str(target)
