# Phase 1 — Audio Streaming PoC

**Completed:** 2026-05-23

## What Was Built

A containerized Liquidsoap + FFmpeg pipeline that:
- Reads audio files from `/media/music` in randomized shuffle mode
- Falls back to `blank()` silence when the folder is empty
- Pipes raw WAV to FFmpeg via `output.external`
- FFmpeg encodes to AAC 192k and writes HLS segments (`/tmp/hls/`)
- Nginx serves the HLS directory at `http://localhost:8080/stream.m3u8`

## Files Written

- `liquidsoap/jukebox.liq` — Liquidsoap config
- `Dockerfile.phase1` — Debian Bookworm image with Liquidsoap 2.1.3 + FFmpeg
- `docker-compose.phase1.yml` — Two-service stack (liquidsoap + nginx:alpine)
- `nginx/phase1.conf` — HLS MIME types, cache headers, CORS
- `notes/phase1.md` — Working command pair + Liquidsoap 2.1.3 API gotchas

## Key Discoveries

**Liquidsoap 2.1.3 API changes** (Debian Bookworm package vs older docs):
- Settings must use `.set()`: `settings.server.telnet.set(true)` not `:=`
- `output.external` parameter renames: `restart` → `reopen_on_error`, `restart_delay` → `reopen_delay`
- Running as root requires: `settings.init.allow_root.set(true)`

## Verification Results

- `http://localhost:8080/stream.m3u8` returns HTTP 200 with `application/vnd.apple.mpegurl`
- ffprobe confirms: AAC LC, stereo, 44100 Hz
- Playlist `MEDIA-SEQUENCE` advances continuously; old segments deleted
- Three 30-second tracks cycled without stream interruption (gapless confirmed)

## How to Run

```bash
# Drop audio files into test-media/ first (synthetic tones already there)
docker compose -f docker-compose.phase1.yml up --build

# Verify
curl -s http://localhost:8080/stream.m3u8
vlc http://localhost:8080/stream.m3u8
```
