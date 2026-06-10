"""One-time reset for the media library after the album-artist scanner change.

The scanner now attributes media.artist_id / albums.artist_id from the
albumartist tag (falling back to artist), instead of the other way around.
Existing rows were attributed under the old priority, so this script wipes
all derived library tables and triggers a full rescan from disk.

media_roots rows are left intact.

Run from backend/:

    python -m app.scripts.reset_library
"""

import asyncio
import logging

from sqlalchemy import delete, text

from app.db.models import Album, Artist, Media, MediaFile, PlayHistory, QueueItem
from app.db.session import AsyncSessionLocal
from app.services.scanner import scan_all

logging.basicConfig(level=logging.INFO)


async def main() -> None:
    async with AsyncSessionLocal() as session:
        await session.execute(text("DELETE FROM media_fts"))
        await session.execute(delete(PlayHistory))
        await session.execute(delete(QueueItem))
        await session.execute(delete(MediaFile))
        await session.execute(delete(Media))
        await session.execute(delete(Album))
        await session.execute(delete(Artist))
        await session.commit()

    await scan_all(force=True)


if __name__ == "__main__":
    asyncio.run(main())
