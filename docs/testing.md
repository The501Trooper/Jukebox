# Testing Strategy

Tests are part of the per-task completion workflow. Every task must pass its phase-appropriate test before being marked done in ROADMAP.md.

---

## Per-Phase Test Methods

### Phase 1 — Audio Streaming PoC

Manual stream verification. No automated tests yet.

```bash
# Open the stream in VLC — it must play continuously and transition between tracks
vlc http://localhost:8080/stream.m3u8

# Or use ffplay (no GUI)
ffplay http://localhost:8080/stream.m3u8

# Verify segments are being written (check the HLS dir)
ls -lt /tmp/hls/ | head -20

# Verify the playlist is updating
curl -s http://localhost:8080/stream.m3u8
```

Pass criteria:
- Stream plays without buffering or error
- Track transitions happen without stream interruption
- Liquidsoap handles an empty folder gracefully (silence, no crash)

---

### Phase 2 — Video Streaming PoC

Same as Phase 1 plus transition type verification.

```bash
# Verify all four transition types in VLC:
# audio→audio, video→video, audio→video, video→audio
# Arrange test files so all four transitions occur in sequence
vlc http://localhost:8080/stream.m3u8
```

Pass criteria:
- All four transition types play without stream interruption
- Aspect ratio is consistent across audio (cover art) and video segments
- Stream plays from a mobile browser on the same LAN

---

### Phase 3 — Browser Playback

```bash
# Open the HTML player in Chrome
# Navigate to: http://localhost/

# Test from a second device
# Navigate to: http://<your-machine-lan-ip>/
```

Pass criteria:
- Plays in Chrome on the dev machine
- Plays in Safari (native HLS)
- Plays from a mobile browser on the LAN
- Stream recovers after a brief network interruption

---

### Phase 4 — FastAPI Skip Endpoint

```bash
# Verify the API is up
curl http://localhost:8000/api/now-playing

# Verify skip works end-to-end
curl -X POST http://localhost:8000/api/playback/skip

# Verify the backend survives Liquidsoap being down
# Stop Liquidsoap, hit the API — should return an error, not crash
```

Pass criteria:
- Skip endpoint causes Liquidsoap to advance the track
- Backend starts and stays up even if Liquidsoap is not running

---

### Phase 5 — Library Scanner

```bash
# From backend/
python -m app.services.scanner

# Verify DB rows were created
sqlite3 jukebox.db "SELECT COUNT(*) FROM media;"
sqlite3 jukebox.db "SELECT title, type FROM media LIMIT 10;"

# Verify admin API triggers scanner
curl -X POST http://localhost:8000/api/admin/scan
curl http://localhost:8000/api/admin/scan/status
```

Pass criteria:
- Scanner walks all configured media roots
- Audio files: title, artist, album, track number, cover art extracted correctly
- Video files: title, duration, width, height extracted correctly
- Re-scan updates existing records (does not duplicate)
- Missing files are detected

---

### Phase 6–8 — REST + WebSocket (pytest)

```bash
# From backend/
pytest

# With coverage report
pytest --cov=app --cov-report=term-missing

# Run only a specific test file
pytest tests/test_library.py -v
```

Test files to maintain:
- `tests/test_library.py` — all GET /api/library/* endpoints
- `tests/test_queue.py` — queue CRUD + sort_order logic
- `tests/test_playback.py` — skip/pause/resume/volume
- `tests/test_admin.py` — media-roots CRUD + scan trigger
- `tests/test_websocket.py` — WebSocket event broadcasts
- `tests/test_ffmpeg_watchdog.py` — FFmpegPlayer stall watchdog (kills a wedged FFmpeg process when no new HLS segment is written within `STALL_TIMEOUT`)

Use `httpx.AsyncClient` with FastAPI's `TestClient` for async endpoint tests. Use an in-memory SQLite database (`sqlite+aiosqlite:///:memory:`) for test isolation.

Pass criteria:
- All tests pass
- No test hits the filesystem or a real Liquidsoap instance (mock those dependencies)

---

### Phase 9 — React Frontend (Playwright)

Playwright E2E tests must be set up at the start of Phase 9, before writing components.

#### Setup

```bash
# From frontend/
npm install -D @playwright/test
npx playwright install chromium

# Create playwright.config.ts (see below)
```

`playwright.config.ts` (actual config — includes `globalSetup`, see below):
```ts
import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: './tests',
  globalSetup: './tests/global-setup.ts',
  fullyParallel: false,
  retries: 0,
  workers: 1,
  reporter: 'line',
  use: {
    baseURL: 'http://localhost:5173',
    trace: 'on-first-retry',
  },
  projects: [
    { name: 'chromium', use: { ...devices['Desktop Chrome'] } },
  ],
  webServer: {
    command: 'npm run dev',
    url: 'http://localhost:5173',
    reuseExistingServer: true,
    timeout: 30000,
  },
});
```

#### Prerequisite: backend running + seeded test data

The interactive specs (everything except `smoke.spec.ts`) log in, enqueue tracks, and
exercise real playback — they need a real backend and a small library to work with.
A `globalSetup` script (`tests/global-setup.ts`) runs once before the suite and:

1. Checks `http://localhost:8000/api/health` — **the dev backend must already be
   running** (`cd backend && uvicorn app.main:app --port 8000`), or the whole suite
   fails fast with an error telling you to start it.
2. Generates tiny fixture media files under `tests/fixtures/media/` via `ffmpeg`
   if they don't already exist (`track1.mp3`, `track2.mp3`, `video1.mp4` — 2-second
   clips with embedded tags).
3. Runs `backend/scripts/seed_e2e_data.py`, which is idempotent and:
   - Creates an `e2eadmin` / PIN `123456` admin user (if missing).
   - Adds a media root pointing at `tests/fixtures/media/` with "E2E Test Artist" /
     "E2E Test Album" / two tracks + one standalone video (if missing).

This writes directly to the dev `backend/jukebox.db` (the same DB the `uvicorn`
process uses) — it does **not** touch the pytest in-memory test database.

```bash
# Terminal 1 — backend (leave running)
cd backend && uvicorn app.main:app --port 8000

# Terminal 2 — frontend test suite
cd frontend && npx playwright test
```

#### Running Tests

```bash
# Run all Playwright tests
npx playwright test

# Run in headed mode (see the browser)
npx playwright test --headed

# Open Playwright UI mode (great for debugging)
npx playwright test --ui

# Run a specific test file
npx playwright test tests/queue.spec.ts
```

#### Test Files (Phase 9)

- `tests/smoke.spec.ts` — page loads, player/library/queue panels render (no backend interaction required beyond the dev proxy)
- `tests/auth.spec.ts` — register, login/logout, guest mode, kiosk mode
- `tests/library.spec.ts` — browse Artist → Album → Track; grouped search results with counts and the "Artist · Album · m:ss" line; the no-results copy; scope chips; an artist result's chevron jumping to the tree; the Filters row (media type, "Filters · n" count, sort, Reset); the A–Z rail dimming letters with no artists. A "Library on a phone" block (375×760) covers the bottom tabs (Queue first, Search focuses the box and shows the hint, Library hides the box), a result chevron switching to the Library tab, and the slim Now Playing bar (now-playing stubbed, `/ws/state` swallowed).
- `tests/queue.spec.ts` — enqueue from the library, drag-reorder (`@dnd-kit`), remove, clear queue
- `tests/playback.spec.ts` — pause/resume, volume, skip — driven by real FFmpeg playback of the fixture tracks
- `tests/player.spec.ts` — `/player` title card ("Added by"), Up Next window and the `0` = off setting, track-change swap, video lower-third fading after 5 s, bumpers hiding the cards, and the empty state. These tests don't use real playback: `/api/now-playing`, `/api/queue` and `/api/config` are stubbed with `page.route`, and `/ws/state` is intercepted with `page.routeWebSocket` so a test can push `playback_tick` / `now_playing_changed` events itself. The fixture tracks are only 2 s long, too short to watch these states. The file also covers the Settings → App "Up Next card" field.
- `tests/queue-ui.spec.ts` — queue column UI: row layout, keyboard reorder (ArrowUp → midpoint `sort_order` PATCH), add toast position/wait + Undo, two-tap Clear, and the dismissable empty-queue tip. These tests run against an **in-test fake of `/api/queue`** (with `/ws/state` stubbed) because on a native-Windows dev backend `pause` can't suspend FFmpeg (no SIGSTOP). The 2 s fixture tracks then play straight through and pending items vanish mid-test. That's also why the real-backend `queue.spec.ts` drag/remove/clear tests fail intermittently on Windows.
- `tests/remote.spec.ts` — header "This screen is silent" cue and explainer dialog (desktop and phone), the admin-set Player name, the guest allowance line and the disabled "+" at the limit (allowance stubbed), and the Advanced-only transport note for guests.
- `tests/menu.spec.ts` — user menu groups per role (guest / basic / admin / kiosk, with `/api/auth/me` stubbed), the admin "Issues (n)" count, text size cycling 100 → 115 → 130 → 85 → 100 with the page zoom, the kiosk's 1.25 touch scale, and the kiosk idle screen. The idle tests set `localStorage.jukebox_kiosk_idle_seconds` to 1–2 s instead of waiting 60 s. They check that idling closes the menu, that a tap wakes the screen without clicking through, that activity keeps it away, and that non-kiosk accounts never idle.
- `tests/admin.spec.ts` — the `/admin` page: the user menu's Admin item lands on `?tab=users`; side-nav tab switching keeps `?tab=` in the URL; App / Library / Issues copy; the "← Jukebox" link; the "Saved" feedback; the non-admin redirect to `/`; the tab strip at 375px. Also covers the Display settings dialog (theme and the fine text-size slider, including 110%). Replaces the old `settings.spec.ts`.
- `tests/downloader.spec.ts` — YouTube download modal: Video/Audio toggle, audio mode accepts album links and rejects playlists, video mode still asks for artist/title (the `POST /api/admin/ytdlp` call is intercepted with `page.route`, so nothing is downloaded); Settings → Downloader "Convert downloads to preferred format" count and confirm step (preview and convert requests intercepted)

Shared helpers (`loginAsAdmin`, `openUserMenu`, `E2E_ADMIN_USERNAME`/`E2E_ADMIN_PIN`) live in `tests/helpers.ts`.

#### Smoke Test (minimum passing bar)

```ts
// tests/smoke.spec.ts
import { test, expect } from '@playwright/test';

test('page loads and player is visible', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('video')).toBeVisible();
});

test('library loads artists', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('[data-testid="library-tree"]')).toBeVisible();
});

test('queue panel is visible', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('[data-testid="queue-panel"]')).toBeVisible();
});
```

---

### Phase 10 — Docker Integration

```bash
# Build and start the full container
docker compose up --build

# Verify the stack is up from the host
curl http://localhost/stream.m3u8     # HLS playlist
curl http://localhost/api/now-playing # API

# Verify from a second machine on the LAN
# curl http://<host-lan-ip>/api/now-playing
# vlc http://<host-lan-ip>/stream.m3u8

# Verify jukebox.local resolves (requires Avahi + host networking)
# ping jukebox.local   (from another machine)
```

Pass criteria:
- Fresh `docker compose up --build` from a clean checkout works without manual steps
- Stream plays from VLC on a different machine
- `jukebox.local` resolves and loads the UI

---

### Phase 11 — Full E2E + Polish

Run all of the above. Additionally:

```bash
# Playwright full suite against the Docker container
# Update playwright.config.ts baseURL to http://localhost:80
npx playwright test

# Simultaneous clients: open 3 browser tabs + VLC
# Verify queue updates appear on all clients
```

---

## Test Data

### Backend (pytest)

`backend/tests/conftest.py` builds an in-memory SQLite DB per test via `seed_library`
and related fixtures — no files on disk are needed for the pytest suite.

### Frontend (Playwright)

`frontend/tests/fixtures/media/` holds tiny generated fixtures used by the E2E suite:
- `track1.mp3`, `track2.mp3` — 2-second sine-wave MP3s with "E2E Test Artist" / "E2E Test Album" tags
- `video1.mp4` — 2-second blue/silent H.264+AAC clip tagged "E2E Video One"

These are generated on demand by `tests/global-setup.ts` (not checked into the repo)
and seeded into the dev database by `backend/scripts/seed_e2e_data.py`. See the
"Prerequisite" section under Phase 9 above for how to run the suite.
