"""
FastAPI dependencies for authentication and role-based access control.

get_optional_user  — returns the authenticated User or None (Guest)
require_role(min)  — returns a dependency that raises 403 if role is too low
"""
from fastapi import Depends, HTTPException, Request
from sqlalchemy.ext.asyncio import AsyncSession

from app.auth.core import decode_token
from app.db.models import User
from app.db.session import get_db

ROLE_HIERARCHY = ["guest", "basic", "advanced", "admin"]


async def get_optional_user(
    request: Request,
    db: AsyncSession = Depends(get_db),
) -> User | None:
    token = request.cookies.get("jukebox_token")
    if not token:
        return None
    try:
        payload = decode_token(token)
        user_id = int(payload["sub"])
        user = await db.get(User, user_id)
        if user is None or not user.is_active:
            return None
        return user
    except Exception:
        return None


def require_role(minimum: str):
    """Factory: returns a FastAPI dependency that enforces a minimum role."""
    async def dep(user: User | None = Depends(get_optional_user)) -> User | None:
        role = user.role.value if user else "guest"
        if ROLE_HIERARCHY.index(role) < ROLE_HIERARCHY.index(minimum):
            raise HTTPException(status_code=403, detail="Insufficient permissions")
        return user
    return dep
