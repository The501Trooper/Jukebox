"""
Shared pytest fixtures.

All tests use an in-memory SQLite database so they are fully isolated and
never touch the filesystem or a real Liquidsoap instance.
"""
import pytest
import pytest_asyncio
from httpx import ASGITransport, AsyncClient
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

from app.auth import core as auth_core
from app.db.models import Base, Artist, Album, Media, MediaFile, MediaRoot, MediaType, User, UserRole
from app.db.session import get_db
from app.main import app

# Stable secret key for all tests so tokens are verifiable
_TEST_SECRET = "test-secret-key-for-pytest"
auth_core._secret_key = _TEST_SECRET

# ---------------------------------------------------------------------------
# In-memory async SQLite engine (one per test session)
# ---------------------------------------------------------------------------

TEST_DB_URL = "sqlite+aiosqlite:///:memory:"


@pytest_asyncio.fixture(scope="function", autouse=True)
def reset_rate_limit():
    """Clear in-memory guest queue counters between tests."""
    from app.auth import rate_limit
    rate_limit._guest_queue_counts.clear()
    yield
    rate_limit._guest_queue_counts.clear()


@pytest_asyncio.fixture(scope="function")
async def db_engine():
    engine = create_async_engine(TEST_DB_URL)
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
        # FTS5 virtual table is not part of SQLAlchemy metadata — create manually
        await conn.execute(text(
            "CREATE VIRTUAL TABLE IF NOT EXISTS media_fts "
            "USING fts5(media_id UNINDEXED, title, artist_name, album_title, tokenize='unicode61')"
        ))
    yield engine
    await engine.dispose()


@pytest_asyncio.fixture(scope="function")
async def db_session(db_engine):
    factory = async_sessionmaker(db_engine, expire_on_commit=False)
    async with factory() as session:
        yield session


# ---------------------------------------------------------------------------
# FastAPI test client with DB override
# ---------------------------------------------------------------------------

@pytest_asyncio.fixture(scope="function")
async def client(db_engine):
    factory = async_sessionmaker(db_engine, expire_on_commit=False)

    async def override_get_db():
        async with factory() as session:
            yield session

    app.dependency_overrides[get_db] = override_get_db
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as ac:
        yield ac
    app.dependency_overrides.clear()


@pytest_asyncio.fixture(scope="function")
async def admin_client(db_engine):
    """Authenticated client with admin role — bypasses rate limits and role checks."""
    factory = async_sessionmaker(db_engine, expire_on_commit=False)

    async def override_get_db():
        async with factory() as session:
            yield session

    # Seed an admin user
    async with factory() as session:
        admin = User(username="testadmin", first_name="Test", pin_hash="x", role=UserRole.admin, is_active=True)
        session.add(admin)
        await session.commit()
        await session.refresh(admin)
        token = auth_core.create_token(admin.id, admin.role.value)

    app.dependency_overrides[get_db] = override_get_db
    async with AsyncClient(
        transport=ASGITransport(app=app),
        base_url="http://test",
        cookies={"jukebox_token": token},
    ) as ac:
        yield ac
    app.dependency_overrides.clear()


async def _make_role_client(db_engine, username: str, role: UserRole, pin_hash: str = "x"):
    """Shared helper: create an authenticated AsyncClient for a given role."""
    factory = async_sessionmaker(db_engine, expire_on_commit=False)

    async def override_get_db():
        async with factory() as session:
            yield session

    async with factory() as session:
        user = User(username=username, first_name="Test", pin_hash=pin_hash, role=role, is_active=True)
        session.add(user)
        await session.commit()
        await session.refresh(user)
        token = auth_core.create_token(user.id, user.role.value)
        user_id = user.id

    app.dependency_overrides[get_db] = override_get_db
    async with AsyncClient(
        transport=ASGITransport(app=app),
        base_url="http://test",
        cookies={"jukebox_token": token},
    ) as ac:
        ac.user_id = user_id  # type: ignore[attr-defined]
        yield ac
    app.dependency_overrides.clear()


@pytest_asyncio.fixture(scope="function")
async def advanced_client(db_engine):
    """Authenticated client with advanced role."""
    async for ac in _make_role_client(db_engine, "testadvanced", UserRole.advanced):
        yield ac


@pytest_asyncio.fixture(scope="function")
async def basic_client(db_engine):
    """Authenticated client with basic role."""
    async for ac in _make_role_client(db_engine, "testbasic", UserRole.basic):
        yield ac


# ---------------------------------------------------------------------------
# Seed helpers
# ---------------------------------------------------------------------------

async def seed_library(session: AsyncSession) -> dict:
    """Insert a minimal library: 2 artists, 2 albums, 5 audio + 3 video tracks."""
    root = MediaRoot(path="/media/music", label="Music", enabled=True)
    session.add(root)
    await session.flush()

    artist1 = Artist(name="Alpha Band")
    artist2 = Artist(name="Beta Collective")
    session.add_all([artist1, artist2])
    await session.flush()

    album1 = Album(artist_id=artist1.id, title="First Album", release_year=2020)
    album2 = Album(artist_id=artist2.id, title="Second Album", release_year=2022, cover_art_path="cover.jpg")
    session.add_all([album1, album2])
    await session.flush()

    audio_tracks = [
        Media(title="Track One", type=MediaType.AUDIO,
              artist_id=artist1.id, album_id=album1.id,
              track_number=1, duration_seconds=210.0),
        Media(title="Track Two", type=MediaType.AUDIO,
              artist_id=artist1.id, album_id=album1.id,
              track_number=2, duration_seconds=185.0),
        Media(title="Track Three", type=MediaType.AUDIO,
              artist_id=artist2.id, album_id=album2.id,
              track_number=1, duration_seconds=300.0),
        Media(title="Standalone Audio", type=MediaType.AUDIO,
              artist_id=artist1.id, album_id=None, duration_seconds=120.0),
        Media(title="Orphan Track", type=MediaType.AUDIO,
              duration_seconds=99.0),
    ]
    video_tracks = [
        Media(title="Video Alpha", type=MediaType.VIDEO,
              duration_seconds=600.0, width=1280, height=720),
        Media(title="Video Beta", type=MediaType.VIDEO,
              duration_seconds=900.0, width=1920, height=1080),
        Media(title="Video Gamma", type=MediaType.VIDEO,
              duration_seconds=450.0, width=720, height=1280),
    ]
    session.add_all(audio_tracks + video_tracks)
    await session.flush()

    file_names = {
        "Track One": "a1t1.mp3", "Track Two": "a1t2.mp3", "Track Three": "a2t1.mp3",
        "Standalone Audio": "standalone.mp3", "Orphan Track": "orphan.mp3",
        "Video Alpha": "va.mp4", "Video Beta": "vb.mp4", "Video Gamma": "vc.mp4",
    }
    session.add_all([
        MediaFile(media_id=track.id, media_root_id=root.id, file_path=f"/media/music/{file_names[track.title]}")
        for track in audio_tracks + video_tracks
    ])
    await session.flush()

    # Populate FTS5 index for all inserted media
    all_tracks = audio_tracks + video_tracks
    for track in all_tracks:
        artist_name = ""
        album_title = ""
        if track.artist_id:
            for a in [artist1, artist2]:
                if a.id == track.artist_id:
                    artist_name = a.name
        if track.album_id:
            for al in [album1, album2]:
                if al.id == track.album_id:
                    album_title = al.title
        await session.execute(
            text("INSERT INTO media_fts (media_id, title, artist_name, album_title) VALUES (:mid, :t, :a, :al)"),
            {"mid": track.id, "t": track.title, "a": artist_name, "al": album_title},
        )

    await session.commit()
    return {"root": root, "artists": [artist1, artist2], "albums": [album1, album2],
            "audio": audio_tracks, "video": video_tracks}
