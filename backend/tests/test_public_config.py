import pytest
from httpx import AsyncClient


@pytest.mark.asyncio
async def test_public_config_returns_default(client: AsyncClient):
    """GET /api/config needs no auth and returns default name."""
    resp = await client.get("/api/config")
    assert resp.status_code == 200
    data = resp.json()
    assert data["jukebox_name"] == "Jukebox"


@pytest.mark.asyncio
async def test_public_config_reflects_admin_update(admin_client: AsyncClient, client: AsyncClient):
    """After admin PATCH, public endpoint returns new name without auth."""
    await admin_client.patch(
        "/api/admin/config",
        json={"jukebox_name": "My Jukebox"},
    )
    resp = await client.get("/api/config")
    assert resp.status_code == 200
    assert resp.json()["jukebox_name"] == "My Jukebox"


@pytest.mark.asyncio
async def test_admin_config_includes_jukebox_name(admin_client: AsyncClient):
    """GET /api/admin/config returns jukebox_name field."""
    resp = await admin_client.get("/api/admin/config")
    assert resp.status_code == 200
    assert "jukebox_name" in resp.json()
    assert resp.json()["jukebox_name"] == "Jukebox"


@pytest.mark.asyncio
async def test_admin_config_rejects_empty_jukebox_name(admin_client: AsyncClient):
    """PATCH /api/admin/config with empty jukebox_name should return 422."""
    resp = await admin_client.patch("/api/admin/config", json={"jukebox_name": "   "})
    assert resp.status_code == 422


@pytest.mark.asyncio
async def test_public_config_includes_player_up_next_default(client: AsyncClient):
    """The /player Up Next card duration is public (the Player may be a guest)."""
    resp = await client.get("/api/config")
    assert resp.json()["player_up_next_seconds"] == 10


@pytest.mark.asyncio
async def test_player_up_next_seconds_update(admin_client: AsyncClient, client: AsyncClient):
    resp = await admin_client.patch("/api/admin/config", json={"player_up_next_seconds": 0})
    assert resp.status_code == 204
    assert (await admin_client.get("/api/admin/config")).json()["player_up_next_seconds"] == 0
    assert (await client.get("/api/config")).json()["player_up_next_seconds"] == 0


@pytest.mark.asyncio
@pytest.mark.parametrize("value", [-1, 31])
async def test_player_up_next_seconds_out_of_range(admin_client: AsyncClient, value: int):
    resp = await admin_client.patch("/api/admin/config", json={"player_up_next_seconds": value})
    assert resp.status_code == 422


@pytest.mark.asyncio
async def test_public_default_cover_falls_back_to_placeholder(client: AsyncClient):
    """With no admin-uploaded image, a bundled placeholder is served instead of a 404."""
    resp = await client.get("/api/config/default-cover")
    assert resp.status_code == 200
    assert resp.headers["content-type"].startswith("image/svg+xml")
    assert b"<svg" in resp.content


@pytest.mark.asyncio
async def test_player_name_defaults_blank_and_updates(admin_client: AsyncClient, client: AsyncClient):
    """Blank means "use the jukebox name" (decided client-side)."""
    assert (await client.get("/api/config")).json()["player_name"] == ""
    resp = await admin_client.patch("/api/admin/config", json={"player_name": "  Living Room TV  "})
    assert resp.status_code == 204
    assert (await admin_client.get("/api/admin/config")).json()["player_name"] == "Living Room TV"
    assert (await client.get("/api/config")).json()["player_name"] == "Living Room TV"


@pytest.mark.asyncio
async def test_player_name_too_long(admin_client: AsyncClient):
    resp = await admin_client.patch("/api/admin/config", json={"player_name": "x" * 41})
    assert resp.status_code == 422


@pytest.mark.asyncio
async def test_kiosk_video_preview_defaults_on(client: AsyncClient):
    assert (await client.get("/api/config")).json()["kiosk_video_preview"] is True


@pytest.mark.asyncio
async def test_kiosk_video_preview_admin_toggle(admin_client: AsyncClient, client: AsyncClient):
    resp = await admin_client.patch("/api/admin/config", json={"kiosk_video_preview": False})
    assert resp.status_code == 204
    assert (await admin_client.get("/api/admin/config")).json()["kiosk_video_preview"] is False
    # The kiosk (no admin rights) reads it from the public config
    assert (await client.get("/api/config")).json()["kiosk_video_preview"] is False
