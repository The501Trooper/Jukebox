# YouTube Audio Downloader (Singles + Albums) — TODO

**Status:** Not started (design approved 2026-10-04)
**Branch:** `feature/ytdlp-audio-downloader/base`

Adds an audio-only mode to the existing YouTube downloader. Command flags come
from the user's standalone `Download.ps1` MUSIC section (`-f bestaudio
--extract-audio --embed-metadata`, cookies, download archive); the workflow
mirrors the existing video flow (background task → scan → `ytdlp_complete`
broadcast). Files are laid out like the rest of the music library.

## Design decisions

- **Scope:** single tracks and YouTube Music **albums** only. Album URLs are
  recognised by list ID prefix `OLAK5uy_` (`…/playlist?list=OLAK5uy_…`) or a
  `/browse/MPREb_…` path. Any other playlist (`PL…`, `RD…`, etc.) is rejected
  with 422. A URL with both `v=` and `list=` is treated as a single track.
- **Fully automatic metadata:** no metadata step in the modal. Tags are derived
  from yt-dlp's `.info.json` and normalised server-side:
  - `artist` — first entry of `artists`, else `artist`, else `uploader` with a
    trailing ` - Topic` stripped
  - `albumartist` — the album's primary artist (same value for every track of
    an album, so featured-artist tracks don't split the album); singles use
    `artist`
  - `album`, `date` (`release_year`, else `upload_date` year)
  - `tracknumber` — `playlist_index` for albums; `track_number` if present
    for singles; omitted otherwise
- **Tags + path agree:** tags written with Mutagen after download; file moved
  to `<download_path>/{albumartist}/{album}/{NN} - {title}.{ext}`
  (`{albumartist}/Singles/{title}.{ext}` when there is no album). Path parts
  sanitised with the existing `_sanitize_for_path()`. Existing destination →
  skip that track (not an error).
- **Staging:** yt-dlp writes to a `tempfile.mkdtemp(prefix="jukebox-ytdlp-")`
  dir in system temp (not under the download root, so a concurrent scan can't
  pick up half-processed files); always removed in `finally`.
- **Path components:** sanitised, trailing dots/spaces stripped (NAS/SMB
  safe), capped at 150 chars, `.`/`..`/empty fall back to `Unknown …`.
- **Format:** new `app_config` key `ytdlp_audio_format`, allowlist `m4a`
  (default, no re-encode) and `mp3`. Opus/Ogg is excluded because the scanner
  can't read embedded Ogg cover art (`scanner.py` handles only APIC / FLAC
  pictures / MP4 `covr`).
- **Cover art:** `--embed-thumbnail --convert-thumbnails jpg`, center-cropped
  to square via ffmpeg postprocessor args.
- **Archive:** separate `archive-audio.txt` (video uses `archive.txt`) — the
  same YouTube ID would otherwise block audio after video or vice versa.
- **Partial album failure:** `--ignore-errors`; success if ≥1 track was
  downloaded; broadcast includes `added`, `skipped` (destination already
  existed), and `errors` (yt-dlp `ERROR:` lines). All tracks already in the
  archive → error "nothing new to download".

## Backend

- [ ] `backend/app/services/app_config.py` — add `ytdlp_audio_format: "m4a"`
  to `_CONFIG_DEFAULTS`
- [ ] `backend/app/api/admin.py`
  - [ ] `AppConfigResponse` / `AppConfigUpdate` / `get_config` — add
    `ytdlp_audio_format` + validator (`{"m4a", "mp3"}`)
  - [ ] `YtDlpDownloadRequest` — add `mode: Literal["video", "audio"] = "video"`;
    `artist`/`title` optional, required only when `mode == "video"`
  - [ ] New `_sanitize_youtube_audio_url(raw) -> (url, is_album)` — wraps the
    existing `_sanitize_youtube_url` (unchanged); on its playlist error,
    returns a canonical album URL for `OLAK5uy_` lists / `MPREb_` browse IDs,
    else raises
  - [ ] `start_ytdlp_download()` — dispatch to `run_audio_download(url,
    is_album)` for audio mode
- [ ] New `backend/app/services/ytdlp_audio.py` (reuses helpers from
  `ytdlp_service.py`)
  - [ ] `_build_ytdlp_audio_cmd(url, staging_dir, audio_format, is_album)` —
    `-f bestaudio[ext=m4a]/bestaudio -x --audio-format <fmt>
    --embed-thumbnail --convert-thumbnails jpg` + square-crop ppa,
    `--embed-metadata --write-info-json --referer`, `--js-runtimes deno
    --remote-components ejs:github`, cookies, `archive-audio.txt`,
    `--yes-playlist --ignore-errors` for albums / `--no-playlist` for singles,
    `--no-write-playlist-metafiles`, `-o <staging>/%(id)s.%(ext)s`
  - [ ] `_audio_tags_from_info(info, album_artist_override)` → dataclass
    (artist, albumartist, album, title, tracknumber, year)
  - [ ] `_audio_dest_path(download_path, tags, ext)`
  - [ ] `_write_audio_tags(file_path, tags)` — Mutagen easy tags (EasyMP4 /
    EasyID3)
  - [ ] `run_audio_download(url, is_album)` — staging → yt-dlp → per-file
    tag + move → `_ensure_media_root` → `scan_root` → broadcast
    `{"event": "ytdlp_complete", "mode": "audio", "status", "added",
    "skipped", "errors", "album", "artist"}`; cleanup staging in `finally`
- [ ] `backend/app/services/ytdlp_service.py` — video broadcast gains
  `"mode": "video"` (additive)

## Frontend

- [ ] `frontend/src/api/admin.ts` — `AppConfig.ytdlp_audio_format`
- [ ] `frontend/src/api/client.ts` — `downloadVideo` → `startDownload({url,
  mode, artist?, title?})` (keep call sites working)
- [ ] `frontend/src/store/uiStore.ts` — `YtdlpResult` type with `mode`,
  `added`, `skipped`, `errors`, `album`
- [ ] `frontend/src/api/websocket.ts` — pass new fields through
- [ ] `frontend/src/components/DownloadVideoModal.tsx`
  - [ ] Header "Download"; Video | Audio segmented toggle on URL step
  - [ ] `sanitizeYouTubeUrl(raw, allowAlbum)` mirrors backend album rules
  - [ ] Audio: URL → Download (skip meta step) → loading → success
    ("Added N tracks — Album", plus skipped/errors if any) / error
  - [ ] Video flow unchanged
- [ ] `frontend/src/components/SettingsModal.tsx` — Downloader tab: "Preferred
  audio format" `<select>` (m4a / mp3)

## Tests

- [ ] `backend/tests/test_ytdlp_audio_downloader.py`
  - [ ] URL sanitizer: single, `watch?v=&list=OLAK…` → single, album list,
    `MPREb_` browse, `PL…` rejected, video mode still rejects albums
  - [ ] `_build_ytdlp_audio_cmd` flags for single vs album, format, archive
  - [ ] `_audio_tags_from_info`: multiple artists, ` - Topic` suffix, no
    album, album track numbers, year fallback
  - [ ] `_audio_dest_path`: album, singles, unsafe characters
  - [ ] `_write_audio_tags` round-trip on generated tiny m4a and mp3
  - [ ] `run_audio_download` with mocked subprocess: partial failure,
    staging cleanup, existing-destination skip
  - [ ] Config: `ytdlp_audio_format` default + validator
  - [ ] Endpoint: audio mode needs no artist/title; video still does
- [ ] Full `pytest` passes

## Verification

- [ ] Real single download through the UI lands at
  `Artist/Album/NN - Title.m4a` (or `Artist/Singles/…`), tags correct
  (ffprobe), square cover shows in Library tree, plays
- [ ] Real album download: all tracks numbered, single album in the tree,
  progress/result message correct
- [ ] Playlist URL in audio mode → inline error, no request
- [ ] `mp3` preferred format produces `.mp3`
- [ ] Downloading the video then the audio of the same ID both succeed
  (separate archives)
- [ ] Video download still works unchanged

## Docs

- [ ] `docs/api-reference.md` — `POST /api/admin/ytdlp` `mode`, config key
- [ ] `docs/environment-variables.md` — note `archive-audio.txt` beside
  `archive.txt` under `JUKEBOX_YTDLP_ARCHIVE_PATH`
- [ ] `CLAUDE.md` Current Status; ROADMAP item → `[x]`

## Out of scope (tracked separately)

- **Convert downloads to preferred format** — admin action in Settings →
  Downloader; see ROADMAP backlog "Downloader" section.
- Generic playlists, metadata editing UI, Opus output.
