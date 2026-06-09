from collections.abc import AsyncGenerator

from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

from app.config import get_async_db_url

_url = get_async_db_url()
_is_sqlite = _url.startswith("sqlite")

engine = create_async_engine(
    _url,
    # check_same_thread is SQLite-only; omit for PostgreSQL
    connect_args={"check_same_thread": False} if _is_sqlite else {},
)

AsyncSessionLocal = async_sessionmaker(engine, expire_on_commit=False)


async def get_db() -> AsyncGenerator[AsyncSession, None]:
    async with AsyncSessionLocal() as session:
        yield session
