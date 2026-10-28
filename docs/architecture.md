# Jukebox-v2 Architecture

_Updated as each phase completes. For the original full spec see [`Jukebox_Architecture_v2.md`](Jukebox_Architecture_v2.md)._

## System Overview

Jukebox-v2 is a single-container LAN jukebox. One Docker container runs all services. Clients are dumb — they open one URL and the stream plays. They never need configuration or reconfiguration.

```
                        LAN
  Browser / Phone ────────────────────────────────────┐
       │                                               │
       │  http://jukebox.local        ┌─────────────────────────────────┐
       │  /stream.m3u8 (HLS)          │         Docker Container        │
       │  /api/...  (REST)            │                                 │
       │  /ws/state (WebSocket)       │  Nginx ──► HLS segments         │
       └──────────────────────────────►         ──► React SPA           │
                                      │         ──► /api proxy          │
                                      │                                 │
                                      │  FastAPI ──► SQLite             │
                                      │           ──► Liquidsoap client │
                                      │                                 │
                                      │  Liquidsoap ──► FFmpeg          │
                                      │                   └──► HLS dir  │
                                      │                                 │
                                      │  Avahi ──► mDNS (jukebox.local) │
                                      └─────────────────────────────────┘
```

## Component Responsibilities

### Liquidsoap
- Reads audio/video files from the queue
- Adds album art as a video layer for audio-only tracks (so output is always video+audio)
- Handles gapless playback and track transitions
- Exposes a telnet control port (default: 1234) for skip/volume commands
- Fires a webhook (`POST /api/internal/track-ended`) when a track finishes
- Pipes output to FFmpeg

### FFmpeg
- Receives raw A/V from Liquidsoap
- Encodes to H.264 (video) + AAC (audio)
- Writes HLS segments (`.ts`) and playlist (`stream.m3u8`) to a shared directory
- HLS params: `-hls_time 4 -hls_list_size 10 -hls_flags delete_segments`

### Nginx
- Serves `stream.m3u8` and `.ts` HLS segments from the shared directory
- Serves the React SPA (compiled static files)
- Proxies `/api/` and `/ws/` to FastAPI on port 8000
- Sets correct MIME types and CORS headers for HLS

### FastAPI (backend)
- REST API for library browse, queue CRUD, playback control, admin
- WebSocket hub (`/ws/state`) — broadcasts events to all connected clients
- Library scanner (triggered via admin API, runs as BackgroundTask)
- Queue manager — advances the queue on track-end, notifies Liquidsoap

### SQLite (via SQLAlchemy + aiosqlite)
- Stores all persistent state: artists, albums, media, media_files, media_roots, queue, app_config
- Single file, lives in a named Docker volume
- Alembic manages schema migrations
- **Multi-path media dedup**: a `media` row represents one logical song/video, independent of
  which media root(s) it's found in. Each physical file on disk is a row in `media_files`
  (`media_id`, `media_root_id`, `file_path`, `is_missing`). When the scanner finds a file that
  matches an existing `media` row on `(artist_id, album_id, title, track_number)`, it adds a new
  `media_files` row instead of creating a duplicate `media` row. Playback picks the first
  non-missing `media_files` row ordered by `media_root_id`. `media.is_missing` is a denormalized
  cache that is `True` only when *all* of its `media_files` rows are missing.

### React + Vite (frontend)
- SPA served by Nginx
- Connects to `/ws/state` WebSocket for real-time updates
- Uses hls.js to play the stream in a `<video>` element
- Zustand for global state management
- Four surfaces (2026-10 redesign, see `docs/design/ui-redesign-handoff/README.md`):
  - **Jukebox** (`/`): the silent remote. Library | Queue on desktop, Queue / Search / Library bottom tabs on phones.
  - **Kiosk**: the Jukebox signed in as `kiosk`, with a 1.25× touch scale, header "Join from your phone", and an idle artwork screen.
  - **Player** (`/player`): the only page that plays audio, a black/white 10-foot view.
  - **Admin** (`/admin`): admin-only settings page (Users / App / Library / Downloader / Issues).
- Styling: "Hybrid Industry" tokens (`--color-*`, Barlow type, steel accent) in `index.css`. Shared primitives live in `components/ui/` (Button, Dialog, SegmentedControl, …); `.btn`, `.seg`, `.chip`, `.switch`, `.menu-item`, `.lib-node` and `.admin-nav-item` are CSS classes because they need `:hover`. Icons come from `lucide-react`.

### Avahi
- Broadcasts `jukebox.local` via mDNS on the LAN
- Requires `network_mode: host` in docker-compose

## Data Flow: Playing a Track

1. Client clicks "Add to Queue" → `POST /api/queue` → row inserted with `status=pending`
2. If queue was empty, `queue_manager.advance_queue()` sets the new row to `status=playing` and sends the file path to Liquidsoap via telnet
3. Liquidsoap opens the file and begins streaming → FFmpeg encodes → HLS segments land in the shared dir
4. Client's `<video>` element (via hls.js) picks up the new segments — stream updates within one HLS segment (~4 s)
5. FastAPI broadcasts `now_playing_changed` via WebSocket → all clients update their UI
6. When the track ends, Liquidsoap fires `POST /api/internal/track-ended` → `advance_queue()` runs again → next track starts

## Key Design Decisions

| Decision | Why |
|---|---|
| Unified A/V HLS (always video output) | Client never needs to switch source type mid-session; one `<video>` element, one URL |
| HLS over WebRTC | Universal LAN support, works in every browser, no app install |
| SQLite over PostgreSQL | Single-host home server; no separate DB service; Alembic preserves migration path |
| One container | Home server deployment simplicity; no orchestration overhead |
| FastAPI BackgroundTasks | Sufficient for single-host library scans; no Celery/Redis complexity |
| `media_roots` as DB table | Clean per-root scan tracking; ready for admin UI without schema change |
| Float `sort_order` in queue | Reorder by `(a+b)/2`; no row shifting; renormalize when precision degrades |
| Guest onboarding address is admin-configured | The container (bridge networking under Docker Desktop/WSL2) only sees an internal `172.x` IP and can't see the host Wi-Fi, and the kiosk browser opens `localhost` — so the LAN address and Wi-Fi name for "Join from your phone" are `app_config` values, and the QR uses `http://` to avoid the self-signed-cert warning |

## Contingency: FFmpeg Concat Pipeline (Phase 2 fallback)

If Liquidsoap's video pipeline proves intractable (see `ROADMAP.md` Phase 2), the fallback is:

- Python reads queue from SQLite
- Python writes `concat.txt` for FFmpeg's concat demuxer
- Python launches `ffmpeg -f concat -safe 0 -i concat.txt ...`
- On queue change, Python restarts FFmpeg or signals via named pipe
- REST/WebSocket/DB layers are completely unchanged
- Trade-off: hard cuts instead of crossfades; no smart scheduling

## What Is NOT in v1

See `CLAUDE.md` "What NOT to Do" for the full list. Key omissions by design:
- No authentication (LAN-local, trusted network)
- No Celery, no Redis
- No PostgreSQL
- No multi-room sync
- No PWA features
- No generated video thumbnails
