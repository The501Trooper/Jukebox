# Bumper Videos — Design Notes (not yet implemented)

Captured 2026-06-10 for a future implementation session. This is a **design
reference only** — no code has been written yet. The playback pipeline
(`main.py` loop + `ffmpeg_player.py`) is fragile and currently working, so any
implementation must avoid touching its core track-selection logic where
possible.

## Feature summary

Short interstitial "bumper" videos (MTV/Adult Swim style) play occasionally
between songs. Configurable via:
- `.env` (optional path hint to where bumper media lives)
- Admin → Library: a media root for bumper videos (scan button, count of
  detected bumpers, like other roots)
- Admin → App: on/off toggle, and "songs between bumpers" interval

Bumpers are implemented as **queue items**, not injected by the playback loop.
The Queue panel UI hides bumper items. The /player now-playing display shows
nothing (blank title/artist/album) while a bumper plays, if feasible.

## Config (`app_config` table / Admin → App)

Extend `_CONFIG_KEYS`, `AppConfigResponse`, `AppConfigUpdate` in
`backend/app/api/admin.py:202-243` (same pattern as the existing
`guest_queue_limit_per_hour` key):

- `bumper_enabled` (bool, default `false`)
- `bumper_media_root_id` (int, nullable — FK to `media_roots.id`)
- `bumper_interval_songs` (int, default e.g. `5` — "songs between bumpers")

`PATCH /api/admin/config` already upserts by key; same shape applies.

## Bumper media root

No new table needed — reuse `media_roots` (`backend/app/db/models.py:77-87`)
and the existing CRUD/scan endpoints
(`backend/app/api/admin.py:54-87`, `110-196`).

Admin → Library tab (`SettingsModal.tsx:552-809`, `LibraryTab`) shows the
bumper root using the same add/scan/delete/status row pattern as other roots
(`audio_count`/`video_count`/`last_scanned_at` from `apiScanStatus()`).
`bumper_media_root_id` in App config selects which root is "the" bumper root.

**Excluding bumper-root media from the regular library/search:** add a
`category` column to `media_roots` (e.g. `"library" | "bumper"`, default
`"library"`), and filter `category == "library"` in `library.py` browse/search
endpoints. This is simpler than a per-media flag since the scanner already
scopes media by `media_root_id`.

## Queue insertion

- Reuse `queue_manager.enqueue()` (`backend/app/services/queue_manager.py:73-106`)
  with `source="bumper"` — the `enqueue_source` column on `QueueItem`
  (`models.py:145`) already supports this, same as `source="smart_playlist"`
  in `history.py:276`.
- Trigger: when a queue item transitions to `played` (a song finishes), check
  how many non-bumper songs have played since the last bumper. If it reaches
  `bumper_interval_songs`, enqueue one random bumper from
  `bumper_media_root_id`, positioned immediately after the current item using
  the existing midpoint sort_order logic (`queue_manager.py:33-66`).
- **Open question:** find the exact hook point for "song finished" without
  modifying the playback loop's track-selection logic in `main.py:28-155`.
  Likely a small helper called from queue_manager when a queue item's status
  is set to `played`, rather than from the loop itself.

## Hiding bumpers in the Queue UI

Filter `enqueue_source == "bumper"` out of the `GET /api/queue` response on
the server side (preferred over client-side filtering — avoids exposing
bumper items to clients at all). `QueuePanel.tsx` (`SortableItem`,
lines 30-108) and `QueueItem` type (`api/types.ts:27-40`) need no changes if
filtering happens server-side.

## Toggling bumpers off

When `bumper_enabled` is set to `false` via `PATCH /api/admin/config`, also
delete any `QueueItem` rows where `status = pending AND enqueue_source =
"bumper"`, then broadcast `queue_updated`.

## Blank now-playing display

`main.py:86-97` broadcasts `now_playing_changed` with full media metadata.
When the now-playing queue item has `enqueue_source == "bumper"`, send
`title: ""`, `artist_name: null`, `album_title: null` (and consider omitting
`cover_url`).

`NowPlayingBar.tsx:79-89` and `playerStore.ts`'s `NowPlaying` shape already
null-safe most fields. Verify at implementation time that an empty string
`title` renders as blank rather than falling back to "Nothing playing" (that
fallback currently triggers on `null`, not `""`) — adjust the fallback
condition if needed.

## Scan button + bumper count

No new endpoint needed — reuse `POST /api/admin/scan?root_id=` and
`apiScanStatus()` (`audio_count`, `video_count`, `last_scanned_at`) once the
bumper root exists and is scanned.

## Open questions for implementation time

1. Exact hook point for "song finished -> maybe enqueue bumper" without
   touching `main.py`'s playback loop.
2. `media_roots.category` column vs. a per-media `is_bumper` flag for
   excluding bumper content from the library browser — recommend `category`.
3. Bumpers are presumably always type VIDEO — confirm, and decide whether
   audio-only bumpers should be supported (likely out of scope).
4. Bumper selection strategy: random each time vs. round-robin/no-repeat.

## Verification (future)

Follow the standard per-task workflow in `CLAUDE.md`: branch, implement, test
(manual queue/playback testing — pytest for config/queue logic, browser test
for blank now-playing display and hidden queue items), update ROADMAP.md and
relevant docs.
