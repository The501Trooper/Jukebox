from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_prefix="JUKEBOX_", env_file=".env", extra="ignore")

    db_path: str = "./jukebox.db"       # Used only when db_url is blank (SQLite default)
    db_url: str = ""                    # Full async DB URL — overrides db_path when set.
                                        # SQLite:     sqlite+aiosqlite:///./jukebox.db
                                        # PostgreSQL: postgresql+asyncpg://user:pass@host/db
    hls_dir: str = "/tmp/hls"
    covers_dir: str = "/tmp/covers"
    ffmpeg_bin: str = "ffmpeg"

    backup_path: str = "/data/backups"   # JUKEBOX_BACKUP_PATH

    media_browse_root: str = "/media"   # JUKEBOX_MEDIA_BROWSE_ROOT; root dir the Settings directory picker can browse

    # yt-dlp video downloader
    ytdlp_download_path: str = ""   # JUKEBOX_YTDLP_DOWNLOAD_PATH; defaults to first MEDIA_PATHS entry
    ytdlp_cookies_path: str = ""    # JUKEBOX_YTDLP_COOKIES_PATH; directory containing cookies.txt
    ytdlp_browser_profile: str = ""  # JUKEBOX_YTDLP_BROWSER_PROFILE; browser profile dir mounted into the container (for --cookies-from-browser)
    ytdlp_archive_path: str = ""    # JUKEBOX_YTDLP_ARCHIVE_PATH; directory containing archive.txt

    # Auth
    secret_key: str = ""          # Auto-generated and persisted in app_config if blank
    admin_username: str = ""      # Bootstrap admin on startup if set
    admin_pin: str = ""           # Bootstrap admin PIN (4–6 digits)


settings = Settings()


def get_async_db_url() -> str:
    """Return the async SQLAlchemy URL, building from db_path if db_url is not set."""
    if settings.db_url:
        return settings.db_url
    return f"sqlite+aiosqlite:///{settings.db_path}"


def get_sync_db_url() -> str:
    """Return the synchronous SQLAlchemy URL for Alembic migrations."""
    url = get_async_db_url()
    # Strip async-specific driver prefixes
    url = url.replace("sqlite+aiosqlite", "sqlite")
    url = url.replace("postgresql+asyncpg", "postgresql+psycopg2")
    url = url.replace("postgres+asyncpg", "postgresql+psycopg2")
    return url
