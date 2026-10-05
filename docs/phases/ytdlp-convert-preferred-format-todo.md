# Convert Downloads to Preferred Format — TODO

**Status:** Implemented 2026-10-04 — awaiting Docker verification
**Branch:** `feature/ytdlp-convert-preferred-format/base` (branched from
`feature/ytdlp-audio-downloader/base` — needs `ytdlp_audio_format`; merge after it)

An admin-only maintenance action in Settings → Downloader that converts every
downloaded file not already in the preferred audio/video format into that
format. Motivation: YouTube doesn't always offer the preferred container at
download time, and a user wants every downloaded file to share one format for
**consistency** (codecs inside don't matter). Manual trigger only — never run
automatically after a download.

## Design decisions

- **Scope:** every non-missing `media_files` row whose `media_root` path equals
  the yt-dlp download root (`settings.ytdlp_download_path`, default
  `/data/downloads` via `ytdlp_service._resolve_download_path()`). Files copied
  into that folder by hand are included (accepted trade-off).
- **Classification by extension:** audio = `.m4a .mp3 .opus .ogg .flac .wav
  .aac`, target `ytdlp_audio_format`; video = `.mkv .mp4 .webm .mov .avi
  .m4v`, target `ytdlp_preferred_format`. Any other extension → ignored.
  Already in target extension → not counted.
- **Skips (reported):** file belongs to the currently playing media
  (`ffmpeg_player.now_playing.media_id`); target path already exists (name
  collision).
- **Video:** try lossless remux first
  (`-map 0:V:0 -map 0:a:0 -c copy -map_metadata 0` — capital `V` skips an
  embedded cover picture); if ffmpeg exits non-zero,
  re-encode at low priority (`nice -n 19` on POSIX, `-threads 2`):
  - `mp4` / `mkv` / `mov` → `libx264 -preset veryfast -crf 20 -pix_fmt yuv420p`
    + `aac -b:a 192k` (`mp4`/`mov` add `-movflags +faststart`)
  - `webm` → `libvpx-vp9 -crf 32 -b:v 0 -row-mt 1` + `libopus -b:a 160k`
  - Both remux and re-encode keep only the main video stream (`0:V:0`) and
    first audio stream (`0:a:0`); embedded thumbnails, subtitles and
    attachments are dropped (the scanner generates video posters itself).
- **Audio** (always re-encode; tags + cover carried over):
  - → `mp3`: `-map 0:a -map 0:v? -c:a libmp3lame -q:a 0 -c:v copy
    -id3v2_version 3 -disposition:v attached_pic -map_metadata 0`
  - → `m4a`: `-map 0:a -map 0:v? -c:a aac -b:a 256k -c:v copy
    -disposition:v attached_pic -map_metadata 0`
- **Safe swap:** write to hidden temp `.<name>.converting.<ext>` beside the
  original → ffprobe the result: must open and its duration must be within
  1.0 s of the original's → `os.replace` temp → final name → delete original →
  update `media_files.file_path` in place (same row id, so play history,
  playlists and queue keep working). Any failure: delete temp, original
  untouched, error recorded, continue with next file.
- **Final-review hardening (2026-10-04):** order is swap → update row →
  delete original (a failed row update removes the new file and keeps the
  original; a failed delete of the original is only a warning). The swap and
  row update run under `scanner.root_lock(root_id)`, which `scan_root` holds
  for a whole scan, so a scan triggered by a finishing download can't race a
  swap. The scanner now ignores hidden (dot) files, so `.converting` temps are
  never indexed, and each job starts by deleting leftover `.*.converting.*`
  temps under the download root. Ogg/Opus sources take tags from the audio
  stream (`-map_metadata 0:s:a:0`). Audio maps `0:a:0` (first audio stream).
- **One job at a time:** module-level running flag; `POST` while running → 409.
- **Progress:** WebSocket `ytdlp_convert_progress {done, total, current}`
  after each file; `ytdlp_convert_complete {converted, remuxed, reencoded,
  audio, skipped, failed, errors}` at the end, where `converted = remuxed +
  reencoded + audio`, `skipped`/`failed` are counts and `errors` lists
  `"<file name>: <reason>"` for every skip and failure.
- **Race note:** a track that starts playing mid-conversion keeps its open
  file descriptor on Linux, so replacing/deleting underneath it is safe.

## Backend

- [x] New `backend/app/services/format_converter.py`
  - [x] `classify(path) -> ("audio" | "video" | None)`
  - [x] `target_path(path, target_ext) -> str`
  - [x] `build_remux_cmd`, `build_video_reencode_cmd`, `build_audio_cmd`
  - [x] `probe_duration(path) -> float | None` (ffprobe)
  - [x] `convert_file(path, kind, target_ext) -> ConvertOutcome`
    (`remuxed` | `reencoded` | `converted`), raises on failure, cleans temp
  - [x] `find_candidates(session, download_root, video_ext, audio_ext)`
  - [x] `run_conversion()` — orchestrates, skips, updates rows, broadcasts,
    running flag
- [x] `backend/app/api/admin.py`
  - [x] `GET /api/admin/ytdlp/convert/preview` (admin) → `{audio, video, total, running}`
  - [x] `POST /api/admin/ytdlp/convert` (admin) → 202 / 409

## Frontend

- [x] `frontend/src/api/admin.ts` — `apiGetConvertPreview`, `apiStartConvert`
- [x] `frontend/src/store/uiStore.ts` — `convertProgress`, `convertResult`
- [x] `frontend/src/api/websocket.ts` — handle both events
- [x] `frontend/src/components/SettingsModal.tsx` — Downloader tab
  "Maintenance" section: count text, **Convert…** button, confirm step,
  progress bar, result summary

## Tests

- [x] `backend/tests/test_format_converter.py` (real ffmpeg on tiny generated
  files; skip if ffmpeg missing): classify/target path; m4a→mp3 and mp3→m4a keep
  title/artist/album tags and cover; mkv(h264/aac)→mp4 remux; mp4(h264)→webm
  falls back to re-encode; failed duration check leaves original and no temp;
  candidates exclude missing files, other roots, files already in format;
  orchestrator skips now-playing media and name collisions, updates the
  `media_files` row in place, broadcasts progress/complete; 409 when running;
  admin-only.
- [x] `frontend/tests/downloader.spec.ts` — Maintenance section shows the
  count (intercepted preview) and the confirm step posts the convert request
  (intercepted).

## Verification

- [x] Full `pytest` + Playwright downloader spec pass
- [ ] Docker: convert a few real downloads (one mkv→mp4 remux, one audio
  m4a→mp3); files replaced, still play, still in the same playlists, cover art
  intact

## Docs

- [x] `docs/api-reference.md` — two endpoints + two WebSocket events
- [ ] `CLAUDE.md` Current Status; ROADMAP item → `[x]`

## Out of scope

- Automatic conversion after download
- Converting files outside the download root
- Per-file selection UI, cancel button
