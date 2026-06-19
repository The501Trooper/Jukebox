from fastapi import APIRouter, Depends
from pydantic import BaseModel
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.admin import _get_config_value
from app.db.session import get_db

router = APIRouter(prefix="/api", tags=["config"])


class PublicConfigResponse(BaseModel):
    jukebox_name: str


@router.get("/config", response_model=PublicConfigResponse)
async def get_public_config(db: AsyncSession = Depends(get_db)):
    return PublicConfigResponse(jukebox_name=await _get_config_value(db, "jukebox_name"))
