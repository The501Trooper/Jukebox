from datetime import datetime, timezone

from fastapi import APIRouter, Depends, HTTPException, Response
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.core import create_token, hash_pin, verify_pin
from app.auth.dependencies import get_optional_user, require_role
from app.db.models import User, UserRole
from app.db.session import get_db

router = APIRouter(prefix="/api/auth", tags=["auth"])

_COOKIE_NAME = "jukebox_token"
_COOKIE_MAX_AGE = 7 * 24 * 3600  # 7 days


# ---------------------------------------------------------------------------
# Schemas
# ---------------------------------------------------------------------------

class LoginRequest(BaseModel):
    username: str
    pin: str = Field(..., min_length=4, max_length=6)


class UserResponse(BaseModel):
    id: int
    username: str
    first_name: str | None
    role: str
    is_active: bool
    last_login_at: datetime | None

    model_config = {"from_attributes": True}


class CreateUserRequest(BaseModel):
    username: str = Field(..., min_length=1, max_length=64)
    first_name: str | None = Field(default=None, max_length=64)
    pin: str = Field(..., min_length=4, max_length=6)
    role: UserRole


class RegisterRequest(BaseModel):
    username: str = Field(..., min_length=1, max_length=64)
    first_name: str = Field(..., min_length=1, max_length=64)
    pin: str = Field(..., min_length=4, max_length=6)
    confirm_pin: str = Field(..., min_length=4, max_length=6)


class UpdateUserRequest(BaseModel):
    pin: str | None = Field(default=None, min_length=4, max_length=6)
    first_name: str | None = Field(default=None, max_length=64)
    role: UserRole | None = None
    is_active: bool | None = None


class UpdateMeRequest(BaseModel):
    first_name: str | None = Field(default=None, max_length=64)
    pin: str | None = Field(default=None, min_length=4, max_length=6)
    current_pin: str | None = Field(default=None, min_length=4, max_length=6)


# ---------------------------------------------------------------------------
# Endpoints
# ---------------------------------------------------------------------------

@router.post("/login")
async def login(body: LoginRequest, response: Response, db: AsyncSession = Depends(get_db)):
    user = (await db.execute(
        select(User).where(User.username == body.username)
    )).scalar_one_or_none()

    if user is None or not user.is_active or not verify_pin(body.pin, user.pin_hash):
        raise HTTPException(status_code=401, detail="Invalid username or PIN")

    user.last_login_at = datetime.now(timezone.utc)
    await db.commit()

    token = create_token(user.id, user.role.value)
    response.set_cookie(
        key=_COOKIE_NAME,
        value=token,
        httponly=True,
        samesite="lax",
        max_age=_COOKIE_MAX_AGE,
    )
    return {"id": user.id, "username": user.username, "first_name": user.first_name, "role": user.role.value}


@router.post("/register")
async def register(body: RegisterRequest, response: Response, db: AsyncSession = Depends(get_db)):
    """Open self-registration — creates a Basic role account and logs in immediately."""
    if body.pin != body.confirm_pin:
        raise HTTPException(status_code=422, detail="PINs do not match")

    existing = (await db.execute(
        select(User).where(User.username == body.username)
    )).scalar_one_or_none()
    if existing:
        raise HTTPException(status_code=409, detail="Username already taken")

    user = User(
        username=body.username,
        first_name=body.first_name,
        pin_hash=hash_pin(body.pin),
        role=UserRole.basic,
        last_login_at=datetime.now(timezone.utc),
    )
    db.add(user)
    await db.commit()
    await db.refresh(user)

    token = create_token(user.id, user.role.value)
    response.set_cookie(
        key=_COOKIE_NAME,
        value=token,
        httponly=True,
        samesite="lax",
        max_age=_COOKIE_MAX_AGE,
    )
    return {"id": user.id, "username": user.username, "first_name": user.first_name, "role": user.role.value}


@router.post("/kiosk")
async def kiosk_login(response: Response, db: AsyncSession = Depends(get_db)):
    """One-click switch to the built-in kiosk account — no PIN required."""
    user = (await db.execute(
        select(User).where(User.username == "kiosk")
    )).scalar_one_or_none()

    if user is None or not user.is_active:
        raise HTTPException(status_code=503, detail="Kiosk account not available")

    token = create_token(user.id, user.role.value)
    response.set_cookie(
        key=_COOKIE_NAME,
        value=token,
        httponly=True,
        samesite="lax",
        max_age=_COOKIE_MAX_AGE,
    )
    return {"id": user.id, "username": user.username, "first_name": user.first_name, "role": user.role.value}


@router.post("/logout", status_code=204)
async def logout(response: Response):
    response.delete_cookie(key=_COOKIE_NAME)


@router.get("/me")
async def me(user: User | None = Depends(get_optional_user)):
    if user is None:
        return {"role": "guest"}
    return {"id": user.id, "username": user.username, "first_name": user.first_name, "role": user.role.value}


@router.patch("/me")
async def update_me(
    body: UpdateMeRequest,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_optional_user),
):
    if current_user is None:
        raise HTTPException(status_code=401, detail="Not authenticated")
    if body.pin is not None:
        if not body.current_pin or not verify_pin(body.current_pin, current_user.pin_hash):
            raise HTTPException(status_code=400, detail="Current PIN is incorrect")
        current_user.pin_hash = hash_pin(body.pin)
    if body.first_name is not None:
        current_user.first_name = body.first_name.strip() or None
    await db.commit()
    await db.refresh(current_user)
    return {"id": current_user.id, "username": current_user.username, "first_name": current_user.first_name, "role": current_user.role.value}


# ---------------------------------------------------------------------------
# User management (Admin only)
# ---------------------------------------------------------------------------

@router.get("/users", response_model=list[UserResponse])
async def list_users(
    db: AsyncSession = Depends(get_db),
    _: User = Depends(require_role("admin")),
):
    result = await db.execute(select(User).order_by(User.username.collate("NOCASE"), User.username))
    return result.scalars().all()


@router.post("/users", response_model=UserResponse, status_code=201)
async def create_user(
    body: CreateUserRequest,
    db: AsyncSession = Depends(get_db),
    _: User = Depends(require_role("admin")),
):
    existing = (await db.execute(
        select(User).where(User.username == body.username)
    )).scalar_one_or_none()
    if existing:
        raise HTTPException(status_code=409, detail="Username already taken")

    user = User(
        username=body.username,
        first_name=body.first_name,
        pin_hash=hash_pin(body.pin),
        role=body.role,
    )
    db.add(user)
    await db.commit()
    await db.refresh(user)
    return user


@router.patch("/users/{user_id}", response_model=UserResponse)
async def update_user(
    user_id: int,
    body: UpdateUserRequest,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(require_role("admin")),
):
    user = await db.get(User, user_id)
    if user is None:
        raise HTTPException(status_code=404, detail="User not found")

    if body.pin is not None:
        user.pin_hash = hash_pin(body.pin)
    if body.first_name is not None:
        user.first_name = body.first_name.strip() or None
    if body.role is not None:
        user.role = body.role
    if body.is_active is not None:
        user.is_active = body.is_active

    await db.commit()
    await db.refresh(user)
    return user


@router.delete("/users/{user_id}", status_code=204)
async def delete_user(
    user_id: int,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(require_role("admin")),
):
    if user_id == current_user.id:
        raise HTTPException(status_code=400, detail="Cannot delete your own account")
    user = await db.get(User, user_id)
    if user is None:
        raise HTTPException(status_code=404, detail="User not found")
    await db.delete(user)
    await db.commit()
