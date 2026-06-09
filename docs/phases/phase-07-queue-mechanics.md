# Phase 7 — Queue Mechanics

**Completed:** 2026-05-23

## What was built

- **Queue CRUD API** (`app/api/queue.py`): GET, POST, PATCH, DELETE `/api/queue` and DELETE `/api/queue/{id}`
- **Queue manager service** (`app/services/queue_manager.py`): `enqueue()`, `advance_queue()`, `reorder()`, `renormalize()`
- **Internal webhook** (`app/api/internal.py`): `POST /api/internal/track-ended` calls `advance_queue()` via FastAPI BackgroundTasks
- **Backend polling loop** (`app/main.py`): polls `request.on_air` every 3 seconds and calls `advance_queue()` when the on-air request ID changes

## Key design decisions

### Float sort_order with renormalization
Queue items use a float `sort_order`. Reordering inserts by `(a + b) / 2` between neighbors. When the gap between any two adjacent items drops below `0.0001`, a renormalization pass resets all `sort_order` values to `1.0, 2.0, 3.0, …`. This is triggered automatically after every `PATCH /api/queue/{id}`.

### Dual track-change detection
Liquidsoap's `on_track` callback — registered on `music` and `videos` playlist sources — fires an HTTP POST to `/api/internal/track-ended`. Additionally, the FastAPI lifespan starts a `_liquidsoap_poller()` asyncio task that polls `request.on_air` every 3 seconds. When `request.on_air` changes, the poller calls `advance_queue()` directly.

`advance_queue()` has a 5-second cooldown (`_ADVANCE_COOLDOWN`) to prevent double-advancement if both the webhook and the poller fire for the same track change.

### on_track registration fix
Registering `on_track` on `fallback(track_sensitive=false)` does not fire in Liquidsoap 2.1.x. The fix was to register on the individual playlist sources (`music.on_track(...)`, `videos.on_track(...)`) before the fallback is assembled.

### Auto-start on first enqueue
When `POST /api/queue` adds the first item to an empty queue, `enqueue()` immediately sets that item's status to `PLAYING`, pushes its URI to Liquidsoap, and calls `jukebox.skip` to advance to it.

### Graceful fallback
When `advance_queue()` finds no next pending item, it resets the Liquidsoap playlist URIs to the fallback directories (`/media/music`, `/media/video`), allowing Liquidsoap to resume random-shuffle mode.

## Files changed / created

| File | Change |
|---|---|
| `backend/app/api/queue.py` | Created — all CRUD endpoints |
| `backend/app/api/internal.py` | Created — track-ended webhook |
| `backend/app/services/queue_manager.py` | Created — advance, enqueue, reorder, renormalize |
| `backend/app/main.py` | Added polling loop + advance cooldown import |
| `liquidsoap/jukebox.liq` | on_track registered on individual sources, not fallback |
| `backend/tests/test_queue.py` | Created — 13 tests covering all endpoints and manager logic |

## Test results

```
13/13 tests pass (pytest tests/test_queue.py -v)
```

All Liquidsoap calls are mocked with `unittest.mock.AsyncMock` in tests.
