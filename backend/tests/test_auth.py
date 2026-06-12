"""
Tests for authentication, session, and user-management endpoints.
"""
import pytest

from app.auth import core as auth_core
from app.db.models import User, UserRole


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------

async def _create_user(db_session, username="alice", pin="1234", role=UserRole.basic,
                        first_name="Alice", is_active=True):
    user = User(
        username=username,
        first_name=first_name,
        pin_hash=auth_core.hash_pin(pin),
        role=role,
        is_active=is_active,
    )
    db_session.add(user)
    await db_session.commit()
    await db_session.refresh(user)
    return user


# ---------------------------------------------------------------------------
# POST /api/auth/login
# ---------------------------------------------------------------------------

@pytest.mark.asyncio
async def test_login_success(client, db_session):
    await _create_user(db_session, username="alice", pin="1234")

    r = await client.post("/api/auth/login", json={"username": "alice", "pin": "1234"})
    assert r.status_code == 200
    body = r.json()
    assert body["username"] == "alice"
    assert body["role"] == "basic"
    assert "jukebox_token" in r.cookies


@pytest.mark.asyncio
async def test_login_wrong_pin(client, db_session):
    await _create_user(db_session, username="alice", pin="1234")

    r = await client.post("/api/auth/login", json={"username": "alice", "pin": "9999"})
    assert r.status_code == 401


@pytest.mark.asyncio
async def test_login_unknown_user(client):
    r = await client.post("/api/auth/login", json={"username": "nobody", "pin": "1234"})
    assert r.status_code == 401


@pytest.mark.asyncio
async def test_login_inactive_user(client, db_session):
    await _create_user(db_session, username="alice", pin="1234", is_active=False)

    r = await client.post("/api/auth/login", json={"username": "alice", "pin": "1234"})
    assert r.status_code == 401


# ---------------------------------------------------------------------------
# POST /api/auth/register
# ---------------------------------------------------------------------------

@pytest.mark.asyncio
async def test_register_success(client):
    r = await client.post("/api/auth/register", json={
        "username": "newuser", "first_name": "New", "pin": "1234", "confirm_pin": "1234",
    })
    assert r.status_code == 200
    body = r.json()
    assert body["username"] == "newuser"
    assert body["role"] == "basic"
    assert "jukebox_token" in r.cookies


@pytest.mark.asyncio
async def test_register_duplicate_username(client, db_session):
    await _create_user(db_session, username="alice", pin="1234")

    r = await client.post("/api/auth/register", json={
        "username": "alice", "first_name": "Other", "pin": "1234", "confirm_pin": "1234",
    })
    assert r.status_code == 409


@pytest.mark.asyncio
async def test_register_pin_mismatch(client):
    r = await client.post("/api/auth/register", json={
        "username": "newuser", "first_name": "New", "pin": "1234", "confirm_pin": "4321",
    })
    assert r.status_code == 422


# ---------------------------------------------------------------------------
# POST /api/auth/kiosk
# ---------------------------------------------------------------------------

@pytest.mark.asyncio
async def test_kiosk_login_no_kiosk_user(client):
    r = await client.post("/api/auth/kiosk")
    assert r.status_code == 503


@pytest.mark.asyncio
async def test_kiosk_login_success(client, db_session):
    await _create_user(db_session, username="kiosk", pin="0000", role=UserRole.advanced, first_name="Jukebox")

    r = await client.post("/api/auth/kiosk")
    assert r.status_code == 200
    body = r.json()
    assert body["username"] == "kiosk"
    assert "jukebox_token" in r.cookies


# ---------------------------------------------------------------------------
# POST /api/auth/logout
# ---------------------------------------------------------------------------

@pytest.mark.asyncio
async def test_logout_clears_cookie(client, db_session):
    await _create_user(db_session, username="alice", pin="1234")
    await client.post("/api/auth/login", json={"username": "alice", "pin": "1234"})
    assert "jukebox_token" in client.cookies

    r = await client.post("/api/auth/logout")
    assert r.status_code == 204
    assert "jukebox_token" not in client.cookies


# ---------------------------------------------------------------------------
# GET /api/auth/me
# ---------------------------------------------------------------------------

@pytest.mark.asyncio
async def test_me_guest(client):
    r = await client.get("/api/auth/me")
    assert r.status_code == 200
    assert r.json() == {"role": "guest"}


@pytest.mark.asyncio
async def test_me_authenticated(client, db_session):
    await _create_user(db_session, username="alice", pin="1234", first_name="Alice")
    await client.post("/api/auth/login", json={"username": "alice", "pin": "1234"})

    r = await client.get("/api/auth/me")
    assert r.status_code == 200
    body = r.json()
    assert body["username"] == "alice"
    assert body["first_name"] == "Alice"
    assert body["role"] == "basic"


# ---------------------------------------------------------------------------
# PATCH /api/auth/me
# ---------------------------------------------------------------------------

@pytest.mark.asyncio
async def test_update_me_first_name(client, db_session):
    await _create_user(db_session, username="alice", pin="1234", first_name="Alice")
    await client.post("/api/auth/login", json={"username": "alice", "pin": "1234"})

    r = await client.patch("/api/auth/me", json={"first_name": "Alicia"})
    assert r.status_code == 200
    assert r.json()["first_name"] == "Alicia"


@pytest.mark.asyncio
async def test_update_me_pin_correct_current(client, db_session):
    await _create_user(db_session, username="alice", pin="1234")
    await client.post("/api/auth/login", json={"username": "alice", "pin": "1234"})

    r = await client.patch("/api/auth/me", json={"pin": "5678", "current_pin": "1234"})
    assert r.status_code == 200

    # New PIN should work for login
    await client.post("/api/auth/logout")
    r2 = await client.post("/api/auth/login", json={"username": "alice", "pin": "5678"})
    assert r2.status_code == 200


@pytest.mark.asyncio
async def test_update_me_pin_wrong_current(client, db_session):
    await _create_user(db_session, username="alice", pin="1234")
    await client.post("/api/auth/login", json={"username": "alice", "pin": "1234"})

    r = await client.patch("/api/auth/me", json={"pin": "5678", "current_pin": "0000"})
    assert r.status_code == 400


@pytest.mark.asyncio
async def test_update_me_unauthenticated(client):
    r = await client.patch("/api/auth/me", json={"first_name": "Nope"})
    assert r.status_code == 401


# ---------------------------------------------------------------------------
# Admin-only user management
# ---------------------------------------------------------------------------

@pytest.mark.asyncio
async def test_list_users_requires_admin(basic_client):
    r = await basic_client.get("/api/auth/users")
    assert r.status_code == 403


@pytest.mark.asyncio
async def test_list_users_as_admin(admin_client, db_session):
    await _create_user(db_session, username="alice", pin="1234")

    r = await admin_client.get("/api/auth/users")
    assert r.status_code == 200
    usernames = [u["username"] for u in r.json()]
    assert "alice" in usernames
    assert "testadmin" in usernames


@pytest.mark.asyncio
async def test_create_user_as_admin(admin_client):
    r = await admin_client.post("/api/auth/users", json={
        "username": "bob", "first_name": "Bob", "pin": "1234", "role": "advanced",
    })
    assert r.status_code == 201
    body = r.json()
    assert body["username"] == "bob"
    assert body["role"] == "advanced"


@pytest.mark.asyncio
async def test_create_user_duplicate_username(admin_client, db_session):
    await _create_user(db_session, username="alice", pin="1234")

    r = await admin_client.post("/api/auth/users", json={
        "username": "alice", "first_name": "Dup", "pin": "1234", "role": "basic",
    })
    assert r.status_code == 409


@pytest.mark.asyncio
async def test_create_user_requires_admin(basic_client):
    r = await basic_client.post("/api/auth/users", json={
        "username": "bob", "first_name": "Bob", "pin": "1234", "role": "basic",
    })
    assert r.status_code == 403


@pytest.mark.asyncio
async def test_update_user_as_admin(admin_client, db_session):
    user = await _create_user(db_session, username="alice", pin="1234", role=UserRole.basic)

    r = await admin_client.patch(f"/api/auth/users/{user.id}", json={
        "role": "advanced", "is_active": False, "first_name": "Updated",
    })
    assert r.status_code == 200
    body = r.json()
    assert body["role"] == "advanced"
    assert body["is_active"] is False
    assert body["first_name"] == "Updated"


@pytest.mark.asyncio
async def test_update_user_not_found(admin_client):
    r = await admin_client.patch("/api/auth/users/9999", json={"first_name": "Nope"})
    assert r.status_code == 404


@pytest.mark.asyncio
async def test_delete_user_as_admin(admin_client, db_session):
    user = await _create_user(db_session, username="alice", pin="1234")

    r = await admin_client.delete(f"/api/auth/users/{user.id}")
    assert r.status_code == 204

    list_r = await admin_client.get("/api/auth/users")
    usernames = [u["username"] for u in list_r.json()]
    assert "alice" not in usernames


@pytest.mark.asyncio
async def test_delete_user_not_found(admin_client):
    r = await admin_client.delete("/api/auth/users/9999")
    assert r.status_code == 404


@pytest.mark.asyncio
async def test_cannot_delete_own_account(admin_client):
    # admin_client's own user is "testadmin" — fetch its id from /me
    me = await admin_client.get("/api/auth/me")
    own_id = me.json()["id"]

    r = await admin_client.delete(f"/api/auth/users/{own_id}")
    assert r.status_code == 400
