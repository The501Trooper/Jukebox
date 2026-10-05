import pytest
from httpx import AsyncClient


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
