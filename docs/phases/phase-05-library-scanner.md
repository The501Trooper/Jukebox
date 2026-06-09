# Phase 5 — Multi-Root Library Scanner

**Completed:** 2026-05-23

## What Was Built

Full database layer and library scanner:

- `backend/alembic.ini` + `backend/app/db/migrations/` — Alembic configured for SQLite with `render_as_batch=True`
- `backend/app/db/models.py` — all ORM tables: `artists`, `albums`, `media`, `media_roots`, `queue`, `app_config`
- `backend/app/db/session.py` — async `create_async_engine` with `sqlite+aiosqlite:///` + `async_sessionmaker`
- `backend/app/services/scanner.py` — multi-root scanner with audio (Mutagen), video (ffprobe), upsert, removal detection, cover art
- `backend/app/api/admin.py` — `GET/POST/DELETE /api/admin/media-roots`, `POST /api/admin/scan`, `GET /api/admin/scan/status`

## Alembic Notes

- Use a **sync** SQLite URL in `env.py` (no `aiosqlite`) — Alembic runs synchronously; the async engine is only for the application
- `render_as_batch=True` is required for SQLite so Alembic can simulate `ALTER TABLE` (SQLite doesn't support it natively)
- `alembic.ini` lives in `backend/`; `script_location = app/db/migrations`

## Scanner Design

```
scan_all()
  └── scan_root(session, media_root, covers_dir)
        ├── os.walk(root_path)
        │     ├── .mp3/.flac/... → _process_audio() → Mutagen easy+raw
        │     └── .mp4/.mkv/... → _process_video() → ffprobe subprocess
        ├── upsert: INSERT new / UPDATE changed (mtime > last_scanned_at)
        ├── removal: DELETE media rows whose file_path wasn't seen this scan
        └── update media_root.last_scanned_at
```

## Key Discovery: Mutagen `easy=True` drops `.info`

When `MutagenFile(path, easy=True)` is called on an MP3 without embedded ID3 tags, the returned object has `info = None`. Duration must be read from `MutagenFile(path)` (no `easy=True`). The scanner already fetches the non-easy object for cover art extraction and reads duration from it first.

## Verified

CLI run against test media:
```
python -m app.services.scanner test-media/audio test-media/video
→ 3 audio, 4 video upserted
→ durations: 30.04s (audio), 30.0s/5.0s (video)
→ video dimensions: 1280×720 and 720×1280 (portrait)
```

Admin API:
```
GET  /api/admin/scan/status     → lists roots with file counts
POST /api/admin/media-roots     → creates new root
POST /api/admin/scan?root_id=N  → triggers background scan
DELETE /api/admin/media-roots/N → removes root
```

## How to Run

```bash
# One-shot CLI scan
cd backend/
python -m app.services.scanner /path/to/music /path/to/videos

# Via API (backend must be running)
curl -X POST http://localhost:8000/api/admin/scan
curl http://localhost:8000/api/admin/scan/status
```
