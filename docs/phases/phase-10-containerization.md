# Phase 10 — Avahi + docker-compose Containerization

**Completed:** 2026-05-24

## What Was Built

A production-ready single-container deployment. `docker compose up --build` from a clean checkout starts all services and the jukebox is immediately usable from any device on the LAN.

### Files Created

| File | Purpose |
|---|---|
| `Dockerfile` | Two-stage build: node:20-slim builds React dist, debian:bookworm-slim is the runtime |
| `docker-compose.yml` | Single-service compose with `network_mode: host`, named volumes, env vars |
| `entrypoint.sh` | Runs Alembic migrations then starts supervisord |
| `supervisord.conf` | Manages dbus → avahi → liquidsoap → backend → nginx in priority order |
| `avahi/jukebox.service` | Avahi service file advertising `jukebox.local` on port 80 |

### Files Modified

| File | Change |
|---|---|
| `nginx/nginx.conf` | Enabled `/api/` and `/ws/` proxy blocks; `error_log` to stderr |
| `liquidsoap/jukebox.liq` | `HLS_DIR` and `BACKEND_URL` configurable via env vars (fall back to `/tmp/hls` and `127.0.0.1:8000`) |
| `frontend/src/components/LibraryTree.tsx` | Removed unused `IconVideo` import |
| `frontend/src/components/QueuePanel.tsx` | Removed unused `IconVideo` import and `fmtDur` function |

## Architecture

```
entrypoint.sh
    └── alembic upgrade head
    └── supervisord (nodaemon)
            ├── dbus          (priority 10) — system bus for avahi
            ├── avahi-daemon  (priority 20) — mDNS: jukebox.local → host IP
            ├── liquidsoap    (priority 30) — writes HLS to /var/www/hls/
            ├── uvicorn       (priority 40) — FastAPI on 127.0.0.1:8000
            └── nginx         (priority 50) — port 80: HLS + SPA + /api proxy
```

All services log to `/proc/1/fd/1` (stdout) and `/proc/1/fd/2` (stderr) so `docker logs` captures everything.

## Volumes

| Named Volume | Mount | Content |
|---|---|---|
| `jukebox-db` | `/data/db` | SQLite database (persists across rebuilds) |
| `jukebox-covers` | `/data/covers` | Extracted cover art (persists across rebuilds) |
| *(bind mount)* | `/media/music` | Audio source (read-only, from `$AUDIO_PATH`) |
| *(bind mount)* | `/media/video` | Video source (read-only, from `$VIDEO_PATH`) |

HLS segments live in `/var/www/hls/` (in-container, no named volume — regenerated on each start).

## Key Discoveries

- **Docker Desktop + `network_mode: host`**: Routes through WSL2 on Windows; `localhost` on Windows doesn't reach the container. Test from inside the container with `docker exec ... curl` or from a second device on the LAN using the host's IP. `jukebox.local` mDNS may not propagate to Windows — use LAN IP.

- **Avahi in Docker**: Needs `--no-drop-root --no-rlimits` flags and dbus running first. The supervisord `priority` + `startsecs` ordering handles the dependency correctly.

- **TypeScript strict mode**: `npm run build` runs `tsc -b && vite build`. Unused imports that passed the dev server (which uses esbuild, not tsc) cause build failures. All unused imports must be cleaned up before the Docker build.

- **HLS dir alignment**: Phase 1–3 compose files mount the HLS named volume at `/tmp/hls`; the production Nginx config serves from `/var/www/hls`. Made `HLS_DIR` configurable in `jukebox.liq`; `docker-compose.yml` sets `HLS_DIR=/var/www/hls`.
