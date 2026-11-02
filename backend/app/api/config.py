import mimetypes
import os

from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import FileResponse, Response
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
    player_up_next_seconds: int
    player_name: str
    kiosk_video_preview: bool


@router.get("/config", response_model=PublicConfigResponse)
async def get_public_config(db: AsyncSession = Depends(get_db)):
    return PublicConfigResponse(
        jukebox_name=await _get_config_value(db, "jukebox_name"),
        player_up_next_seconds=int(await _get_config_value(db, "player_up_next_seconds")),
        player_name=await _get_config_value(db, "player_name"),
        kiosk_video_preview=(await _get_config_value(db, "kiosk_video_preview")) == "true",
    )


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


# Neutral vinyl placeholder for when no admin image is set — the empty
# /player and the kiosk idle screen always need *something* to show. Inline
# rather than a package data file so it survives `pip install .`.
_PLACEHOLDER_COVER_SVG = """<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">
<rect width="512" height="512" fill="#1c1c1e"/>
<g fill="none" stroke="#ffffff">
<circle cx="256" cy="256" r="168" stroke-opacity=".22" stroke-width="3"/>
<circle cx="256" cy="256" r="128" stroke-opacity=".10" stroke-width="2"/>
<circle cx="256" cy="256" r="92" stroke-opacity=".10" stroke-width="2"/>
<circle cx="256" cy="256" r="44" stroke-opacity=".22" stroke-width="3"/>
</g>
<circle cx="256" cy="256" r="7" fill="#ffffff" fill-opacity=".35"/>
</svg>"""


@router.get("/config/default-cover")
async def get_public_default_cover(db: AsyncSession = Depends(get_db)):
    filename = await _get_config_value(db, "default_cover_art")
    full_path = os.path.join(settings.covers_dir, filename) if filename else None
    if not full_path or not os.path.exists(full_path):
        return Response(content=_PLACEHOLDER_COVER_SVG, media_type="image/svg+xml")
    mime, _ = mimetypes.guess_type(full_path)
    return FileResponse(full_path, media_type=mime or "image/jpeg")
