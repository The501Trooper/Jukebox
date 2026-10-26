# Docker Desktop Guide

This project runs on Docker Desktop for Windows (WSL2 backend). Everything in Phase 10+ uses `docker compose`. Earlier phases run components locally without Docker.

---

## Setup

1. Install [Docker Desktop for Windows](https://docs.docker.com/desktop/install/windows-install/)
2. In Docker Desktop Settings → General: enable **"Use the WSL 2 based engine"**
3. In Settings → Resources → WSL Integration: enable your WSL distro if needed
4. Verify: open a terminal and run `docker --version` and `docker compose version`

---

## Core Commands

```bash
# Build the image and start the container
docker compose up --build

# Start without rebuilding (if image is current)
docker compose up

# Run in the background (detached)
docker compose up -d

# Stop the container
docker compose down

# Stop and remove volumes (clean slate — DELETES the SQLite DB and HLS segments)
docker compose down -v

# View logs (follow mode)
docker compose logs -f

# View logs for a specific service (if multi-service)
docker compose logs -f jukebox

# Open a shell inside the running container
docker compose exec jukebox bash

# Rebuild only (don't start)
docker compose build
```

---

## Docker Desktop UI

The Docker Desktop GUI shows container status, logs, and resource usage.

**Containers panel:** Shows `jukebox-v2` container. Green = running. Click the container name to open its detail view.

**Logs tab:** Real-time logs from all processes inside the container (Nginx, FastAPI, Liquidsoap, FFmpeg). Equivalent to `docker compose logs -f`.

**Inspect tab:** Environment variables, mounts, ports, and network settings.

**Stats tab:** CPU and memory usage — useful for spotting FFmpeg encoding spikes.

**Exec tab:** Open a shell in the running container without touching the terminal.

---

## Volumes

The `docker-compose.yml` mounts several volumes. On Windows, paths are mapped through WSL2.

| Volume | Container path | Purpose |
|---|---|---|
| Named volume `jukebox-db` | `/app/jukebox.db` | SQLite database (persists across rebuilds) |
| `tmpfs` (RAM, 512 MB cap) | `/var/www/hls/` | HLS segment directory — emptied on every container start; old segments are pruned per track (~2 min kept) |
| Named volume `jukebox-covers` | `/app/covers/` | Extracted cover art |
| Host bind mount | `/media/music` (configurable) | Your music files (read-only) |
| Host bind mount | `/media/videos` (configurable) | Your video files (read-only) |

**Windows path convention for bind mounts:**

In `docker-compose.yml` on Windows:
```yaml
volumes:
  - /c/Users/<user>/Music:/media/music:ro
  - /c/Users/<user>/Videos:/media/videos:ro
```
Or using WSL2 paths:
```yaml
volumes:
  - //c/Users/<user>/Music:/media/music:ro
```

---

## Port Mapping

The container uses `network_mode: host` (required for Avahi mDNS). This means:
- Port mappings in `docker-compose.yml` are **ignored**
- Nginx binds directly to `:80` on the host
- FastAPI binds to `:8000` on the host
- Liquidsoap telnet binds to `:1234` on the host

**Implication:** Make sure nothing else is running on ports 80, 8000, or 1234 when starting the container.

**Windows caveat:** `network_mode: host` works differently on Docker Desktop for Windows (it routes through WSL2). Test `http://localhost/stream.m3u8` from the Windows host. mDNS (`jukebox.local`) may not propagate outside WSL2 on Windows — this is a known Docker Desktop limitation. Use the host's LAN IP directly for cross-device testing during development.

---

## Testing the Running Container

```bash
# Verify Nginx is serving the HLS stream
curl -I http://localhost/stream.m3u8

# Verify the API is responding
curl http://localhost/api/now-playing

# Open the UI in a browser
# Navigate to: http://localhost/

# Stream from VLC
vlc http://localhost/stream.m3u8

# From another machine on the LAN (use your machine's LAN IP)
# Find your LAN IP:
ipconfig | findstr "IPv4"
# Then on the other machine:
# vlc http://192.168.x.x/stream.m3u8
```

---

## Common Issues

### Port 80 already in use
```
Error: Bind for 0.0.0.0:80 failed: port is already allocated
```
Check what's using port 80: `netstat -ano | findstr :80` on Windows. IIS or another web server may be running. Stop it before starting Docker.

### Container exits immediately
Check logs: `docker compose logs jukebox`
Common causes:
- Bad Liquidsoap config syntax (run `liquidsoap --check` locally first)
- Missing media directory mount (directory doesn't exist on host)
- FFmpeg not found inside image (check Dockerfile)

### Stream not playing (HLS segments not being written)
1. Confirm Liquidsoap is running: `docker compose exec jukebox ps aux | grep liquidsoap`
2. Confirm FFmpeg is running: `docker compose exec jukebox ps aux | grep ffmpeg`
3. Check HLS directory: `docker compose exec jukebox ls -lt /var/www/hls/`
4. Check Liquidsoap logs for errors in the Docker Desktop Logs tab

### SQLite "database is locked"
Only one process should write to the SQLite DB at a time. If you see this error:
- Make sure only one container is running (`docker compose down` then `docker compose up`)
- Do not mount the SQLite DB file as both a bind mount and a named volume

### Docker Desktop (`vmmemWSL`) using too much RAM
On Windows, Docker Desktop runs containers inside a WSL2 VM that may claim up
to 50% of host RAM and is slow to release cached file memory (library scans
make this worse). The Jukebox container itself is not the main cost. Cap the VM
by creating `%USERPROFILE%\.wslconfig`:
```ini
[wsl2]
memory=3GB
```
Then run `wsl --shutdown` and restart Docker Desktop. See
`docs/phases/windows-native-install-research.md` for measurements and the
(tabled) Docker-free install option.

### `jukebox.local` doesn't resolve
Avahi mDNS propagation through Docker Desktop on Windows is unreliable. Use the host's LAN IP directly for cross-device testing. mDNS will work correctly when deployed on a Linux home server.

---

## Rebuilding After Code Changes

```bash
# Quick rebuild (only changed layers)
docker compose up --build

# Force a full rebuild (no cache)
docker compose build --no-cache
docker compose up
```

The multi-stage Dockerfile is structured so the frontend build layer and Python dependency layer are cached separately. Changing a Python file does not invalidate the Node build cache, and vice versa.
