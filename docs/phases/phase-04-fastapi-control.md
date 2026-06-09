# Phase 4 — FastAPI Control Plane

**Completed:** 2026-05-23

## What Was Built

A minimal FastAPI backend with one proven endpoint — `POST /api/playback/skip` — that sends the skip command to Liquidsoap via its telnet control port. Proves the full control round-trip: HTTP request → FastAPI → asyncio socket → Liquidsoap → track advances.

## Files Added

- `backend/pyproject.toml` — project metadata + dependencies (FastAPI, uvicorn, aiosqlite, sqlalchemy, alembic, pydantic-settings, mutagen, ffmpeg-python)
- `backend/app/__init__.py`
- `backend/app/main.py` — FastAPI app + lifespan (graceful shutdown of the Liquidsoap client)
- `backend/app/config.py` — Pydantic BaseSettings (env prefix `JUKEBOX_`; configures liquidsoap host/port/timeout, db_path, hls_dir, covers_dir)
- `backend/app/api/__init__.py`
- `backend/app/api/playback.py` — `POST /api/playback/skip`, `/pause`, `/resume`, `POST /api/playback/volume`
- `backend/app/services/__init__.py`
- `backend/app/services/liquidsoap.py` — async telnet client with connection lock, reconnect-on-next-call, configurable timeout

## Liquidsoap Telnet Discoveries

**Default bind address is 127.0.0.1** — Docker port mapping requires `0.0.0.0`. Added to `jukebox.liq`:
```
settings.server.telnet.bind_addr.set("0.0.0.0")
```

**`request.skip` is not a valid command** in Liquidsoap 2.1.3. Skip commands are named after the operator. Added `id="jukebox"` to `output.file.hls(...)` to get the clean command:
```
jukebox.skip  →  returns "Done"
```

**Response format:** Each command response is followed by a bare `END\r\n` line. The client reads lines until it sees `END`, stripping `\r\n`.

## Telnet Client Design

```
send(command)
  → acquire _LOCK (one telnet session at a time)
  → _ensure_connected() -- reconnects automatically after any failure
  → write command + "\n"
  → readline() until "END" sentinel
  → return joined response lines
  on exception:
    → _disconnect() (reset reader/writer)
    → re-raise (caller gets a 503)
```

The lock prevents concurrent requests from interleaving on the single telnet connection.

## Verified

- `curl -X POST http://localhost:8000/api/playback/skip` → HTTP 204; Liquidsoap logs: `"Performing user-requested skip"`
- `curl -X POST http://localhost:8000/api/playback/skip` while Liquidsoap is stopped → HTTP 503 (no crash)
- `curl -X POST http://localhost:8000/api/playback/skip` after Liquidsoap restart → HTTP 204 (reconnected automatically)

## How to Run

```bash
# Liquidsoap + Nginx must be running (Phase 3 compose)
docker compose -f docker-compose.phase3.yml up -d

# From backend/
pip install -e ".[dev]"
uvicorn app.main:app --port 8000 --reload

# Test skip
curl -X POST http://localhost:8000/api/playback/skip
```
