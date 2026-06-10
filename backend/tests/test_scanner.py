import pytest

from app.db.models import Artist, Media, MediaRoot, MediaType
from app.services.scanner import _first_artist, repair_split_artists


@pytest.mark.parametrize(
    "raw, expected",
    [
        ("AC/DC", "AC/DC"),
        ("Artist A / Artist B", "Artist A"),
        ("Artist A; Artist B; Artist C", "Artist A"),
        ("Artist A feat. Artist B", "Artist A"),
        ("Artist A featuring Artist B", "Artist A"),
        ("Artist A ft. Artist B", "Artist A"),
        ("Solo Artist", "Solo Artist"),
    ],
)
def test_first_artist(raw, expected):
    assert _first_artist(raw) == expected


@pytest.mark.asyncio
async def test_repair_split_artists_merges_back_together(db_session):
    root = MediaRoot(path="/media/music", label="Music", enabled=True)
    db_session.add(root)
    await db_session.flush()

    ac = Artist(name="AC")
    dc = Artist(name="DC")
    db_session.add_all([ac, dc])
    await db_session.flush()

    db_session.add_all([
        Media(title="Thunderstruck", file_path="/media/music/thunderstruck.mp3",
              type=MediaType.AUDIO, artist_id=ac.id, media_root_id=root.id),
        Media(title="Back in Black", file_path="/media/music/back-in-black.mp3",
              type=MediaType.AUDIO, artist_id=dc.id, media_root_id=root.id),
    ])
    await db_session.flush()

    await repair_split_artists(db_session, [(["AC", "DC"], "AC/DC")])
    await db_session.commit()

    from sqlalchemy import select

    artists = (await db_session.execute(select(Artist))).scalars().all()
    names = {a.name for a in artists}
    assert names == {"AC/DC"}

    merged = artists[0]
    media_rows = (await db_session.execute(
        select(Media).where(Media.artist_id == merged.id)
    )).scalars().all()
    assert {m.title for m in media_rows} == {"Thunderstruck", "Back in Black"}
