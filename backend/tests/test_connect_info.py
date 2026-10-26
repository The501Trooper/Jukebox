import pytest
import pytest_asyncio
from httpx import AsyncClient

from app.db.models import UserRole
from tests.conftest import _make_role_client


@pytest_asyncio.fixture(scope="function")
async def kiosk_client(db_engine):
    """Authenticated client for the built-in kiosk account (Advanced role)."""
    async for ac in _make_role_client(db_engine, "kiosk", UserRole.advanced):
        yield ac


@pytest.mark.asyncio
async def test_connect_info_defaults_for_admin(admin_client: AsyncClient):
    resp = await admin_client.get("/api/connect-info")
    assert resp.status_code == 200
    assert resp.json() == {
        "jukebox_name": "Jukebox",
        "wifi_network_name": "",
        "guest_address": "",
    }


@pytest.mark.asyncio
async def test_connect_info_allowed_for_kiosk(kiosk_client: AsyncClient):
    resp = await kiosk_client.get("/api/connect-info")
    assert resp.status_code == 200


@pytest.mark.asyncio
async def test_connect_info_forbidden_for_guest(client: AsyncClient):
    assert (await client.get("/api/connect-info")).status_code == 403


@pytest.mark.asyncio
async def test_connect_info_forbidden_for_basic(basic_client: AsyncClient):
    assert (await basic_client.get("/api/connect-info")).status_code == 403


@pytest.mark.asyncio
async def test_connect_info_forbidden_for_non_kiosk_advanced(advanced_client: AsyncClient):
    assert (await advanced_client.get("/api/connect-info")).status_code == 403


@pytest.mark.asyncio
async def test_connect_info_reflects_admin_update(admin_client: AsyncClient):
    resp = await admin_client.patch(
        "/api/admin/config",
        json={"wifi_network_name": "  HomeNet-5G ", "guest_address": "192.168.1.50"},
    )
    assert resp.status_code == 204

    data = (await admin_client.get("/api/connect-info")).json()
    assert data["wifi_network_name"] == "HomeNet-5G"
    assert data["guest_address"] == "192.168.1.50"

    cfg = (await admin_client.get("/api/admin/config")).json()
    assert cfg["wifi_network_name"] == "HomeNet-5G"
    assert cfg["guest_address"] == "192.168.1.50"


@pytest.mark.asyncio
@pytest.mark.parametrize("raw,expected", [
    ("http://192.168.1.50/", "192.168.1.50"),
    ("https://jukebox.lan:8080/player", "jukebox.lan:8080"),
    ("  192.168.1.50:80  ", "192.168.1.50:80"),
    ("", ""),
])
async def test_guest_address_is_normalized(admin_client: AsyncClient, raw, expected):
    resp = await admin_client.patch("/api/admin/config", json={"guest_address": raw})
    assert resp.status_code == 204
    data = (await admin_client.get("/api/connect-info")).json()
    assert data["guest_address"] == expected


@pytest.mark.asyncio
async def test_wifi_name_can_be_cleared(admin_client: AsyncClient):
    await admin_client.patch("/api/admin/config", json={"wifi_network_name": "HomeNet"})
    await admin_client.patch("/api/admin/config", json={"wifi_network_name": ""})
    data = (await admin_client.get("/api/connect-info")).json()
    assert data["wifi_network_name"] == ""


@pytest.mark.asyncio
async def test_guest_address_rejects_spaces(admin_client: AsyncClient):
    resp = await admin_client.patch("/api/admin/config", json={"guest_address": "my jukebox"})
    assert resp.status_code == 422
