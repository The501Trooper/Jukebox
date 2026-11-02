import pytest
from tests.conftest import seed_library


# ---------------------------------------------------------------------------
# GET /api/library/artists
# ---------------------------------------------------------------------------

@pytest.mark.asyncio
async def test_list_artists_empty(client):
    r = await client.get("/api/library/artists")
    assert r.status_code == 200
    body = r.json()
    assert body["total"] == 0
    assert body["items"] == []
    assert body["page"] == 1


@pytest.mark.asyncio
async def test_list_artists_returns_sorted(client, db_session):
    await seed_library(db_session)
    r = await client.get("/api/library/artists")
    assert r.status_code == 200
    body = r.json()
    assert body["total"] == 2
    names = [a["name"] for a in body["items"]]
    assert names == sorted(names)
    assert "Alpha Band" in names
    assert "Beta Collective" in names


@pytest.mark.asyncio
async def test_list_artists_pagination(client, db_session):
    await seed_library(db_session)
    r = await client.get("/api/library/artists?page=1&per_page=1")
    assert r.status_code == 200
    body = r.json()
    assert body["total"] == 2
    assert len(body["items"]) == 1
    assert body["items"][0]["name"] == "Alpha Band"

    r2 = await client.get("/api/library/artists?page=2&per_page=1")
    body2 = r2.json()
    assert len(body2["items"]) == 1
    assert body2["items"][0]["name"] == "Beta Collective"


# ---------------------------------------------------------------------------
# GET /api/library/artists/{id}/albums
# ---------------------------------------------------------------------------

@pytest.mark.asyncio
async def test_artist_albums(client, db_session):
    data = await seed_library(db_session)
    artist_id = data["artists"][0].id
    r = await client.get(f"/api/library/artists/{artist_id}/albums")
    assert r.status_code == 200
    albums = r.json()
    assert len(albums) == 1
    assert albums[0]["title"] == "First Album"


@pytest.mark.asyncio
async def test_artist_albums_404(client):
    r = await client.get("/api/library/artists/9999/albums")
    assert r.status_code == 404


# ---------------------------------------------------------------------------
# GET /api/library/albums/{id}/media
# ---------------------------------------------------------------------------

@pytest.mark.asyncio
async def test_album_media_ordered_by_track(client, db_session):
    data = await seed_library(db_session)
    album_id = data["albums"][0].id
    r = await client.get(f"/api/library/albums/{album_id}/media")
    assert r.status_code == 200
    tracks = r.json()
    assert len(tracks) == 2
    assert tracks[0]["track_number"] == 1
    assert tracks[1]["track_number"] == 2
    assert tracks[0]["title"] == "Track One"


@pytest.mark.asyncio
async def test_album_media_404(client):
    r = await client.get("/api/library/albums/9999/media")
    assert r.status_code == 404


# ---------------------------------------------------------------------------
# GET /api/library/videos
# ---------------------------------------------------------------------------

@pytest.mark.asyncio
async def test_list_videos(client, db_session):
    await seed_library(db_session)
    r = await client.get("/api/library/videos")
    assert r.status_code == 200
    body = r.json()
    assert body["total"] == 3
    titles = [v["title"] for v in body["items"]]
    assert titles == sorted(titles)
    assert all(v["type"] == "VIDEO" for v in body["items"])


@pytest.mark.asyncio
async def test_list_videos_pagination(client, db_session):
    await seed_library(db_session)
    r = await client.get("/api/library/videos?per_page=2")
    body = r.json()
    assert body["total"] == 3
    assert len(body["items"]) == 2


# ---------------------------------------------------------------------------
# GET /api/library/search
# ---------------------------------------------------------------------------

@pytest.mark.asyncio
async def test_search_artists(client, db_session):
    await seed_library(db_session)
    r = await client.get("/api/library/search?q=Alpha")
    assert r.status_code == 200
    body = r.json()
    assert len(body["artists"]) == 1
    assert body["artists"][0]["name"] == "Alpha Band"


@pytest.mark.asyncio
async def test_search_albums(client, db_session):
    await seed_library(db_session)
    r = await client.get("/api/library/search?q=Second")
    body = r.json()
    assert any(a["title"] == "Second Album" for a in body["albums"])


@pytest.mark.asyncio
async def test_search_media_titles(client, db_session):
    await seed_library(db_session)
    r = await client.get("/api/library/search?q=Track")
    body = r.json()
    assert len(body["media"]) >= 3


@pytest.mark.asyncio
async def test_search_media_includes_album_title(client, db_session):
    await seed_library(db_session)
    r = await client.get("/api/library/search?q=Track")
    by_title = {m["title"]: m for m in r.json()["media"]}
    assert by_title["Track One"]["album_title"] == "First Album"
    assert by_title["Track Three"]["album_title"] == "Second Album"
    assert by_title["Orphan Track"]["album_title"] is None


@pytest.mark.asyncio
async def test_search_type_audio_only(client, db_session):
    await seed_library(db_session)
    r = await client.get("/api/library/search?q=Video&type=audio")
    body = r.json()
    assert all(m["type"] == "audio" for m in body["media"])


@pytest.mark.asyncio
async def test_search_type_video_only(client, db_session):
    await seed_library(db_session)
    r = await client.get("/api/library/search?q=Video&type=video")
    body = r.json()
    assert all(m["type"] == "video" for m in body["media"])
    assert len(body["media"]) == 3


@pytest.mark.asyncio
async def test_search_no_results(client, db_session):
    await seed_library(db_session)
    r = await client.get("/api/library/search?q=zzznomatch")
    body = r.json()
    assert body["artists"] == []
    assert body["albums"] == []
    assert body["media"] == []


@pytest.mark.asyncio
async def test_search_missing_q(client):
    r = await client.get("/api/library/search")
    assert r.status_code == 200
    body = r.json()
    assert body == {"artists": [], "albums": [], "media": []}


@pytest.mark.asyncio
async def test_search_filter_only_no_query(client, db_session):
    seed = await seed_library(db_session)
    track_one, track_two = seed["audio"][0], seed["audio"][1]
    track_one.genre = "Classic Rock"
    track_one.genre_category = "Rock"
    track_one.year = 1995
    track_two.genre = "Synthpop"
    track_two.genre_category = "Pop"
    track_two.year = 2005
    await db_session.commit()

    r = await client.get("/api/library/search?genre=Rock")
    body = r.json()
    assert {m["title"] for m in body["media"]} == {"Track One"}
    assert body["artists"] == []
    assert body["albums"] == []

    r = await client.get("/api/library/search?type=video")
    body = r.json()
    assert all(m["type"] == "video" for m in body["media"])
    assert len(body["media"]) == 3


@pytest.mark.asyncio
async def test_search_genre_and_decade_filters(client, db_session):
    seed = await seed_library(db_session)
    track_one, track_two = seed["audio"][0], seed["audio"][1]
    track_one.genre = "Classic Rock"
    track_one.genre_category = "Rock"
    track_one.year = 1995
    track_two.genre = "Synthpop"
    track_two.genre_category = "Pop"
    track_two.year = 2005
    await db_session.commit()

    r = await client.get("/api/library/search?q=Track&genre=Rock")
    body = r.json()
    assert {m["title"] for m in body["media"]} == {"Track One"}

    r = await client.get("/api/library/search?q=Track&decade=2000")
    body = r.json()
    assert {m["title"] for m in body["media"]} == {"Track Two"}

    r = await client.get("/api/library/search?q=Track&genre=Rock&decade=2000")
    body = r.json()
    assert body["media"] == []


@pytest.mark.asyncio
async def test_search_field_scope(client, db_session):
    await seed_library(db_session)

    r = await client.get("/api/library/search?q=Alpha&field=artist")
    body = r.json()
    assert any(a["name"] == "Alpha Band" for a in body["artists"])
    assert body["albums"] == []

    r = await client.get("/api/library/search?q=Second&field=album")
    body = r.json()
    assert body["artists"] == []
    assert any(a["title"] == "Second Album" for a in body["albums"])

    r = await client.get("/api/library/search?q=Track&field=title")
    body = r.json()
    assert len(body["media"]) >= 3
    assert body["artists"] == []
    assert body["albums"] == []


@pytest.mark.asyncio
async def test_library_filters(client, db_session):
    seed = await seed_library(db_session)
    track_one, track_two = seed["audio"][0], seed["audio"][1]
    track_one.genre_category = "Rock"
    track_one.year = 1995
    track_two.genre_category = "Pop"
    track_two.year = 2005
    await db_session.commit()

    r = await client.get("/api/library/filters")
    assert r.status_code == 200
    body = r.json()
    # Rock comes before Pop in genre_map.yaml's category order
    assert body["genres"] == ["Rock", "Pop"]
    assert body["decades"] == [2000, 1990]


# ---------------------------------------------------------------------------
# GET /api/library/media/{id}/cover
# ---------------------------------------------------------------------------

@pytest.mark.asyncio
async def test_cover_no_album(client, db_session):
    data = await seed_library(db_session)
    # Orphan track has no album
    orphan = next(m for m in data["audio"] if m.title == "Orphan Track")
    r = await client.get(f"/api/library/media/{orphan.id}/cover")
    assert r.status_code == 404


@pytest.mark.asyncio
async def test_cover_album_no_art(client, db_session):
    data = await seed_library(db_session)
    # album1 has no cover_art_path
    track = data["audio"][0]
    r = await client.get(f"/api/library/media/{track.id}/cover")
    assert r.status_code == 404


@pytest.mark.asyncio
async def test_cover_404_media(client):
    r = await client.get("/api/library/media/9999/cover")
    assert r.status_code == 404
