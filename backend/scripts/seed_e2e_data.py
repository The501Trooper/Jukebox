"""
Seed the dev database with a small library and an admin user for Playwright
E2E tests (frontend/tests/global-setup.ts).

Idempotent: safe to run multiple times. Writes via the app's real
AsyncSessionLocal, so it must be run against the same DB the dev `uvicorn`
server is using (i.e. from `backend/` with no JUKEBOX_DB_URL override).

Usage: python -m scripts.seed_e2e_data <fixtures_media_dir>
"""
import asyncio
import sys
from pathlib import Path

from sqlalchemy import select, text

from app.auth.core import hash_pin
from app.db.models import Album, Artist, Media, MediaFile, MediaRoot, MediaType, User, UserRole
from app.db.session import AsyncSessionLocal, engine

E2E_ADMIN_USERNAME = "e2eadmin"
E2E_ADMIN_PIN = "123456"
E2E_ROOT_LABEL = "E2E Fixtures"


async def seed(fixtures_dir: Path) -> None:
    async with engine.begin() as conn:
        await conn.run_sync(__import__("app.db.models", fromlist=["Base"]).Base.metadata.create_all)
        await conn.execute(text(
            "CREATE VIRTUAL TABLE IF NOT EXISTS media_fts "
            "USING fts5(media_id UNINDEXED, title, artist_name, album_title, tokenize='unicode61')"
        ))

    async with AsyncSessionLocal() as session:
        # --- admin user -----------------------------------------------------
        result = await session.execute(select(User).where(User.username == E2E_ADMIN_USERNAME))
        admin = result.scalar_one_or_none()
        if admin is None:
            admin = User(
                username=E2E_ADMIN_USERNAME,
                first_name="E2E Admin",
                pin_hash=hash_pin(E2E_ADMIN_PIN),
                role=UserRole.admin,
                is_active=True,
            )
            session.add(admin)
            await session.commit()
            print(f"Created admin user '{E2E_ADMIN_USERNAME}'")
        else:
            print(f"Admin user '{E2E_ADMIN_USERNAME}' already exists")

        # --- media root -------------------------------------------------------
        root_path = str(fixtures_dir.resolve())
        result = await session.execute(select(MediaRoot).where(MediaRoot.path == root_path))
        root = result.scalar_one_or_none()
        if root is not None:
            print(f"Media root '{root_path}' already exists — skipping library seed")
            return

        root = MediaRoot(path=root_path, label=E2E_ROOT_LABEL, enabled=True)
        session.add(root)
        await session.flush()

        artist = Artist(name="E2E Test Artist")
        session.add(artist)
        await session.flush()

        album = Album(artist_id=artist.id, title="E2E Test Album", release_year=2021)
        session.add(album)
        await session.flush()

        tracks = [
            Media(title="E2E Track One", type=MediaType.AUDIO, artist_id=artist.id,
                  album_id=album.id, track_number=1, duration_seconds=2.0),
            Media(title="E2E Track Two", type=MediaType.AUDIO, artist_id=artist.id,
                  album_id=album.id, track_number=2, duration_seconds=2.0),
            Media(title="E2E Video One", type=MediaType.VIDEO,
                  duration_seconds=2.0, width=320, height=240),
        ]
        session.add_all(tracks)
        await session.flush()

        file_names = {
            "E2E Track One": "track1.mp3",
            "E2E Track Two": "track2.mp3",
            "E2E Video One": "video1.mp4",
        }
        session.add_all([
            MediaFile(media_id=track.id, media_root_id=root.id,
                      file_path=str((fixtures_dir / file_names[track.title]).resolve()))
            for track in tracks
        ])
        await session.flush()

        for track in tracks:
            await session.execute(
                text("INSERT INTO media_fts (media_id, title, artist_name, album_title) VALUES (:mid, :t, :a, :al)"),
                {
                    "mid": track.id,
                    "t": track.title,
                    "a": artist.name if track.artist_id else "",
                    "al": album.title if track.album_id else "",
                },
            )

        await session.commit()
        print(f"Seeded media root '{root_path}' with {len(tracks)} tracks")


if __name__ == "__main__":
    if len(sys.argv) != 2:
        print("Usage: python -m scripts.seed_e2e_data <fixtures_media_dir>", file=sys.stderr)
        sys.exit(1)
    asyncio.run(seed(Path(sys.argv[1])))
