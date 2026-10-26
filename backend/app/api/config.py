import mimetypes
import os

from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import FileResponse
from pydantic import BaseModel
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.admin import _get_config_value
from app.auth.dependencies import get_optional_user
from app.config import settings
from app.db.models import User, UserRole
from app.db.session import get_db

router = APIRouter(prefix="/api", tags=["config"])


class PublicConfigResponse(BaseModel):
    jukebox_name: str


@router.get("/config", response_model=PublicConfigResponse)
async def get_public_config(db: AsyncSession = Depends(get_db)):
    return PublicConfigResponse(jukebox_name=await _get_config_value(db, "jukebox_name"))


class ConnectInfoResponse(BaseModel):
    jukebox_name: str
    wifi_network_name: str
    guest_address: str


@router.get("/connect-info", response_model=ConnectInfoResponse)
async def get_connect_info(
    db: AsyncSession = Depends(get_db),
    user: User | None = Depends(get_optional_user),
):
    """Guest onboarding info for the "Join from your phone" panel.

    Restricted to Admins and the built-in kiosk account (Advanced role, so it
    can't read /api/admin/config).
    """
    if user is None or not (user.role == UserRole.admin or user.username == "kiosk"):
        raise HTTPException(status_code=403, detail="Insufficient permissions")
    return ConnectInfoResponse(
        jukebox_name=await _get_config_value(db, "jukebox_name"),
        wifi_network_name=await _get_config_value(db, "wifi_network_name"),
        guest_address=await _get_config_value(db, "guest_address"),
    )


@router.get("/config/default-cover")
async def get_public_default_cover(db: AsyncSession = Depends(get_db)):
    filename = await _get_config_value(db, "default_cover_art")
    if not filename:
        raise HTTPException(status_code=404, detail="No default cover art set")
    full_path = os.path.join(settings.covers_dir, filename)
    if not os.path.exists(full_path):
        raise HTTPException(status_code=404, detail="Default cover art file not found")
    mime, _ = mimetypes.guess_type(full_path)
    return FileResponse(full_path, media_type=mime or "image/jpeg")
