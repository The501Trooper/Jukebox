# Phase 11 — Polish

**Completed:** 2026-05-24

## What Was Built

### Cover Art

- `CoverArt` component (`frontend/src/components/CoverArt.tsx`) — displays an `<img>` when a URL is available, falls back to `IconDisc` or `IconVideo` on load error or null URL. Used in LibraryTree (album rows), NowPlayingBar (44px thumbnail), and QueuePanel (32px thumbnail).
- Backend: `@computed_field cover_url` on `AlbumResponse` derives the cover URL from `cover_art_path`; `GET /api/library/albums/{id}/cover` serves the image directly by album ID.
- Queue API enriched (`GET /api/queue`): each item now includes `title`, `artist_name`, `cover_url`, `duration_seconds`, and `type` via a join on `Media` + `Artist`.

### Search Bar

- Search input (with debounce) at the top of LibraryTree. 300 ms debounce via `useEffect` + `setTimeout`/`clearTimeout`.
- Results grouped into ARTISTS / ALBUMS / TRACKS / VIDEOS sections.
- Artists and albums show info only (not enqueueable). Tracks and videos are clickable → `POST /api/queue`.
- Backend search API enriched with `artist_name` (via outer join) and lowercased `type` field.

### Keyboard Shortcuts

- `useKeyboardShortcuts` hook (`frontend/src/hooks/useKeyboardShortcuts.ts`) registered globally in `App.tsx`.
- **`/`** — focuses the LibraryTree search input from anywhere (via `forwardRef` + `useImperativeHandle` on `LibraryTree`).
- **`Space`** — play/pause (optimistic status flip).
- **`→`** (ArrowRight) — skip to next track.
- **`M`** — mute/unmute (toggles volume between 0 and 100).
- **`Escape`** — blurs focused search input.
- Shortcuts are disabled when typing in any `INPUT` or `TEXTAREA`.

### Error & Edge Case Handling

- **WebSocket disconnection banner** — `wsConnected: boolean` added to `uiStore`; `websocket.ts` sets it on `onopen`/`onclose`; amber banner renders in `App.tsx` when disconnected with `role="alert"`.
- **Empty queue state** — music note icon + title + sub-text instead of bare text.
- **Library empty state** — matching icon + prompt to add a media root.
- **HLS stall recovery** — `StreamPlayer.tsx` handles `Hls.Events.ERROR`: network errors call `startLoad()`, media errors call `recoverMediaError()`, unrecoverable errors reload the source after 3 seconds.
- **Warning CSS tokens** — `--bg-warning` and `--text-warning` added to `index.css` for both light and dark themes.

## Verification

- `npx tsc --noEmit` — clean (no TypeScript errors).
- `npx playwright test` — 7/7 smoke tests pass.
- `docker compose up --build` — full fresh build in ~35s; all 5 supervisor services start (dbus, avahi, liquidsoap, backend, nginx).
- Library scan, queue enqueue, and track playback confirmed via `curl` inside container.
- `stream.m3u8` served by nginx with active HLS segments after tracks enqueued.
- `queue_updated` WebSocket event broadcast confirmed within one tick after a `PATCH /api/queue/{id}` reorder.
- HLS stream continued with Liquidsoap fallback after all queued tracks played through (empty queue).

## Discoveries

- The `forwardRef` + `useImperativeHandle` pattern works cleanly for exposing `focusSearch()` from `LibraryTree` to `App` without prop drilling the raw `<input>` ref.
- All three audio tracks in test media are 30s each — the queue empties quickly, making fallback source testing easy to observe.
- `websockets` library available inside the container (installed as a uvicorn[standard] transitive dep), enabling in-container WebSocket testing without installing extra tools.
