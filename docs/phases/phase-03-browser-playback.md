# Phase 3 — Browser Playback

**Completed:** 2026-05-23

## What Was Built

Wired the Phase 2 HLS stream to a browser-accessible player:

- `nginx/nginx.conf` — production Nginx config serving HLS segments and a static SPA
- `static/index.html` — minimal hls.js player with Safari native-HLS fallback
- `docker-compose.phase3.yml` — two-service stack (liquidsoap + nginx) sharing a named volume

## Files Added / Changed

- `nginx/nginx.conf` — replaces the Phase 1/2 `nginx/phase1.conf` placeholder
- `static/index.html` — hls.js player (dark theme, status line, auto-retry on fatal error)
- `docker-compose.phase3.yml` — extends Phase 2 stack with proper nginx config

## Architecture

```
Liquidsoap  →  /tmp/hls/stream.m3u8 + stream_N.ts  (named volume: hls-segments)
                          ↓
                       Nginx :8080
                    /stream.m3u8  →  /var/www/hls/stream.m3u8   (no-cache)
                    /stream_N.ts  →  /var/www/hls/stream_N.ts   (max-age=3600)
                    /             →  /var/www/html/index.html    (no-cache)
                          ↓
                   Browser (hls.js or native HLS)
                       <video> element
```

## Nginx Config Highlights

- `.m3u8` location: `no-cache, no-store, must-revalidate` — clients must poll for fresh playlist
- `.ts` location: `public, max-age=3600, immutable` — content-addressed, safe to cache
- Both locations: `Access-Control-Allow-Origin: *` — allows cross-origin playback (needed for hls.js)
- Explicit `default_type` on each HLS location overrides Nginx mime.types lookup
- `/api/` and `/ws/` proxy blocks pre-written as comments, uncomment in Phase 4

## hls.js Player Highlights

- `liveSyncDurationCount: 3` + `liveMaxLatencyDurationCount: 6` — reasonable live latency settings
- On fatal error: re-calls `hls.loadSource(streamUrl)` after 3 s (handles Liquidsoap restarts)
- Safari path: `video.canPlayType('application/vnd.apple.mpegurl')` triggers native HLS via `video.src`
- Stream URL is relative (`/stream.m3u8`) — works on any host/IP without reconfiguration

## Verified

- HTTP 200 on `/stream.m3u8`, `/stream.m3u8` (MIME: `application/vnd.apple.mpegurl`), `.ts` segment
- CORS header present on both m3u8 and ts responses
- Cache-Control correct for each resource type
- ffprobe confirms stream is H.264 video (1280×720) + AAC audio
- Playback confirmed in Chrome at `http://localhost:8080/`

## How to Run

```bash
# Audio files in test-media/audio/, video files in test-media/video/
docker compose -f docker-compose.phase3.yml up --build

# Player:  http://localhost:8080/
# Stream:  http://localhost:8080/stream.m3u8
# Telnet:  telnet localhost 1234
```
