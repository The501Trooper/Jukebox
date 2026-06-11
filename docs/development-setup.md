# Development Setup

_Updated as each phase adds new components._

## Standard Workflow (current)

The project has moved past per-phase PoCs. **`docker compose up --build`** is now the
standard way to run and test the app — it's the closest thing to production and is
what should be used for verifying changes.

The local `backend/jukebox.db` SQLite file and the bare `uvicorn --reload` workflow
are no longer used. All persistent data (including the database, on the
`jukebox-db` volume) lives inside Docker. The sections below for individual phases
are kept for historical reference.

## Prerequisites

Install these before starting:

| Tool | Version | Notes |
|---|---|---|
| Docker Desktop | Latest | Windows: enable WSL2 backend |
| Python | 3.11+ | Via pyenv or system installer |
| Node.js | 20+ LTS | Via nvm or system installer |
| Liquidsoap | 2.x | Install in container or locally for PoC phases |
| FFmpeg | 6+ | Install via package manager or ffmpeg.org |
| VLC | Any | For testing HLS streams outside the browser |

## Phase 1–2: Streaming PoC

Liquidsoap doesn't run natively on Windows. Use the Phase 1 Docker test stack (a minimal throw-away compose — not the production container).

### Setup

1. Drop 5–10 audio files (MP3, FLAC, M4A, OGG) into `test-media/`
2. Build and start the Phase 1 stack:

```bash
docker compose -f docker-compose.phase1.yml up --build
```

3. Verify the stream:

```bash
# In VLC: Media → Open Network Stream → http://localhost:8080/stream.m3u8
vlc http://localhost:8080/stream.m3u8

# Or with ffplay
ffplay http://localhost:8080/stream.m3u8

# Verify the HLS playlist is updating
curl http://localhost:8080/stream.m3u8

# Check FFmpeg logs if the stream doesn't appear
curl http://localhost:8080/ffmpeg.log
```

4. Test Liquidsoap telnet control:

```bash
telnet localhost 1234
# Then type: request.skip
# Then type: exit
```

### Syntax-check the config without running it

If you have Liquidsoap installed locally (e.g. in WSL2):
```bash
liquidsoap --check liquidsoap/jukebox.liq
```

### Stopping the Phase 1 stack

```bash
docker compose -f docker-compose.phase1.yml down
```

## Phase 3: Browser Playback (Add Nginx)

```bash
# Install Nginx locally (or run via Docker for this test)
# On Windows: use chocolatey or WSL2

# Start Nginx pointing at the HLS directory
nginx -c path/to/nginx/nginx.conf

# Verify the stream URL from a browser
# Navigate to: http://localhost/
```

## Phase 4+: Backend (Python / FastAPI)

```bash
# From the backend/ directory:
pip install -e ".[dev]"

# Initialize the database
alembic upgrade head

# Run the dev server (auto-reloads on file changes)
uvicorn app.main:app --reload --port 8000

# Verify the API is up
curl http://localhost:8000/api/now-playing
```

### Environment Variables

Copy and configure before running:
```bash
# backend/.env (create this file)
LIQUIDSOAP_HOST=localhost
LIQUIDSOAP_PORT=1234
HLS_DIR=/tmp/hls
DB_PATH=./jukebox.db
COVERS_DIR=./covers
MEDIA_ROOTS=/path/to/music,/path/to/videos
```

## Phase 9+: Frontend (React / Vite)

```bash
# From the frontend/ directory:
npm install

# Run Vite dev server (proxies /api and /ws to localhost:8000)
npm run dev
# Opens at: http://localhost:5173

# Build for production
npm run build
# Output: frontend/dist/
```

Vite config (`vite.config.ts`) must proxy `/api` and `/ws` to the FastAPI backend:
```ts
server: {
  proxy: {
    '/api': 'http://localhost:8000',
    '/ws':  { target: 'ws://localhost:8000', ws: true },
  }
}
```

## Phase 10+: Full Container (Docker Desktop)

See `docs/docker.md` for the complete Docker Desktop workflow.

### Configuring your media library

Edit `docker-compose.yml` — change the left side of the media volume to point at your music/video folder. The folder can contain a mix of audio and video files; the scanner separates them automatically by file extension.

```yaml
volumes:
  - P:\Music:/media/library:ro        # ← change this path
  # - D:\MoreMusic:/media/library2:ro  # ← uncomment to add another directory

environment:
  - MEDIA_PATHS=/media/library
  # If adding more: MEDIA_PATHS=/media/library,/media/library2
```

### Starting the container

```bash
docker compose up --build
```

On first start the container will:
1. Run database migrations
2. Clear the queue (every restart starts with an empty queue)
3. Register the `MEDIA_PATHS` directories as library roots
4. Trigger a background scan automatically — no manual curl needed

Watch progress in the logs:

```bash
docker compose logs -f
```

You should see `[entrypoint] Queue cleared.` followed by scan log lines from the backend.

### Verifying the stack

```bash
curl http://localhost/api/library/artists  # should return scanned artists
curl http://localhost/stream.m3u8          # HLS playlist (after a track is queued)
curl http://localhost/api/now-playing      # null until something is playing
```

### Streaming from another device / VLC

```
http://<host-ip>/stream.m3u8
```

### Triggering a manual rescan (optional)

The scan runs automatically on every startup. To rescan without restarting:

```bash
curl -X POST http://localhost/api/admin/scan
```

### Open a shell inside the container

```bash
docker compose exec jukebox bash
```

## Running Tests

```bash
# Backend unit/integration tests (from backend/)
pytest

# Backend tests with coverage
pytest --cov=app --cov-report=term-missing

# UI E2E tests with Playwright (from frontend/ — Phase 9+)
npx playwright test

# Run a specific Playwright test file
npx playwright test tests/player.spec.ts

# Open Playwright UI mode
npx playwright test --ui
```

See `docs/testing.md` for the full testing strategy and phase-by-phase test commands.

## Useful Debug Commands

```bash
# Connect to Liquidsoap telnet control port
telnet localhost 1234
# Commands: request.skip | var.get volume | var.set volume 0.8 | exit

# Inspect a media file
ffprobe -v quiet -print_format json -show_streams -show_format path/to/file.mp4

# Watch HLS segments being written (verify Liquidsoap → FFmpeg is running)
# Windows: watch the HLS directory in Explorer or:
Get-ChildItem /tmp/hls -Recurse | Sort-Object LastWriteTime | Select-Object -Last 10

# Check SQLite DB contents
sqlite3 jukebox.db ".tables"
sqlite3 jukebox.db "SELECT * FROM queue ORDER BY sort_order;"
```
