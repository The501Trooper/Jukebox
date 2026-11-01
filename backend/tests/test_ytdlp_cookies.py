"""yt-dlp cookie sources: --cookies-from-browser first, cookies.txt as fallback (#79)."""
import os
from unittest.mock import AsyncMock

import pytest
from httpx import AsyncClient

from app.services import app_config, ytdlp_audio, ytdlp_service
from app.services.ytdlp_service import _cookie_attempts

COOKIES_TXT = ["--cookies", os.path.join("/c", "cookies.txt")]


@pytest.fixture
def cookie_settings(monkeypatch):
    monkeypatch.setattr(ytdlp_service.settings, "ytdlp_cookies_path", "/c")
    monkeypatch.setattr(ytdlp_service.settings, "ytdlp_browser_profile", "")
    return monkeypatch


# ---------------------------------------------------------------------------
# Attempt order
# ---------------------------------------------------------------------------

def test_browser_first_then_cookies_txt(cookie_settings):
    assert _cookie_attempts("firefox") == [["--cookies-from-browser", "firefox"], COOKIES_TXT]


def test_browser_profile_path_is_appended(cookie_settings):
    cookie_settings.setattr(ytdlp_service.settings, "ytdlp_browser_profile", "/profiles/ff")
    assert _cookie_attempts("firefox")[0] == ["--cookies-from-browser", "firefox:/profiles/ff"]


def test_off_uses_cookies_txt_only(cookie_settings):
    assert _cookie_attempts("") == [COOKIES_TXT]


def test_no_cookie_sources_is_one_bare_attempt(cookie_settings):
    cookie_settings.setattr(ytdlp_service.settings, "ytdlp_cookies_path", "")
    assert _cookie_attempts("") == [[]]
    assert _cookie_attempts("firefox") == [["--cookies-from-browser", "firefox"]]


@pytest.mark.parametrize("browser", ["safari", "chrome", "edge"])
def test_unsupported_browser_is_ignored(cookie_settings, browser):
    # Chrome/Edge can't be decrypted in the container yet; a stale stored value falls back to cookies.txt
    assert _cookie_attempts(browser) == [COOKIES_TXT]


# ---------------------------------------------------------------------------
# Admin setting
# ---------------------------------------------------------------------------

@pytest.mark.asyncio
async def test_admin_config_cookies_browser_default_off(admin_client: AsyncClient):
    resp = await admin_client.get("/api/admin/config")
    assert resp.json()["ytdlp_cookies_browser"] == ""


@pytest.mark.asyncio
@pytest.mark.parametrize("browser", ["firefox", ""])
async def test_admin_config_sets_cookies_browser(admin_client: AsyncClient, browser):
    resp = await admin_client.patch("/api/admin/config", json={"ytdlp_cookies_browser": browser})
    assert resp.status_code == 204
    assert (await admin_client.get("/api/admin/config")).json()["ytdlp_cookies_browser"] == browser


@pytest.mark.asyncio
@pytest.mark.parametrize("browser", ["safari", "chrome", "edge"])
async def test_admin_config_rejects_unsupported_browser(admin_client: AsyncClient, browser):
    resp = await admin_client.patch("/api/admin/config", json={"ytdlp_cookies_browser": browser})
    assert resp.status_code == 422


# ---------------------------------------------------------------------------
# Fallback in the download runners
# ---------------------------------------------------------------------------

class _FakeSessionCtx:
    async def __aenter__(self):
        return object()

    async def __aexit__(self, *exc):
        return False


def _config(browser: str):
    values = {"ytdlp_cookies_browser": browser, "ytdlp_audio_format": "m4a",
              "ytdlp_path_template": "{artist}/{artist} - {title}", "ytdlp_preferred_format": "mkv"}
    return AsyncMock(side_effect=lambda session, key: values[key])


def _cookie_source(cmd: list[str]) -> str:
    for flag in ("--cookies-from-browser", "--cookies"):
        if flag in cmd:
            return f"{flag} {cmd[cmd.index(flag) + 1]}"
    return "none"


@pytest.mark.asyncio
async def test_audio_download_falls_back_to_cookies_txt(cookie_settings, tmp_path):
    m = cookie_settings
    staging = tmp_path / "stage"
    staging.mkdir()
    m.setattr(ytdlp_audio, "_resolve_download_path", lambda: str(tmp_path / "dl"))
    m.setattr(ytdlp_audio.tempfile, "mkdtemp", lambda **kw: str(staging))
    m.setattr(ytdlp_audio, "AsyncSessionLocal", lambda: _FakeSessionCtx())
    m.setattr(ytdlp_audio, "get_config_value", _config("firefox"))
    m.setattr(ytdlp_audio, "_write_audio_tags", lambda path, tags: None)
    m.setattr(ytdlp_audio, "_ensure_media_root", AsyncMock(return_value=object()))
    m.setattr(ytdlp_audio.scanner_service, "scan_root", AsyncMock())
    broadcast = AsyncMock()
    m.setattr(ytdlp_audio.manager, "broadcast", broadcast)

    tried = []

    async def run(cmd):
        tried.append(_cookie_source(cmd))
        if "--cookies-from-browser" in cmd:
            return 1, "", "ERROR: could not find firefox cookies database\n"
        (staging / "abc.m4a").write_bytes(b"audio")
        (staging / "abc.info.json").write_text('{"id": "abc", "title": "Song", "artists": ["A"]}')
        return 0, "", ""
    m.setattr(ytdlp_audio, "_run_ytdlp", run)

    await ytdlp_audio.run_audio_download("https://www.youtube.com/watch?v=abc", False)

    assert tried == ["--cookies-from-browser firefox", " ".join(COOKIES_TXT)]
    assert broadcast.await_args.args[0]["status"] == "success"


@pytest.mark.asyncio
async def test_audio_download_stops_after_browser_success(cookie_settings, tmp_path):
    m = cookie_settings
    staging = tmp_path / "stage"
    staging.mkdir()
    m.setattr(ytdlp_audio, "_resolve_download_path", lambda: str(tmp_path / "dl"))
    m.setattr(ytdlp_audio.tempfile, "mkdtemp", lambda **kw: str(staging))
    m.setattr(ytdlp_audio, "AsyncSessionLocal", lambda: _FakeSessionCtx())
    m.setattr(ytdlp_audio, "get_config_value", _config("firefox"))
    m.setattr(ytdlp_audio, "_write_audio_tags", lambda path, tags: None)
    m.setattr(ytdlp_audio, "_ensure_media_root", AsyncMock(return_value=object()))
    m.setattr(ytdlp_audio.scanner_service, "scan_root", AsyncMock())
    m.setattr(ytdlp_audio.manager, "broadcast", AsyncMock())

    tried = []

    async def run(cmd):
        tried.append(_cookie_source(cmd))
        (staging / "abc.m4a").write_bytes(b"audio")
        (staging / "abc.info.json").write_text('{"id": "abc", "title": "Song", "artists": ["A"]}')
        return 0, "", ""
    m.setattr(ytdlp_audio, "_run_ytdlp", run)

    await ytdlp_audio.run_audio_download("https://www.youtube.com/watch?v=abc", False)
    assert tried == ["--cookies-from-browser firefox"]


@pytest.mark.asyncio
async def test_video_download_falls_back_to_cookies_txt(cookie_settings, tmp_path):
    m = cookie_settings
    dl = tmp_path / "dl"
    m.setattr(ytdlp_service, "_resolve_download_path", lambda: str(dl))
    m.setattr(ytdlp_service, "AsyncSessionLocal", lambda: _FakeSessionCtx())
    m.setattr(app_config, "get_config_value", _config("firefox"))
    m.setattr(ytdlp_service, "_embed_metadata", AsyncMock())
    m.setattr(ytdlp_service, "_ensure_media_root", AsyncMock(return_value=object()))
    m.setattr(ytdlp_service.scanner_service, "scan_root", AsyncMock())
    broadcast = AsyncMock()
    m.setattr(ytdlp_service.manager, "broadcast", broadcast)

    tried = []

    async def run(cmd):
        tried.append(_cookie_source(cmd))
        if "--cookies-from-browser" in cmd:
            return 1, "ERROR: Sign in to confirm you're not a bot\n"
        out = dl / "A" / "A - T.mkv"
        out.parent.mkdir(parents=True, exist_ok=True)
        out.write_bytes(b"video")
        return 0, ""
    m.setattr(ytdlp_service, "_run_subprocess", run)

    await ytdlp_service.run_download("https://www.youtube.com/watch?v=abc", "A", "T")

    assert tried == ["--cookies-from-browser firefox", " ".join(COOKIES_TXT)]
    assert broadcast.await_args.args[0]["status"] == "success"
