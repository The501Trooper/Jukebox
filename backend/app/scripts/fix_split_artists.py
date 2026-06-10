"""One-time repair for artists incorrectly split on a bare "/" in their name.

A previous version of the multi-artist scanner split any "/" in an artist tag,
which incorrectly turned "AC/DC" into separate "AC" and "DC" artists. This
script merges those back into a single, correctly-named artist.

Run from backend/:

    python -m app.scripts.fix_split_artists
"""

import asyncio
import logging

from app.db.session import AsyncSessionLocal
from app.services.scanner import repair_split_artists

logging.basicConfig(level=logging.INFO)

REPAIRS: list[tuple[list[str], str]] = [
    (["AC", "DC"], "AC/DC"),
]


async def main() -> None:
    async with AsyncSessionLocal() as session:
        await repair_split_artists(session, REPAIRS)
        await session.commit()


if __name__ == "__main__":
    asyncio.run(main())
