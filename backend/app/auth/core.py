"""
JWT creation/decoding and PIN hashing utilities.

The secret key is read from JUKEBOX_SECRET_KEY. If blank, a random key is
generated on first startup and stored in app_config so it survives restarts.
"""
import secrets
import logging
from datetime import datetime, timedelta, timezone

import bcrypt
from jose import jwt

logger = logging.getLogger(__name__)

ALGORITHM = "HS256"
TOKEN_EXPIRE_DAYS = 7

# Resolved at startup via get_or_create_secret_key()
_secret_key: str = ""


def hash_pin(pin: str) -> str:
    return bcrypt.hashpw(pin.encode(), bcrypt.gensalt()).decode()


def verify_pin(pin: str, pin_hash: str) -> bool:
    return bcrypt.checkpw(pin.encode(), pin_hash.encode())


def create_token(user_id: int, role: str) -> str:
    expire = datetime.now(timezone.utc) + timedelta(days=TOKEN_EXPIRE_DAYS)
    return jwt.encode(
        {"sub": str(user_id), "role": role, "exp": expire},
        _secret_key,
        algorithm=ALGORITHM,
    )


def decode_token(token: str) -> dict:
    """Raises JWTError on invalid or expired token."""
    return jwt.decode(token, _secret_key, algorithms=[ALGORITHM])


async def get_or_create_secret_key() -> str:
    """Load secret from app_config, generating and persisting one if absent."""
    from app.config import settings
    from app.db.models import AppConfig
    from app.db.session import AsyncSessionLocal
    from sqlalchemy import select

    global _secret_key

    if settings.secret_key:
        _secret_key = settings.secret_key
        return _secret_key

    async with AsyncSessionLocal() as session:
        row = (await session.execute(
            select(AppConfig).where(AppConfig.key == "jwt_secret_key")
        )).scalar_one_or_none()

        if row:
            _secret_key = row.value
        else:
            _secret_key = secrets.token_hex(32)
            session.add(AppConfig(key="jwt_secret_key", value=_secret_key))
            await session.commit()
            logger.info("Generated new JWT secret key and stored in app_config")

    return _secret_key
