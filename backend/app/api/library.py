import mimetypes
import os
from typing import Generic, TypeVar

from fastapi import APIRouter, Depends, HTTPException, Query
from fastapi.responses import FileResponse
from pydantic import BaseModel, computed_field
from sqlalchemy import exists, func, or_, select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models import Album, Artist, Media, MediaType
from app.db.session import get_db
from app.services.genre_categorizer import CATEGORY_ORDER

router = APIRouter(prefix="/api/library", tags=["library"])

T = TypeVar("T")


# ---------------------------------------------------------------------------
# Schemas
# ---------------------------------------------------------------------------

class ArtistResponse(BaseModel):
    id: int
    name: str
    image_path: str | None

    model_config = {"from_attributes": True}


class AlbumResponse(BaseModel):
    id: int
    artist_id: int
    title: str
    release_year: int | None
    cover_art_path: str | None

    model_config = {"from_attributes": True}

    @computed_field  # type: ignore[misc]
    @property
    def cover_url(self) -> str | None:
        return f"/api/library/albums/{self.id}/cover" if self.cover_art_path else None


class MediaResponse(BaseModel):
    id: int
    album_id: int | None
    artist_id: int | None
    title: str
    type: MediaType
    duration_seconds: float | None
    track_number: int | None
    width: int | None
    height: int | None
    genre: str | None
    genre_category: str | None
    year: int | None

    model_config = {"from_attributes": True}


class Paginated(BaseModel, Generic[T]):
    items: list[T]
    total: int
    page: int
    per_page: int


class SearchMediaResponse(BaseModel):
    """MediaResponse enriched with artist_name for search results."""
    id: int
    album_id: int | None
    artist_id: int | None
    artist_name: str | None
    album_title: str | None = None
    title: str
    type: str  # 'audio' or 'video' (lowercased for frontend consistency)
    duration_seconds: float | None
    track_number: int | None
    genre: str | None
    genre_category: str | None
    year: int | None


class SearchResult(BaseModel):
    artists: list[ArtistResponse]
    albums: list[AlbumResponse]
    media: list[SearchMediaResponse]


class LibraryFilters(BaseModel):
    genres: list[str]
    decades: list[int]


# ---------------------------------------------------------------------------
# Endpoints
# ---------------------------------------------------------------------------

@router.get("/artists", response_model=Paginated[ArtistResponse])
async def list_artists(
    page: int = Query(1, ge=1),
    per_page: int = Query(50, ge=1, le=200),
    db: AsyncSession = Depends(get_db),
):
    offset = (page - 1) * per_page
    has_available = exists().where(
        Media.artist_id == Artist.id, Media.is_missing == False, Media.is_bumper == False  # noqa: E712
    )
    total = (await db.execute(select(func.count()).select_from(Artist).where(has_available))).scalar_one()
    items = (
        await db.execute(
            select(Artist)
            .where(has_available)
            .order_by(Artist.name.collate("NOCASE"), Artist.name)
            .offset(offset)
            .limit(per_page)
        )
    ).scalars().all()
    return Paginated(items=list(items), total=total, page=page, per_page=per_page)


@router.get("/artists/{artist_id}/albums", response_model=list[AlbumResponse])
async def list_artist_albums(artist_id: int, db: AsyncSession = Depends(get_db)):
    artist = await db.get(Artist, artist_id)
    if artist is None:
        raise HTTPException(status_code=404, detail="Artist not found")
    has_available = exists().where(
        Media.album_id == Album.id, Media.is_missing == False, Media.is_bumper == False  # noqa: E712
    )
    result = await db.execute(
        select(Album)
        .where(Album.artist_id == artist_id, has_available)
        .order_by(Album.release_year, Album.title.collate("NOCASE"), Album.title)
    )
    return result.scalars().all()


@router.get("/albums/{album_id}/media", response_model=list[MediaResponse])
async def list_album_media(album_id: int, db: AsyncSession = Depends(get_db)):
    album = await db.get(Album, album_id)
    if album is None:
        raise HTTPException(status_code=404, detail="Album not found")
    result = await db.execute(
        select(Media)
        .where(Media.album_id == album_id, Media.is_missing == False, Media.is_bumper == False)  # noqa: E712
        .order_by(Media.track_number, Media.title.collate("NOCASE"), Media.title)
    )
    return result.scalars().all()


@router.get("/artists/{artist_id}/videos", response_model=list[MediaResponse])
async def list_artist_videos(artist_id: int, db: AsyncSession = Depends(get_db)):
    """All VIDEO-type media attributed to this artist (regardless of album)."""
    artist = await db.get(Artist, artist_id)
    if artist is None:
        raise HTTPException(status_code=404, detail="Artist not found")
    result = await db.execute(
        select(Media)
        .where(
            Media.artist_id == artist_id,
            Media.type == MediaType.VIDEO,
            Media.is_missing == False,  # noqa: E712
            Media.is_bumper == False,  # noqa: E712
        )
        .order_by(Media.title.collate("NOCASE"), Media.title)
    )
    return result.scalars().all()


@router.get("/videos/unattributed", response_model=list[MediaResponse])
async def list_unattributed_videos(db: AsyncSession = Depends(get_db)):
    """VIDEO-type media with no artist (artist_id IS NULL)."""
    result = await db.execute(
        select(Media)
        .where(
            Media.artist_id.is_(None),
            Media.type == MediaType.VIDEO,
            Media.is_missing == False,  # noqa: E712
            Media.is_bumper == False,  # noqa: E712
        )
        .order_by(Media.title.collate("NOCASE"), Media.title)
    )
    return result.scalars().all()


@router.get("/videos", response_model=Paginated[MediaResponse])
async def list_videos(
    page: int = Query(1, ge=1),
    per_page: int = Query(50, ge=1, le=200),
    db: AsyncSession = Depends(get_db),
):
    offset = (page - 1) * per_page
    total = (
        await db.execute(
            select(func.count()).select_from(Media).where(
                Media.type == MediaType.VIDEO, Media.is_missing == False, Media.is_bumper == False  # noqa: E712
            )
        )
    ).scalar_one()
    items = (
        await db.execute(
            select(Media)
            .where(Media.type == MediaType.VIDEO, Media.is_missing == False, Media.is_bumper == False)  # noqa: E712
            .order_by(Media.title.collate("NOCASE"), Media.title)
            .offset(offset)
            .limit(per_page)
        )
    ).scalars().all()
    return Paginated(items=list(items), total=total, page=page, per_page=per_page)


_FTS_COLUMNS = {"title": "title", "artist": "artist_name", "album": "album_title"}


def _fts_query(q: str, column: str | None = None) -> str:
    """Convert raw user input to an FTS5 prefix query.

    Each whitespace-separated token gets a trailing '*' for prefix matching.
    All tokens are AND-ed (FTS5 default). Special chars are stripped to avoid
    syntax errors in the MATCH expression. If `column` is given, the query is
    restricted to that media_fts column.
    """
    import re as _re
    # Strip FTS5 special chars, then split on whitespace
    clean = _re.sub(r'["\'\(\)\[\]\{\}\^\*\+\-\~:,\.]+', ' ', q)
    terms = [t for t in clean.strip().split() if t]
    if not terms:
        return '""'  # safe no-op that returns nothing
    terms_q = " ".join(f"{t}*" for t in terms)
    if column:
        return f"{column}:({terms_q})"
    return terms_q


@router.get("/search", response_model=SearchResult)
async def search(
    q: str = Query(""),
    type: str = Query("all", pattern="^(audio|video|all)$"),
    genre: str | None = Query(None),
    decade: int | None = Query(None),
    field: str = Query("all", pattern="^(all|title|artist|album)$"),
    db: AsyncSession = Depends(get_db),
):
    q = q.strip()
    pattern = f"%{q}%"

    artists: list[Artist] = []
    albums: list[Album] = []

    if q and type in ("audio", "all") and field in ("all", "artist"):
        artist_res = await db.execute(
            select(Artist)
            .where(Artist.name.ilike(pattern))
            .order_by(Artist.name.collate("NOCASE"), Artist.name)
            .limit(20)
        )
        artists = list(artist_res.scalars().all())

    if q and type in ("audio", "all") and field in ("all", "album"):
        album_res = await db.execute(
            select(Album)
            .where(Album.title.ilike(pattern))
            .order_by(Album.title.collate("NOCASE"), Album.title)
            .limit(20)
        )
        albums = list(album_res.scalars().all())

    extra_filters = []
    if type == "audio":
        extra_filters.append(Media.type == MediaType.AUDIO)
    elif type == "video":
        extra_filters.append(Media.type == MediaType.VIDEO)
    if genre:
        extra_filters.append(Media.genre_category == genre)
    if decade is not None:
        extra_filters.append(Media.year >= decade)
        extra_filters.append(Media.year < decade + 10)

    media: list[SearchMediaResponse] = []
    rows: list = []

    if q:
        # FTS5 media search (ranked by relevance)
        fts_q = _fts_query(q, _FTS_COLUMNS.get(field))
        fts_result = await db.execute(
            text("SELECT media_id FROM media_fts WHERE media_fts MATCH :q ORDER BY rank LIMIT 50"),
            {"q": fts_q},
        )
        media_ids = [row.media_id for row in fts_result]

        if media_ids:
            unsorted_rows = (await db.execute(
                select(Media, Artist, Album.title)
                .outerjoin(Artist, Media.artist_id == Artist.id)
                .outerjoin(Album, Media.album_id == Album.id)
                .where(
                    Media.id.in_(media_ids),
                    Media.is_missing == False,  # noqa: E712
                    Media.is_bumper == False,  # noqa: E712
                    *extra_filters,
                )
            )).all()

            # Preserve FTS rank order
            id_order = {mid: i for i, mid in enumerate(media_ids)}
            rows = sorted(unsorted_rows, key=lambda r: id_order.get(r[0].id, 9999))
    elif genre or decade is not None or type != "all":
        # No text query — browse the library filtered by genre/decade/type only
        rows = (await db.execute(
            select(Media, Artist, Album.title)
            .outerjoin(Artist, Media.artist_id == Artist.id)
            .outerjoin(Album, Media.album_id == Album.id)
            .where(Media.is_missing == False, Media.is_bumper == False, *extra_filters)  # noqa: E712
            .order_by(Media.title.collate("NOCASE"), Media.title)
            .limit(200)
        )).all()

    media = [
        SearchMediaResponse(
            id=m.id,
            album_id=m.album_id,
            artist_id=m.artist_id,
            artist_name=a.name if a else None,
            album_title=album_title,
            title=m.title,
            type=m.type.value.lower(),
            duration_seconds=m.duration_seconds,
            track_number=m.track_number,
            genre=m.genre,
            genre_category=m.genre_category,
            year=m.year,
        )
        for m, a, album_title in rows
    ]

    return SearchResult(artists=artists, albums=albums, media=media)


@router.get("/filters", response_model=LibraryFilters)
async def get_filters(db: AsyncSession = Depends(get_db)):
    """Return the available genre categories and decades present in the library,
    for populating Library search filter dropdowns."""
    genre_rows = (await db.execute(
        select(Media.genre_category)
        .where(Media.genre_category.is_not(None), Media.is_missing == False, Media.is_bumper == False)  # noqa: E712
        .distinct()
    )).scalars().all()
    present = set(genre_rows)
    genres = [g for g in CATEGORY_ORDER if g in present]

    year_rows = (await db.execute(
        select(Media.year)
        .where(Media.year.is_not(None), Media.is_missing == False, Media.is_bumper == False)  # noqa: E712
        .distinct()
    )).scalars().all()
    decades = sorted({(y // 10) * 10 for y in year_rows}, reverse=True)

    return LibraryFilters(genres=genres, decades=decades)


@router.get("/albums/{album_id}/cover")
async def get_album_cover(album_id: int, db: AsyncSession = Depends(get_db)):
    from app.config import settings

    album = await db.get(Album, album_id)
    if album is None or not album.cover_art_path:
        raise HTTPException(status_code=404, detail="No cover art available")

    full_path = os.path.join(settings.covers_dir, album.cover_art_path)
    if not os.path.exists(full_path):
        raise HTTPException(status_code=404, detail="Cover art file not found on disk")

    mime, _ = mimetypes.guess_type(full_path)
    return FileResponse(full_path, media_type=mime or "image/jpeg")


@router.get("/media/{media_id}/cover")
async def get_cover(media_id: int, db: AsyncSession = Depends(get_db)):
    from app.config import settings

    media = await db.get(Media, media_id)
    if media is None:
        raise HTTPException(status_code=404, detail="Media not found")

    # 1. Try album cover art (audio files with embedded art)
    if media.album_id is not None:
        album = await db.get(Album, media.album_id)
        if album and album.cover_art_path:
            full_path = os.path.join(settings.covers_dir, album.cover_art_path)
            if os.path.exists(full_path):
                mime, _ = mimetypes.guess_type(full_path)
                return FileResponse(full_path, media_type=mime or "image/jpeg")

    # 2. Fall back to media-level cover art (video thumbnails)
    if media.cover_art_path:
        full_path = os.path.join(settings.covers_dir, media.cover_art_path)
        if os.path.exists(full_path):
            return FileResponse(full_path, media_type="image/jpeg")

    # 3. Fall back to admin-configured default cover art
    from app.db.models import AppConfig
    row = (await db.execute(select(AppConfig).where(AppConfig.key == "default_cover_art"))).scalar_one_or_none()
    if row and row.value:
        full_path = os.path.join(settings.covers_dir, row.value)
        if os.path.exists(full_path):
            mime, _ = mimetypes.guess_type(full_path)
            return FileResponse(full_path, media_type=mime or "image/jpeg")

    raise HTTPException(status_code=404, detail="No cover art available")
