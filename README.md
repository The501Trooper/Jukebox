# Jukebox

A self-hosted, LAN-based music and video jukebox. One Docker container, one persistent HLS stream URL — any browser on your network is a client. No apps to install, no per-device configuration.

---

## Features

- **Unified A/V stream** — audio files play as video with album art; video files play as-is. Clients always tune to the same URL.
- **Queue management** — add, reorder (drag-and-drop), and remove tracks from any device
- **Music library** — browse by Artist → Album → Track; full-text search across all media
- **YouTube downloader** — paste a URL and the video is downloaded, scanned, and immediately available (Advanced/Admin roles)
- **Auth + roles** — username + PIN login; Guest, Basic, Advanced, and Admin roles; guest queue rate-limiting
- **Smart playlists** — Top Songs and Rare Gems based on global play history; bulk-add with optional shuffle
- **Play history** — per-user Recent and Top tracks in the Profile modal
- **Kiosk mode** — one-click entry from the user menu; plays to global stats only
- **Queue attribution** — each queued item shows who added it (user first name, Guest, Smart Playlist, or Jukebox)
- **PWA** — installable to Android/iOS home screen
- **Low-latency HLS** — ~3–5 s stream latency via 1-second segments
- **HTTPS** — self-signed cert, HTTP/2 on port 443; HTTP on 80
- **Multi-library support** — add multiple media root directories via the Settings panel
- **Backup/restore** — `scripts/backup.sh` and `scripts/restore.sh`

---

## Quick Start

**Prerequisites:** [Docker Desktop](https://www.docker.com/products/docker-desktop/) (Windows, Mac, or Linux).

```bash
# 1. Clone the repo
git clone <repo-url> jukebox
cd jukebox

# 2. Configure your environment
cp .env.example .env
# Edit .env — set LIBRARY_PATH_1 to your music folder at minimum

# 3. Build and start
docker compose up --build

# 4. Open in a browser
#    http://jukebox.local      (mDNS — may not work on Windows outside WSL2)
#    http://<host-LAN-IP>      (always works on any device on your network)
```

The first admin account is bootstrapped from `JUKEBOX_ADMIN_USERNAME` and `JUKEBOX_ADMIN_PIN` in `.env` (optional — you can also register the first user and promote them via the API).

---

## Architecture

```
Browser / Phone ─── LAN ──► Nginx (80 / 443)
                               ├── /stream.m3u8  ──► HLS segments (written by FFmpeg)
                               ├── /             ──► React SPA (built static files)
                               └── /api, /ws     ──► FastAPI (Python)
                                                       ├── SQLite (via aiosqlite)
                                                       └── FFmpegPlayer (subprocess per track)

Avahi ──► mDNS broadcast (jukebox.local)
```

| Layer | Technology |
|---|---|
| Streaming | FFmpeg → HLS (H.264/AAC), asyncio playback loop |
| Web server | Nginx — HLS segments + React SPA + API proxy |
| Backend | FastAPI + SQLAlchemy (async) + SQLite + Alembic |
| Frontend | React + Vite + Zustand + plain CSS (custom property tokens) |
| Metadata | Mutagen (audio tags) + ffprobe (video codecs/duration) |
| Discovery | Avahi mDNS (`jukebox.local`) |
| Container | Single Docker container via docker-compose + supervisord |

See [`docs/architecture.md`](docs/architecture.md) for full component detail and [`docs/Jukebox_Architecture_v2.md`](docs/Jukebox_Architecture_v2.md) for the original design spec.

---

## Documentation

| Document | Purpose |
|---|---|
| [`docs/architecture.md`](docs/architecture.md) | System design, component responsibilities, key decisions |
| [`docs/development-setup.md`](docs/development-setup.md) | Local dev environment setup and per-service run commands |
| [`docs/api-reference.md`](docs/api-reference.md) | Complete REST and WebSocket API reference |
| [`docs/environment-variables.md`](docs/environment-variables.md) | Reference for every `.env` and `JUKEBOX_*` environment variable |
| [`docs/testing.md`](docs/testing.md) | Testing strategy, commands, and Playwright setup |
| [`docs/docker.md`](docs/docker.md) | Docker Desktop guide — build, run, debug, logs |
| [`docs/git-workflow.md`](docs/git-workflow.md) | Branch naming convention and merge strategy |
| [`docs/ui-spec.md`](docs/ui-spec.md) | UI quick-reference: component map, stores, design tokens |
| [`docs/Jukebox_UI_Spec.md`](docs/Jukebox_UI_Spec.md) | Full UI specification (component tree, interactions, accessibility) |
| [`docs/jukebox_ui_wireframe.html`](docs/jukebox_ui_wireframe.html) | Interactive HTML prototype — open in browser, resize across 768px |
| [`CLAUDE.md`](CLAUDE.md) | Primary project guide for Claude Code (decisions, constraints, workflow) |
| [`ROADMAP.md`](ROADMAP.md) | Phase-by-phase build checklist and completion history |

---

## Development Setup

See [`docs/development-setup.md`](docs/development-setup.md) for the full guide. Quick reference:

```bash
# Backend (from backend/)
pip install -e ".[dev]"
uvicorn app.main:app --reload --port 8000

# Frontend (from frontend/)
npm install
npm run dev          # Vite dev server at http://localhost:5173
                     # proxies /api and /ws to localhost:8000

# Run DB migrations
cd backend && alembic upgrade head

# Full stack (Docker)
docker compose up --build
docker compose logs -f
docker compose exec jukebox bash
```

---

## Configuration

Copy `.env.example` to `.env` and set your values:

```env
# Required — your music/video library
LIBRARY_PATH_1=/path/to/your/music

# Optional second library
# LIBRARY_PATH_2=/path/to/more/music

# yt-dlp download location (auto-added to library after download)
YTDLP_DOWNLOAD_PATH=/path/to/ytdlp/downloads
YTDLP_DATA_PATH=/path/to/ytdlp/data    # folder with cookies.txt and archive.txt

# Bootstrap admin account (only read on first boot)
# JUKEBOX_ADMIN_USERNAME=admin
# JUKEBOX_ADMIN_PIN=1234
```

For PostgreSQL instead of SQLite (optional):
```env
JUKEBOX_DB_URL=postgresql+asyncpg://user:pass@host/db
```

See [`docs/environment-variables.md`](docs/environment-variables.md) for the
full reference, including the distinction between these host-side `.env`
values and the `JUKEBOX_*` variables read by the app inside the container.

---

## Git Workflow

All work goes on named branches — never directly to `main`. Branch format: `{category}/{short-description}/{version}` where version starts at `base`. Categories: `feature`, `ticket`, `bugfix`, `release`, `maintenance`. All branches merge via pull request.

See [`docs/git-workflow.md`](docs/git-workflow.md) for the full convention and examples.

---

## Status

**v1.0** — private repository. All planned v1 features are complete and the
project has expanded test coverage across backend and frontend. See
[`ROADMAP.md`](ROADMAP.md) for the full history.
