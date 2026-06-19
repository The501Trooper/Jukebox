from fastapi import APIRouter, Depends
from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models import AppConfig
from app.db.session import get_db

router = APIRouter(prefix="/api", tags=["config"])

_DEFAULTS = {"jukebox_name": "Jukebox"}


class PublicConfigResponse(BaseModel):
    jukebox_name: str


async def _get(db: AsyncSession, key: str) -> str:
    row = (await db.execute(select(AppConfig).where(AppConfig.key == key))).scalar_one_or_none()
    return row.value if row else _DEFAULTS[key]


@router.get("/config", response_model=PublicConfigResponse)
async def get_public_config(db: AsyncSession = Depends(get_db)):
    return PublicConfigResponse(jukebox_name=await _get(db, "jukebox_name"))
