"""Shared AppConfig (key/value) read helper.

Split out of admin.py so queue_manager.py can read config values (e.g. the
bumper settings) without admin.py <-> queue_manager.py forming an import
cycle (admin.py already imports queue_manager for scan/config triggers).
"""
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models import AppConfig

_CONFIG_DEFAULTS = {
    "guest_queue_limit_per_hour": "3",
    "jukebox_name": "Jukebox",
    "default_cover_art": "",
    "bumpers_enabled": "false",
    "bumper_interval_songs": "5",
    "ytdlp_preferred_format": "mkv",
    "ytdlp_path_template": "{artist}/{artist} - {title}",
    "ytdlp_audio_format": "m4a",
    "ytdlp_cookies_browser": "",
    "wifi_network_name": "",
    "guest_address": "",
    "player_up_next_seconds": "10",
    # Kiosk shows the playing video (muted) in its Now Playing card
    "kiosk_video_preview": "true",
    "player_name": "",
}

_CONFIG_KEYS = set(_CONFIG_DEFAULTS.keys())


async def get_config_value(db: AsyncSession, key: str) -> str:
    row = (await db.execute(select(AppConfig).where(AppConfig.key == key))).scalar_one_or_none()
    return row.value if row else _CONFIG_DEFAULTS[key]
