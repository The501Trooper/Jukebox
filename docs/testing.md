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

`playwright.config.ts`:
```ts
import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './tests',
  use: {
    baseURL: 'http://localhost:5173',
    headless: true,
  },
  webServer: {
    command: 'npm run dev',
    url: 'http://localhost:5173',
    reuseExistingServer: true,
  },
});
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
npx playwright test tests/player.spec.ts
```

#### Test Files to Write (Phase 9)

- `tests/player.spec.ts` — hls.js player loads, stream plays, controls work
- `tests/queue.spec.ts` — add to queue, reorder, remove
- `tests/library.spec.ts` — browse artists → albums → tracks, search
- `tests/websocket.spec.ts` — UI updates when WebSocket events arrive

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

Maintain a small test media corpus at `tests/fixtures/media/`:
- 3–5 audio files (MP3, FLAC, M4A)
- 2–3 video files (MP4, MKV) — include one vertical-format
- Audio files with and without cover art
- An audio file with missing/malformed tags (fallback test)

These fixtures are checked into the repo and used by both the scanner tests and the Playwright tests.
