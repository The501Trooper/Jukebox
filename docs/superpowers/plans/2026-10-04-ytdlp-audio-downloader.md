# YouTube Audio Downloader Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add an audio-only mode (single tracks + YouTube Music albums) to the existing yt-dlp Download modal, filing tagged files at `Artist/Album/NN - Title.ext`.

**Architecture:** A new `backend/app/services/ytdlp_audio.py` module runs yt-dlp into a temp staging dir, derives clean tags from each track's `.info.json`, writes them with Mutagen, moves files into the download root, scans, and broadcasts `ytdlp_complete`. `POST /api/admin/ytdlp` gains `mode: "video" | "audio"`; the existing video path is untouched apart from an additive `mode` field in its broadcast. The React modal gains a Video | Audio toggle; audio skips the metadata step.

**Tech Stack:** FastAPI, Pydantic v2, Mutagen, yt-dlp, ffmpeg, pytest/pytest-asyncio, React + Zustand, Playwright.

**Spec:** `docs/phases/ytdlp-audio-downloader-todo.md`

## Global Constraints

- Branch: `feature/ytdlp-audio-downloader/base`. Never commit to `main`. Never create a PR — push the branch and tell the user.
- Run tests before every commit (`cd backend && pytest -q` for backend tasks).
- Audio formats allowlist: `{"m4a", "mp3"}`, default `"m4a"`. No Opus/Ogg.
- Album URLs: list ID prefix `OLAK5uy_` or browse ID prefix `MPREb_`. All other playlists → 422 / inline error. A URL with `v=` is a single track even if it carries `list=`.
- Layout: `{albumartist}/{album}/{NN} - {title}.{ext}`; no album → `{albumartist}/Singles/{title}.{ext}`. Existing destination → skip, not error.
- Audio archive file: `archive-audio.txt` in `JUKEBOX_YTDLP_ARCHIVE_PATH` (video keeps `archive.txt`).
- Fully automatic metadata — no metadata step in the modal for audio.
- Video flow behaviour must not change. Existing tests in `backend/tests/test_ytdlp_downloader_settings.py` and `backend/tests/test_admin.py` must keep passing unmodified.
- Out of scope: the "Convert downloads to preferred format" action (backlog only), generic playlists, tag editing UI.

## Review Focus

1. Track/album names with `/`, `:`, trailing dots, `..`, or 300+ characters → must produce a safe, single path component (no traversal, no SMB-illegal trailing dot, no ENAMETOOLONG). Pinned in Task 3.
2. Album where some tracks credit featured artists (`artists: ["Main", "Guest"]` vs `["Guest", "Main"]`) → every track lands in one `albumartist/album` folder. Pinned in Task 3.
3. yt-dlp exits non-zero because one album track failed while others succeeded → still success, with the error listed. Pinned in Task 5.
4. Every track already in `archive-audio.txt` → user sees a clear "nothing new" error, not "yt-dlp failed (exit 0)". Pinned in Task 5.
5. Downloaded file already exists at the destination (re-download after archive reset) → skipped, original file untouched, staging still cleaned up. Pinned in Task 5.

---

### Task 1: `ytdlp_audio_format` config key

**Files:**
- Modify: `backend/app/services/app_config.py:12-20`
- Modify: `backend/app/api/admin.py` (`AppConfigResponse`, `_ALLOWED_YTDLP_FORMATS` area, `AppConfigUpdate`, `get_config`)
- Test: `backend/tests/test_ytdlp_audio_downloader.py` (create)

**Interfaces:**
- Produces: config key `"ytdlp_audio_format"` readable via `app.services.app_config.get_config_value(session, "ytdlp_audio_format")`; `GET /api/admin/config` returns `ytdlp_audio_format: str`; `PATCH` accepts it.

- [ ] **Step 1: Write the failing tests** — create `backend/tests/test_ytdlp_audio_downloader.py`:

```python
import pytest
from httpx import AsyncClient


# ---------------------------------------------------------------------------
# Admin config — ytdlp_audio_format
# ---------------------------------------------------------------------------

@pytest.mark.asyncio
async def test_admin_config_includes_audio_format_default(admin_client: AsyncClient):
    resp = await admin_client.get("/api/admin/config")
    assert resp.status_code == 200
    assert resp.json()["ytdlp_audio_format"] == "m4a"


@pytest.mark.asyncio
async def test_admin_config_updates_audio_format(admin_client: AsyncClient):
    resp = await admin_client.patch("/api/admin/config", json={"ytdlp_audio_format": "mp3"})
    assert resp.status_code == 204
    resp = await admin_client.get("/api/admin/config")
    assert resp.json()["ytdlp_audio_format"] == "mp3"


@pytest.mark.asyncio
async def test_admin_config_rejects_invalid_audio_format(admin_client: AsyncClient):
    resp = await admin_client.patch("/api/admin/config", json={"ytdlp_audio_format": "opus"})
    assert resp.status_code == 422
```

- [ ] **Step 2: Run to verify failure**

Run: `cd backend && pytest tests/test_ytdlp_audio_downloader.py -v`
Expected: FAIL (`KeyError: 'ytdlp_audio_format'` / 204 instead of 422).

- [ ] **Step 3: Implement**

`backend/app/services/app_config.py` — add to `_CONFIG_DEFAULTS` after `ytdlp_path_template`:

```python
    "ytdlp_audio_format": "m4a",
```

`backend/app/api/admin.py`:
- `AppConfigResponse`: add `ytdlp_audio_format: str` after `ytdlp_path_template: str`.
- After `_ALLOWED_YTDLP_FORMATS = {...}` add:

```python
_ALLOWED_YTDLP_AUDIO_FORMATS = {"m4a", "mp3"}
```

- `AppConfigUpdate`: add field `ytdlp_audio_format: str | None = None` and validator:

```python
    @field_validator("ytdlp_audio_format")
    @classmethod
    def validate_ytdlp_audio_format(cls, v: str | None) -> str | None:
        if v is not None and v not in _ALLOWED_YTDLP_AUDIO_FORMATS:
            raise ValueError(f"Must be one of: {', '.join(sorted(_ALLOWED_YTDLP_AUDIO_FORMATS))}")
        return v
```

- `get_config`: add `ytdlp_audio_format=await _get_config_value(db, "ytdlp_audio_format"),`.

- [ ] **Step 4: Run to verify pass**

Run: `cd backend && pytest tests/test_ytdlp_audio_downloader.py tests/test_ytdlp_downloader_settings.py -v`
Expected: all PASS.

- [ ] **Step 5: Commit**

```bash
git add backend/app/services/app_config.py backend/app/api/admin.py backend/tests/test_ytdlp_audio_downloader.py
git commit -m "feat: add ytdlp_audio_format config key (m4a/mp3)"
```

---

### Task 2: Audio URL sanitizer (singles + albums)

**Files:**
- Modify: `backend/app/api/admin.py` (directly below `_sanitize_youtube_url`)
- Test: `backend/tests/test_ytdlp_audio_downloader.py`

**Interfaces:**
- Consumes: existing `_sanitize_youtube_url(raw: str) -> str` (raises `ValueError` on playlists) — do not modify it.
- Produces: `_sanitize_youtube_audio_url(raw: str) -> tuple[str, bool]` returning `(canonical_url, is_album)`; raises `ValueError` with message containing `"Playlists aren't supported"` for non-album playlists.

- [ ] **Step 1: Write the failing tests** — append to the test file (add `from app.api.admin import _sanitize_youtube_audio_url` to the imports at the top):

```python
# ---------------------------------------------------------------------------
# Audio URL sanitization
# ---------------------------------------------------------------------------

def test_audio_url_single_track():
    assert _sanitize_youtube_audio_url("https://music.youtube.com/watch?v=dQw4w9WgXcQ&si=x") == \
        ("https://www.youtube.com/watch?v=dQw4w9WgXcQ", False)


def test_audio_url_track_inside_album_is_single():
    url = "https://music.youtube.com/watch?v=dQw4w9WgXcQ&list=OLAK5uy_kTpYkqf1abc"
    assert _sanitize_youtube_audio_url(url) == ("https://www.youtube.com/watch?v=dQw4w9WgXcQ", False)


def test_audio_url_album_list():
    url = "https://music.youtube.com/playlist?list=OLAK5uy_kTpYkqf1abc-_9&si=zz"
    assert _sanitize_youtube_audio_url(url) == \
        ("https://music.youtube.com/playlist?list=OLAK5uy_kTpYkqf1abc-_9", True)


def test_audio_url_album_list_on_www_host():
    url = "https://www.youtube.com/playlist?list=OLAK5uy_kTpYkqf1abc"
    assert _sanitize_youtube_audio_url(url) == \
        ("https://music.youtube.com/playlist?list=OLAK5uy_kTpYkqf1abc", True)


def test_audio_url_album_browse():
    url = "https://music.youtube.com/browse/MPREb_AbCdEf12345"
    assert _sanitize_youtube_audio_url(url) == ("https://music.youtube.com/browse/MPREb_AbCdEf12345", True)


@pytest.mark.parametrize("url", [
    "https://www.youtube.com/playlist?list=PLAbc123",
    "https://music.youtube.com/playlist?list=RDCLAK5uy_abc",
    "https://music.youtube.com/browse/VLPLAbc123",
    "https://music.youtube.com/playlist?list=OLAK5uy_bad%2Fchars",
])
def test_audio_url_rejects_playlists(url):
    with pytest.raises(ValueError, match="Playlists aren't supported"):
        _sanitize_youtube_audio_url(url)


def test_audio_url_passes_through_non_youtube():
    assert _sanitize_youtube_audio_url("https://example.com/a.mp3") == ("https://example.com/a.mp3", False)
```

- [ ] **Step 2: Run to verify failure**

Run: `cd backend && pytest tests/test_ytdlp_audio_downloader.py -v -k audio_url`
Expected: FAIL with `ImportError: cannot import name '_sanitize_youtube_audio_url'`.

- [ ] **Step 3: Implement** — in `backend/app/api/admin.py`, directly after `_sanitize_youtube_url`:

```python
_ALBUM_LIST_PREFIX = "OLAK5uy_"
_ALBUM_BROWSE_PREFIX = "MPREb_"
_YT_LIST_ID_RE = re.compile(r'^[A-Za-z0-9_-]+$')
_AUDIO_PLAYLIST_ERROR = (
    "Playlists aren't supported. Paste a single track or a YouTube Music album link."
)


def _sanitize_youtube_audio_url(raw: str) -> tuple[str, bool]:
    """Return (clean URL, is_album) for audio downloads.

    Single tracks are canonicalised exactly like video downloads. YouTube Music
    album links (OLAK5uy_ list IDs or MPREb_ browse IDs) are accepted; any other
    playlist raises ValueError.
    """
    try:
        return _sanitize_youtube_url(raw), False
    except ValueError:
        pass

    parsed = urlparse(raw.strip())
    list_id = (parse_qs(parsed.query).get("list") or [""])[0]
    if list_id.startswith(_ALBUM_LIST_PREFIX) and _YT_LIST_ID_RE.match(list_id):
        return f"https://music.youtube.com/playlist?list={list_id}", True

    segments = [s for s in parsed.path.split("/") if s]
    if (
        len(segments) >= 2
        and segments[0] == "browse"
        and segments[1].startswith(_ALBUM_BROWSE_PREFIX)
        and _YT_LIST_ID_RE.match(segments[1])
    ):
        return f"https://music.youtube.com/browse/{segments[1]}", True

    raise ValueError(_AUDIO_PLAYLIST_ERROR)
```

- [ ] **Step 4: Run to verify pass**

Run: `cd backend && pytest tests/test_ytdlp_audio_downloader.py tests/test_ytdlp_downloader_settings.py -v`
Expected: all PASS.

- [ ] **Step 5: Commit**

```bash
git add backend/app/api/admin.py backend/tests/test_ytdlp_audio_downloader.py
git commit -m "feat: accept YouTube Music album URLs for audio downloads"
```

---

### Task 3: Tag derivation + destination path (pure functions)

**Files:**
- Create: `backend/app/services/ytdlp_audio.py`
- Test: `backend/tests/test_ytdlp_audio_downloader.py`

**Interfaces:**
- Consumes: `app.services.ytdlp_service._sanitize_for_path(value: str) -> str`; `app.services.scanner._first_artist(name: str) -> str`.
- Produces (in `app.services.ytdlp_audio`):
  - `@dataclass AudioTags(title: str, artist: str, albumartist: str, album: str | None, tracknumber: int | None, year: int | None)`
  - `_primary_artist(info: dict) -> str`
  - `_choose_album_artist(infos: list[dict]) -> str`
  - `_audio_tags_from_info(info: dict, album_artist: str | None = None, is_album: bool = False) -> AudioTags`
  - `_audio_dest_path(download_path: str, tags: AudioTags, ext: str) -> str` (`ext` includes the dot)

- [ ] **Step 1: Write the failing tests** — append (add `import os` and `from app.services.ytdlp_audio import AudioTags, _audio_dest_path, _audio_tags_from_info, _choose_album_artist, _primary_artist` to the imports):

```python
# ---------------------------------------------------------------------------
# Tag derivation
# ---------------------------------------------------------------------------

def test_primary_artist_prefers_artists_list():
    assert _primary_artist({"artists": ["Daft Punk", "Pharrell"], "artist": "Daft Punk, Pharrell"}) == "Daft Punk"


def test_primary_artist_strips_topic_suffix():
    assert _primary_artist({"uploader": "Daft Punk - Topic"}) == "Daft Punk"


def test_primary_artist_reduces_semicolon_compound():
    assert _primary_artist({"artist": "A; B"}) == "A"


def test_primary_artist_unknown():
    assert _primary_artist({}) == "Unknown Artist"


def test_choose_album_artist_majority_wins_over_featured():
    infos = [
        {"playlist_index": 2, "artists": ["Guest", "Main"]},
        {"playlist_index": 1, "artists": ["Main"]},
        {"playlist_index": 3, "artists": ["Main", "Guest"]},
    ]
    assert _choose_album_artist(infos) == "Main"


def test_choose_album_artist_tie_uses_first_track():
    infos = [{"playlist_index": 2, "artists": ["B"]}, {"playlist_index": 1, "artists": ["A"]}]
    assert _choose_album_artist(infos) == "A"


def test_tags_single_with_album():
    info = {"track": "Get Lucky", "title": "Daft Punk - Get Lucky (Official Audio)",
            "artists": ["Daft Punk", "Pharrell Williams"], "album": "Random Access Memories",
            "release_year": 2013, "track_number": 8, "playlist_index": None}
    assert _audio_tags_from_info(info) == AudioTags(
        title="Get Lucky", artist="Daft Punk", albumartist="Daft Punk",
        album="Random Access Memories", tracknumber=8, year=2013,
    )


def test_tags_single_without_album_or_track():
    info = {"title": "Some Song", "uploader": "Indie - Topic", "upload_date": "20210305"}
    assert _audio_tags_from_info(info) == AudioTags(
        title="Some Song", artist="Indie", albumartist="Indie", album=None, tracknumber=None, year=2021,
    )


def test_tags_album_uses_playlist_index_and_album_artist():
    info = {"track": "Lose Yourself to Dance", "artists": ["Pharrell Williams", "Daft Punk"],
            "album": "Random Access Memories", "playlist_index": 6, "track_number": 99,
            "release_date": "20130517"}
    tags = _audio_tags_from_info(info, album_artist="Daft Punk", is_album=True)
    assert tags.artist == "Pharrell Williams"
    assert tags.albumartist == "Daft Punk"
    assert tags.tracknumber == 6
    assert tags.year == 2013


def test_tags_album_falls_back_to_playlist_title():
    info = {"title": "T", "artists": ["A"], "playlist_index": 1, "playlist_title": "Album - Discovery"}
    assert _audio_tags_from_info(info, album_artist="A", is_album=True).album == "Discovery"


# ---------------------------------------------------------------------------
# Destination path
# ---------------------------------------------------------------------------

def _tags(**kw):
    base = dict(title="Get Lucky", artist="Daft Punk", albumartist="Daft Punk",
                album="Random Access Memories", tracknumber=8, year=2013)
    base.update(kw)
    return AudioTags(**base)


def test_dest_path_album(tmp_path):
    assert _audio_dest_path(str(tmp_path), _tags(), ".m4a") == \
        os.path.join(str(tmp_path), "Daft Punk", "Random Access Memories", "08 - Get Lucky.m4a")


def test_dest_path_album_without_track_number(tmp_path):
    assert _audio_dest_path(str(tmp_path), _tags(tracknumber=None), ".m4a").endswith(
        os.path.join("Random Access Memories", "Get Lucky.m4a"))


def test_dest_path_single_goes_to_singles(tmp_path):
    assert _audio_dest_path(str(tmp_path), _tags(album=None), ".mp3") == \
        os.path.join(str(tmp_path), "Daft Punk", "Singles", "Get Lucky.mp3")


def test_dest_path_sanitizes_unsafe_components(tmp_path):
    path = _audio_dest_path(str(tmp_path), _tags(albumartist="AC/DC", album="..", title="What?. "), ".m4a")
    assert path == os.path.join(str(tmp_path), "AC_DC", "Unknown Album", "08 - What_.m4a")


def test_dest_path_truncates_long_components(tmp_path):
    path = _audio_dest_path(str(tmp_path), _tags(title="x" * 400), ".m4a")
    assert len(os.path.basename(path)) <= 160
```

- [ ] **Step 2: Run to verify failure**

Run: `cd backend && pytest tests/test_ytdlp_audio_downloader.py -v`
Expected: FAIL with `ModuleNotFoundError: No module named 'app.services.ytdlp_audio'`.

- [ ] **Step 3: Implement** — create `backend/app/services/ytdlp_audio.py`:

```python
"""yt-dlp audio-only downloads (single tracks + YouTube Music albums)."""
import logging
import os
import re
from collections import Counter
from dataclasses import dataclass

from app.services.scanner import _first_artist
from app.services.ytdlp_service import _sanitize_for_path

log = logging.getLogger(__name__)

_TOPIC_SUFFIX = " - Topic"
_ALBUM_TITLE_PREFIX_RE = re.compile(r"^Album\s*[-–]\s*")
_MAX_COMPONENT_LEN = 150


@dataclass
class AudioTags:
    title: str
    artist: str
    albumartist: str
    album: str | None
    tracknumber: int | None
    year: int | None


def _primary_artist(info: dict) -> str:
    """First credited artist for a track, from yt-dlp's info dict."""
    artists = info.get("artists")
    if isinstance(artists, list) and artists:
        raw = str(artists[0])
    else:
        raw = str(info.get("artist") or info.get("creator") or info.get("uploader") or info.get("channel") or "")
    if raw.endswith(_TOPIC_SUFFIX):
        raw = raw[: -len(_TOPIC_SUFFIX)]
    raw = raw.strip()
    return _first_artist(raw) if raw else "Unknown Artist"


def _choose_album_artist(infos: list[dict]) -> str:
    """Most frequent primary artist across an album's tracks; ties go to the earliest track."""
    ordered = sorted(infos, key=lambda i: i.get("playlist_index") or 0)
    counts = Counter(_primary_artist(i) for i in ordered)
    return counts.most_common(1)[0][0] if counts else "Unknown Artist"


def _year_from_info(info: dict) -> int | None:
    if isinstance(info.get("release_year"), int):
        return info["release_year"]
    for key in ("release_date", "upload_date"):
        value = str(info.get(key) or "")
        if len(value) >= 4 and value[:4].isdigit():
            return int(value[:4])
    return None


def _audio_tags_from_info(info: dict, album_artist: str | None = None, is_album: bool = False) -> AudioTags:
    artist = _primary_artist(info)
    album = (info.get("album") or "").strip() or None
    if album is None and is_album and info.get("playlist_title"):
        album = _ALBUM_TITLE_PREFIX_RE.sub("", str(info["playlist_title"])).strip() or None
    track = info.get("playlist_index") if is_album else info.get("track_number")
    return AudioTags(
        title=(info.get("track") or info.get("title") or "Unknown Title").strip(),
        artist=artist,
        albumartist=album_artist or artist,
        album=album,
        tracknumber=track if isinstance(track, int) and track > 0 else None,
        year=_year_from_info(info),
    )


def _safe_component(value: str, fallback: str) -> str:
    """Filesystem-safe single path component (no traversal, NAS-safe, length-capped)."""
    cleaned = _sanitize_for_path(value)[:_MAX_COMPONENT_LEN].rstrip(". ")
    return cleaned or fallback


def _audio_dest_path(download_path: str, tags: AudioTags, ext: str) -> str:
    artist_dir = _safe_component(tags.albumartist, "Unknown Artist")
    title = _safe_component(tags.title, "Unknown Title")
    if tags.album:
        album_dir = _safe_component(tags.album, "Unknown Album")
        name = f"{tags.tracknumber:02d} - {title}" if tags.tracknumber else title
    else:
        album_dir = "Singles"
        name = title
    return os.path.join(download_path, artist_dir, album_dir, f"{name}{ext}")
```

Note: `_safe_component("..", ...)` → `_sanitize_for_path("..")` is `".."`, `rstrip(". ")` → `""` → fallback. `"What?. "` → `"What_. "` → `"What_"`.

- [ ] **Step 4: Run to verify pass**

Run: `cd backend && pytest tests/test_ytdlp_audio_downloader.py -v`
Expected: all PASS.

- [ ] **Step 5: Commit**

```bash
git add backend/app/services/ytdlp_audio.py backend/tests/test_ytdlp_audio_downloader.py
git commit -m "feat: derive audio tags and library path from yt-dlp info"
```

---

### Task 4: Write tags with Mutagen

**Files:**
- Modify: `backend/app/services/ytdlp_audio.py`
- Test: `backend/tests/test_ytdlp_audio_downloader.py`

**Interfaces:**
- Consumes: `AudioTags` (Task 3).
- Produces: `_write_audio_tags(file_path: str, tags: AudioTags) -> None` — overwrites title/artist/albumartist/album/tracknumber/date; deletes album/tracknumber/date when the corresponding field is `None`; preserves embedded cover art. Raises `RuntimeError` if Mutagen can't open the file.

- [ ] **Step 1: Write the failing tests** — append (add `import shutil`, `import subprocess` and `from mutagen import File as MutagenFile` plus `_write_audio_tags` to the `ytdlp_audio` import):

```python
# ---------------------------------------------------------------------------
# Tag writing (needs ffmpeg to generate fixtures)
# ---------------------------------------------------------------------------

_HAS_FFMPEG = shutil.which("ffmpeg") is not None


def _make_audio(path, codec_args):
    subprocess.run(
        ["ffmpeg", "-y", "-loglevel", "error", "-f", "lavfi", "-i", "anullsrc=r=44100:cl=mono",
         "-t", "0.5", *codec_args, "-metadata", "album=Stale Album", "-metadata", "track=7", str(path)],
        check=True,
    )


@pytest.mark.skipif(not _HAS_FFMPEG, reason="ffmpeg not available")
@pytest.mark.parametrize("ext,codec_args", [(".m4a", ["-c:a", "aac"]), (".mp3", ["-c:a", "libmp3lame"])])
def test_write_audio_tags_round_trip(tmp_path, ext, codec_args):
    path = tmp_path / f"t{ext}"
    _make_audio(path, codec_args)
    _write_audio_tags(str(path), _tags())
    tags = MutagenFile(str(path), easy=True)
    assert tags["title"] == ["Get Lucky"]
    assert tags["artist"] == ["Daft Punk"]
    assert tags["albumartist"] == ["Daft Punk"]
    assert tags["album"] == ["Random Access Memories"]
    assert tags["tracknumber"][0].split("/")[0] == "8"
    assert tags["date"] == ["2013"]


@pytest.mark.skipif(not _HAS_FFMPEG, reason="ffmpeg not available")
def test_write_audio_tags_removes_stale_album_for_singles(tmp_path):
    path = tmp_path / "t.m4a"
    _make_audio(path, ["-c:a", "aac"])
    _write_audio_tags(str(path), _tags(album=None, tracknumber=None, year=None))
    tags = MutagenFile(str(path), easy=True)
    assert "album" not in tags
    assert "tracknumber" not in tags
    assert "date" not in tags


def test_write_audio_tags_rejects_non_audio(tmp_path):
    path = tmp_path / "x.m4a"
    path.write_bytes(b"not audio")
    with pytest.raises(RuntimeError):
        _write_audio_tags(str(path), _tags())
```

- [ ] **Step 2: Run to verify failure**

Run: `cd backend && pytest tests/test_ytdlp_audio_downloader.py -v -k write_audio`
Expected: FAIL with `ImportError: cannot import name '_write_audio_tags'`.

- [ ] **Step 3: Implement** — in `ytdlp_audio.py` add `from mutagen import File as MutagenFile` to imports and:

```python
def _write_audio_tags(file_path: str, tags: AudioTags) -> None:
    """Overwrite the file's core tags so the scanner sees exactly these values."""
    try:
        audio = MutagenFile(file_path, easy=True)
    except Exception as exc:
        raise RuntimeError(f"Could not read audio file {file_path}: {exc}") from exc
    if audio is None:
        raise RuntimeError(f"Unsupported audio file: {file_path}")
    if audio.tags is None:
        audio.add_tags()

    values = {
        "title": tags.title,
        "artist": tags.artist,
        "albumartist": tags.albumartist,
        "album": tags.album,
        "tracknumber": str(tags.tracknumber) if tags.tracknumber else None,
        "date": str(tags.year) if tags.year else None,
    }
    for key, value in values.items():
        if value is not None:
            audio[key] = value
        elif key in audio:
            del audio[key]
    audio.save()
```

- [ ] **Step 4: Run to verify pass**

Run: `cd backend && pytest tests/test_ytdlp_audio_downloader.py -v`
Expected: all PASS (ffmpeg is installed locally and in the container).

- [ ] **Step 5: Commit**

```bash
git add backend/app/services/ytdlp_audio.py backend/tests/test_ytdlp_audio_downloader.py
git commit -m "feat: write normalized tags to downloaded audio with Mutagen"
```

---

### Task 5: yt-dlp command + download pipeline

**Files:**
- Modify: `backend/app/services/ytdlp_audio.py`
- Test: `backend/tests/test_ytdlp_audio_downloader.py`

**Interfaces:**
- Consumes: Tasks 3–4 functions; from `app.services.ytdlp_service`: `_resolve_download_path() -> str`, `_ensure_media_root(session, download_path) -> MediaRoot`; `app.services.scanner.scan_root(session, root, covers_dir)`; `app.ws.state.manager.broadcast(dict)`; `app.db.session.AsyncSessionLocal`; `app.services.app_config.get_config_value`.
- Produces:
  - `AUDIO_ARCHIVE_FILENAME = "archive-audio.txt"`
  - `_build_ytdlp_audio_cmd(url: str, staging_dir: str, audio_format: str, is_album: bool) -> list[str]`
  - `_collect_staged_downloads(staging_dir: str) -> list[tuple[str, dict]]` — `(audio_path, info)` pairs
  - `_ytdlp_error_lines(output: str) -> list[str]`
  - `@dataclass FinalizeResult(added: list[str], skipped: list[str], album: str | None, artist: str | None)`
  - `_finalize_downloads(downloads, download_path: str, is_album: bool) -> FinalizeResult`
  - `async run_audio_download(url: str, is_album: bool) -> None` — broadcasts `{"event": "ytdlp_complete", "mode": "audio", "status": "success", "added": int, "skipped": int, "errors": list[str], "album": str | None, "artist": str | None}` or `{"event": "ytdlp_complete", "mode": "audio", "status": "error", "message": str}`

- [ ] **Step 1: Write the failing tests** — append (add `import json`, `from unittest.mock import AsyncMock, patch`, and the new names to the `ytdlp_audio` import; also `from app.services import ytdlp_audio`):

```python
# ---------------------------------------------------------------------------
# Command builder
# ---------------------------------------------------------------------------

def test_build_audio_cmd_single(tmp_path, monkeypatch):
    monkeypatch.setattr(ytdlp_audio.settings, "ytdlp_cookies_path", "")
    monkeypatch.setattr(ytdlp_audio.settings, "ytdlp_archive_path", "/arch")
    cmd = _build_ytdlp_audio_cmd("https://www.youtube.com/watch?v=abc", str(tmp_path), "m4a", is_album=False)
    assert cmd[0] == "yt-dlp"
    assert cmd[cmd.index("-f") + 1] == "bestaudio[ext=m4a]/bestaudio"
    assert "-x" in cmd and cmd[cmd.index("--audio-format") + 1] == "m4a"
    assert "--embed-thumbnail" in cmd and "--embed-metadata" in cmd and "--write-info-json" in cmd
    assert "--no-playlist" in cmd and "--yes-playlist" not in cmd
    assert cmd[cmd.index("--download-archive") + 1] == os.path.join("/arch", "archive-audio.txt")
    assert cmd[cmd.index("-o") + 1] == os.path.join(str(tmp_path), "%(id)s.%(ext)s")
    assert "--cookies" not in cmd
    assert cmd[-1] == "https://www.youtube.com/watch?v=abc"


def test_build_audio_cmd_album_mp3(tmp_path, monkeypatch):
    monkeypatch.setattr(ytdlp_audio.settings, "ytdlp_cookies_path", "/c")
    monkeypatch.setattr(ytdlp_audio.settings, "ytdlp_archive_path", "")
    cmd = _build_ytdlp_audio_cmd("https://music.youtube.com/playlist?list=OLAK5uy_x", str(tmp_path), "mp3", is_album=True)
    assert cmd[cmd.index("--audio-format") + 1] == "mp3"
    assert "--yes-playlist" in cmd and "--ignore-errors" in cmd and "--no-playlist" not in cmd
    assert cmd[cmd.index("--cookies") + 1] == os.path.join("/c", "cookies.txt")
    assert "--download-archive" not in cmd


# ---------------------------------------------------------------------------
# Staging / finalize
# ---------------------------------------------------------------------------

def _stage(staging, vid, info, ext=".m4a", payload=b"audio"):
    (staging / f"{vid}{ext}").write_bytes(payload)
    (staging / f"{vid}.info.json").write_text(json.dumps(info), encoding="utf-8")


def test_collect_staged_downloads_pairs_info_with_audio(tmp_path):
    _stage(tmp_path, "aaa", {"id": "aaa"})
    (tmp_path / "bbb.info.json").write_text("{}", encoding="utf-8")  # failed track: info only
    (tmp_path / "ccc.jpg").write_bytes(b"thumb")
    result = _collect_staged_downloads(str(tmp_path))
    assert result == [(str(tmp_path / "aaa.m4a"), {"id": "aaa"})]


def test_ytdlp_error_lines():
    out = "[youtube] x: Downloading\nERROR: [youtube] bbb: Video unavailable\nWARNING: meh\n"
    assert _ytdlp_error_lines(out) == ["[youtube] bbb: Video unavailable"]


def test_finalize_album_moves_and_skips_existing(tmp_path):
    staging = tmp_path / "stage"
    staging.mkdir()
    dl = tmp_path / "dl"
    _stage(staging, "t1", {"track": "One", "artists": ["Main"], "album": "LP", "playlist_index": 1})
    _stage(staging, "t2", {"track": "Two", "artists": ["Guest", "Main"], "album": "LP", "playlist_index": 2})
    existing = dl / "Main" / "LP" / "02 - Two.m4a"
    existing.parent.mkdir(parents=True)
    existing.write_bytes(b"original")

    downloads = _collect_staged_downloads(str(staging))
    with patch("app.services.ytdlp_audio._write_audio_tags") as write_tags:
        result = _finalize_downloads(downloads, str(dl), is_album=True)

    assert result.added == ["One"] and result.skipped == ["Two"]
    assert result.album == "LP" and result.artist == "Main"
    assert (dl / "Main" / "LP" / "01 - One.m4a").read_bytes() == b"audio"
    assert existing.read_bytes() == b"original"
    write_tags.assert_called_once()


# ---------------------------------------------------------------------------
# run_audio_download (subprocess, DB, scan, broadcast mocked)
# ---------------------------------------------------------------------------

class _FakeSessionCtx:
    async def __aenter__(self):
        return object()

    async def __aexit__(self, *exc):
        return False


@pytest.fixture
def pipeline(tmp_path, monkeypatch):
    dl = tmp_path / "dl"
    staging = tmp_path / "stage"
    staging.mkdir()
    monkeypatch.setattr(ytdlp_audio, "_resolve_download_path", lambda: str(dl))
    monkeypatch.setattr(ytdlp_audio.tempfile, "mkdtemp", lambda **kw: str(staging))
    monkeypatch.setattr(ytdlp_audio, "AsyncSessionLocal", lambda: _FakeSessionCtx())
    monkeypatch.setattr(ytdlp_audio, "get_config_value", AsyncMock(return_value="m4a"))
    monkeypatch.setattr(ytdlp_audio, "_write_audio_tags", lambda path, tags: None)
    monkeypatch.setattr(ytdlp_audio, "_ensure_media_root", AsyncMock(return_value=object()))
    scan = AsyncMock()
    monkeypatch.setattr(ytdlp_audio.scanner_service, "scan_root", scan)
    broadcast = AsyncMock()
    monkeypatch.setattr(ytdlp_audio.manager, "broadcast", broadcast)
    return {"dl": dl, "staging": staging, "scan": scan, "broadcast": broadcast, "monkeypatch": monkeypatch}


def _fake_ytdlp(pipeline, returncode, stdout="", stderr="", stage=None):
    async def run(cmd):
        if stage:
            stage(pipeline["staging"])
        return returncode, stdout, stderr
    pipeline["monkeypatch"].setattr(ytdlp_audio, "_run_ytdlp", run)


@pytest.mark.asyncio
async def test_run_audio_download_partial_album_failure_is_success(pipeline):
    def stage(s):
        _stage(s, "t1", {"track": "One", "artists": ["Main"], "album": "LP", "playlist_index": 1})
    _fake_ytdlp(pipeline, 1, stderr="ERROR: [youtube] t2: Video unavailable\n", stage=stage)

    await ytdlp_audio.run_audio_download("https://music.youtube.com/playlist?list=OLAK5uy_x", True)

    msg = pipeline["broadcast"].await_args.args[0]
    assert msg["event"] == "ytdlp_complete" and msg["mode"] == "audio" and msg["status"] == "success"
    assert msg["added"] == 1 and msg["skipped"] == 0
    assert msg["errors"] == ["[youtube] t2: Video unavailable"]
    assert msg["album"] == "LP" and msg["artist"] == "Main"
    pipeline["scan"].assert_awaited_once()
    assert not pipeline["staging"].exists()


@pytest.mark.asyncio
async def test_run_audio_download_all_archived_reports_nothing_new(pipeline):
    _fake_ytdlp(pipeline, 0, stdout="[download] abc: has already been recorded in the archive\n")
    await ytdlp_audio.run_audio_download("https://www.youtube.com/watch?v=abc", False)
    msg = pipeline["broadcast"].await_args.args[0]
    assert msg["status"] == "error" and msg["mode"] == "audio"
    assert "audio download archive" in msg["message"]
    pipeline["scan"].assert_not_awaited()


@pytest.mark.asyncio
async def test_run_audio_download_hard_failure(pipeline):
    _fake_ytdlp(pipeline, 1, stderr="ERROR: Sign in to confirm you're not a bot\n")
    await ytdlp_audio.run_audio_download("https://www.youtube.com/watch?v=abc", False)
    msg = pipeline["broadcast"].await_args.args[0]
    assert msg["status"] == "error"
    assert "Sign in to confirm" in msg["message"]
    assert not pipeline["staging"].exists()


@pytest.mark.asyncio
async def test_run_audio_download_only_skips_does_not_scan(pipeline):
    existing = pipeline["dl"] / "A" / "Singles" / "Song.m4a"
    existing.parent.mkdir(parents=True)
    existing.write_bytes(b"original")
    _fake_ytdlp(pipeline, 0, stage=lambda s: _stage(s, "abc", {"title": "Song", "artists": ["A"]}))

    await ytdlp_audio.run_audio_download("https://www.youtube.com/watch?v=abc", False)

    msg = pipeline["broadcast"].await_args.args[0]
    assert msg["status"] == "success" and msg["added"] == 0 and msg["skipped"] == 1
    assert existing.read_bytes() == b"original"
    pipeline["scan"].assert_not_awaited()
    assert not pipeline["staging"].exists()
```

- [ ] **Step 2: Run to verify failure**

Run: `cd backend && pytest tests/test_ytdlp_audio_downloader.py -v`
Expected: FAIL with `ImportError` for `_build_ytdlp_audio_cmd`.

- [ ] **Step 3: Implement** — in `ytdlp_audio.py`, extend imports:

```python
import asyncio
import glob
import json
import logging
import os
import re
import shutil
import tempfile
from collections import Counter
from dataclasses import dataclass, field

from mutagen import File as MutagenFile

from app.config import settings
from app.db.session import AsyncSessionLocal
from app.services import scanner as scanner_service
from app.services.app_config import get_config_value
from app.services.scanner import _first_artist
from app.services.ytdlp_service import _ensure_media_root, _resolve_download_path, _sanitize_for_path
from app.ws.state import manager
```

Then add:

```python
AUDIO_ARCHIVE_FILENAME = "archive-audio.txt"
_INFO_SUFFIX = ".info.json"
_NON_AUDIO_EXTS = {".json", ".jpg", ".jpeg", ".png", ".webp", ".part", ".ytdl"}
# Center-crop the (often 16:9) YouTube thumbnail to a square before embedding.
_SQUARE_COVER_PPA = (
    "ThumbnailsConvertor+FFmpeg_o:-c:v mjpeg -qmin 1 -qscale:v 1 "
    "-vf crop=\"'if(gt(ih,iw),iw,ih)':'if(gt(iw,ih),ih,iw)'\""
)


def _build_ytdlp_audio_cmd(url: str, staging_dir: str, audio_format: str, is_album: bool) -> list[str]:
    cmd = [
        "yt-dlp",
        "-f", "bestaudio[ext=m4a]/bestaudio",
        "-x", "--audio-format", audio_format,
        "--embed-thumbnail", "--convert-thumbnails", "jpg",
        "--ppa", _SQUARE_COVER_PPA,
        "--embed-metadata",
        "--write-info-json", "--no-write-playlist-metafiles",
        "--referer", "https://www.youtube.com/",
        # YouTube's player JS needs a JS runtime to deobfuscate signatures.
        "--js-runtimes", "deno",
        "--remote-components", "ejs:github",
    ]
    cmd += ["--yes-playlist", "--ignore-errors"] if is_album else ["--no-playlist"]
    if settings.ytdlp_cookies_path:
        cmd += ["--cookies", os.path.join(settings.ytdlp_cookies_path, "cookies.txt")]
    if settings.ytdlp_archive_path:
        cmd += ["--download-archive", os.path.join(settings.ytdlp_archive_path, AUDIO_ARCHIVE_FILENAME)]
    cmd += ["-o", os.path.join(staging_dir, "%(id)s.%(ext)s"), url]
    return cmd


async def _run_ytdlp(cmd: list[str]) -> tuple[int, str, str]:
    """Run yt-dlp and return (returncode, stdout, stderr)."""
    proc = await asyncio.create_subprocess_exec(
        *cmd, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE,
    )
    out, err = await proc.communicate()
    return proc.returncode, out.decode(errors="replace"), err.decode(errors="replace")


def _collect_staged_downloads(staging_dir: str) -> list[tuple[str, dict]]:
    """Pair each <id>.info.json with its extracted audio file; info-only entries are dropped."""
    downloads = []
    for info_path in sorted(glob.glob(os.path.join(glob.escape(staging_dir), f"*{_INFO_SUFFIX}"))):
        stem = info_path[: -len(_INFO_SUFFIX)]
        audio = [
            p for p in glob.glob(f"{glob.escape(stem)}.*")
            if os.path.splitext(p)[1].lower() not in _NON_AUDIO_EXTS
        ]
        if not audio:
            continue
        with open(info_path, encoding="utf-8") as f:
            downloads.append((audio[0], json.load(f)))
    return downloads


def _ytdlp_error_lines(output: str) -> list[str]:
    return [line[len("ERROR: "):].strip() for line in output.splitlines() if line.startswith("ERROR: ")]


@dataclass
class FinalizeResult:
    added: list[str] = field(default_factory=list)
    skipped: list[str] = field(default_factory=list)
    album: str | None = None
    artist: str | None = None


def _finalize_downloads(downloads: list[tuple[str, dict]], download_path: str, is_album: bool) -> FinalizeResult:
    """Tag each staged file and move it into the library; skip files whose destination exists."""
    result = FinalizeResult()
    album_artist = _choose_album_artist([info for _, info in downloads]) if is_album else None
    for audio_path, info in sorted(downloads, key=lambda d: d[1].get("playlist_index") or 0):
        tags = _audio_tags_from_info(info, album_artist=album_artist, is_album=is_album)
        result.album = result.album or tags.album
        result.artist = result.artist or tags.albumartist
        dest = _audio_dest_path(download_path, tags, os.path.splitext(audio_path)[1])
        if os.path.exists(dest):
            log.info("Audio download skipped, destination exists: %s", dest)
            result.skipped.append(tags.title)
            continue
        _write_audio_tags(audio_path, tags)
        os.makedirs(os.path.dirname(dest), exist_ok=True)
        shutil.move(audio_path, dest)
        result.added.append(tags.title)
    return result


async def run_audio_download(url: str, is_album: bool) -> None:
    """Full pipeline: yt-dlp → tag → move into library → scan → broadcast."""
    download_path = _resolve_download_path()
    # System temp, not under download_path, so a concurrent scan never sees half-processed files.
    staging_dir = tempfile.mkdtemp(prefix="jukebox-ytdlp-")
    async with AsyncSessionLocal() as session:
        try:
            audio_format = await get_config_value(session, "ytdlp_audio_format")
            cmd = _build_ytdlp_audio_cmd(url, staging_dir, audio_format, is_album)
            log.info("Starting yt-dlp (audio): %s", " ".join(cmd))
            returncode, stdout, stderr = await _run_ytdlp(cmd)

            downloads = _collect_staged_downloads(staging_dir)
            if not downloads:
                if "has already been recorded in the archive" in stdout + stderr:
                    raise RuntimeError("Already in the audio download archive — nothing new to download.")
                raise RuntimeError(f"yt-dlp failed (exit {returncode}):\n{stderr[-1000:]}")

            result = await asyncio.to_thread(_finalize_downloads, downloads, download_path, is_album)
            if result.added:
                root = await _ensure_media_root(session, download_path)
                await scanner_service.scan_root(session, root, settings.covers_dir)

            await manager.broadcast({
                "event": "ytdlp_complete",
                "mode": "audio",
                "status": "success",
                "added": len(result.added),
                "skipped": len(result.skipped),
                "errors": _ytdlp_error_lines(stderr),
                "album": result.album,
                "artist": result.artist,
            })
            log.info("yt-dlp audio download complete: %d added, %d skipped", len(result.added), len(result.skipped))

        except Exception as exc:
            log.error("yt-dlp audio download failed: %s", exc)
            await manager.broadcast({"event": "ytdlp_complete", "mode": "audio", "status": "error", "message": str(exc)})
        finally:
            shutil.rmtree(staging_dir, ignore_errors=True)
```

- [ ] **Step 4: Run to verify pass**

Run: `cd backend && pytest tests/test_ytdlp_audio_downloader.py -v`
Expected: all PASS.

- [ ] **Step 5: Commit**

```bash
git add backend/app/services/ytdlp_audio.py backend/tests/test_ytdlp_audio_downloader.py
git commit -m "feat: yt-dlp audio download pipeline (stage, tag, file, scan)"
```

---

### Task 6: Endpoint `mode` dispatch + video broadcast `mode`

**Files:**
- Modify: `backend/app/api/admin.py` (`YtDlpDownloadRequest`, `start_ytdlp_download`, imports)
- Modify: `backend/app/services/ytdlp_service.py:167,172` (broadcast dicts)
- Test: `backend/tests/test_ytdlp_audio_downloader.py`

**Interfaces:**
- Consumes: `_sanitize_youtube_audio_url` (Task 2), `ytdlp_audio.run_audio_download(url, is_album)` (Task 5).
- Produces: `POST /api/admin/ytdlp` body `{"url": str, "mode": "video" | "audio" = "video", "artist": str = "", "title": str = ""}` → 202 `{"status": "started"}`; video broadcasts include `"mode": "video"`.

- [ ] **Step 1: Write the failing tests** — append (add `from unittest.mock import Mock` to imports):

```python
# ---------------------------------------------------------------------------
# Endpoint
# ---------------------------------------------------------------------------

@pytest.mark.asyncio
async def test_endpoint_audio_single_needs_no_artist_or_title(advanced_client):
    with patch("app.api.admin.ytdlp_audio.run_audio_download", new=Mock()) as run:
        r = await advanced_client.post("/api/admin/ytdlp", json={
            "url": "https://music.youtube.com/watch?v=dQw4w9WgXcQ", "mode": "audio"})
    assert r.status_code == 202
    run.assert_called_once_with("https://www.youtube.com/watch?v=dQw4w9WgXcQ", False)


@pytest.mark.asyncio
async def test_endpoint_audio_album(advanced_client):
    with patch("app.api.admin.ytdlp_audio.run_audio_download", new=Mock()) as run:
        r = await advanced_client.post("/api/admin/ytdlp", json={
            "url": "https://music.youtube.com/playlist?list=OLAK5uy_abc", "mode": "audio"})
    assert r.status_code == 202
    run.assert_called_once_with("https://music.youtube.com/playlist?list=OLAK5uy_abc", True)


@pytest.mark.asyncio
async def test_endpoint_audio_rejects_playlist(advanced_client):
    r = await advanced_client.post("/api/admin/ytdlp", json={
        "url": "https://www.youtube.com/playlist?list=PLabc", "mode": "audio"})
    assert r.status_code == 422
    assert "Playlists aren't supported" in r.json()["detail"]


@pytest.mark.asyncio
async def test_endpoint_audio_requires_url(advanced_client):
    r = await advanced_client.post("/api/admin/ytdlp", json={"url": "  ", "mode": "audio"})
    assert r.status_code == 422


@pytest.mark.asyncio
async def test_endpoint_video_still_requires_artist_and_title(advanced_client):
    r = await advanced_client.post("/api/admin/ytdlp", json={
        "url": "https://www.youtube.com/watch?v=dQw4w9WgXcQ", "mode": "video"})
    assert r.status_code == 422


@pytest.mark.asyncio
async def test_endpoint_video_rejects_album_url(advanced_client):
    r = await advanced_client.post("/api/admin/ytdlp", json={
        "url": "https://music.youtube.com/playlist?list=OLAK5uy_abc", "artist": "A", "title": "T"})
    assert r.status_code == 422


@pytest.mark.asyncio
async def test_endpoint_rejects_unknown_mode(advanced_client):
    r = await advanced_client.post("/api/admin/ytdlp", json={
        "url": "https://www.youtube.com/watch?v=dQw4w9WgXcQ", "mode": "podcast"})
    assert r.status_code == 422


@pytest.mark.asyncio
async def test_endpoint_audio_requires_advanced(basic_client):
    r = await basic_client.post("/api/admin/ytdlp", json={
        "url": "https://www.youtube.com/watch?v=dQw4w9WgXcQ", "mode": "audio"})
    assert r.status_code == 403
```

- [ ] **Step 2: Run to verify failure**

Run: `cd backend && pytest tests/test_ytdlp_audio_downloader.py -v -k endpoint`
Expected: FAIL (`AttributeError: ... has no attribute 'ytdlp_audio'` / 422 for audio).

- [ ] **Step 3: Implement**

`backend/app/api/admin.py`:
- Change `from app.services import ytdlp_service` to `from app.services import ytdlp_audio, ytdlp_service`.
- Ensure `from typing import Literal` is imported (add if missing).
- Replace the request model and endpoint:

```python
class YtDlpDownloadRequest(BaseModel):
    url: str
    mode: Literal["video", "audio"] = "video"
    artist: str = ""
    title: str = ""
```

```python
@router.post("/ytdlp", status_code=202)
async def start_ytdlp_download(
    body: YtDlpDownloadRequest,
    background_tasks: BackgroundTasks,
    _: User = Depends(require_role("advanced")),
):
    """Kick off a yt-dlp download in the background. Requires Advanced or Admin role."""
    url = body.url.strip()
    if body.mode == "audio":
        if not url:
            raise HTTPException(status_code=422, detail="url is required")
        try:
            url, is_album = _sanitize_youtube_audio_url(url)
        except ValueError as exc:
            raise HTTPException(status_code=422, detail=str(exc))
        background_tasks.add_task(ytdlp_audio.run_audio_download, url, is_album)
        return {"status": "started"}

    artist = body.artist.strip()
    title = body.title.strip()
    if not url or not artist or not title:
        raise HTTPException(status_code=422, detail="url, artist, and title are all required")
    try:
        url = _sanitize_youtube_url(url)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc))
    background_tasks.add_task(ytdlp_service.run_download, url, artist, title)
    return {"status": "started"}
```

Also rename the section comment above it from `# yt-dlp video downloader` to `# yt-dlp downloader (video + audio)`.

`backend/app/services/ytdlp_service.py` — add `"mode": "video"` to both broadcast dicts in `run_download`:

```python
            await manager.broadcast({"event": "ytdlp_complete", "mode": "video", "status": "success", "title": title, "artist": artist})
```
```python
            await manager.broadcast({"event": "ytdlp_complete", "mode": "video", "status": "error", "message": str(exc)})
```

- [ ] **Step 4: Run the full backend suite**

Run: `cd backend && pytest -q`
Expected: all pass (previous baseline 228 passed / 8 skipped, plus the new tests).

- [ ] **Step 5: Commit**

```bash
git add backend/app/api/admin.py backend/app/services/ytdlp_service.py backend/tests/test_ytdlp_audio_downloader.py
git commit -m "feat: audio mode on POST /api/admin/ytdlp"
```

---

### Task 7: Frontend — modal toggle, API, store, settings

**Files:**
- Modify: `frontend/src/api/client.ts:123-128`
- Modify: `frontend/src/api/admin.ts:1-10`
- Modify: `frontend/src/store/uiStore.ts:38,54`
- Modify: `frontend/src/api/websocket.ts:145-152`
- Modify: `frontend/src/components/DownloadVideoModal.tsx`
- Modify: `frontend/src/components/LibraryTree.tsx:282-283`
- Modify: `frontend/src/components/SettingsModal.tsx` (`DownloaderTab`)
- Test: `frontend/tests/downloader.spec.ts` (create)

**Interfaces:**
- Consumes: Task 6 endpoint and `ytdlp_complete` payloads; Task 1 config key.
- Produces: `startDownload(req: DownloadRequest)`; `YtdlpResult` type exported from `uiStore.ts`; download button aria-label `"Download from YouTube"`; modal `role="dialog"` `aria-label="Download"`.

- [ ] **Step 1: Write the failing Playwright spec** — create `frontend/tests/downloader.spec.ts`:

```ts
import { test, expect } from '@playwright/test'
import { loginAsAdmin } from './helpers'

test.describe('YouTube downloader modal', () => {
  test.beforeEach(async ({ page }) => {
    await loginAsAdmin(page)
    await page.getByRole('button', { name: 'Download from YouTube' }).click()
  })

  test('audio mode blocks regular playlists', async ({ page }) => {
    const dialog = page.getByRole('dialog', { name: 'Download' })
    await dialog.getByRole('button', { name: 'Audio', exact: true }).click()
    await dialog.getByLabel('YouTube URL').fill('https://www.youtube.com/playlist?list=PLabc123')
    await expect(dialog.getByText(/Playlists aren't supported/)).toBeVisible()
    await expect(dialog.getByRole('button', { name: 'Download', exact: true })).toBeDisabled()
  })

  test('audio mode accepts an album link and posts mode=audio', async ({ page }) => {
    let body: unknown = null
    await page.route('**/api/admin/ytdlp', async (route) => {
      body = route.request().postDataJSON()
      await route.fulfill({ status: 202, json: { status: 'started' } })
    })
    const dialog = page.getByRole('dialog', { name: 'Download' })
    await dialog.getByRole('button', { name: 'Audio', exact: true }).click()
    await dialog.getByLabel('YouTube URL').fill('https://music.youtube.com/playlist?list=OLAK5uy_abcDEF123&si=x')
    await dialog.getByRole('button', { name: 'Download', exact: true }).click()
    await expect(dialog.getByText('Downloading…')).toBeVisible()
    expect(body).toEqual({ url: 'https://music.youtube.com/playlist?list=OLAK5uy_abcDEF123', mode: 'audio' })
  })

  test('video mode still asks for artist and title', async ({ page }) => {
    const dialog = page.getByRole('dialog', { name: 'Download' })
    await expect(dialog.getByRole('button', { name: 'Video', exact: true })).toHaveAttribute('aria-pressed', 'true')
    await dialog.getByLabel('YouTube URL').fill('https://www.youtube.com/watch?v=dQw4w9WgXcQ')
    await dialog.getByRole('button', { name: 'Next →' }).click()
    await expect(dialog.getByLabel('Artist')).toBeVisible()
    await expect(dialog.getByLabel('Title')).toBeVisible()
  })
})
```

- [ ] **Step 2: Run to verify failure** (dev backend on :8000 must be running — see `docs/testing.md`)

Run: `cd frontend && npx playwright test tests/downloader.spec.ts`
Expected: FAIL — no button named "Download from YouTube".

- [ ] **Step 3a: API + store + websocket**

`frontend/src/api/client.ts` — replace the `downloadVideo` export:

```ts
// yt-dlp downloader (video + audio)
export interface DownloadRequest {
  url: string
  mode: 'video' | 'audio'
  artist?: string
  title?: string
}

export const startDownload = (req: DownloadRequest) =>
  request<{ status: string }>('/api/admin/ytdlp', {
    method: 'POST',
    body: JSON.stringify(req),
  })
```

`frontend/src/api/admin.ts` — add `ytdlp_audio_format: string` to `AppConfig` after `ytdlp_path_template`.

`frontend/src/store/uiStore.ts` — above the state interface add:

```ts
export interface YtdlpResult {
  status: 'success' | 'error'
  mode?: 'video' | 'audio'
  message?: string
  title?: string
  artist?: string
  album?: string
  added?: number
  skipped?: number
  errors?: string[]
}
```

and replace both inline `{ status: 'success' | 'error'; message?: string; title?: string; artist?: string }` types (the `ytdlpResult` field and the `setYtdlpResult` parameter) with `YtdlpResult`.

`frontend/src/api/websocket.ts` — replace the `ytdlp_complete` case body:

```ts
      case 'ytdlp_complete':
        useUiStore.getState().setYtdlpResult({
          status: msg.status as 'success' | 'error',
          mode: msg.mode as 'video' | 'audio' | undefined,
          message: msg.message as string | undefined,
          title: msg.title as string | undefined,
          artist: msg.artist as string | undefined,
          album: (msg.album as string | null | undefined) ?? undefined,
          added: msg.added as number | undefined,
          skipped: msg.skipped as number | undefined,
          errors: msg.errors as string[] | undefined,
        })
        break
```

- [ ] **Step 3b: Library button label** — in `frontend/src/components/LibraryTree.tsx` change both `aria-label="Download music video"` and `title="Download music video"` to `"Download from YouTube"`.

- [ ] **Step 3c: Modal** — in `frontend/src/components/DownloadVideoModal.tsx`:

1. Imports: `import { startDownload } from '../api/client'` (replaces `downloadVideo`).

2. Replace `sanitizeYouTubeUrl` with an album-aware version:

```ts
const ALBUM_LIST_PREFIX = 'OLAK5uy_'
const ALBUM_BROWSE_PREFIX = 'MPREb_'
const YT_LIST_ID_RE = /^[A-Za-z0-9_-]+$/

type Mode = 'video' | 'audio'

function sanitizeYouTubeUrl(raw: string, mode: Mode): { url: string; error?: string } {
  let parsed: URL
  try {
    parsed = new URL(raw.trim())
  } catch {
    return { url: raw }  // not a URL at all — let the backend handle it
  }

  if (!YT_HOST_RE.test(parsed.hostname)) {
    return { url: raw }  // not YouTube — pass through
  }

  let videoId: string | null = null

  const vParam = parsed.searchParams.get('v')
  if (vParam) {
    videoId = vParam
  } else if (parsed.hostname === 'youtu.be') {
    videoId = parsed.pathname.slice(1).split('/')[0]
  } else {
    const segments = parsed.pathname.split('/').filter(Boolean)
    if (['shorts', 'live', 'embed'].includes(segments[0]) && segments[1]) {
      videoId = segments[1]
    }
  }

  if (!videoId) {
    if (mode === 'audio') {
      const listId = parsed.searchParams.get('list') ?? ''
      if (listId.startsWith(ALBUM_LIST_PREFIX) && YT_LIST_ID_RE.test(listId)) {
        return { url: `https://music.youtube.com/playlist?list=${listId}` }
      }
      const segments = parsed.pathname.split('/').filter(Boolean)
      if (segments[0] === 'browse' && segments[1]?.startsWith(ALBUM_BROWSE_PREFIX) && YT_LIST_ID_RE.test(segments[1])) {
        return { url: `https://music.youtube.com/browse/${segments[1]}` }
      }
      return {
        url: raw,
        error: "Playlists aren't supported. Paste a single track or a YouTube Music album link.",
      }
    }
    return {
      url: raw,
      error: 'This looks like a playlist URL. Paste a single video URL instead.',
    }
  }

  if (!YT_ID_RE.test(videoId)) {
    return {
      url: raw,
      error: 'Could not extract a valid YouTube video ID from this URL.',
    }
  }

  return { url: `https://www.youtube.com/watch?v=${videoId}` }
}
```

3. State: the input now holds the raw text and sanitization is derived, so switching mode re-validates. Replace the `url`/`urlError` state and `handleUrlChange`:

```ts
  const [mode, setMode] = useState<Mode>('video')
  const [rawUrl, setRawUrl] = useState('')
  const sanitized = sanitizeYouTubeUrl(rawUrl, mode)
  const urlError = rawUrl.trim() ? sanitized.error ?? '' : ''
  const urlReady = !!rawUrl.trim() && !urlError
```

Remove `handleUrlChange`. In `close()`'s reset block replace `setUrl('')`/`setUrlError('')` with `setRawUrl('')` and add `setMode('video')`.

4. `handleDownload`:

```ts
  async function handleDownload() {
    setStep('loading')
    setYtdlpResult(null)
    try {
      await startDownload(
        mode === 'audio'
          ? { url: sanitized.url.trim(), mode }
          : { url: sanitized.url.trim(), mode, artist: artist.trim(), title: title.trim() },
      )
      // Result arrives via WebSocket ytdlp_complete event → useEffect above handles it
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to start download.'
      setErrorMsg(msg)
      setStep('error')
    }
  }

  function handleUrlSubmit() {
    if (!urlReady) return
    if (mode === 'audio') handleDownload()
    else setStep('meta')
  }
```

5. Card + header: add `role="dialog" aria-modal="true" aria-label="Download"` to the card `<div style={styles.card}>`, and change the header text `Download Music Video` → `Download from YouTube`.

6. Step 1 body — replace the URL step block with:

```tsx
        {step === 'url' && (
          <>
            <div style={styles.body}>
              <div style={styles.modeToggle} role="group" aria-label="Download type">
                {(['video', 'audio'] as const).map((m) => (
                  <button
                    key={m}
                    type="button"
                    aria-pressed={mode === m}
                    onClick={() => setMode(m)}
                    style={{ ...styles.modeBtn, ...(mode === m ? styles.modeBtnActive : {}) }}
                  >
                    {m === 'video' ? 'Video' : 'Audio'}
                  </button>
                ))}
              </div>
              <label style={styles.label} htmlFor="yt-url">YouTube URL</label>
              <input
                id="yt-url"
                ref={urlInputRef}
                type="url"
                value={rawUrl}
                onChange={(e) => setRawUrl(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter') handleUrlSubmit() }}
                placeholder={mode === 'audio'
                  ? 'Track or YouTube Music album URL'
                  : 'https://www.youtube.com/watch?v=...'}
                style={styles.input}
              />
              {urlError && (
                <div style={{ fontSize: 11, color: 'var(--text-danger)', marginTop: 6 }}>
                  {urlError}
                </div>
              )}
              {mode === 'audio' && (
                <div style={{ fontSize: 11, color: 'var(--text-secondary)', marginTop: 6 }}>
                  Artist, album, and track info are filled in automatically.
                </div>
              )}
            </div>
            <div style={styles.footer}>
              <button style={styles.secondaryBtn} onClick={close}>Cancel</button>
              <button
                style={{ ...styles.primaryBtn, opacity: urlReady ? 1 : 0.4 }}
                disabled={!urlReady}
                onClick={handleUrlSubmit}
              >
                {mode === 'audio' ? 'Download' : 'Next →'}
              </button>
            </div>
          </>
        )}
```

7. Success body — replace the success `statusSub` contents:

```tsx
            <div style={styles.statusText}>
              {ytdlpResult?.mode === 'audio' && !ytdlpResult.added ? 'Already in library' : 'Added to library!'}
            </div>
            <div style={styles.statusSub}>
              {ytdlpResult?.mode === 'audio'
                ? [
                    `${ytdlpResult.added ?? 0} track${ytdlpResult.added === 1 ? '' : 's'} added`
                      + (ytdlpResult.album ? ` — ${ytdlpResult.album}` : ''),
                    ytdlpResult.skipped ? `${ytdlpResult.skipped} already existed` : null,
                    ytdlpResult.errors?.length ? `${ytdlpResult.errors.length} failed` : null,
                  ].filter(Boolean).join(' · ')
                : ytdlpResult?.artist && ytdlpResult?.title
                  ? `${ytdlpResult.artist} — ${ytdlpResult.title}`
                  : 'The video is now available in the library.'}
            </div>
            {!!ytdlpResult?.errors?.length && (
              <div style={{ ...styles.statusSub, maxHeight: 90, overflowY: 'auto', textAlign: 'left', background: 'var(--bg-secondary)', padding: '8px 10px', borderRadius: 6, marginTop: 8 }}>
                {ytdlpResult.errors.map((e, i) => <div key={i}>{e}</div>)}
              </div>
            )}
```

And in the WebSocket `useEffect`, only auto-close when there are no errors:

```ts
    if (ytdlpResult.status === 'success') {
      setStep('success')
      if (ytdlpResult.errors?.length) return
      // Auto-close after 2.5 s
      const t = setTimeout(close, 2500)
      return () => clearTimeout(t)
    }
```

(keep the existing `else` error branch).

8. Styles — add to `styles`:

```ts
  modeToggle: {
    display: 'flex',
    gap: 4,
    padding: 3,
    marginBottom: 14,
    background: 'var(--bg-secondary)',
    borderRadius: 'var(--radius-md)',
  },
  modeBtn: {
    flex: 1,
    background: 'transparent',
    border: 'none',
    borderRadius: 6,
    padding: '5px 0',
    fontSize: 12,
    fontWeight: 600,
    color: 'var(--text-secondary)',
    cursor: 'pointer',
    fontFamily: 'inherit',
  },
  modeBtnActive: {
    background: 'var(--bg-primary)',
    color: 'var(--text-primary)',
    boxShadow: '0 1px 2px rgba(0,0,0,0.12)',
  },
```

- [ ] **Step 3d: Settings** — in `SettingsModal.tsx` `DownloaderTab`:

Add state and loader:

```ts
  const [audioFormat, setAudioFormat] = useState('m4a')
  const [audioFormatFeedback, setAudioFormatFeedback] = useState('')
```

In the `apiGetConfig().then(cfg => { ... })` block add `setAudioFormat(cfg.ytdlp_audio_format)`.

Handler:

```ts
  async function handleAudioFormatChange(e: React.ChangeEvent<HTMLSelectElement>) {
    const val = e.target.value
    setAudioFormat(val)
    setAudioFormatFeedback('')
    try {
      await apiUpdateConfig({ ytdlp_audio_format: val })
      setAudioFormatFeedback('Saved')
      setTimeout(() => setAudioFormatFeedback(''), 2000)
    } catch {
      setAudioFormatFeedback('Failed to save')
    }
  }
```

Rename the existing field label `Preferred Download Format` → `Preferred Video Format`, and insert after that row:

```tsx
        <div style={s.row}>
          <div>
            <div style={s.fieldLabel}>Preferred Audio Format</div>
            <div style={s.fieldHint}>Format for audio-only downloads. Saved as Artist/Album/NN - Title.</div>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <select
              style={s.select}
              value={audioFormat}
              onChange={handleAudioFormatChange}
              disabled={templateValue === null}
              aria-label="Preferred audio format"
            >
              <option value="m4a">M4A / AAC (default — no re-encode)</option>
              <option value="mp3">MP3 (re-encoded)</option>
            </select>
            {audioFormatFeedback && (
              <span style={{ fontSize: 11, color: audioFormatFeedback === 'Saved' ? 'var(--text-info)' : 'var(--text-danger)' }}>
                {audioFormatFeedback}
              </span>
            )}
          </div>
        </div>
```

Also update the Download Path Template hint to start with `Video downloads only.` so it's clear the template doesn't apply to audio.

If `apiUpdateConfig`'s parameter type is `Partial<AppConfig>`, no further change; if it is an explicit type, add `ytdlp_audio_format?: string` to it.

- [ ] **Step 4: Type-check, build, and run Playwright**

Run: `cd frontend && npx tsc --noEmit && npm run build && npx playwright test`
Expected: tsc clean, build succeeds, all Playwright specs pass (new 3 + existing).

- [ ] **Step 5: Commit**

```bash
git add frontend/src frontend/tests/downloader.spec.ts
git commit -m "feat: Video/Audio toggle in YouTube download modal + audio format setting"
```

---

### Task 8: Real-download verification + docs

**Files:**
- Modify: `docs/api-reference.md`, `docs/environment-variables.md`, `docs/testing.md` (spec list), `docs/phases/ytdlp-audio-downloader-todo.md` (check boxes, status), `ROADMAP.md` (audio item → `[x]`), `CLAUDE.md` (Current Status)

- [ ] **Step 1: Verify the yt-dlp command against real YouTube (local, outside the app)**

Run (from repo root, writes to scratch dir):

```bash
cd backend && python -c "
import subprocess, tempfile
from app.services.ytdlp_audio import _build_ytdlp_audio_cmd
d = tempfile.mkdtemp()
cmd = _build_ytdlp_audio_cmd('https://music.youtube.com/watch?v=<a known Topic track id>', d, 'm4a', False)
cmd = [c for c in cmd if c not in ('--js-runtimes','deno','--remote-components','ejs:github')]  # only if deno is missing locally
print(subprocess.run(cmd).returncode, d)
"
```

Expected: exit 0; staging dir contains `<id>.m4a` + `<id>.info.json`; `ffprobe` shows a square attached picture (width == height). If the `--ppa` crop string is rejected, fix the quoting in `_SQUARE_COVER_PPA` and re-run Task 5 tests.

- [ ] **Step 2: End-to-end in Docker** (the dev PC has Docker Desktop)

```bash
docker compose up --build -d
docker compose logs -f jukebox   # in another terminal
```

In the UI as admin: Library ⬇ → Audio → paste a single track URL → Download. Then a YouTube Music album URL (`OLAK5uy_…`). Then a `PL…` playlist (expect inline error). Then Settings → Downloader → MP3 and download another single.

Check inside the container:

```bash
docker compose exec jukebox bash -c 'find "$JUKEBOX_YTDLP_DOWNLOAD_PATH" -newer /proc/1 -type f | head -50'
docker compose exec jukebox ffprobe -v quiet -show_entries format_tags -of json "<one of the files>"
```

Expected: `Artist/Album/NN - Title.m4a` (single without album → `Artist/Singles/Title.m4a`), tags match the path, album appears once in the Library tree with cover art, tracks play, `.mp3` after switching format. Download the music video of a track you also downloaded as audio — both succeed. Re-run the album URL — "Already in the audio download archive" error. Video download still works.

- [ ] **Step 3: Update docs**

- `docs/api-reference.md` — `POST /api/admin/ytdlp`: document `mode` (`video` default | `audio`), that `artist`/`title` are required only for video, album URL rules, and the audio `ytdlp_complete` payload (`mode, status, added, skipped, errors, album, artist`); `GET/PATCH /api/admin/config`: `ytdlp_audio_format` (`m4a` | `mp3`).
- `docs/environment-variables.md` — under `JUKEBOX_YTDLP_ARCHIVE_PATH`, note audio downloads use `archive-audio.txt` beside `archive.txt`.
- `docs/testing.md` — add `downloader.spec.ts` to the Playwright spec list.
- `docs/phases/ytdlp-audio-downloader-todo.md` — tick completed boxes, set Status to `Complete (<date>)`.
- `ROADMAP.md` — mark "YouTube audio downloader" `[x]` (leave the converter item `[ ]`).
- `CLAUDE.md` Current Status — add a bullet summarising the feature and the `archive-audio.txt` / staging-in-temp decisions; update **Next up**.

- [ ] **Step 4: Commit and push (no PR)**

```bash
git add docs ROADMAP.md CLAUDE.md
git commit -m "docs: YouTube audio downloader"
git push -u origin feature/ytdlp-audio-downloader/base
```

Tell the user the branch is pushed and ready for them to open a PR.
