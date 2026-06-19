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
