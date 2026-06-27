# Downloader Settings Tab + yt-dlp Configurability — TODO

**Status:** Complete (2026-06-27)
**Branch:** `feature/ytdlp-downloader-settings/base`

Combines four prior research docs (`P:\ytdlp-auto-update.md`, `P:\ytdlp-path-template.md`, `P:\ytdlp-preferred-format.md`, `P:\ytdlp-url-sanitization.md`) plus a new admin Settings tab to host the two configurable values.

## Backend

- [x] `backend/app/services/app_config.py` — add `ytdlp_preferred_format` (default `"mkv"`) and `ytdlp_path_template` (default `"{artist}/{artist} - {title}"`) to `_CONFIG_DEFAULTS`
- [x] `backend/app/api/admin.py`
  - [x] `AppConfigResponse` — add both fields
  - [x] `AppConfigUpdate` — add both fields + validators (format allowlist; template var allowlist/`..`/empty checks)
  - [x] `get_config` — return both new keys
  - [x] `_sanitize_youtube_url()` helper + wire into `start_ytdlp_download()` (422 on pure playlist URLs)
- [x] `backend/app/services/ytdlp_service.py`
  - [x] `_sanitize_for_path()` / `_render_path_template()` helpers
  - [x] `_build_ytdlp_cmd()` — `path_template` + `preferred_format` params, fallback format chain, write directly to templated path
  - [x] `_find_downloaded_file()` — take rendered subpath
  - [x] delete `_move_to_music_videos()`
  - [x] `run_download()` — fetch both config values, drop the move step
- [x] `entrypoint.sh` — non-fatal `pip install --upgrade yt-dlp` block before supervisord exec

## Frontend

- [x] `frontend/src/api/admin.ts` — extend `AppConfig` interface with both new fields
- [x] `frontend/src/components/DownloadVideoModal.tsx` — `sanitizeYouTubeUrl()`, wire into URL input, inline error + disabled Next
- [x] `frontend/src/components/SettingsModal.tsx` — new admin-only "Downloader" tab (format `<select>`, path template `<input>`)

## Verification

- [x] `pytest` in `backend/` passes, incl. updated/new tests for template rendering and the removed move step
- [x] `docker compose up --build` — entrypoint logs yt-dlp version (updated or fallback)
- [x] Settings → Downloader tab loads/saves both fields; invalid template → inline error
- [x] Download modal cleans `&list=`, `/shorts/`, `/live/`, `youtu.be` URLs; blocks pure playlist URLs
- [x] Real download lands at `{artist}/{artist} - {title}.ext` (no `Music Videos/`), scanner picks it up
- [x] `mp4` preferred format produces `.mp4` output (or falls back to `.mkv` when codecs are incompatible)

## Notes

Breaking change accepted: the new default path template drops the old `Music Videos/` subfolder for **new** downloads. Existing files/DB rows are untouched.
