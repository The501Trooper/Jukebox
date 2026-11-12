# Jukebox-v2 — Project Guide for Claude Code

## Project Overview

Jukebox-v2 is a containerized, LAN-based music and video jukebox that runs as a single Docker service. Any device on the local network navigates to `http://jukebox.local` and gets a React UI for browsing the media library, managing a queue, and watching/listening to the current stream.

**Core design principle:** The container is the DJ. Clients are dumb players that tune into one persistent stream URL and never need reconfiguration. The backend decides what plays; clients render whatever flows through.

The stream URL is always `http://jukebox.local/stream.m3u8` — one URL, forever, for all clients.

## Tech Stack at a Glance

| Layer | Technology |
|---|---|
| Streaming pipeline | FFmpeg → HLS (H.264/AAC), driven by Python asyncio playback loop |
| Web server | Nginx (HLS segments + React SPA) |
| Client playback | hls.js inside a `<video>` element |
| Backend | FastAPI + SQLite + SQLAlchemy (async/aiosqlite) + Alembic |
| Metadata | Mutagen (audio tags), ffprobe (codecs/duration/dimensions) |
| Frontend | React + Vite + Zustand + Tailwind CSS |
| Discovery | Avahi mDNS (`jukebox.local`) |
| Deployment | Single Docker container via docker-compose |

## Repository Layout

```
jukebox/
├── docker-compose.yml
├── Dockerfile
├── backend/
│   ├── pyproject.toml
│   └── app/
│       ├── main.py              # FastAPI entry point
│       ├── config.py            # Settings (Pydantic BaseSettings)
│       ├── api/
│       │   ├── library.py       # GET /api/library/*
│       │   ├── queue.py         # CRUD /api/queue
│       │   ├── playback.py      # skip/pause/resume/volume/now-playing
│       │   └── admin.py         # media-roots + scan triggers
│       ├── ws/
│       │   └── state.py         # WebSocket connection manager + broadcast
│       ├── db/
│       │   ├── models.py        # SQLAlchemy ORM models
│       │   ├── session.py       # async engine + session factory
│       │   └── migrations/      # Alembic revision files
│       └── services/
│           ├── scanner.py       # Walks media_roots, Mutagen + ffprobe, upserts DB
│           ├── ffmpeg_player.py # FFmpegPlayer singleton — spawns per-track FFmpeg subprocess
│           └── queue_manager.py # Enqueue/reorder helpers; skip() delegates to ffmpeg_player
├── frontend/
│   ├── package.json
│   ├── vite.config.ts
│   └── src/
│       ├── App.tsx
│       ├── components/
│       │   ├── StreamPlayer.tsx   # hidden hls.js + <video> — never unmounts
│       │   ├── AppHeader.tsx      # brand + user avatar button
│       │   ├── UserMenu.tsx       # grouped menu: You / This device / House / Exit kiosk
│       │   ├── DisplaySettingsDialog.tsx # theme + fine text-size slider
│       │   ├── admin/             # /admin page: AdminView + Users/App/Library/Downloader/Issues tabs
│       │   ├── ProfileModal.tsx   # modal: guest profile placeholder
│       │   ├── TabBar.tsx         # mobile-only bottom tabs: Queue / Search / Library
│       │   ├── NowPlayingCard.tsx # top of the queue column: transport, volume, report
│       │   ├── QueuePanel.tsx     # drag-to-reorder queue (@dnd-kit/sortable)
│       │   └── LibraryTree.tsx    # Artist → Album → Track (lazy-loaded)
│       ├── store/               # Zustand: playerStore, queueStore, libraryStore, uiStore
│       └── api/                 # REST helpers + auto-reconnecting WebSocket client
└── nginx/
    └── nginx.conf               # HLS serving + SPA proxy + CORS headers
```

## Architecture Decisions (Why These Choices)

**Unified audio+video HLS stream:** The output is ALWAYS video (H.264) + audio (AAC). When the current queue item is an audio file, FFmpeg composites the album art as a still-image video layer. This keeps the client architecture trivially simple — always one `<video>` element, one URL, no source-switching mid-session.

**HLS over WebRTC/RTMP:** Universal device support with no per-device app installs. HLS works in every browser via hls.js and natively in Safari. Latency (6–15 s) is acceptable for a home jukebox.

**SQLite over PostgreSQL:** Single-host deployment. No separate DB service to manage. Alembic is in place from day one, so a Postgres swap is `alembic upgrade head` + a connection string change.

**One container:** Frontend, backend, FFmpeg, and Nginx share one image. Easier home-server deployment. Splitting services would add operational complexity with no payoff at this scale.

**FastAPI BackgroundTasks (not Celery):** Library scans at home-server scale don't need a distributed task queue. FastAPI's built-in `BackgroundTasks` is sufficient. Celery can be swapped in later without API changes.

**`media_roots` as a first-class DB table:** Multiple library directories are rows in a table, not a config blob. This gives the scanner clean per-root tracking and timestamps, and gives a future admin panel something concrete to manage.

## Database Schema

| Table | Key Fields | Notes |
|---|---|---|
| `artists` | `id`, `name`, `image_path` | image_path nullable — backfilled by future enrichment |
| `albums` | `id`, `artist_id`, `title`, `release_year`, `cover_art_path` | Cover art extracted from tags during scan |
| `media` | `id`, `album_id` (nullable), `artist_id` (nullable), `title`, `file_path`, `media_root_id`, `type` (AUDIO/VIDEO), `duration_seconds`, `track_number` (nullable), `width` (nullable), `height` (nullable), `last_scanned_at` | Video files may not belong to an album — nullable FKs intentional |
| `media_roots` | `id`, `path`, `label`, `enabled`, `last_scanned_at` | One row per watched directory |
| `queue` | `id`, `media_id`, `sort_order` (float), `status` (pending/playing/played), `enqueued_at` | Float sort_order: reorder by `(a+b)/2` between neighbors |
| `app_config` | `id`, `key`, `value` | Default volume, fallback playlist path, etc. |

## REST API Reference

### Library
- `GET /api/library/artists` — paginated artist list
- `GET /api/library/artists/{id}/albums`
- `GET /api/library/albums/{id}/media`
- `GET /api/library/videos` — standalone video files (no album)
- `GET /api/library/search?q=...&type=audio|video|all`
- `GET /api/library/media/{id}/cover` — proxies cover art / video thumbnail

### Queue
- `GET /api/queue` — ordered queue
- `POST /api/queue` — body: `{"media_id": 42}` — appends
- `PATCH /api/queue/{id}` — body: `{"sort_order": 1.5}` — repositions
- `DELETE /api/queue/{id}` — removes

### Playback
- `GET /api/now-playing` — current media object + position + `type` (audio/video)
- `POST /api/playback/skip`
- `POST /api/playback/pause`
- `POST /api/playback/resume`
- `POST /api/playback/volume` — body: `{"level": 0–100}`

### Admin
- `GET /api/admin/media-roots`
- `POST /api/admin/media-roots`
- `DELETE /api/admin/media-roots/{id}`
- `POST /api/admin/scan` — triggers async rescan (`?root_id=` for one root)
- `GET /api/admin/scan/status` — last scan timestamps + file counts per root

## WebSocket Events (`/ws/state`)

Server pushes JSON to every connected client. Clients react (update progress bar, re-fetch queue, show toast).

```json
{ "event": "playback_tick", "media_id": 104, "position": 124.3, "duration": 210 }
{ "event": "now_playing_changed", "media": { "type": "video", "...": "full media object" } }
{ "event": "queue_updated" }
{ "event": "library_scan_complete", "root_id": 2, "added": 42, "removed": 3 }
```

## Key Commands

### Backend (Python / FastAPI)

```bash
# Install dependencies (from backend/)
pip install -e ".[dev]"

# Run development server
uvicorn app.main:app --reload --port 8000

# Run Alembic migrations
alembic upgrade head

# Create a new migration after model changes
alembic revision --autogenerate -m "describe the change"

# Run tests
pytest

# Trigger a library scan manually (via API)
curl -X POST http://localhost:8000/api/admin/scan
```

### Frontend (Node / React)

```bash
# Install dependencies (from frontend/)
npm install

# Key packages: hls.js zustand lucide-react @fontsource/barlow(-condensed) @dnd-kit/core @dnd-kit/sortable
# (installed automatically via package.json once frontend/ is initialized)

# Run Vite dev server (proxies /api and /ws to localhost:8000)
npm run dev

# Build for production
npm run build

# Preview production build
npm run preview
```

### FFmpeg / ffprobe

```bash
# Inspect a media file's codec and duration
ffprobe -v quiet -print_format json -show_streams -show_format path/to/file.mp4

# Test HLS output manually (bypassing the playback loop)
ffmpeg -re -i input.mp4 -c:v libx264 -c:a aac \
  -f hls -hls_time 2 -hls_list_size 10 \
  -hls_flags delete_segments /tmp/hls/stream.m3u8
```

### Docker

```bash
# Build and start the full stack
docker compose up --build

# Tail all service logs
docker compose logs -f

# Rebuild only the backend image layer
docker compose build backend

# Open a shell in the running container
docker compose exec jukebox bash
```

### Testing Playback

```bash
# Test stream in VLC (no browser needed)
vlc http://localhost/stream.m3u8

# Test stream with curl (verify segments are being written)
curl -s http://localhost/stream.m3u8 | head -20

# Watch the stream directly
ffplay http://localhost/stream.m3u8
```

## UI Reference Files (Phase 9)

Two files in `docs/` define the entire frontend design:

- **`docs/Jukebox_UI_Spec.md`** — component tree, store shapes, interaction→API mapping, accessibility rules, design tokens. Read this before touching any Phase 9 task.
- **`docs/jukebox_ui_wireframe.html`** — a fully working, responsive HTML prototype. Open in a browser, resize across 768px. Inspect element freely — it's the canonical source for spacing, colors, and hover states.
- **`docs/ui-spec.md`** — quick-reference summary (component file map, npm packages, token table, interaction table).

**Key frontend decisions from the spec:**
- No Tailwind — plain CSS with custom property tokens in `index.css`. Since the 2026-10 redesign the tokens are "Hybrid Industry" (`--color-*`, Barlow type, steel accent); the old `--bg-*`/`--text-*` names are temporary aliases. See `docs/phases/ui-redesign-todo.md`.
- Icons: `lucide-react` (the `*Icon` export names, stroke 1.5 set once via `LucideProvider` in `main.tsx`)
- Shared primitives in `frontend/src/components/ui/` (`Button`/`IconButton`/`TwoTapButton`, `Dialog`, `Kicker`, `SegmentedControl`). Use them for new UI.
- Drag-to-reorder: `@dnd-kit/sortable` (not native HTML5 drag, not react-beautiful-dnd)
- Four Zustand stores: `playerStore`, `queueStore`, `libraryStore`, `uiStore`
- `<StreamPlayer>` (hidden `<video>`) lives in `App.tsx` and **must never unmount**

## Git Branching Strategy

The project is on a private GitHub repository. All new work is developed on a named branch and merged to `main` via pull request. **Never commit directly to `main`.**

Branch format: `{category}/{short-description}/{version}`

| Category | When to use |
|---|---|
| `feature` | New functionality, tools, or logic |
| `ticket` | Formal ticket — include ticket number first (e.g. `ticket/42-queue-crash/base`) |
| `bugfix` | Issues not from a ticket |
| `release` | Increment ready for production |
| `maintenance` | Package upgrades, cleanup, documentation |

- **Short description:** 6 words or fewer, hyphen-separated.
- **Version:** `base` for first iteration; `v2`, `v3`, ... for reworks.

**Claude Code branches** may exist locally in any format but are **never pushed to remote**. When Claude Code changes are ready, create a properly named branch, commit there, and push that branch.

See `docs/git-workflow.md` for full details and examples.

## Per-Task Completion Workflow

Every ROADMAP.md task must go through these steps before being marked done. The `/continue` command enforces this automatically.

0. **Branch**: Ensure you are on a correctly named branch (not `main`) before writing any code.
1. **Implement** the task. No scope creep into adjacent tasks.
2. **Test** using the phase-appropriate method (see `docs/testing.md`):
   - Phases 1–2: VLC/ffplay opens `stream.m3u8` and plays
   - Phase 3: Browser + LAN device test
   - Phase 4: `curl` the new endpoint; verify FFmpeg spawns and stream updates
   - Phase 5: Run scanner via CLI; verify DB rows
   - Phases 6–8: `pytest` passes; hit endpoints with `curl`
   - Phase 9: `npx playwright test` passes
   - Phase 10: `docker compose up --build` from scratch; verify from a second machine
   - Phase 11: Full end-to-end checklist
3. **Mark done**: Change `[ ]` to `[x]` in ROADMAP.md. If the whole phase is complete, add `**Completed:** YYYY-MM-DD` beneath the phase header and create `docs/phases/phase-NN-name.md`.
4. **Update docs** as needed:
   - New endpoint → `docs/api-reference.md`
   - Setup/run instructions changed → `docs/development-setup.md`
   - New architectural pattern → `docs/architecture.md`
   - New test approach → `docs/testing.md`
5. **Update Current Status** at the bottom of this file.

## Docker Desktop Testing

This project runs on Docker Desktop for Windows (WSL2 backend). See `docs/docker.md` for the full guide.

**Quick reference:**
```bash
# Build and start the full container
docker compose up --build

# Watch logs in real time
docker compose logs -f

# Open a shell inside the container
docker compose exec jukebox bash

# Verify the HLS stream
curl -I http://localhost/stream.m3u8

# Verify the API
curl http://localhost/api/now-playing

# Stream in VLC (no browser needed)
vlc http://localhost/stream.m3u8
```

**Docker Desktop UI:** Open the Containers panel to see running containers, view logs, and exec into the container without using the terminal. The Stats tab shows FFmpeg encoding CPU usage.

**Windows gotcha:** `network_mode: host` routes through WSL2 on Windows. `jukebox.local` mDNS may not propagate outside WSL2 during development — use the host's LAN IP directly for cross-device testing.

## Documentation

Live documentation lives in `docs/`. Update the relevant file every time a ROADMAP.md task is completed.

| File | Update when... |
|---|---|
| `docs/architecture.md` | A new pattern or component is introduced |
| `docs/development-setup.md` | Setup steps, env vars, or run commands change |
| `docs/api-reference.md` | Any endpoint is added or modified |
| `docs/testing.md` | A new test type or test command is introduced |
| `docs/docker.md` | Docker config, volumes, or ports change |
| `docs/phases/phase-NN.md` | A phase is fully completed |
| `docs/git-workflow.md` | Branching strategy or merge rules change |

## Automated UI Testing (Phase 9+)

At the start of Phase 9, before writing React components, set up Playwright:

```bash
# From frontend/
npm install -D @playwright/test
npx playwright install chromium
```

Create `frontend/playwright.config.ts` pointing at `http://localhost:5173` with the Vite dev server as the `webServer`. See `docs/testing.md` for the full config and test file list.

Run tests with:
```bash
npx playwright test           # headless
npx playwright test --headed  # see the browser
npx playwright test --ui      # Playwright UI mode (best for debugging)
```

Playwright tests live in `frontend/tests/`. Write smoke tests first (`smoke.spec.ts`) then expand to player, queue, library, and WebSocket tests.

## What NOT to Do (Deferred to Post-v1)

Do not implement any of the following during v1 development. They are explicitly out of scope:

- **Authentication** — no PIN auth, no JWT, no user roles. The system is LAN-local, single-user to start.
- **Background worker frameworks** — no APScheduler, no Celery, no Redis. FastAPI BackgroundTasks is the ceiling for v1.
- **PostgreSQL** — SQLite only. Alembic is already the migration layer, so the swap is cheap when needed.
- **MusicBrainz / Cover Art Archive enrichment** — scanner reads existing tags only. No external API calls.
- **Multi-room sync / Snapcast** — one room, one stream.
- **PWA features** — no web manifest, no Media Session API, no install-to-homescreen.
- **Admin web UI** — admin operations go through REST endpoints directly for now.
- **Video thumbnails (auto-generated)** — use embedded cover art from tags only for v1.
- **Separate frontend/backend containers** — everything stays in one container for v1.

If any of these topics come up during implementation, note them for later but do not implement them now.

## Known Risks and Gotchas

### FFmpeg Playback Loop
The playback loop in `main.py` spawns one FFmpeg subprocess per track. HLS segment numbers increment continuously across track boundaries (via `-start_number`) so hls.js sees a seamless stream. Pause is implemented by suspending the FFmpeg process (`SIGSTOP`/`SIGCONT` on Linux) — position is estimated from wall-clock elapsed time minus accumulated pause duration.

Key edge cases to be aware of:
- If FFmpeg exits non-zero, the loop logs the last 1500 chars of stderr (from the rolling `_output_tail` — see below) and advances to the next queue item.
- Skip signals the running process via `ffmpeg_player.skip()`, which sets an asyncio Event and calls `process.terminate()`.
- Segment counter is re-synced from disk at the start of each track to survive restarts.
- **Stall watchdog (2026-06-12):** `FFmpegPlayer._watchdog()` runs alongside `process.wait()`/skip-wait in `run_track()`. After a `STALL_GRACE_PERIOD` (20s), if no new `stream?????.ts` segment has been written within `STALL_TIMEOUT` (20s), the watchdog sets `_stall_event`, kills the FFmpeg process, and `run_track()` returns `False` so the playback loop advances to the next queue item — fixes a production hang where a stalled NAS read left FFmpeg wedged in a syscall indefinitely with no new segments and no process exit.
- **Output-pipe drain (2026-09-13):** FFmpeg is spawned with `stdout=PIPE, stderr=STDOUT`. The output pipe MUST be read continuously or FFmpeg blocks on `write()` once ~200KB of unread output accumulates (measured on the Linux container: OS pipe + asyncio StreamReader buffers; a clean leak run pushed ~166KB with no block, the verbose flood blocked around ~200KB) and stops encoding entirely — which then trips the stall watchdog and cuts the track off mid-song. This surfaced in production as "longer songs / music videos get cut off": a clean CFR file emits ~0.5 KB/s of stats and never fills the buffer within a song, but a VFR music video (forced to `-r 25`) spams per-frame dup/drop + timestamp warnings fast enough to deadlock. `run_track()` now starts a per-spawn `_drain_output()` task that reads the pipe into a bounded rolling tail (`_output_tail`, ~256KB, `OUTPUT_TAIL_BYTES`); the non-zero-exit / stall paths log the last 1500 chars from that tail instead of doing a (previously never-reached-in-time) post-exit `.read()`. Regression test: `backend/tests/test_ffmpeg_pipe_drain.py` (a child floods 10MB then exits — unfixed `run_track` hangs, fixed drains and completes). The separate `%05d` vs `stream?????.ts` glob-overflow bug found during that investigation was fixed 2026-10-26 — see the next bullet.
- **HLS segment directory (2026-10-26):** `-hls_flags delete_segments` only cleans up while that FFmpeg process runs, so each finished track leaves ~120 segments behind; production had 12,934 files (1.5 GB) after 39h and the counter at 49,190. `_latest_segment_mtime()` now stats only `stream.m3u8` (FFmpeg rewrites it per segment) instead of globbing the directory, which had blocked the event loop ~100 ms every watchdog tick. `_update_segment_counter()` matches `stream(\d+).ts` (the `%05d` padding is a minimum — names go 6+ digits past 99999) and deletes segments more than `SEGMENT_RETAIN_COUNT` (240 = 2 min) behind the newest. `entrypoint.sh` empties the directory on every container start, and `docker-compose.yml` mounts `/var/www/hls` as `tmpfs` (512 MB cap).

- **4:2:0 output (2026-11-01, #83):** every libx264 encode passes `-pix_fmt yuv420p`. Without it, libx264 keeps the input's chroma format, and ~18% of cover-art JPEGs are `yuvj444p`, so those audio tracks streamed as "High 4:4:4 Predictive" H.264. Desktop Chrome decodes that in software; TVs/phones (hardware decoders) can't, so the whole stream fails there and the track is silent (reported for Dancin' / Hells Bells). 10-bit video sources had the same risk (High 10). Test: `backend/tests/test_ffmpeg_pix_fmt.py`.

- **Stereo output (2026-11-02):** every encode passes `-ac 2`. AAC can't signal 5.1(side) in its ADTS header (`channel_config=0`), so the browser rejects the audio SourceBuffer: black screen, no sound, on 199 videos in the library (mostly AC-3 music videos). Test: `backend/tests/test_ffmpeg_stereo.py`.
- **Stream loads only while playing (2026-11-02):** `stream.m3u8` keeps listing the last segments while idle or paused, so loading it replays them with sound, then stalls, resets and repeats. `StreamPlayer.tsx` no longer loads at mount, and `resetHlsPipeline()` is a no-op unless the store's `status` is `playing`. The first now-playing sync starts the load, and a client that joined during a pause loads on resume. `GET /api/now-playing` reports `ffmpeg_player.holding_pause`, not `paused`, so a re-sync during the resume restart doesn't report a stale pause. Test: `frontend/tests/stream-idle.spec.ts`.
- **Playback fixes, 2026-11-03** (details: `docs/playback-bugs-2026-11.md`):
  - **Covers are pre-rendered:** `_prepare_cover()` renders each cover once to a 1280x720 JPEG (`/tmp/jukebox-covers`). Looping the original decoded it every frame (4–13 MP covers ran at 0.4–0.7x real time), and GIF data under a `.jpg` name failed outright.
  - **Resume keeps the timeline:** the seek-restart passes `-output_ts_offset <seek>` (and `make_non_negative`, not `make_zero`, on a seeked video), seeks to where the last *published* segment ends (`_published_end()`, never the clock), and numbers its segments straight on from that one (`_continue_after_segment()`): hls.js only lines up a non-overlapping playlist that starts at the old last + 1. Players keep loading for 4 s after a pause and on resume wait for 2 s of buffer (`resumeWithCushion()`). Don't pace restarts with `realtime`/`arealtime` filters: on an MPEG-PS file `arealtime` held the first segment 8 s, then burst. Restarted timestamps used to begin at zero, so every paused player stalled until the watchdog reset it.
  - **Natural ends play out:** after a track ends on its own (last tick at its duration, `previousEndedNaturally`), players don't pause on the track change; their buffer is the rest of the song and the trailing silence. Only skips pause at once.
  - **Video encodes use `-tune zerolatency`:** 2.4–4.7 s to the first 4 segments instead of 5.6–7.5 s, at ~33–50% more bitrate.
  - **Skips SIGKILL FFmpeg, and the playlist omits `ENDLIST`:** on SIGTERM FFmpeg writes a final playlist, and a second SIGTERM mid-write left `stream.m3u8` empty for ~0.9 s (fatal `levelParsingError` for players reloading then).
  - **The 4 s end-of-track silence is paced (`apad=pad_dur=4,arealtime`):** generated all at once, FFmpeg exited ~0.6 s after the music and players froze on the track change before the song's last seconds.
  - **Track changes load from the new track's first segment:** `loadNewTrack()` polls `stream.m3u8` until its first segment number is above anything loaded before the change and it lists 4 segments, then loads with `startPosition: 0`. That replaced fixed 2.5 s / 4.5 s waits that joined each song ~1 s in. Keep players under ~3.5 s behind the live edge, or the end-of-track freeze clips the song again.
  - **Backend restarts:** `run_track` syncs the segment counter from disk before each track (a fresh player numbered from 0, so players never recognised the next song). After a WebSocket reconnect, `StreamPlayer` resets only if the now-playing sync shows the same track (an immediate reset replayed the old playlist).
  - **What's playing comes from the player:** `/api/now-playing` reports `ffmpeg_player.now_playing`. `_retire_stale_playing()` clears leftover `PLAYING` rows at startup and on every track start; `_finish_track` retries; deleting the playing queue item skips it. `_supervise_playback_loop()` restarts the loop if it raises.
  - **The scanner commits per file and per folder:** committing every 10 upserts let other flushed changes hold SQLite's write lock for minutes during a post-restart scan (`database is locked`, 500s from `POST /api/queue`). Its filesystem calls (walk, stat, mtimes) run in a worker thread; on the event loop they delayed API calls and WebSocket events by 1–3 s during scans. It skips `SKIPPED_DIRS` (`_SYNCAPP`, recycle bins, NAS system folders) and any folder that is another media root (the Bumpers root sits inside library2), and counts the frames of header-less MP3s (`_count_mp3_duration()`), whose estimated length can be several times too long.

### Known Issue — Intermittent `manifestLoadError` Mid-Song (Unconfirmed Root Cause)
Observed once (2026-06-27) during otherwise-healthy playback: the browser console showed a burst of repeated `[StreamPlayer] fatal hls.js error` / `manifestLoadError` (404 on `stream.m3u8`), and audio stopped for 10+ seconds before recovering on its own. At the time, backend `playback_tick` WebSocket broadcasts were confirmed gap-free (every ~1s, no stalls) for the entire surrounding window, which rules out the backend/FFmpeg event loop and the stall watchdog as the cause — this points at nginx or the network path between browser and nginx instead. Root cause not confirmed; it did not recur during the session, so it couldn't be captured with live data. If it comes up again: nginx's `access_log` is `off` on both server blocks by default (`nginx/conf.d/default.conf`) — temporarily set it to `/dev/stdout` and `nginx -s reload` (no source-file edit needed; it resets on next rebuild) to capture real request/response codes for `stream.m3u8` and `.ts` segments during the next occurrence, then check `docker compose logs`. See `docs/hls-playback-fixes-2026-06-27.md` for the fixes that were confirmed and shipped from this same investigation.

### HLS Latency
HLS has 6–15 s latency by design. This is intentional and acceptable for a home jukebox. Do not try to optimize it during v1. Low-latency HLS (LL-HLS) is a post-v1 topic.

### Sort Order Float Precision
Queue reordering uses `(a + b) / 2` between two items. After many reorders, float precision degrades. Mitigation: a periodic renormalization pass (reassign sort_order to 1.0, 2.0, 3.0, ... for all pending items). Implement in `queue_manager.py` as a simple helper called after any reorder.

### Avahi Requires Host Networking
For `jukebox.local` mDNS to propagate on the LAN, the container needs `network_mode: host`. Get the app working first (Phases 1–9), then sort out networking in Phase 10.

### SQLite Async Driver
Use `aiosqlite` as the SQLAlchemy dialect (not the synchronous sqlite3). Connection string: `sqlite+aiosqlite:///./jukebox.db`. Mixing sync and async DB access will cause subtle errors.

### Vite Dev Proxy
During frontend development, Vite proxies `/api` and `/ws` to the FastAPI backend. Configure in `vite.config.ts` with target `http://localhost:8000`. Use relative paths (`/api/...`) in React source — never hardcode `localhost:8000`.

## Build Order Summary

Steps are sequential. Each must work end-to-end before proceeding:

1. Audio streaming PoC (FFmpeg → HLS, verify in VLC)
2. Video streaming PoC (unified A/V HLS via FFmpeg)
3. Browser playback (Nginx + hls.js in a plain HTML page)
4. FastAPI skip endpoint (prove FFmpegPlayer control round-trip)
5. Multi-root library scanner (Mutagen + ffprobe → SQLite)
6. Library REST endpoints (paginated reads + media-roots admin)
7. Queue mechanics (queue table + Liquidsoap integration)
8. WebSocket state broadcasts
9. React frontend (full UI)
10. Avahi + docker-compose (full container, LAN discovery)
11. Polish (cover art, search, keyboard shortcuts, error handling)

## Current Status

**Release:** v2.0 (2026-11-01, branch `release/v2.0/base`) — the UI redesign plus the 2026-11-01 feedback rounds (see the UI redesign bullets below). Previous: v1.0 (2026-06-11) — all planned v1 features complete, plus an
environment-variables reference doc and expanded backend/frontend test
coverage (auth, playback, history/smart playlists, admin, and core UI flows).

**Active step:** Awaiting new tasks. Project is on GitHub; all future work goes on named branches (see Git Branching Strategy section).
**Completed:** Phases 1–11 (2026-05-23/24) + post-v1 backlog (2026-06-06) + 2026-06-08 + 2026-06-09:
- Auth system (username+PIN, JWT httpOnly cookie, 4 roles, Guest queue rate-limit)
- Settings modal (tabbed: Appearance/Users/App/Library with full admin controls)
- Admin UI for media roots (Settings → Library tab: add/scan/delete roots, enrich art)
- FTS5 full-text search (media_fts virtual table, prefix matching, relevance ranking)
- Auto video thumbnails (ffmpeg poster frame extraction during scan)
- PWA web manifest (install to home screen on Android/iOS)
- MusicBrainz enrichment (fetch missing album art from MB + Cover Art Archive)
- Reduced-latency HLS (0.5 s segments, hls.js liveSyncDurationCount=3/liveMaxLatencyDurationCount=6, ~2-3 s latency)
- Track-transition stutter fix (2026-06-12): every track previously played ~1s then stuttered for ~0.5s before continuing cleanly. Cause: `StreamPlayer.tsx`'s post-track-change pipeline reset reconnected only 1 segment (0.5s) behind the live edge, so playback caught up to FFmpeg's real-time (`-re`) encode pace within ~1s and stalled ~0.5s waiting for the next segment. Fixed by increasing `liveSyncDurationCount` 1→3 and `liveMaxLatencyDurationCount` 3→6 (adds ~1s latency, eliminates the stutter).
- PostgreSQL migration path (JUKEBOX_DB_URL env var, pip install .[postgres])
- Nginx HTTPS (self-signed cert, HTTP/2 on 443, HTTP on 80)
- Backup/restore scripts (scripts/backup.sh, scripts/restore.sh)
- Play history (play_history table, per-user Recent + Top in Profile modal)
- User self-registration (open signup, Basic role, logs in immediately)
- Smart Playlists (Top Songs + Rare Gems, global stats, bulk-add from Queue panel with count/shuffle)
- User First Name (first_name on users table, required on signup, editable in Profile modal, shown throughout app)
- Kiosk Mode (built-in kiosk user bootstrapped at startup, one-click entry from UserMenu, plays to global stats only)
- Queue "Added By" attribution (enqueue_source column, first_name/Guest/Jukebox/Smart Playlist shown in queue rows)
- YouTube Music Video Downloader (yt-dlp; Advanced/Admin only; two-step modal in Library panel; auto-scan after download; JUKEBOX_YTDLP_DOWNLOAD_PATH / COOKIES_PATH / ARCHIVE_PATH env vars)
- Git branching strategy established (feature/ticket/bugfix/release/maintenance, versioned branches, no direct pushes to main)
- Library search filters (2026-06-09): Genre category (raw genre tags pigeonholed into broad categories via backend/app/data/genre_map.yaml, media.genre_category column), Decade filter, and Search-scope (All/Title/Artist/Album); new GET /api/library/filters endpoint; collapsible "Filters" row in LibraryTree
- Multi-path media dedup (2026-06-10): new `media_files` table (one row per physical file, FK to `media` + `media_roots`); `media` no longer has `file_path`/`media_root_id`; scanner dedupes new files against existing `media` rows by (artist, album, title, track number) and links them via `media_files` instead of creating duplicates; `media.is_missing` is now a denormalized cache (true only when all `media_files` rows are missing); playback uses `get_active_file_path()` to pick the first non-missing path ordered by `media_root_id`. See `docs/phases/multi-path-media-dedup-todo.md`.
- "Unplayed" Smart Playlist (2026-06-10): new smart playlist (`unplayed`) in `backend/app/api/history.py` listing tracks with zero `play_history` rows, ordered via `ORDER BY random()`; reuses existing preview/enqueue/shuffle/type-filter endpoints with no frontend changes needed.
- Media root directory browser (2026-06-10): new admin-only `GET /api/admin/browse-directories` endpoint lists subdirectories under `JUKEBOX_MEDIA_BROWSE_ROOT` (default `/media`, restricted to that subtree); new `DirectoryBrowserModal.tsx` + "Browse…" button in Settings → Library "Add Root" form let admins pick a folder that's actually mounted via docker-compose instead of typing a container path by hand.
- Scanner "database is locked" fix (2026-06-10): large library scans (e.g. NAS-mounted roots with thousands of files) were holding a single write transaction open long enough to block other writers (e.g. login's `last_login_at` update) past SQLite's `busy_timeout`. `session.py` now sets `PRAGMA journal_mode=WAL` and `PRAGMA busy_timeout=10000` on connect; `scanner.py`'s `scan_root` now commits every 10 upserted files instead of once at the end.
- Directory browser non-UTF8 filename fix (2026-06-10): `browse-directories` now sanitizes directory names/paths with `.encode("utf-8", "replace").decode("utf-8")` before returning them — CIFS/NAS-mounted shares can contain filenames with bytes that aren't valid UTF-8, which `os.scandir` decodes with surrogateescape and Pydantic/JSON can't serialize, causing a 500.
- Playwright E2E suite (2026-06-12): `frontend/tests/global-setup.ts` seeds an `e2eadmin`/`123456` admin user + a small fixture library (`backend/scripts/seed_e2e_data.py` + generated `tests/fixtures/media/*`) against the dev backend; 5 new spec files (auth/library/queue/playback/settings) cover login, registration, guest/kiosk mode, library browsing/search/filters, queue enqueue/drag-reorder/remove/clear, pause/resume/volume/skip, and theme switching. 24/24 passing alongside the existing smoke tests.
- FFmpeg playback stall watchdog (2026-06-12): production hang where a track stopped advancing at end-of-track was traced to a wedged FFmpeg subprocess (blocked on a stalled NAS read of a `.flac` file) that never exited and never wrote new HLS segments, freezing `_playback_loop()` in `await ffmpeg_player.run_track(...)` indefinitely. Immediate fix was `kill -9` of the hung process. Root-cause fix: new `FFmpegPlayer._watchdog()` + `_latest_segment_mtime()` in `backend/app/services/ffmpeg_player.py` kill the process and let `run_track()` return after `STALL_TIMEOUT` (20s) of no new segments past a `STALL_GRACE_PERIOD` (20s); 5 new unit tests in `backend/tests/test_ffmpeg_watchdog.py`. Fix is committed but NOT YET deployed to the running `jukebox-jukebox-1` container.
- True pause via SIGSTOP + seek-restart on resume (2026-06-12): pause previously only set a bookkeeping flag (`ffmpeg_player.paused`) used for wall-clock position estimation — the FFmpeg subprocess kept encoding in real time (`-re`) regardless. If a pause outlasted the current track's `duration_seconds`, FFmpeg finished the file and exited naturally, `run_track()` returned, and `_playback_loop()` silently advanced to (and started playing) the next track while the UI still showed "paused". First fix attempt: the `paused` setter sent `SIGSTOP` on pause and `SIGCONT` on resume. This froze the stream correctly during the pause, but a SIGSTOPped `-re` FFmpeg process doesn't account for the suspended wall-clock time — on `SIGCONT` it perceived itself as far "behind schedule" and raced through the rest of the file as fast as possible to catch up, which surfaced as the stream "skipping ahead seconds at a time" after a long pause. **Corrected fix**: pause still sends `SIGSTOP` (immediate freeze, no segments written), but resume no longer sends `SIGCONT` at all — instead the `paused` setter sets `_restart_event` (and `_paused` stays `True`), and `run_track()`'s per-track loop notices this, kills the suspended process, computes the frozen position via `get_position()`, and respawns a fresh FFmpeg process with `-ss <position>` before `-i <file>` — giving it a brand-new real-time clock starting exactly where playback left off. `_build_cmd()` takes a new `seek_offset` parameter; `-start_number` continues seamlessly via `_update_segment_counter()` called before the respawn. `_watchdog()` remains pause-aware (skips stall checks while paused, fresh grace period via `_resumed_at` after the restart); `skip()` and the skip-cleanup path now `kill()` (SIGKILL, works on stopped processes) a paused process instead of SIGCONT+terminate.
- Traditional Playlists (2026-06-24): new admin-curated, named playlists alongside Smart Playlists. New `playlists` + `playlist_items` tables (`backend/app/db/models.py`, migration `d1e2f3a4b5c6`); new `backend/app/api/playlists.py` router (CRUD + items + preview + enqueue, mirrors the smart-playlist enqueue pattern in `history.py` and the float `sort_order` reorder pattern in `queue_manager.py`). Create/rename/delete/item-mutation require Admin; list/preview/enqueue require Advanced role or higher (this also covers the built-in Kiosk account, which is bootstrapped with the Advanced role — see `_bootstrap_kiosk()` in `main.py`). As part of this change, Smart Playlists' `preview`/`enqueue` endpoints were also tightened from Basic to Advanced role, so Basic users and Guests no longer see either playlist type. New frontend route `/playlists` (`PlaylistBuilderView.tsx`) reuses `LibraryTree` (via a new optional `onAddTrack` override prop) for browsing plus a drag-to-reorder items panel (mirrors `QueuePanel`'s `SortableItem`); duplicate-track adds are blocked with a toast. The old `SmartPlaylistModal.tsx` was replaced by `PlaylistsModal.tsx`, which adds a type-picker (Smart Playlists vs Playlists) in front of the existing smart-playlist flow, plus a parallel playlist list/configurator/preview/enqueue flow with an "Edit playlist" shortcut into `/playlists?id=`. The queue panel's sparkles icon/button was renamed `IconPlaylist` and is now hidden for Basic/Guest.
- Scanner/startup memory reduction (2026-06-27): `scan_root()` in `backend/app/services/scanner.py` no longer preloads every `MediaFile` row for a media root into memory up front — it now runs one batched query per directory during the `os.walk`, and the end-of-scan "mark missing" pass queries only lightweight `(id, file_path, media_id)` columns before fetching just the stale rows. `_deduplicate_artists_by_key()` similarly groups artists using lightweight `(id, name, name_key)` rows and only hydrates full `Artist` objects for rows that actually need merging. In `main.py`, the startup dedup call was moved off the blocking `lifespan()` path into a background `asyncio.create_task()` (new `_deduplicate_artists_on_startup()` helper) alongside the existing `_auto_configure_media()` task, so server startup no longer waits on it. No behavior change — same dedup/missing-file detection, verified via the existing scanner/dedup test suite (31 tests) plus a manual scan against the dev backend.
- FFmpeg output-pipe deadlock fix (2026-09-13, branch `bugfix/ffmpeg-stderr-pipe-deadlock/base`): production reported longer songs / music videos being "messed up" (cut off mid-track). Root-caused to `FFmpegPlayer.run_track()` spawning FFmpeg with `stdout=PIPE, stderr=STDOUT` but never reading that pipe during playback (only a post-exit `.read()`) — once ~128KB of unread output accumulated, FFmpeg blocked on `write()`, stopped writing HLS segments, and the stall watchdog killed it mid-song. Length/format-dependent because output volume gated the deadlock: a clean CFR file emits ~0.5 KB/s (never fills the buffer in a song's length) but a VFR music video forced to `-r 25` spams per-frame dup/drop + timestamp warnings fast enough to deadlock. Reproduced end-to-end in a Linux container (matching production) with real FFmpeg — verbose output stalled at t=34s unfixed, ran clean with a drain task. Fix: per-spawn `_drain_output()` task reads the pipe into a bounded rolling tail (`_output_tail`, `OUTPUT_TAIL_BYTES`≈256KB); error/stall logging now sources the last 1500 chars from that tail. New regression test `backend/tests/test_ffmpeg_pipe_drain.py`; full backend suite 228 passed / 8 skipped. See the "Output-pipe drain" bullet under Known Risks → FFmpeg Playback Loop, which also documents a **separate, still-open** `%05d` vs `stream?????.ts` glob-overflow bug found during this investigation (breaks after ~14h cumulative uptime).
- YouTube audio downloader (2026-10-04, branch `feature/ytdlp-audio-downloader/base`): the Download modal (Library ⬇, now labelled "Download from YouTube") has a Video | Audio toggle. Audio mode accepts single tracks and YouTube Music albums (`list=OLAK5uy_…` / `/browse/MPREb_…`; other playlists rejected on both frontend and backend) and needs no artist/title step. New `backend/app/services/ytdlp_audio.py` runs yt-dlp (`-f bestaudio[ext=m4a]/bestaudio -x`, square-cropped embedded thumbnail, `--write-info-json`) into a `tempfile.mkdtemp` staging dir in system temp (not under the download root, so a concurrent scan can't pick up half-processed files). It derives tags from each `.info.json` (first artist with ` - Topic` stripped; album artist = most common primary artist across the album, so featured-artist tracks don't split it; `playlist_index` as the track number for albums), writes them with Mutagen, and moves files to `{albumartist}/{album}/{NN} - {title}.{ext}` (`{albumartist}/Singles/{title}.{ext}` with no album). A file whose destination already exists is skipped. Separate `archive-audio.txt` (a shared archive would block audio after video of the same ID). New admin config `ytdlp_audio_format` (`m4a` default / `mp3`; Opus excluded because the scanner can't read Ogg cover art). `POST /api/admin/ytdlp` takes `mode`, and `ytdlp_complete` now carries `mode` (plus `added`/`skipped`/`errors`/`album` for audio). Tests: `backend/tests/test_ytdlp_audio_downloader.py` and `frontend/tests/downloader.spec.ts`. **Not yet verified with a real YouTube download**: the container's `cookies.txt` (955 bytes) is rejected by YouTube's bot check, which also affects the existing video downloader. Future backlog item (not built): admin "Convert downloads to preferred format".
- Convert downloads to preferred format (2026-10-04, branch `feature/ytdlp-convert-preferred-format/base`, based on the audio-downloader branch — merge that first): admin-only Settings → Downloader → Maintenance action. New `backend/app/services/format_converter.py` finds every non-missing `media_files` row under the yt-dlp download root whose extension isn't the preferred audio/video format. Video is remuxed losslessly (`-map 0:V:0 -map 0:a:0 -c copy`) and, if that fails, re-encoded with `nice -n 19 -threads 2` (H.264/AAC, or VP9/Opus for WebM) so the live HLS encoder keeps priority. Audio is always re-encoded (mp3 `-q:a 0` / m4a AAC 256k) with tags and cover carried over. Each file goes to a hidden `.<stem>.converting.<ext>` temp, is checked with ffprobe (duration within 1 s), then `os.replace`d in; the original is deleted and the `media_files` row is updated in place (same id, so history/playlists/queue survive). The swap + row update run under `scanner.root_lock(root_id)` (new; `scan_root` now holds it for the whole scan), the row is updated before the original is deleted, and the scanner now skips hidden dotfiles so `.converting` temps are never indexed; stale temps are cleaned at job start. Ogg/Opus sources map stream-level tags. Skips the currently playing media and target-name collisions. One job at a time (`try_start()` → 409). Endpoints `GET /api/admin/ytdlp/convert/preview`, `POST /api/admin/ytdlp/convert`; events `ytdlp_convert_progress` / `ytdlp_convert_complete`. Tests: `backend/tests/test_format_converter.py` (real ffmpeg) + `frontend/tests/downloader.spec.ts`. Not yet run on real downloads in Docker.
- "Join from your phone" guest onboarding panel (2026-10-26, branch `feature/guest-join-info-panel/base`): new UserMenu item, visible only to the Kiosk account and Admins, opens `ConnectModal.tsx` — a step-by-step modal (1) Wi-Fi network name, (2) QR code (`qrcode.react`, generated in-browser), (3) the address as text. New admin config keys `wifi_network_name` / `guest_address` (Settings → App → Guest Onboarding; a pasted scheme/path is stripped on save) and new `GET /api/connect-info` (Admin or `kiosk` only — the kiosk is Advanced role so it can't read `/api/admin/config`). Values are admin-set because the container (bridge networking on Docker Desktop/WSL2) only sees an internal `172.x` IP and can't see the host Wi-Fi, and the kiosk browser uses `localhost`; the page's own host is used as a fallback only when it isn't loopback. QR targets `http://` so guests don't hit the self-signed-cert warning. Tests: `backend/tests/test_connect_info.py`, `frontend/tests/connect.spec.ts`. See `docs/phases/guest-join-info-panel-todo.md`. Not yet verified in Docker with a real phone scan.
- HLS segment-directory overflow + leak fix (2026-10-26, branch `bugfix/hls-segment-dir-overflow/base`): see "HLS segment directory" under Known Risks → FFmpeg Playback Loop. Found during a performance review of the production host (Dell OptiPlex 3060, i5-8500T): the encoder has ample headroom (720p video 4.6x realtime, audio 12.9x), and the NAS (a Raspberry Pi, ~6–11 MB/s) is the slowest link but still far above per-stream needs. New tests in `backend/tests/test_ffmpeg_watchdog.py`; full backend suite 360 passed.
- UI redesign, Phase 0 Foundation (2026-10-27, branch `feature/ui-redesign-foundation/base`, stacked on `feature/ui-redesign/base` → `feature/guest-join-info-panel/base`): implements the Claude Design handoff in `docs/design/ui-redesign-handoff/` in six phases (plan: `docs/phases/ui-redesign-todo.md`). Phase 0 changes no layouts. It adds Hybrid Industry tokens in `index.css` (Barlow/Barlow Condensed bundled via `@fontsource`, a steel accent ramp, modest rounding, no corner marks, with old token names kept as aliases), swaps `@tabler/icons-react` for `lucide-react` (stroke 1.5 via `LucideProvider`), and adds shared primitives in `components/ui/` (Button/IconButton/TwoTapButton, Dialog with a focus trap, Kicker, SegmentedControl). `ConnectModal` now uses `Dialog`.
- UI redesign, Phase 1 Player (2026-10-27, branch `feature/ui-redesign-player/base`, stacked on the Phase 0 branch): `/player` is rebuilt as a black/white 10-foot view. It has a 45vh cover plate, a lower-third title card ("Added by X", taken from the queue's playing item; on videos it shows for the first 5 s), an Up Next card for the last N s (new `player_up_next_seconds` config: 0–30, default 10, 0 = off; exposed in public `GET /api/config`; editable in Settings → App → Player), 700 ms fades on track change keyed off `displayedTrack`, and a cursor that hides with the controls. `is_bumper` was added to the now-playing payloads, and the cards hide during bumpers. `/api/config/default-cover` serves a bundled SVG placeholder instead of a 404. New `frontend/tests/player.spec.ts` stubs the REST calls and intercepts `/ws/state` via `page.routeWebSocket`.
- UI redesign, Phase 2 Jukebox shell + Queue (2026-10-27, branch `feature/ui-redesign-queue/base`, stacked on Phase 1). Principle agreed with the user: **existing functionality comes first; the handoff is a style target.**
  - **Layout:** desktop is Library | Queue (5fr/7fr). `NowPlayingBar` is replaced by `NowPlayingCard` at the top of the queue column. It keeps play/pause, skip with the HLS reload, volume, and report-problem. On phones the card heads the Queue tab, and `SlimNowPlaying` shows on the Library tab.
  - **Header:** a remote cue ("This screen is silent. Sound plays on the {player}") opens `RemoteExplainerDialog`. There's a new `player_name` config (public, blank → jukebox name, Settings → App → Player).
  - **Queue rows:** numbered, with ArrowUp/Down keyboard reorder on the grip. Grip, ×, Clear and Add-a-playlist show only to Advanced+, matching the backend.
  - **Adding tracks:** `api/enqueueWithFeedback.ts` toasts "#pos, in about m min" with Undo.
  - **Guests:** new `GET /api/queue/guest-allowance` drives a "You can add N more songs" line and disables "+" at 0.
  - **Toasts and dialogs:** toasts are dark, with an optional action. `PlaylistsModal` (full flow kept) and `DownloadVideoModal` are restyled onto `Dialog`.
  - **Tests:** new `queue-ui.spec.ts` (in-test fake `/api/queue`, because on native Windows pause can't SIGSTOP FFmpeg and the 2 s fixtures play through) and `remote.spec.ts`.
- UI redesign, Phase 3 Library + mobile tabs (2026-10-28, branch `feature/ui-redesign-library/base`, stacked on Phase 2).
  - **Library column:** a search-first header (44px box, All/Title/Artist/Album scope chips, "Filters · n" toggle → media type, genre, decade, A–Z/Z–A, Reset). The tree is restyled with 46/44/48px rows and "Now playing" / "In queue #n" notes taken from `queueStore`. The "Music videos" album and "Unknown Artist" are kept; Unknown Artist moved to the end.
  - **A–Z rail:** `AlphaScrubber` is now a 26px rail. Letters with no artists are dimmed, and a tap jumps to the first artist at or after the letter in the sort direction.
  - **Search results:** grouped ARTISTS / ALBUMS / TRACKS / VIDEOS with counts. Artist and album chevrons clear the search and reveal that node in the tree. Tracks show "Artist · Album · m:ss" plus a "Queued" tag; `GET /api/library/search` media items gained `album_title`.
  - **Phones:** `TabBar` is a bottom bar (Queue · n / Search / Library, `aria-current`). `LibraryTree` takes `mode` (`full`/`search`/`browse`), and the slim Now Playing bar shows on Search and Library. Phones open on the Queue tab.
  - **Not built:** the "Missing" tree state, because the library endpoints already filter missing files out.
- UI redesign, Phase 4 User menu + Kiosk (2026-10-28, branch `feature/ui-redesign-kiosk/base`, stacked on Phase 3).
  - **User menu:** `UserMenu` is a 268px popover with role-based groups: You / This device / House (admin) / Exit kiosk. Every old item is kept. "Switch to kiosk mode" stays open to guests (the endpoint is unauthenticated), "Display settings" opens the Settings modal, and "Admin" / "Issues (n)" open its Users / Issues tabs until `/admin` exists.
  - **Text size:** the menu cycles 85/100/115/130% (115% was added to `UI_SCALE_OPTIONS`, so no migration was needed; replaced by buttons in the 2026-11-01 round). The app root height is `calc(100dvh / zoom)`.
  - **Kiosk header:** a KIOSK tag, a primary "Join from your phone" button, a 44px fullscreen button (`hooks/useFullscreen.ts`), and a `monitor-cog` "Device menu" button. The kiosk also gets `KIOSK_TOUCH_SCALE` = 1.25 zoom on top of its text size (not on `/player`).
  - **Kiosk idle:** `KioskIdle.tsx` waits 60 s (override with `localStorage.jukebox_kiosk_idle_seconds`, for tests), then `resetForIdle()` and a `#0a0a0a` layer with the fallback art. A tap or key wakes it without falling through.
  - **Join dialog:** `ConnectModal` is restyled to "1 · Join the Wi-Fi / 2 · Scan, or open" with a 150px QR.
  - **Tests:** new `menu.spec.ts`. The menu-item names changed: Settings → "Display settings" / "Admin", and "Switch to kiosk mode".
- UI redesign, Phase 5 `/admin` + cleanup (2026-10-28, branch `feature/ui-redesign-admin/base`, stacked on Phase 4). **All six redesign phases are now implemented.**
  - **`/admin` page:** `components/admin/AdminView.tsx` has a "← Jukebox" link, a 220px side nav (a tab strip under 768px, Issues count tag) and an 820px column. It reads `?tab=` and redirects non-admins to `/` once `authStore.checked`. The tabs moved out of `SettingsModal` into `admin/*Tab.tsx` with their logic unchanged, restyled via `admin/adminStyles.ts`, with "✓ Saved" (`SaveFeedback`).
  - **Copy and layout changes:** Issues gets the intro copy and a two-tap "Clear". Library is reordered (actions → summary → Media folders → Add media folder). Bumpers on/off is a switch.
  - **Removed:** `SettingsModal` is deleted, and `settingsOpen`/`settingsTab` are replaced by `displaySettingsOpen`. The menu's "Admin" / "Issues" items and ConnectModal's setup link navigate to `/admin?tab=…` (`admin/adminHref.ts`).
  - **Kept:** the Appearance tab's fine text-size slider moved to `DisplaySettingsDialog` ("Display settings" in the user menu).
  - **Tokens:** the Phase 0 legacy aliases (`--bg-*`, `--text-*`, `--border-*`, `--radius-lg`, `--font-sans`) are removed, and every remaining use (Login/Profile/DirectoryBrowser/PlaylistBuilder/CoverArt) is mapped to `--color-*`.
  - **Tests:** `settings.spec.ts` is replaced by `admin.spec.ts`.
- Reported files vanishing from Settings → Issues (2026-10-30, branch `bugfix/reported-files-purged-as-missing/base`): reporting sets `Media.is_missing`, so "Remove Missing" counted and purged reported media; `media_files` rows survived because SQLite doesn't enforce the FK cascade, and the list's inner join on `media` hid them. `missing-count`/`purge` now exclude media with a reported file, and the purge explicitly deletes `media_files` and `playlist_items`. `problem-files` outer-joins `media` (filename as title when the row is gone), and clearing such a file deletes its row so the next scan re-adds it. Migration `i9j0k1l2m3n4` deletes unreported orphaned `media_files` rows, which the scanner would otherwise skip forever. Tests: `backend/tests/test_issues.py`.
- yt-dlp cookies from browser (2026-11-01, #79, branch `ticket/79-ytdlp-cookies-from-browser/base`): new admin config `ytdlp_cookies_browser` (off/firefox, /admin → Downloader; Chrome/Edge shown greyed out, #86) and env `JUKEBOX_YTDLP_BROWSER_PROFILE`. Both downloaders try `--cookies-from-browser` first, then retry with `cookies.txt` (`_cookie_attempts()` in `ytdlp_service.py`). Windows Chrome/Edge cookies can't be decrypted inside the Linux container; a mounted Firefox profile works. Tests: `backend/tests/test_ytdlp_cookies.py`, `frontend/tests/downloader.spec.ts`.
- UI redesign, feedback round (2026-11-01, on `feature/ui-redesign/base`; GitHub issues #76–#85):
  - **Library (#76):** each artist's "Music videos" folder now comes before their albums.
  - **Readability (#77):** base text 14 → 16px; secondary text, kickers, chips, buttons and menu items up about 2px; queue titles 18px, library names 17px. Padding trimmed in the library header, queue list, Now Playing card and header.
  - **Text size (#78):** `TextSizeButtons` (85/100/115/130/150%) in the user menu and Display settings replaces the cycling menu item and the slider. 150% is new; older in-between values still load. `nextTextSize` is removed.
  - **Themes (#80):** Display settings → Theme: Blue (the original steel accent) or Black (`:root[data-palette="black"]` in `index.css`: grey accents, true-black dark mode). Saved per user on this device (`jukebox_palette_<user>`). The light/dark control is now labelled "Light or dark".
  - **Remote cue (#81, #82):** the header's "This screen is silent" cue is hidden on phones in portrait (`(max-width: 767px) and (orientation: portrait)`). The empty queue's "stays silent" tip is removed.
  - **Player (#84, #85):** the audio cover is `min(80vh, 50vw)`. Title and Up Next stack in a column to its left, and the title wraps. "Added by" sits under the artist on the title card and on Up Next.
  - **Backend fixes merged in:** #83 (4:2:0 encode) and #79 (cookies from browser, with its setting in `/admin` → Downloader).
- One copy of a song in the queue (2026-11-01, #89, branch `ticket/89-no-duplicate-queue-songs/base`): `POST /api/queue` returns `409 "Song is already in the queue"` when the media is already pending or playing, checked before the guest rate limit so a refused duplicate doesn't use up a guest add. The library shows `"<title>" is already in the queue` instead of the Added toast. Bulk playlist enqueue is unchanged. Tests: `backend/tests/test_queue.py`, `frontend/tests/queue.spec.ts`.
- UI redesign, second feedback round (2026-11-01, on `feature/ui-redesign/base`; issues #86–#95):
  - **User menu (#90, #91, #92, #94):** the menu button closes an open menu (the outside-click handler skips `[data-user-menu-toggle]`). "Use as the Player", Text size and Light or dark are removed (the header has the Player button; both settings are in Display settings). "Admin" is renamed "Admin settings".
  - **Theme (#87):** Black is the default; Blue is opt-in, stored as `jukebox_palette_<user>`.
  - **Downloader (#86):** cookies-from-browser is Firefox-only; Chrome and Edge are shown greyed out and rejected by the API.
  - **Queue (#89):** only one copy of a song at a time (`POST /api/queue` returns 409), merged from `ticket/89-no-duplicate-queue-songs/base`. `enqueueWithFeedback` shows `"<title>" is already in the queue`.
  - **Admin settings (#95):** one Save in the `/admin` header. The App and Downloader fields are a single draft (`admin/settingsDraft.ts`), greyed out until changed, with Discard and client-side checks (`FieldError`). Leaving with unsaved changes asks Keep editing / Discard / Save, through a new `setLeaveGuard` in `router.ts` that covers `navigate()` and browser Back; `replaceUrl` keeps the guard's URL current. Cover, backups, users and library actions still apply immediately.
  - **Profile & history (#93):** restyled on `Dialog` + `SegmentedControl` + `CoverArt`. "+" uses `enqueueWithFeedback`.
  - **Research (#88):** a muted video in the Now Playing card is feasible. See `docs/research/now-playing-video-preview.md`.
- **Video in the Now Playing card (2026-11-01, #88):**
  - **What it does:** while a video plays, `components/VideoPreview.tsx` draws frames from StreamPlayer's existing hidden `<video>` (via `videoElRef`; StreamPlayer itself is unchanged) into a canvas in place of the cover. It draws at 15 fps with a letterboxed 16:9 picture, pauses with `requestAnimationFrame` while the tab is hidden, and falls back to the cover for the track if more than 30% of frames are dropped.
  - **Settings:** each person picks in Display settings (`jukebox_video_preview_<user>`, default on). The kiosk follows the new admin config `kiosk_video_preview` (default true; public in `GET /api/config`; Admin → App → Kiosk) through `hooks/useVideoPreviewEnabled.ts`.
  - **Verified:** in a Docker build, with real frames, 0 dropped. Tests: `frontend/tests/video-preview.spec.ts`, `backend/tests/test_public_config.py`.
- **Small round (2026-11-01):**
  - **Player:** "Added by" now reads "Queued by".
  - **Now Playing video:** fills its square, cropped like `object-fit: cover`, instead of being letterboxed.
  - **Playlist builder:** each item's × (remove) button is always shown, with a 40px tap target. It used to appear only on mouse hover, so touch screens couldn't remove items. Test: `frontend/tests/playlist-builder.spec.ts`.
  - **Library search:** on tablet/desktop (`LibraryTree` mode `full`) the search bar opens from a Search button. That button sits beside the media-type and sort controls. Closing it (×, or Escape) clears the query and the search filters. Phones keep the Search tab.

**Next up:** v2.0 goes to `main` through the `release/v2.0/base` PR (approved by the user 2026-11-01); tag `v2.0` after it merges. Still worth a manual pass: real phone, kiosk touchscreen, `/player` on the TV (see `docs/phases/ui-redesign-todo.md`). Known test gap: three `queue.spec.ts` tests (drag-reorder, remove, clear) fail on native Windows because the 2 s fixtures play through; `queue-ui.spec.ts` covers the same UI with a fake queue.
**Blocker:** None.
