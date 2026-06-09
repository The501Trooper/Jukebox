# Phase 8 — WebSocket State Broadcasts

**Completed:** 2026-05-23

## What was built

- **`app/ws/state.py`** — `ConnectionManager` class with `connect()`, `disconnect()`, `broadcast()`, and `has_clients` property. A module-level `manager` singleton is shared across all services.
- **`GET /ws/state`** — WebSocket endpoint in `main.py`. Clients connect and receive server-push JSON. Clients do not send messages; `receive_text()` just keeps the connection alive.
- **`GET /api/now-playing`** — Returns the currently-playing media item (or `null`), added to `playback.py`.
- **`playback_tick` event** — A `_playback_tick_loop()` asyncio task (started at lifespan) polls `jukebox.remaining` every second and broadcasts position/duration to connected clients.
- **`now_playing_changed` event** — Broadcast from `queue_manager.advance_queue()` when the playing track changes.
- **`queue_updated` event** — Broadcast from every queue CRUD mutation (POST, PATCH, DELETE, bulk DELETE).
- **`library_scan_complete` event** — Broadcast from `scanner.scan_all()` after each root scan completes.

## Key design decisions

### Shared singleton
`ws/state.py` exports a module-level `manager = ConnectionManager()`. Any service can `from app.ws.state import manager` and call `broadcast()`. This avoids dependency injection complexity for non-endpoint code.

### Dead-connection cleanup
`broadcast()` iterates `self._connections.copy()` and catches exceptions from `ws.send_json()`. Any websocket that throws is added to a `dead` list and removed after iteration, so a stale connection never blocks or crashes the broadcast.

### Playback tick performance
The tick loop checks `manager.has_clients` before querying the DB and Liquidsoap. When no browser is connected, the loop incurs zero I/O per tick. When Liquidsoap is unavailable, the `liquidsoap.send()` call raises and the tick is silently skipped.

### Type normalization
`MediaType.AUDIO.value` returns `'AUDIO'` (uppercase). The `now-playing` endpoint and `now_playing_changed` broadcast both return `media.type.value.lower()` so all consumers receive lowercase `'audio'` / `'video'` matching the API reference.

## Files changed / created

| File | Change |
|---|---|
| `backend/app/ws/__init__.py` | Created (empty package marker) |
| `backend/app/ws/state.py` | Created — ConnectionManager + manager singleton |
| `backend/app/main.py` | Added WS endpoint, playback_tick loop, now_playing imports |
| `backend/app/api/playback.py` | Added `GET /api/now-playing`; router prefix changed from `/api/playback` to `/api` |
| `backend/app/api/queue.py` | Added `queue_updated` broadcast after each mutation |
| `backend/app/services/queue_manager.py` | Added `now_playing_changed` broadcast in `advance_queue()` |
| `backend/app/services/scanner.py` | Added `library_scan_complete` broadcast in `scan_all()` |
| `backend/tests/test_websocket.py` | Created — 7 tests: ConnectionManager unit tests, WS accept, broadcast, now-playing endpoint |

## Test results

```
39/39 tests pass (pytest tests/ -v)
```
