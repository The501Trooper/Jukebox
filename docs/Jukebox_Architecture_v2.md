# Project Title: Jukebox (Architecture v2)

## 1. Project Overview

A containerized, locally hosted jukebox that runs as a single Docker service on a home server. Any device on the LAN (phone, laptop, TV with a browser) navigates once to `http://jukebox.local`, sees a custom UI for browsing the library and managing the queue, and watches/listens to a continuous stream of whatever is currently playing.

**Core design principle:** *The container is the DJ.* Clients are dumb players that tune into one persistent stream URL and never need reconfiguration. The backend decides what's playing; clients render whatever flows through. After the first bookmark, no per-device fiddling is ever required.

**Scope for v1:**
- **Audio and video playback** as equal first-class citizens (roughly 50/50 library mix expected)
- Library browsing (Artist → Album → Track) across **multiple media directories**
- Queue view, add, reorder, remove
- Play / pause / skip / volume controls
- Real-time UI sync across all connected clients
- Single container deployable via `docker compose up`

**Deferred to future iterations (§8):**
- User accounts, PIN auth, roles, rate limiting
- Multi-room synchronization
- PWA polish (install-to-homescreen, lock-screen media controls)
- PostgreSQL migration

---

## 2. High-Level Architecture

```
┌────────────────────────────────────────────────────────────────────┐
│                          Docker Container                          │
│                                                                    │
│   ┌──────────────┐   telnet      ┌────────────────────┐            │
│   │  Liquidsoap  │ ◄──────────── │  FastAPI Backend   │            │
│   │ (audio+video)│                └──────────┬─────────┘           │
│   └──────┬───────┘                           │                     │
│          │                                   │ reads / writes      │
│          │ raw A/V                           ▼                     │
│          ▼                          ┌────────────────────┐         │
│   ┌──────────────┐   HLS .ts /      │  SQLite Library DB │         │
│   │    FFmpeg    │──► .m3u8 ──────► └────────────────────┘         │
│   │  (H.264+AAC) │   segments                                      │
│   └──────────────┘      │                                          │
│                         │                                          │
│        ┌────────────────┼────────────────┐                         │
│        │                ▼                │                         │
│        │          ┌──────────┐           │  REST + WebSocket       │
│        │          │  Nginx   │◄──────────┤                         │
│        │          └────┬─────┘           │                         │
│        │               │                 │  /api/*                 │
│        │               │  serves         │  /ws/state              │
│        │               │  /stream.m3u8   │                         │
│        │               │  /  (SPA build) │                         │
│        └───────────────┼─────────────────┘                         │
│                        │                                           │
│             Avahi advertises  jukebox.local                        │
└────────────────────────┼───────────────────────────────────────────┘
                         │
                         ▼
            ┌──────────────────────────────┐
            │  Any device with a browser   │
            │  ▸ hls.js video player       │
            │  ▸ React control UI          │
            └──────────────────────────────┘
```

The stable contract: `http://jukebox.local/stream.m3u8` is the one URL clients ever care about. The stream is always an audio+video HLS feed. Behind it, the backend can swap sources, skip tracks, and reorder the queue freely — the HLS playlist just keeps growing and clients keep pulling new segments.

---

## 3. Core Components (v1 Must-Have)

### 3.1 Streaming Pipeline

| Component | Role | Why |
|-----------|------|-----|
| **Liquidsoap** | Queue manager, scheduler, source selector for both audio and video tracks | Purpose-built for "always be playing." Handles crossfades, gapless playback, fallback content when the queue empties, and live source switching without breaking the output stream. Native audio+video source support. |
| **FFmpeg** | Encodes Liquidsoap's output to HLS (H.264 video + AAC audio) | Universal, scriptable, runs as a long-lived subprocess. Writes `.m3u8` + segment files to a shared volume. |
| **Nginx** | Serves HLS segments and the React SPA build | Battle-tested for HLS delivery; handles CORS, cache headers, and static asset gzip in one config. |
| **hls.js** (client) | Browser-side HLS playback inside a `<video>` element | Native HLS exists only in Safari. hls.js gives Chrome / Firefox / Edge the same capability with one `<script>` tag. |

**Unified A/V stream design:** The output is always video (H.264) + audio (AAC). When the queue's current item is a video file, the video portion is the actual file. When the current item is an audio track, the video portion is the album art (static image, or a subtle visualizer if you want to get fancy). This keeps the client architecture trivial — always a `<video>` element, one URL, no source-switching mid-session.

Liquidsoap accomplishes the audio-track-with-cover-art case via its `video.add_image` / `video.cover` style operators, fed into the same source chain as the video tracks. The downstream FFmpeg + HLS pipeline is identical in both cases.

> **Contingency:** Liquidsoap's video support is solid but less battle-tested than its audio support. If the unified pipeline becomes a tar pit during step 2 of the build order, the documented fallback is a Python-driven FFmpeg concat pipeline (Python writes a `concat` list and signals FFmpeg). This sacrifices Liquidsoap's slick crossfade/scheduling behavior but is a known-good path. The REST/WebSocket/database layers don't change either way.

### 3.2 Control Plane

| Component | Role |
|-----------|------|
| **FastAPI** | REST API + WebSocket server. Async, auto-generates OpenAPI docs for the frontend, native WebSocket support. |
| **SQLite + SQLAlchemy (async via aiosqlite)** | Local library metadata, queue state, app config. Sufficient for a single-host jukebox. |
| **Alembic** | Schema migrations from day one — cheap insurance for future tables (users, playlists, etc.) and a future Postgres swap. |
| **Mutagen** | ID3 / FLAC / Vorbis tag reading and embedded cover art extraction for audio. |
| **ffprobe** (via `ffmpeg-python`) | Duration, codec, resolution, and aspect-ratio details for video; duration for audio. First-class component now that video is in v1. |
| **asyncio socket client** | Sends commands to Liquidsoap's telnet control port. |

### 3.3 Frontend

| Component | Role |
|-----------|------|
| **React + Vite** | SPA build. Vite for a snappy dev loop. |
| **Zustand** | Lightweight global state — now-playing, queue, library cache. Avoids Redux boilerplate at this scale. |
| **hls.js** | Wraps the `<video>` element for HLS playback. |
| **Tailwind CSS** *(suggested, optional)* | Quick custom styling without naming things. |

### 3.4 Discovery & Deployment

| Component | Role |
|-----------|------|
| **Avahi (mDNS)** | Broadcasts `jukebox.local` on the LAN — no DNS config needed on any client. Requires `network_mode: host` or appropriate compose config. |
| **Docker + docker-compose** | One file, one command to deploy. |

---

## 4. Database Schema (v1)

Kept minimal. Auth tables come later (§8.1). Alembic in place means schema evolution is cheap.

| Table | Fields | Notes |
|-------|--------|-------|
| `artists` | `id`, `name`, `image_path` (nullable) | Image backfillable later via cover-art enrichment |
| `albums` | `id`, `artist_id` (FK), `title`, `release_year`, `cover_art_path` | Cover art extracted from track tags during scan |
| `media` | `id`, `album_id` (FK, nullable for standalone video), `artist_id` (FK, nullable), `title`, `file_path`, `media_root_id` (FK), `type` (AUDIO/VIDEO enum), `duration_seconds`, `track_number` (nullable), `width` (nullable), `height` (nullable), `last_scanned_at` | `media_root_id` lets the scanner reconcile when a directory is added/removed. Video files often live outside an album hierarchy, hence the nullable FKs. |
| `media_roots` | `id`, `path`, `label`, `enabled`, `last_scanned_at` | First-class table for the multiple-directory feature. Each row is one directory the scanner walks. |
| `queue` | `id`, `media_id` (FK), `sort_order` (float), `status` (pending/playing/played), `enqueued_at` | `sort_order` as float makes reordering trivial — insert between two items as `(a+b)/2` |
| `app_config` | `id`, `key`, `value` | Free-form key/value: default volume, fallback playlist path, transcode preferences |

**Multiple media directories:** Promoted to a first-class `media_roots` table rather than a list inside `app_config`. This makes the scanner's job clean (walk one root at a time, track per-root scan timestamps, detect removed files when a root goes offline) and gives the future admin panel something concrete to manage.

---

## 5. APIs

### 5.1 REST Endpoints (FastAPI)

**Library**
- `GET /api/library/artists` — paginated
- `GET /api/library/artists/{id}/albums`
- `GET /api/library/albums/{id}/media`
- `GET /api/library/videos` — top-level browse for standalone video files (no album)
- `GET /api/library/search?q=...&type=audio|video|all` — across artists / albums / tracks / videos
- `GET /api/library/media/{id}/cover` — proxies cover art / video thumbnail from disk

**Queue**
- `GET /api/queue` — current queue, ordered
- `POST /api/queue` — body: `{ media_id }`, appends
- `PATCH /api/queue/{id}` — body: `{ sort_order }`, repositions
- `DELETE /api/queue/{id}` — removes

**Playback**
- `GET /api/now-playing` — current track + position; includes `type` so the UI knows whether the active item is audio or video
- `POST /api/playback/skip`
- `POST /api/playback/pause`
- `POST /api/playback/resume`
- `POST /api/playback/volume` — body: `{ level: 0–100 }`

**Admin**
- `GET /api/admin/media-roots` — list configured directories
- `POST /api/admin/media-roots` — add a directory
- `DELETE /api/admin/media-roots/{id}` — remove
- `POST /api/admin/scan` — triggers async library rescan across all enabled roots (or `?root_id=` for one)
- `GET /api/admin/scan/status` — last scan time, file counts per root

### 5.2 WebSocket: `/ws/state`

Server pushes JSON events to every connected client. Clients react locally (move progress bar, re-fetch queue, show toast).

```json
{ "event": "playback_tick", "media_id": 104, "position": 124.3, "duration": 210 }
{ "event": "now_playing_changed", "media": { "type": "video", "...": "full media object" } }
{ "event": "queue_updated" }
{ "event": "library_scan_complete", "root_id": 2, "added": 42, "removed": 3 }
```

---

## 6. Suggested Build Order

Each step is independently testable. Don't move on until the previous one works end to end.

1. **Audio streaming PoC.** Hand-write a Liquidsoap config that plays a hardcoded folder of audio, pipes to FFmpeg, FFmpeg writes HLS to a directory. Open `stream.m3u8` in VLC. No Python yet.
2. **Video streaming PoC.** Extend the Liquidsoap config to handle a folder of video files mixed with audio (with album art overlay during audio tracks). Verify the unified A/V HLS stream plays smoothly across track transitions. **This is the highest-risk step; do it early.** If Liquidsoap video proves intractable, switch to the FFmpeg-concat contingency before going further.
3. **Browser playback.** Add Nginx, serve the HLS directory, serve a 10-line HTML page with an hls.js player inside a `<video>` element. Open it from a phone on the same Wi-Fi.
4. **FastAPI hello-world control.** One endpoint — `POST /api/playback/skip` — that opens a telnet socket to Liquidsoap and sends `request.skip`. Prove the control path round-trips.
5. **Multi-root library scanner.** A service that iterates every entry in `media_roots`, walks each directory, runs Mutagen on audio and ffprobe on video, upserts into SQLite. Handles file removal on rescan. Invoke via CLI first, then via `POST /api/admin/scan`.
6. **Library REST endpoints.** Artists / albums / tracks / videos reads with pagination, plus media-roots admin endpoints.
7. **Queue mechanics.** Queue table, queue endpoints, and the glue that pushes the next track to Liquidsoap when the current one ends. Liquidsoap can call a webhook on track end — cleaner than polling.
8. **WebSocket state.** Connection manager + broadcast helper. Fire events from every queue/playback mutation.
9. **React frontend.** Library tree view (with separate browse mode for standalone videos), queue panel, now-playing bar, embedded video player. Wire to REST + WebSocket.
10. **Avahi + docker-compose.** Containerize everything, add Avahi, verify `jukebox.local` resolves from a separate device.
11. **Polish.** Cover art display, video thumbnails, search bar, keyboard shortcuts, WebSocket reconnection logic, graceful error states.

After step 11, you have a working v1.

---

## 7. Repository / Container Layout

```
jukebox/
├── docker-compose.yml
├── Dockerfile
├── backend/
│   ├── pyproject.toml
│   ├── app/
│   │   ├── main.py                  # FastAPI entry
│   │   ├── config.py
│   │   ├── api/
│   │   │   ├── library.py
│   │   │   ├── queue.py
│   │   │   ├── playback.py
│   │   │   └── admin.py
│   │   ├── ws/
│   │   │   └── state.py             # WebSocket manager + broadcast
│   │   ├── db/
│   │   │   ├── models.py
│   │   │   ├── session.py
│   │   │   └── migrations/          # Alembic
│   │   └── services/
│   │       ├── scanner.py           # Walks media_roots, Mutagen + ffprobe
│   │       ├── liquidsoap.py        # telnet client
│   │       └── queue_manager.py     # advances queue, notifies Liquidsoap
│   └── tests/
├── frontend/
│   ├── package.json
│   ├── vite.config.ts
│   └── src/
│       ├── App.tsx
│       ├── components/
│       │   ├── LibraryTree.tsx
│       │   ├── VideoBrowser.tsx
│       │   ├── QueuePanel.tsx
│       │   ├── NowPlayingBar.tsx
│       │   └── StreamPlayer.tsx
│       ├── store/                   # Zustand stores
│       └── api/                     # REST + WS clients
├── liquidsoap/
│   └── jukebox.liq                  # Liquidsoap config (audio + video)
└── nginx/
    └── nginx.conf
```

---

## 8. Nice-to-Have / Future Features

Deferred from v1. Listed here so v1 data models and APIs can be designed not to need rewrites when these land.

### 8.1 Authentication, Roles, and Quotas
Original plan called for 4-digit PIN auth with JWT and four tiers (Admin, Advanced, Basic, Guest) with per-role rate limits. Deferred but anticipated:

- `users` table with `id`, `username`, `pin_hash`, `role`, `hourly_quota_used`, `last_quota_reset`
- FastAPI dependency for `current_user` — adding it later is a one-line decorator per route
- Per-role permission matrix (full / pause-only / view-only) applied at the API layer
- Rate-limit middleware keyed on user + endpoint

### 8.2 Background Worker Architecture
v1 uses FastAPI's built-in background tasks for scans. If scans get heavy (large video libraries are likely culprits) or scheduling needs grow, swap to **APScheduler** (cron-like) or **Celery + Redis** (full task queue). Neither requires API changes.

### 8.3 PostgreSQL Migration
Drop in `postgres:15-alpine`, point SQLAlchemy at it, `alembic upgrade head`. Worth doing only if multi-writer or remote DB access becomes a real need.

### 8.4 Cover Art / Metadata Enrichment
Hit MusicBrainz + Cover Art Archive APIs when an audio track has no embedded art; extract poster frames from video files via ffmpeg; enrich artist bios and album release years.

### 8.5 Multi-Room Sync
HLS has 6–15 s latency — fine for one room, audibly bad across rooms. **Snapcast** is the standard answer for synchronized multi-room audio and could be added as a parallel output of the Liquidsoap pipeline. Video sync across rooms is harder and not on the roadmap.

### 8.6 PWA / Mobile Polish
Web manifest, install-to-homescreen, Media Session API for lock-screen controls and Bluetooth-button skip.

### 8.7 Admin Panel
Web UI for managing media roots, viewing scan logs, managing users (when §8.1 lands), configuring fallback playlists, and tweaking app config.

---

## 9. Key Tradeoffs vs. Prior Plan

Where this diverges from the previous architecture document, and why:

- **VLC → Liquidsoap + FFmpeg + HLS.** `python-vlc` is fine for a single local display, but it doesn't cleanly serve "many heterogeneous clients tune into one continuous stream." HLS does, with universal device support and no per-client app installs.
- **Unified audio+video HLS stream.** Rather than two streams (one audio, one video), the system always outputs video + audio. Audio tracks render album art as the video portion. This is a bet that Liquidsoap's video support is good enough; the documented contingency (Python-driven FFmpeg concat) is a known-good fallback if it isn't.
- **PostgreSQL → SQLite (for v1).** A single-host LAN jukebox doesn't need a separate DB service. Alembic from day one keeps the Postgres door wide open.
- **Auth deferred.** The system is LAN-local with a single user (you) to start. Adding auth before the core works adds friction without unlocking core functionality. Bake it in when there's a real second user.
- **Background worker simplified.** FastAPI's built-in background tasks handle library scans at this scale. Celery is a hammer; v1's nails are small.
- **One container, not three.** Frontend, backend, and DB live in one image for v1 — easier to deploy on a home server. Splitting into separate services is a future optimization, not a starting constraint.
- **`media_roots` as a first-class table.** Multiple library directories were treated as a single config blob in the prior plan. Promoting to a real table makes the scanner cleaner and gives the future admin panel something concrete to manage.

These changes prioritize getting a working end-to-end system fast, while leaving the door open for every item in §8.
