"""
MusicBrainz + Cover Art Archive enrichment service.

For each album in the DB that has no cover art, this service:
  1. Searches MusicBrainz for the release-group MBID (artist + album name)
  2. Fetches the front cover from the Cover Art Archive
  3. Saves the JPEG to covers_dir
  4. Updates albums.cover_art_path in the DB

A second pass, enrich_missing_metadata(), fills in missing genre/year fields
on media (and release_year on albums) by looking up matching recordings on
MusicBrainz. Only NULL/blank fields are ever written — existing tag-derived
values are never overwritten, and nothing is written back to the media files.

Rate limit: MusicBrainz requires ≤1 req/sec. We sleep 1.1 s after each request.
"""
import asyncio
import hashlib
import logging
import os
from datetime import datetime, timezone

import httpx
from sqlalchemy import select
from sqlalchemy.orm import selectinload

from app.db.models import Album, AppConfig, Artist, Media, MediaType
from app.db.session import AsyncSessionLocal
from app.services.genre_categorizer import categorize as categorize_genre

logger = logging.getLogger(__name__)

_MB_SEARCH = "https://musicbrainz.org/ws/2/release-group/"
_CAA_FRONT = "https://coverartarchive.org/release-group/{mbid}/front-250"
_MB_RECORDING_SEARCH = "https://musicbrainz.org/ws/2/recording/"
_USER_AGENT = "Jukebox/1.0 (jukebox-metadata-enrichment)"
_RATE_LIMIT = 1.1  # seconds between MusicBrainz requests
_SKIP_ARTISTS = ("unknown artist", "various artists", "")


async def _search_mbid(client: httpx.AsyncClient, artist: str, album: str) -> str | None:
    """Return release-group MBID or None if not found."""
    query = f'artist:"{artist}" AND releasegroup:"{album}"'
    try:
        resp = await client.get(
            _MB_SEARCH,
            params={"query": query, "fmt": "json", "limit": 1},
            timeout=10,
        )
        resp.raise_for_status()
        groups = resp.json().get("release-groups", [])
        if groups:
            return groups[0]["id"]
    except Exception as exc:
        logger.debug("MusicBrainz search failed for %s / %s: %s", artist, album, exc)
    return None


async def _fetch_cover(client: httpx.AsyncClient, mbid: str) -> bytes | None:
    """Fetch front cover image bytes from Cover Art Archive."""
    url = _CAA_FRONT.format(mbid=mbid)
    try:
        resp = await client.get(url, timeout=15, follow_redirects=True)
        if resp.status_code == 200 and resp.headers.get("content-type", "").startswith("image/"):
            return resp.content
    except Exception as exc:
        logger.debug("CAA fetch failed for mbid %s: %s", mbid, exc)
    return None


def _save_cover(data: bytes, covers_dir: str) -> str:
    """Save image bytes; return relative filename."""
    digest = hashlib.sha1(data).hexdigest()[:16]
    filename = f"mb_{digest}.jpg"
    path = os.path.join(covers_dir, filename)
    if not os.path.exists(path):
        os.makedirs(covers_dir, exist_ok=True)
        with open(path, "wb") as f:
            f.write(data)
    return filename


async def _set_config(key: str, value: str) -> None:
    async with AsyncSessionLocal() as session:
        row = (await session.execute(
            select(AppConfig).where(AppConfig.key == key)
        )).scalar_one_or_none()
        if row:
            row.value = value
        else:
            session.add(AppConfig(key=key, value=value))
        await session.commit()


async def enrich_missing_art(covers_dir: str) -> dict:
    """
    Fetch cover art for albums that have none.
    Returns {"found": N, "skipped": N, "failed": N, "total_checked": N}.
    """
    found = skipped = failed = 0

    async with AsyncSessionLocal() as session:
        rows = (await session.execute(
            select(Album, Artist)
            .outerjoin(Artist, Album.artist_id == Artist.id)
            .where(Album.cover_art_path.is_(None))
            .order_by(Album.id)
        )).all()

    if not rows:
        logger.info("Enrichment: no albums need cover art")
        await _store_status(0, 0, 0, 0)
        return {"found": 0, "skipped": 0, "failed": 0, "total_checked": 0}

    total = len(rows)
    logger.info("Enrichment: checking %d albums for missing cover art", total)

    headers = {"User-Agent": _USER_AGENT, "Accept": "application/json"}

    async with httpx.AsyncClient(headers=headers) as client:
        for album, artist in rows:
            artist_name = artist.name if artist else "Unknown Artist"

            # Skip unknown artists — MB won't have useful results
            if artist_name.lower() in _SKIP_ARTISTS:
                skipped += 1
                continue

            logger.info("Enrichment: searching MB for '%s' by '%s'", album.title, artist_name)

            mbid = await _search_mbid(client, artist_name, album.title)
            await asyncio.sleep(_RATE_LIMIT)  # respect rate limit after every MB request

            if not mbid:
                logger.debug("Enrichment: no MBID found for '%s'", album.title)
                failed += 1
                continue

            cover_data = await _fetch_cover(client, mbid)
            if not cover_data:
                logger.debug("Enrichment: no cover art found for mbid %s", mbid)
                failed += 1
                continue

            # Save and update DB
            filename = _save_cover(cover_data, covers_dir)
            async with AsyncSessionLocal() as session:
                obj = await session.get(Album, album.id)
                if obj:
                    obj.cover_art_path = filename
                    await session.commit()

            found += 1
            logger.info("Enrichment: saved cover art for '%s' → %s", album.title, filename)

    await _store_status(found, skipped, failed, total)

    # Broadcast completion
    try:
        from app.ws.state import manager as ws_manager
        await ws_manager.broadcast({
            "event": "enrichment_complete",
            "found": found,
            "skipped": skipped,
            "failed": failed,
        })
    except Exception:
        pass

    logger.info("Enrichment complete: %d found, %d skipped, %d failed of %d checked",
                found, skipped, failed, total)
    return {"found": found, "skipped": skipped, "failed": failed, "total_checked": total}


async def _store_status(found: int, skipped: int, failed: int, total: int) -> None:
    now = datetime.now(timezone.utc).isoformat()
    for key, value in [
        ("enrich_last_run", now),
        ("enrich_found", str(found)),
        ("enrich_skipped", str(skipped)),
        ("enrich_failed", str(failed)),
        ("enrich_total", str(total)),
    ]:
        await _set_config(key, value)


async def get_enrich_status() -> dict:
    """Read enrichment summary from app_config."""
    async with AsyncSessionLocal() as session:
        keys = ["enrich_last_run", "enrich_found", "enrich_skipped", "enrich_failed", "enrich_total"]
        rows = (await session.execute(
            select(AppConfig).where(AppConfig.key.in_(keys))
        )).scalars().all()
        cfg = {r.key: r.value for r in rows}

    return {
        "last_run": cfg.get("enrich_last_run"),
        "found": int(cfg.get("enrich_found", 0)),
        "skipped": int(cfg.get("enrich_skipped", 0)),
        "failed": int(cfg.get("enrich_failed", 0)),
        "total_checked": int(cfg.get("enrich_total", 0)),
    }


async def _search_recording(client: httpx.AsyncClient, artist: str, title: str, album: str | None) -> dict | None:
    """Return the top-matching MusicBrainz recording (with tags), or None."""
    query = f'recording:"{title}" AND artist:"{artist}"'
    if album:
        query += f' AND release:"{album}"'
    try:
        resp = await client.get(
            _MB_RECORDING_SEARCH,
            params={"query": query, "fmt": "json", "inc": "tags", "limit": 1},
            timeout=10,
        )
        resp.raise_for_status()
        recordings = resp.json().get("recordings", [])
        if recordings:
            return recordings[0]
    except Exception as exc:
        logger.debug("MusicBrainz recording search failed for %s / %s: %s", artist, title, exc)
    return None


def _extract_genre(recording: dict) -> str | None:
    """Pick the most popular tag on a recording, title-cased, or None."""
    tags = recording.get("tags") or []
    if not tags:
        return None
    top = max(tags, key=lambda t: t.get("count", 0))
    name = top.get("name")
    return name.title() if name else None


def _extract_year(recording: dict) -> int | None:
    """Parse a 4-digit year from first-release-date or the first release's date."""
    date = recording.get("first-release-date")
    if not date:
        releases = recording.get("releases") or []
        if releases:
            date = releases[0].get("date")
    if date and len(date) >= 4 and date[:4].isdigit():
        return int(date[:4])
    return None


async def enrich_missing_metadata() -> dict:
    """
    Fill in missing media.genre / media.year / albums.release_year from MusicBrainz.
    Only NULL fields are written; existing values are never overwritten, and
    nothing is written back to the media files. Returns
    {"updated": N, "skipped": N, "failed": N, "total_checked": N}.
    """
    updated = skipped = failed = 0

    albums_missing_year = select(Album.id).where(Album.release_year.is_(None))

    async with AsyncSessionLocal() as session:
        rows = (await session.execute(
            select(Media)
            .options(selectinload(Media.album), selectinload(Media.artist))
            .where(
                Media.type == MediaType.AUDIO,
                (Media.genre.is_(None)) | (Media.year.is_(None))
                | (Media.album_id.in_(albums_missing_year)),
            )
            .order_by(Media.id)
        )).scalars().all()

    candidates = rows

    if not candidates:
        logger.info("Metadata enrichment: no media need genre/year")
        await _store_metadata_status(0, 0, 0, 0)
        return {"updated": 0, "skipped": 0, "failed": 0, "total_checked": 0}

    total = len(candidates)
    logger.info("Metadata enrichment: checking %d media for missing genre/year", total)

    headers = {"User-Agent": _USER_AGENT, "Accept": "application/json"}
    albums_done: set[int] = set()

    async with httpx.AsyncClient(headers=headers) as client:
        for media in candidates:
            artist_name = media.artist.name if media.artist else "Unknown Artist"

            if artist_name.lower() in _SKIP_ARTISTS:
                skipped += 1
                continue

            album_title = media.album.title if media.album else None

            recording = await _search_recording(client, artist_name, media.title, album_title)
            await asyncio.sleep(_RATE_LIMIT)

            if not recording:
                failed += 1
                continue

            genre = _extract_genre(recording) if media.genre is None else None
            year = _extract_year(recording) if media.year is None else None

            album_year = None
            if media.album_id is not None and media.album_id not in albums_done \
                    and media.album is not None and media.album.release_year is None:
                album_year = year if year is not None else _extract_year(recording)

            if genre is None and year is None and album_year is None:
                failed += 1
                continue

            async with AsyncSessionLocal() as session:
                obj = await session.get(Media, media.id)
                if obj:
                    if genre is not None and obj.genre is None:
                        obj.genre = genre
                        obj.genre_category = categorize_genre(genre)
                    if year is not None and obj.year is None:
                        obj.year = year
                    if album_year is not None and obj.album_id is not None:
                        album = await session.get(Album, obj.album_id)
                        if album and album.release_year is None:
                            album.release_year = album_year
                    await session.commit()

            if media.album_id is not None:
                albums_done.add(media.album_id)

            updated += 1
            logger.info("Metadata enrichment: updated '%s' (genre=%s, year=%s)", media.title, genre, year)

    await _store_metadata_status(updated, skipped, failed, total)

    try:
        from app.ws.state import manager as ws_manager
        await ws_manager.broadcast({
            "event": "metadata_enrichment_complete",
            "updated": updated,
            "skipped": skipped,
            "failed": failed,
        })
    except Exception:
        pass

    logger.info("Metadata enrichment complete: %d updated, %d skipped, %d failed of %d checked",
                updated, skipped, failed, total)
    return {"updated": updated, "skipped": skipped, "failed": failed, "total_checked": total}


async def _store_metadata_status(updated: int, skipped: int, failed: int, total: int) -> None:
    now = datetime.now(timezone.utc).isoformat()
    for key, value in [
        ("enrich_meta_last_run", now),
        ("enrich_meta_updated", str(updated)),
        ("enrich_meta_skipped", str(skipped)),
        ("enrich_meta_failed", str(failed)),
        ("enrich_meta_total", str(total)),
    ]:
        await _set_config(key, value)


async def get_enrich_metadata_status() -> dict:
    """Read metadata enrichment summary from app_config."""
    async with AsyncSessionLocal() as session:
        keys = ["enrich_meta_last_run", "enrich_meta_updated", "enrich_meta_skipped",
                "enrich_meta_failed", "enrich_meta_total"]
        rows = (await session.execute(
            select(AppConfig).where(AppConfig.key.in_(keys))
        )).scalars().all()
        cfg = {r.key: r.value for r in rows}

    return {
        "last_run": cfg.get("enrich_meta_last_run"),
        "updated": int(cfg.get("enrich_meta_updated", 0)),
        "skipped": int(cfg.get("enrich_meta_skipped", 0)),
        "failed": int(cfg.get("enrich_meta_failed", 0)),
        "total_checked": int(cfg.get("enrich_meta_total", 0)),
    }
