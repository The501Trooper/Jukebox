"""
In-memory rate limiter for unauthenticated (Guest) queue additions.

Tracks enqueue timestamps per client IP. Resets on server restart,
which is acceptable for a home jukebox.
"""
import time
from collections import defaultdict

from fastapi import HTTPException, Request
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models import AppConfig

_WINDOW_SECONDS = 3600
_DEFAULT_LIMIT = 3

# IP → list of epoch timestamps within the current window
_guest_queue_counts: dict[str, list[float]] = defaultdict(list)


async def _get_limit(db: AsyncSession) -> int:
    row = (await db.execute(
        select(AppConfig).where(AppConfig.key == "guest_queue_limit_per_hour")
    )).scalar_one_or_none()
    if row:
        try:
            return int(row.value)
        except ValueError:
            pass
    return _DEFAULT_LIMIT


def _client_ip(request: Request) -> str:
    forwarded = request.headers.get("x-forwarded-for")
    if forwarded:
        return forwarded.split(",")[0].strip()
    return request.client.host if request.client else "unknown"


def _recent(ip: str, now: float) -> list[float]:
    """This IP's enqueue timestamps still inside the window (prunes the rest)."""
    _guest_queue_counts[ip] = [t for t in _guest_queue_counts[ip] if now - t < _WINDOW_SECONDS]
    return _guest_queue_counts[ip]


async def guest_queue_allowance(request: Request, db: AsyncSession) -> tuple[int, int]:
    """(limit, remaining) for this IP, without using up a slot."""
    limit = await _get_limit(db)
    used = len(_recent(_client_ip(request), time.monotonic()))
    return limit, max(0, limit - used)


async def check_guest_queue_limit(request: Request, db: AsyncSession) -> None:
    """Raise 429 if this IP has exceeded the hourly Guest queue limit."""
    now = time.monotonic()
    ip = _client_ip(request)
    _recent(ip, now)

    limit = await _get_limit(db)
    if len(_guest_queue_counts[ip]) >= limit:
        raise HTTPException(
            status_code=429,
            detail=f"Queue limit reached ({limit} per hour) — sign in to add more",
        )

    _guest_queue_counts[ip].append(now)
