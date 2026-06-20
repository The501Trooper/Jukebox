import mimetypes
import os

from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import FileResponse
from pydantic import BaseModel
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.admin import _get_config_value
from app.config import settings
from app.db.session import get_db

router = APIRouter(prefix="/api", tags=["config"])


class PublicConfigResponse(BaseModel):
    jukebox_name: str


@router.get("/config", response_model=PublicConfigResponse)
async def get_public_config(db: AsyncSession = Depends(get_db)):
    return PublicConfigResponse(jukebox_name=await _get_config_value(db, "jukebox_name"))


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
