# Jukebox-v2 Roadmap

This is a living checklist. Check off items as they are completed. Add notes, blockers, and discoveries inline. The build order is sequential — each phase must work end-to-end before starting the next.

---

## v2.0 Release — 2026-11-01

The UI redesign ("Hybrid Industry" look) across every screen: the 10-foot
`/player`, the Library | Queue shell with a Now Playing card, search-first
library with mobile tabs, the role-grouped user menu and kiosk header, and a
full-page `/admin` with one Save and an unsaved-changes guard. Also: Blue/Black
themes and text-size buttons, a muted video in the Now Playing card, one copy
of a song in the queue (#89), yt-dlp cookies from Firefox (#79), and the 4:2:0
encode fix for silent audio tracks on TVs and phones (#83). See
`docs/phases/ui-redesign-todo.md`.

---

## v1.0 Release — 2026-06-11

All 11 build phases and the post-v1 backlog (except the deferred "Bumper
videos" item) are complete. Documentation now includes a full
[environment variables reference](docs/environment-variables.md), and
backend/frontend test coverage was expanded across auth, playback, history,
smart playlists, admin, and core UI flows ahead of this release. See
`docs/phases/` for per-phase write-ups and the "Post-v1 Backlog" section
below for everything built after the initial 11 phases.

---

## Phase 1 — Audio Streaming PoC

**Completed:** 2026-05-23

**Goal:** FFmpeg reads a hardcoded audio file and writes an HLS stream to disk. Verify with VLC. No Python, no API, no Docker yet.

**Risk level:** Low.

**Note:** Originally planned with Liquidsoap. Liquidsoap was later replaced entirely by `FFmpegPlayer` (`services/ffmpeg_player.py`) during Phase 7. The Liquidsoap config (`liquidsoap/jukebox.liq`) no longer exists in the repo.

### Tasks
- [x] Write initial `liquidsoap/jukebox.liq` that reads from a hardcoded audio directory
- [x] Configure Liquidsoap output to pipe to FFmpeg via `pipe` or `output.external`
- [x] Configure FFmpeg to write HLS segments + playlist to `/tmp/hls/`
- [x] Verify `stream.m3u8` opens and plays continuously in VLC
- [x] Confirm gapless playback across track boundaries
- [x] Confirm Liquidsoap falls back gracefully when the folder is empty (silence or test tone)
- [x] Document the working Liquidsoap + FFmpeg command pair in `notes/phase1.md`

---

## Phase 2 — Video Streaming PoC

**Completed:** 2026-05-23

**Goal:** Handle video files alongside audio files. Audio tracks get album art composited as a still-image video layer by FFmpeg. Verify the unified A/V HLS stream plays correctly across all transition types.

**Note:** Originally planned with Liquidsoap. The contingency FFmpeg pipeline was adopted — Liquidsoap's video support proved intractable. The final implementation uses `FFmpegPlayer` in `services/ffmpeg_player.py`, which spawns one FFmpeg subprocess per track with continuous segment numbering for seamless HLS playback.

### Tasks
- [x] Extend `jukebox.liq` to accept a mixed folder (audio + video files)
- [x] Implement audio-track cover art overlay using `video.add_image` or equivalent Liquidsoap operator
- [x] Verify all four transition types play without stream interruption:
  - [x] Audio → Audio
  - [x] Video → Video
  - [x] Audio → Video
  - [x] Video → Audio
- [x] Verify the HLS stream plays in VLC (not just the first track)
- [x] Verify aspect ratio is consistent across audio (cover art) and video segments
- [x] Test with at least one vertical-format video and one wide-format video

---

## Phase 3 — Browser Playback

**Completed:** 2026-05-23

**Goal:** Nginx serves the HLS directory and a minimal HTML page with an hls.js player. Verify playback from a phone on the same Wi-Fi network.

**Risk level:** Low — hls.js + Nginx is well-documented.

### Tasks
- [x] Write `nginx/nginx.conf` to serve the HLS directory at `/stream.m3u8` and segments at `/hls/`
- [x] Configure CORS headers in Nginx (`Access-Control-Allow-Origin: *` for HLS segments)
- [x] Configure correct MIME types for `.m3u8` (`application/vnd.apple.mpegurl`) and `.ts` (`video/mp2t`)
- [x] Write a minimal `index.html` with hls.js included via CDN and a `<video>` element
- [x] Test playback in Chrome on the dev machine
- [x] Test playback in Safari (native HLS — no hls.js needed)
- [x] Test playback from a mobile browser on the same Wi-Fi (use the machine's LAN IP, not localhost)
- [x] Confirm stream recovers after a brief network interruption (close/reopen Wi-Fi on phone)

### Notes
- Nginx and Liquidsoap/FFmpeg can run as separate local processes at this stage; Docker not yet
- Nginx must set `add_header Cache-Control "no-cache"` on `.m3u8` files; `.ts` segments can be cached

---

## Phase 4 — FastAPI Control Plane (Skip Endpoint)

**Completed:** 2026-05-23

**Goal:** A minimal FastAPI app with one endpoint — `POST /api/playback/skip` — that signals the FFmpegPlayer to terminate the current subprocess. Prove the full control round-trip.

**Note:** Originally planned around a Liquidsoap telnet client (`services/liquidsoap.py`). That service was replaced by `FFmpegPlayer` (`services/ffmpeg_player.py`). Skip now calls `ffmpeg_player.skip()`, which sets an asyncio Event and calls `process.terminate()`.

### Tasks
- [x] Initialize `backend/` with `pyproject.toml` (FastAPI, uvicorn, aiosqlite, sqlalchemy, alembic, mutagen, ffmpeg-python)
- [x] Write `app/main.py` with FastAPI app + lifespan context manager
- [x] Write `app/config.py` using Pydantic BaseSettings (read from env vars)
- [x] Write `services/liquidsoap.py` — async telnet client with connect/send/receive/reconnect
- [x] Write `api/playback.py` with `POST /api/playback/skip` wired to the Liquidsoap client
- [x] Test: `curl -X POST http://localhost:8000/api/playback/skip` causes Liquidsoap to advance to next track
- [x] Confirm the backend handles Liquidsoap being unavailable at startup without crashing
- [x] Confirm the backend reconnects to Liquidsoap after a restart without requiring an API server restart

---

## Phase 5 — Multi-Root Library Scanner

**Completed:** 2026-05-23

**Goal:** A service that iterates all enabled `media_roots`, walks each directory, uses Mutagen for audio metadata and ffprobe for video metadata, and upserts results into SQLite. Handles file removal on rescan.

**Risk level:** Low-Medium — mostly straightforward, but edge cases in tag parsing need care.

### Tasks

**Database setup**
- [x] Initialize Alembic in `backend/app/db/migrations/`
- [x] Write `db/models.py` — all tables: `artists`, `albums`, `media`, `media_roots`, `queue`, `app_config`
- [x] Write `db/session.py` — async SQLAlchemy engine with `sqlite+aiosqlite://` connection string
- [x] Generate initial Alembic migration and verify `alembic upgrade head` creates the schema

**Scanner service**
- [x] Write `services/scanner.py` — walk each enabled `media_root`
- [x] Implement audio file handling (MP3, FLAC, M4A, OGG, WAV): Mutagen for title/artist/album/track number/cover art
- [x] Implement video file handling (MP4, MKV, AVI, MOV, WebM): ffprobe for duration/width/height/codec
- [x] Implement upsert logic: update existing records by `file_path`; skip unchanged files based on `last_scanned_at` vs file mtime
- [x] Implement removal detection: files present in DB but missing from disk are marked (or deleted)
- [x] Extract and save cover art to a covers directory; store relative path in `albums.cover_art_path`
- [x] Handle missing/malformed tags gracefully (use filename as fallback title)
- [x] Test scanner via CLI: `python -m app.services.scanner`

**Admin API integration**
- [x] Write `api/admin.py` with `POST /api/admin/scan` (triggers scanner as FastAPI BackgroundTask)
- [x] Write `GET /api/admin/scan/status` endpoint (last scan times + file counts per root)
- [x] Write `GET/POST/DELETE /api/admin/media-roots` endpoints

### Notes
- Use `asyncio.to_thread()` to run Mutagen (synchronous) inside async handlers without blocking the event loop
- `ffmpeg-python` provides a Pythonic wrapper around `ffprobe` — prefer it over subprocess calls
- Cover art files should be stored in a persistent volume path, not inside the container's temporary filesystem

---

## Phase 6 — Library REST Endpoints

**Completed:** 2026-05-23

**Goal:** Complete the library-facing read endpoints with pagination. Media is queryable by artist, album, type, and free-text search.

**Risk level:** Low — standard FastAPI + SQLAlchemy patterns.

### Tasks
- [x] `GET /api/library/artists` — paginated (`?page=&per_page=`), ordered by name
- [x] `GET /api/library/artists/{id}/albums` — albums for an artist
- [x] `GET /api/library/albums/{id}/media` — tracks in an album, ordered by track_number
- [x] `GET /api/library/videos` — all `media` rows with `type=VIDEO`, ordered by title
- [x] `GET /api/library/search?q=...&type=audio|video|all` — search across artists, albums, media titles
- [x] `GET /api/library/media/{id}/cover` — stream cover art bytes from disk with correct MIME type
- [x] Add Pydantic response schemas for all endpoints
- [x] Verify pagination with a large test library (>500 files)

### Notes
- Use `LIKE '%query%'` for search in SQLite; FTS5 full-text search is a post-v1 upgrade
- The `/cover` endpoint should return a 404 with a meaningful message if no cover art exists, not a 500

---

## Phase 7 — Queue Mechanics

**Completed:** 2026-05-23

**Goal:** Implement the queue table, all queue CRUD endpoints, and the playback loop that advances the queue when FFmpeg finishes each track.

**Note:** Originally planned with a Liquidsoap track-end webhook. Replaced by a Python asyncio playback loop in `main.py` (`_playback_loop`) that drives `FFmpegPlayer` directly — no webhook, no telnet. Track advancement is handled entirely within the loop after `ffmpeg_player.run_track()` returns.

### Tasks

**Queue CRUD**
- [x] `GET /api/queue` — all pending+playing queue items, ordered by sort_order
- [x] `POST /api/queue` — append a media item (`{"media_id": 42}`), sort_order = current max + 1.0
- [x] `PATCH /api/queue/{id}` — reposition (`{"sort_order": 1.5}`)
- [x] `DELETE /api/queue/{id}` — remove a queue item

**Queue manager service**
- [x] Write `services/queue_manager.py`
- [x] Implement `advance_queue()`: mark current item as `played`, mark next as `playing`, drive FFmpegPlayer
- [x] Implement sort_order renormalization (reassign 1.0, 2.0, 3.0, ... after any reorder)
- [x] Handle empty queue gracefully: playback loop waits on `_queue_event` until something is enqueued

**Playback loop**
- [x] Write `_playback_loop()` in `main.py` — asyncio task started at lifespan startup
- [x] Loop fetches next PENDING queue item, marks it PLAYING, runs `ffmpeg_player.run_track()`, marks it PLAYED
- [x] `enqueue()` sets `_queue_event` to wake the loop immediately when a new item is added

### Notes
- Liquidsoap's `on_track` handler or `request.on_air` are the right hooks — check docs for the running version
- Float sort_order: renormalize whenever the gap between any two adjacent items falls below 0.0001
- `on_track` registered on `fallback(track_sensitive=false)` does not fire in Liquidsoap 2.1.x; registered on individual playlist sources (`music`, `videos`) instead
- Belt-and-suspenders: backend polling loop in `main.py` polls `request.on_air` every 3s as a reliable complement to the webhook; `advance_queue()` has a 5s cooldown to prevent double-advancement

---

## Phase 8 — WebSocket State Broadcasts

**Completed:** 2026-05-23

**Goal:** A WebSocket connection manager that broadcasts JSON events to all connected clients whenever playback or queue state changes.

**Risk level:** Low — FastAPI WebSocket support is solid.

### Tasks
- [x] Write `ws/state.py` — `ConnectionManager` class with `connect()`, `disconnect()`, `broadcast()`
- [x] Add `GET /ws/state` WebSocket endpoint to `main.py`
- [x] Implement `playback_tick` event — fired every 1 second for the currently-playing item (position + duration)
- [x] Implement `now_playing_changed` event — fired by `queue_manager.advance_queue()` when track changes
- [x] Implement `queue_updated` event — fired by any queue CRUD mutation
- [x] Implement `library_scan_complete` event — fired by scanner on completion
- [x] Handle client disconnect gracefully (remove from connection set, no crash)
- [x] Test with two browser tabs open: verify both receive events simultaneously

### Notes
- `playback_tick` position from Liquidsoap telnet (`request.position` or equivalent); fallback: compute from `track_started_at + elapsed wall time`
- WebSocket reconnection is handled by the frontend (Phase 9); the server just needs to not reject reconnects

---

## Phase 9 — React Frontend

**Completed:** 2026-05-24

**Goal:** A complete React + Vite SPA matching the UI spec and wireframe. Library browsing, queue management, now-playing bar, and embedded HLS player — wired to the REST API and WebSocket.

**Risk level:** Medium — large surface area, but all pieces are standard React.

**UI reference files:** `Jukebox_UI_Spec.md` (full spec) and `jukebox_ui_wireframe.html` (open in browser — it's interactive). All spacing, colors, and component behavior should match the wireframe. See also `docs/ui-spec.md` for a quick-reference summary.

### Tasks

**Setup**
- [x] Initialize Vite project in `frontend/` (`npm create vite@latest frontend -- --template react-ts`)
- [x] Install dependencies: `hls.js zustand @tabler/icons-react @dnd-kit/core @dnd-kit/sortable`
- [x] Configure Vite proxy in `vite.config.ts` (`/api` and `/ws` → `http://localhost:8000`)
- [x] Set up Playwright for E2E tests (`npm install -D @playwright/test && npx playwright install chromium`)
- [x] Write `frontend/src/index.css` with all CSS design token variables (copy `:root` block from `jukebox_ui_wireframe.html`)

**Zustand stores** (`frontend/src/store/`)
- [x] `playerStore.ts` — `nowPlaying: Media|null`, `status: 'playing'|'paused'|'idle'`, `position`, `duration`, `volume`
- [x] `queueStore.ts` — `items: QueueItem[]`, `refetch(): Promise<void>`
- [x] `libraryStore.ts` — `artists`, `expanded: Set<string>`, `albumsByArtist`, `mediaByAlbum`, lazy-load actions
- [x] `uiStore.ts` — `activeTab: 'library'|'queue'`, `userMenuOpen: boolean`, `theme: 'light'|'dark'|'auto'`

**WebSocket client** (`frontend/src/api/`)
- [x] `websocket.ts` — auto-reconnecting WebSocket client with exponential backoff
- [x] Dispatch `playback_tick` → update `playerStore` position
- [x] Dispatch `now_playing_changed` → update `playerStore` nowPlaying
- [x] Dispatch `queue_updated` → call `queueStore.refetch()`
- [x] Dispatch `library_scan_complete` → trigger library reload

**Components** (`frontend/src/components/`)
- [x] `StreamPlayer.tsx` — hidden `<video>` element mounted in `App.tsx`; hls.js attaches to `/stream.m3u8` via `useEffect` + ref; never unmounts during navigation
- [x] `AppHeader.tsx` — headphones icon + "Jukebox" wordmark (left); 32×32 circle user-avatar button (right); `position: relative` for dropdown anchor
- [x] `UserMenu.tsx` — absolute dropdown: "Guest / Not signed in" header, 4 menu items (Profile, Preferences, Keyboard shortcuts, Switch theme), divider, Sign out (danger); closes on outside click + Escape; items wire to "coming soon" toast in v1
- [x] `TabBar.tsx` — mobile only (`display:none` above 768px); two tabs: "Library" and "Queue · N" (live count); active tab has bottom-border underline; updates `uiStore.activeTab`
- [x] `LibraryTree.tsx` — Artist rows (weight 500, chevron) → Album rows (chevron + `ti-disc`/`ti-video`) → Track rows (track# or `ti-volume` if playing, indented); currently-playing row gets `--bg-info` / `--text-info`; click artist/album toggles `libraryStore.expanded`; click track → `POST /api/queue`; lazy-loads children on first expand
- [x] `QueuePanel.tsx` — "UP NEXT · N" header + `ti-trash` clear button; each item: `ti-grip-vertical` handle, 32×32 thumb (`ti-disc`/`ti-video`), title + artist, duration; drag-to-reorder via `@dnd-kit/sortable` → `PATCH /api/queue/{id}`; hover reveals `ti-x` remove button → `DELETE /api/queue/{id}`; clear → confirmation → `DELETE /api/queue`
- [x] `NowPlayingBar.tsx` — Row 1: 44px thumb, title+artist+album, skip-back/pause-play/skip-forward controls, volume button; Row 2: elapsed time, progress bar (display-only in v1), total time; thumb is 38px on mobile; subscribes to `playback_tick` for position, `now_playing_changed` for track info

**API wiring**
- [x] `POST /api/playback/skip` — skip-forward button in NowPlayingBar
- [x] `POST /api/playback/pause` / `POST /api/playback/resume` — play/pause button (optimistic icon flip)
- [x] `POST /api/playback/volume { level }` — volume popover slider
- [x] `POST /api/queue { media_id }` — click track row in LibraryTree
- [x] `PATCH /api/queue/{id} { sort_order }` — drag reorder in QueuePanel
- [x] `DELETE /api/queue/{id}` — × button on queue item
- [x] `DELETE /api/queue` — clear queue button (add this bulk endpoint to backend if not present)

**Smoke tests** (`frontend/tests/smoke.spec.ts`)
- [x] Page loads and `<video>` element is visible
- [x] Library panel renders with at least one artist row
- [x] Queue panel is visible
- [x] NowPlayingBar is present at bottom of viewport

### Notes
- No Tailwind. Use plain CSS with the custom property tokens from the wireframe.
- The `<video>` element lives in `App.tsx` and must never unmount — routing/tab switches must not touch it.
- hls.js init: `useEffect(() => { hls.attachMedia(videoRef.current) }, [])` — after mount only.
- All icon-only buttons need `aria-label`. Decorative icons get `aria-hidden="true"`.
- `@dnd-kit/sortable` handles pointer and touch events — no separate mobile drag library needed.
- Video tracks use `ti-video` icon in both LibraryTree (album row) and QueuePanel thumbnail.

---

## Phase 10 — Avahi + docker-compose Containerization

**Completed:** 2026-05-24

**Goal:** Everything runs in one Docker container. `docker compose up` from a fresh clone brings up a working jukebox. `jukebox.local` resolves on the LAN.

**Risk level:** Medium — Dockerfile multi-stage builds and Avahi host networking have gotchas.

### Tasks

**Dockerfile**
- [x] Write multi-stage `Dockerfile`:
  - Stage 1 (node-builder): `npm run build` → `/app/frontend/dist`
  - Stage 2 (python-base): install Python deps, Liquidsoap, FFmpeg, Avahi, Nginx
  - Stage 3 (final): copy built frontend + Python env into slim runtime image
- [x] Write `entrypoint.sh` startup script that starts all services and keeps the container alive
- [x] Add process supervision (`supervisord` or `tini`) to restart crashed subprocesses

**docker-compose.yml**
- [x] Write `docker-compose.yml` with the single `jukebox` service
- [x] Configure `network_mode: host` (required for Avahi mDNS to propagate)
- [x] Mount volumes: media directories (read-only), SQLite DB, HLS segment directory, cover art directory
- [x] Set environment variables: `LIQUIDSOAP_PORT`, `HLS_DIR`, `DB_PATH`, `MEDIA_ROOTS`

**Avahi**
- [x] Add `avahi-daemon` to the image
- [x] Write Avahi service file to advertise `jukebox.local` on port 80
- [x] Verify `jukebox.local` resolves from a separate device on the same Wi-Fi

**Testing**
- [x] Fresh `docker compose up --build` from a clean checkout — no manual steps needed
- [x] `http://jukebox.local` loads the React SPA in a browser
- [x] `http://jukebox.local/stream.m3u8` plays in VLC from a different machine
- [x] Stream continues across a container restart

### Notes
- `network_mode: host` means port mappings in docker-compose are ignored — Nginx listens on :80 directly
- Mount media directories as read-only volumes (`ro`) — the container should never write to the media source
- SQLite DB and HLS segments should be in named volumes so they persist across container rebuilds

---

## Phase 11 — Polish

**Completed:** 2026-05-24

**Goal:** Cover art throughout the UI, working search bar, keyboard shortcuts, WebSocket reconnection UX, and graceful error states. Ship-quality v1.

**Risk level:** Low — incremental improvements with no architectural changes.

### Tasks

**Cover art and thumbnails**
- [x] Display album cover art in LibraryTree (album row, track row)
- [x] Display cover art in NowPlayingBar (full-size and thumbnail)
- [x] Display cover art in QueuePanel (small thumbnail per queue item)
- [x] Show a generic music-note placeholder if no cover art is available

**Search**
- [x] Add search bar to the top of LibraryTree
- [x] Wire to `GET /api/library/search?q=...`
- [x] Show results grouped by type (artists / albums / tracks / videos)
- [x] Debounce input (300 ms) before triggering API call

**Error and edge case handling**
- [x] WebSocket disconnected banner + auto-reconnect indicator
- [x] Empty queue state (illustration + "Add something" prompt)
- [x] Library empty state (prompt to add a media root and scan)
- [x] Stream stall detection in hls.js (`hlsError` event) with auto-retry

**Final verification**
- [x] Full end-to-end test from fresh `docker compose up` on a machine that has never run the project
- [x] Test from three simultaneous clients (laptop browser, phone browser, VLC)
- [x] Verify queue reorder is reflected on all clients within one WebSocket tick
- [x] Verify stream survives a 60-second queue empty period (Liquidsoap fallback source kicks in)

---

## Post-v1 Backlog

Ordered by planned implementation sequence. Items marked ~~struck~~ are intentionally removed from scope.

### Completed post-v1 work
- [x] Authentication — username + PIN, JWT (httpOnly cookie), 4 roles (Admin/Advanced/Basic/Guest), rate-limited Guest queue (2026-06-06)
- [x] Settings modal — tabbed (Appearance / Users / App); user management, guest queue limit (2026-06-06)
- [x] Admin UI — Media Roots — Settings → Library tab; add/scan/delete roots, Enrich Art button (2026-06-07)
- [x] FTS5 full-text search — `media_fts` virtual table, prefix matching, relevance ranking (2026-06-07)
- [x] Auto video thumbnails — ffmpeg poster frame extraction during scan, stored as `media.cover_art_path` (2026-06-07)
- [x] PWA web manifest — `manifest.json` + SVG icons, install to home screen on Android/iOS (2026-06-07)
- [x] MusicBrainz enrichment — admin-triggered; fetches missing album art from MusicBrainz + Cover Art Archive (2026-06-07)
- [x] LL-HLS (reduced-latency HLS) — 1 s segments, hls.js `liveSyncDurationCount: 2`, ~3–5 s latency (2026-06-07)
- [x] PostgreSQL migration path — `JUKEBOX_DB_URL` env var, `pip install ".[postgres]"` (2026-06-07)
- [x] Nginx HTTPS — self-signed cert auto-generated on first boot, HTTP/2 on port 443 (2026-06-07)
- [x] Backup / restore scripts — `scripts/backup.sh` and `scripts/restore.sh` (2026-06-07)
- [x] Play history — `play_history` table, per-user Recent + Top tabs in Profile modal (2026-06-07)
- [x] User self-registration — `POST /api/auth/register`, Create Account flow in login modal (2026-06-07)
- [x] Smart Playlists — "Top Songs" and "Rare Gems" playlists based on global play history; bulk-add to queue from Queue panel (2026-06-07)

### Active backlog

#### UI Redesign
- [ ] **Jukebox / Player / Kiosk / Admin redesign.** This implements the Claude
  Design handoff in `docs/design/ui-redesign-handoff/`:
  - The queue becomes the main stage and the library becomes search-first.
  - A "this device is silent" remote cue.
  - A lower-third 10-foot Player with an Up Next card.
  - A grouped-by-role user menu.
  - A kiosk idle screen.
  - Admin settings move to a `/admin` page.

  It uses Hybrid Industry styling (Barlow type and a steel accent, no corner
  marks, modest rounding) and swaps Tabler for Lucide icons. Work runs in six
  phases (0 Foundation → 1 Player → 2 Queue → 3 Library → 4 Menu/Kiosk →
  5 Admin), each on its own branch. Planned 2026-10-27; see
  `docs/phases/ui-redesign-todo.md`. *🔄 In progress: Phase 0 (Foundation)
  done 2026-10-27 on `feature/ui-redesign-foundation/base`; Phase 1 (Player)
  done 2026-10-27 on `feature/ui-redesign-player/base`; Phase 2 (Jukebox
  shell + Queue) done 2026-10-27 on `feature/ui-redesign-queue/base`; Phase 3
  (Library + mobile tabs) done 2026-10-28 on `feature/ui-redesign-library/base`;
  Phase 4 (User menu + Kiosk) done 2026-10-28 on `feature/ui-redesign-kiosk/base`;
  Phase 5 (`/admin` + cleanup) done 2026-10-28 on `feature/ui-redesign-admin/base`.
  All phases implemented; manual device checks still pending.*

#### User & Profile
- [x] **User First Name** — add `first_name` field to `users` table; required on signup (falls back to username); editable in Profile modal; displayed throughout the app in place of bare username
- [x] **Kiosk Mode** — special built-in `kiosk` user (`first_name = "Jukebox"`, `pin = "0000"`, role = Advanced); bootstrapped at startup; one-click entry from UserMenu (no PIN prompt); plays count toward global stats only, not personal history; intended for the shared jukebox device

#### Queue UX
- [x] **Queue "Added By" attribution** — each queue item shows who added it (user's `first_name`, "Guest", "Jukebox" for Kiosk, or "Smart Playlist"); displayed as small secondary text below the artist name in queue rows

#### Library Tree UX
- [x] **YouTube Music Video Downloader** — Advanced/Admin users see a download icon (⬇) in the Library panel header; clicking opens a two-step modal: (1) paste a YouTube URL, (2) enter Artist + Title; the backend runs yt-dlp, moves the file to `{artist}/Music Videos/{title}.ext`, embeds metadata via ffmpeg, and triggers a library scan; result broadcast via WebSocket `ytdlp_complete`; cookies.txt and archive.txt paths configurable via `JUKEBOX_YTDLP_COOKIES_PATH` / `JUKEBOX_YTDLP_ARCHIVE_PATH`; download destination configurable via `JUKEBOX_YTDLP_DOWNLOAD_PATH` (defaults to first media root); Guest, Basic, and Kiosk users never see the button
- [x] **Videos under "Music Videos" album** — all video files for an artist are grouped under a single synthetic "Music Videos" album instead of appearing alongside regular audio albums; videos without an artist go under "Unknown Artist → Music Videos"
- [x] **Multi-artist simplification** — artist names like `"César Ramírez; Omar Estrada; Cesar Chavira"` are reduced to the first name only (`"César Ramírez"`) during scan; existing records with compound names are re-attributed to the first artist and merged into a single artist row
- [x] **Add-to-queue with + button** — replace tap-anywhere-to-add with an explicit `+` button on the right of each track row; clicking outside the button does nothing (prevents accidental queue adds while scrolling on mobile); `+` is always visible on mobile, hover-revealed on desktop
- [x] **Accessibility: larger text & tap targets** — increase font size and row height on all library tree rows (artist, album, track); minimum ~44 px tap target on mobile; no structural layout changes needed

#### Library Metadata
- [x] **MusicBrainz metadata enrichment (genre/year)** — admin-triggered background task (Settings → Library tab, "Enrich Metadata" button) that looks up media on MusicBrainz and fills in missing `genre`/`year` (and `albums.release_year`); only fills `NULL` fields, never overwrites existing tag data, and writes to the database only — never back to media files

#### Library Metadata
- [x] **Multi-path media dedup** — when the same song exists under more than one media root, store it as a single `media` row with multiple `media_files` rows (one per physical path); dedupe match key is (artist, album, title, track number); playback picks the first non-missing path ordered by `media_root_id`. See `docs/phases/multi-path-media-dedup-todo.md`.

#### Smart Playlists
- [x] **Smart Playlist media type filter** — "Top Songs" and "Rare Gems" can be scoped to Audio, Video, or Both via a `type=audio|video|all` query param on the preview/enqueue endpoints, matching the existing library search filter pattern; modal adds a Both/Audio/Video selector alongside the song-count picker
- [x] **"Unplayed" smart playlist** — new playlist that surfaces tracks with zero `play_history` rows, returned in random order (`ORDER BY random()`) so results aren't always in artist/album order; supports the existing preview/enqueue/shuffle/type-filter machinery automatically

#### Admin Settings
- [x] **Media root directory browser** — "Browse…" folder picker in Settings → Library "Add Root" form; new admin-only `GET /api/admin/browse-directories` endpoint lists subdirectories under `JUKEBOX_MEDIA_BROWSE_ROOT` (default `/media`, restricted to that subtree); lets admins pick a path that's actually mounted via docker-compose instead of typing it by hand

#### Admin Settings
- [x] **Downloader settings tab + yt-dlp configurability** — new admin-only "Downloader" tab in Settings (preferred output format, configurable download path template); yt-dlp auto-updates itself non-fatally on container start; pasted YouTube URLs are sanitized to strip playlist/radio parameters before download. See `docs/phases/ytdlp-downloader-settings-todo.md`.

#### Guest Onboarding
- [ ] **"Join from your phone" panel** — new UserMenu item (Kiosk + Admin only)
  opens a step-by-step modal: (1) Wi-Fi network name, (2) QR code to the
  Jukebox page, (3) the address in plain text. Wi-Fi name and Guest address are
  admin-set in Settings → App (the container can't detect the host's LAN IP or
  Wi-Fi). QR targets `http://` to avoid the self-signed-cert warning. See
  `docs/phases/guest-join-info-panel-todo.md`.

#### Downloader
- [ ] **YouTube audio downloader (singles + albums)** — Download modal gains a
  Video | Audio toggle. Audio mode accepts single tracks and YouTube Music album
  URLs (`OLAK5uy_…` / `MPREb_…`; other playlists rejected), downloads
  best audio in the admin's preferred audio format (m4a default, mp3), cleans
  tags from yt-dlp's info JSON (first artist, album artist, album, track number,
  year), writes them with Mutagen, and files tracks at
  `Artist/Album/NN - Title.ext` (`Artist/Singles/Title.ext` when no album).
  Fully automatic — no metadata step. Separate `archive-audio.txt`. See
  `docs/phases/ytdlp-audio-downloader-todo.md`. *Implemented 2026-10-04;
  real-download verification pending (YouTube cookies need refreshing).*
- [ ] **Convert downloads to preferred format** — *future, not scheduled.*
  Admin-only action in Settings → Downloader that converts every
  YouTube-downloaded audio/video file not already in the preferred audio/video
  format into that format (YouTube doesn't always offer the preferred format at
  download time). Manual trigger only — not run automatically after downloads.
  Design approved 2026-10-04 — see
  `docs/phases/ytdlp-convert-preferred-format-todo.md`.
  *Implemented 2026-10-04 on `feature/ytdlp-convert-preferred-format/base`;
  Docker verification pending.*

#### Playback / Ambience
- [ ] **Bumper videos** — optional MTV/Adult-Swim-style interstitial clips
  inserted into the queue every N songs; configurable media root
  (Admin → Library), on/off toggle + frequency (Admin → App), scan button with
  bumper count. Bumpers are queue items (source `"bumper"`) hidden from the
  Queue panel UI; if disabled, any pending bumper queue items are removed.
  /player shows blank now-playing info while a bumper plays. See
  `docs/phases/bumper-videos-todo.md`.

#### Deployment
- [ ] **Windows native (Docker-free) install** — *tabled, not scheduled.*
  Optional second install mode that runs the backend, FFmpeg, and SQLite
  directly on Windows without Docker Desktop, for low-RAM machines where the
  WSL2 VM + Docker Desktop overhead is the problem. Researched 2026-09-13:
  backend test suite passes and the app boots natively; remaining work is
  replacing supervisord/nginx/Avahi/entrypoint.sh, a Windows pause
  implementation, an HLS segment file-lock fix, path defaults, and an
  installer. Immediate mitigation for affected users is a `.wslconfig` memory
  cap. See `docs/phases/windows-native-install-research.md`.

#### Bug Fixes
- [ ] **Scanner crash on non-UTF8 NAS filenames** — `backend/app/services/scanner.py`
  throws `UnicodeEncodeError` (surrogate-escape bytes, e.g. `Ana\udcefs Mitchell/...`)
  for any file whose path contains invalid UTF-8, then the initial startup scan
  fails outright with `greenlet_spawn has not been called`. Apply the same
  surrogate-escape sanitization already used in the `browse-directories` admin
  endpoint (`.encode("utf-8", "replace").decode("utf-8")`). Found 2026-06-28
  while investigating HLS playback stalls (see `docs/hls-playback-fixes-2026-06-27.md`)
  — a long-running scan with many bad filenames can starve the asyncio event
  loop, which was initially mistaken for a playback-specific bug.
- [ ] **Audio downloader: single + album of the same song duplicate** — YouTube
  gives single tracks no `track_number`, so an audio download of one album track
  files as `Artist/Album/Title.m4a`; downloading the album later adds
  `NN - Title.m4a` beside it (the scanner sees different track numbers, so both
  stay as separate media). The two archive IDs can also differ, so the archive
  doesn't prevent it. Possible fixes: look up the track's album position when
  downloading a single, or have the album download adopt/rename an existing
  un-numbered file with the same title. Confirmed with real data 2026-10-04
  (Daft Punk — The Game of Love). See `ytdlp_audio.py` `_finalize_downloads`.
- [x] **`/api/config/default-cover` returns 404** — no fallback image is served
  when a track has no cover art; the frontend should get a real placeholder
  image or a documented 204/blank response instead of a bare 404. Found
  2026-06-28 during HLS playback testing. *Fixed 2026-10-27 in UI redesign
  Phase 1: the endpoint now serves a bundled SVG placeholder when no image is
  set.*

### Explicitly out of scope
- ~~Media Session API~~ — no need for lock-screen controls or headphone buttons
- ~~Crossfade / gapless playback~~ — brief silence between tracks is acceptable
- ~~Multi-room sync (Snapcast)~~ — listening rooms are not within earshot of each other
- ~~Separate frontend/backend/db containers~~ — single-container deployment is the correct architecture for a home server; no operational benefit to splitting
