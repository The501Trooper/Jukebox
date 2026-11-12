# API Reference

_Updated as each endpoint is implemented. Unimplemented endpoints are marked (planned)._

Base URL (development): `http://localhost:8000`
Base URL (production): `http://jukebox.local`

All request and response bodies are JSON. All paginated endpoints accept `?page=N&per_page=N` (default: page=1, per_page=50).

---

## Playback

### GET /api/now-playing _(implemented — Phase 8)_
Returns the currently playing media item and position.

**Response**
```json
{
  "media_id": 104,
  "title": "Dark Side of the Moon",
  "artist_name": "Pink Floyd",
  "album_title": "The Dark Side of the Moon",
  "type": "audio",
  "duration_seconds": 210,
  "cover_url": "/api/library/media/104/cover",
  "is_bumper": false,
  "paused": false,
  "position": 47.3
}
```
Returns `null` if nothing is playing. `is_bumper` (added 2026-10) is also in the `now_playing_changed` WebSocket payload. `/player` hides its title card and Up Next card while a bumper plays.

Since 2026-11 the track comes from the player (`ffmpeg_player.now_playing`), not from whichever queue row says `playing`, so a leftover row never reports a ghost track and the answer survives the playing row being deleted. `paused` is `ffmpeg_player.holding_pause`: false once a resume is in flight.

---

### POST /api/playback/skip _(implemented — Phase 4)_
Skip the current track. Triggers `advance_queue()`.

**Response:** `204 No Content`

---

### POST /api/playback/pause _(implemented — Phase 4)_
Pause the stream (Liquidsoap pause command).

**Response:** `204 No Content`

---

### POST /api/playback/resume _(implemented — Phase 4)_
Resume after pause.

**Response:** `204 No Content`

---

### POST /api/playback/volume _(implemented — Phase 4)_
Set the stream volume.

**Request body**
```json
{ "level": 75 }
```
`level` is an integer 0–100.

**Response:** `204 No Content`

---

## Queue

### GET /api/queue _(implemented — Phase 7, enriched Phase 11)_
Returns all pending and currently-playing queue items in order. Each item is joined with media and artist data.

**Response**
```json
[
  {
    "id": 12,
    "media_id": 104,
    "title": "Comfortably Numb",
    "artist_name": "Pink Floyd",
    "type": "audio",
    "duration_seconds": 382,
    "cover_url": "/api/library/media/104/cover",
    "sort_order": 1.0,
    "status": "playing"
  }
]
```

---

### POST /api/queue _(implemented — Phase 7)_
Add a media item to the end of the queue.

**Request body**
```json
{ "media_id": 88 }
```

**Response:** `201 Created` with the new queue item object.

**Errors:** `404` media not found · `409` `{"detail": "Song is already in the queue"}` when that media is already pending or playing (one copy at a time; checked before the guest limit, so a refused duplicate doesn't count against a guest's hourly adds; bulk playlist enqueue is unaffected) · `429` guest queue limit reached.

---

### PATCH /api/queue/{id} _(implemented — Phase 7)_
Reposition a queue item by updating its `sort_order`.

**Request body**
```json
{ "sort_order": 1.5 }
```
Set `sort_order` to a value between the two neighboring items (e.g., between 1.0 and 2.0 → 1.5).

**Response:** `200 OK` with the updated queue item.

---

### DELETE /api/queue/{id} _(implemented — Phase 7)_
Remove a single queue item. Removing the item that is playing also skips it (2026-11).

**Response:** `204 No Content`

---

### DELETE /api/queue _(implemented — Phase 7)_
Remove **all** pending queue items (clear queue). Does not affect the currently-playing item (status=playing).

**Response:** `204 No Content`

_Triggered by the queue header's two-tap "Clear" → "Clear all?" button._

Reorder, remove and clear require the Advanced role or higher. The Jukebox UI only shows those controls to Advanced/Admin/Kiosk.

---

### GET /api/queue/guest-allowance _(added 2026-10)_
How many more songs a Guest can add this hour. Reading it doesn't use up a slot.

**Response (Guest)**
```json
{ "limit": 3, "remaining": 2 }
```

Signed-in users aren't rate-limited and get `{ "limit": null, "remaining": null }`. The queue column shows "You can add N more songs this hour as a guest". At 0 it shows "Guest limit reached for this hour. Sign in for more" and every library "+" is disabled.

---

## Library

### GET /api/library/artists _(implemented — Phase 6)_
Paginated artist list, alphabetical.

**Response**
```json
{
  "page": 1,
  "per_page": 50,
  "total": 143,
  "items": [
    { "id": 1, "name": "Pink Floyd", "album_count": 12 }
  ]
}
```

---

### GET /api/library/artists/{id}/albums _(implemented — Phase 6)_
Albums for an artist.

**Response**
```json
[
  {
    "id": 5,
    "title": "The Dark Side of the Moon",
    "release_year": 1973,
    "track_count": 10,
    "cover_url": "/api/library/media/101/cover"
  }
]
```

---

### GET /api/library/albums/{id}/media _(implemented — Phase 6)_
Tracks in an album, ordered by track number.

**Response**
```json
[
  {
    "id": 101,
    "title": "Speak to Me",
    "track_number": 1,
    "duration_seconds": 68,
    "type": "audio"
  }
]
```

---

### GET /api/library/videos _(implemented — Phase 6)_
All video files not associated with an album. Alphabetical.

**Response**
```json
{
  "page": 1,
  "per_page": 50,
  "total": 12,
  "items": [
    {
      "id": 200,
      "title": "Concert Recording",
      "duration_seconds": 5400,
      "width": 1920,
      "height": 1080,
      "type": "video"
    }
  ]
}
```

---

### GET /api/library/search _(implemented — Phase 6, enriched Phase 11, filters added 2026-06)_
Full-text search across artists, albums, and media titles.

**Query params:** `?q=pink+floyd&type=audio&genre=Rock&decade=1990&field=title`
- `type`: `audio`, `video`, `all` (default `all`)
- `genre`: optional broad genre category (see `GET /api/library/filters`), filters media by `genre_category`
- `decade`: optional 4-digit decade start year (e.g. `1990`), filters media by `year` in `[decade, decade+10)`
- `field`: `all`, `title`, `artist`, `album` (default `all`) — restricts the search to a single field. When `field` is `artist` or `album`, the corresponding quick-match section (`artists`/`albums`) is the only one populated alongside `media`.

**Response**
```json
{
  "artists": [{ "id": 1, "name": "Pink Floyd" }],
  "albums": [{ "id": 5, "title": "The Dark Side of the Moon", "cover_url": "/api/library/albums/5/cover" }],
  "media": [
    { "id": 101, "title": "Money", "type": "audio", "artist_name": "Pink Floyd", "album_title": "The Dark Side of the Moon", "duration_seconds": 382, "track_number": 7, "album_id": 5, "artist_id": 1, "genre": "Progressive Rock", "genre_category": "Rock", "year": 1973 },
    { "id": 200, "title": "Concert Clip", "type": "video", "artist_name": null, "album_title": null, "duration_seconds": 240, "track_number": null, "album_id": null, "artist_id": null, "genre": null, "genre_category": null, "year": null }
  ]
}
```
Media items are returned in a single `media` array (not split into `tracks`/`videos`) — the frontend filters by `type` field for grouping.

`album_title` (added 2026-10) is the media's album title, or `null` when it has no album. The library search results show it in each track's "Artist · Album · m:ss" line.

---

### GET /api/library/filters _(implemented — 2026-06)_
Returns the genre categories and decades currently present in the library, for
populating the Library search filter dropdowns.

**Response**
```json
{
  "genres": ["Rock", "Pop", "Electronic"],
  "decades": [2020, 2010, 2000, 1990]
}
```
`genres` is ordered per the broad-category ordering in `backend/app/data/genre_map.yaml`
(raw genre tags are pigeonholed into these categories — see that file to adjust mappings).
`decades` is descending, derived from `media.year`.

---

### GET /api/library/albums/{id}/cover _(implemented — Phase 11)_
Returns cover art image bytes for an album directly by album ID.

**Response:** Image bytes with correct `Content-Type` (`image/jpeg`, `image/png`).
Returns `404` if no cover art exists for this album.

---

### GET /api/library/media/{id}/cover _(implemented — Phase 6)_
Returns cover art image bytes for a media item (looks up its album's cover art).

**Response:** Image bytes with correct `Content-Type` (`image/jpeg`, `image/png`).
Returns `404` if no cover art exists for this media item.

---

## Admin

### GET /api/admin/media-roots _(implemented — Phase 5)_
List all configured media root directories.

**Response**
```json
[
  {
    "id": 1,
    "path": "/media/music",
    "label": "Music Library",
    "enabled": true,
    "last_scanned_at": "2026-05-22T10:30:00Z",
    "file_count": 1243
  }
]
```

---

### POST /api/admin/media-roots _(implemented — Phase 5)_
Add a new media root directory.

**Request body**
```json
{ "path": "/media/videos", "label": "Video Library" }
```

**Response:** `201 Created` with the new media root object.

---

### DELETE /api/admin/media-roots/{id} _(implemented — Phase 5)_
Remove a media root. Does not delete scanned media records immediately; they will be cleaned up on the next scan.

**Response:** `204 No Content`

---

### GET /api/admin/browse-directories _(implemented — post-v1)_
List subdirectories under `JUKEBOX_MEDIA_BROWSE_ROOT` (default `/media`), for the
"Add media folder" picker in Admin → Library. Admin only.

**Query params:** `?path=/media/library1` (optional — defaults to the browse root)

**Response**
```json
{
  "path": "/media/library1",
  "parent": "/media",
  "directories": [
    { "name": "Soundtracks", "path": "/media/library1/Soundtracks" }
  ]
}
```

`parent` is `null` when `path` is the browse root itself (navigation can't go
higher). Returns `400` if `path` resolves outside the browse root, `404` if
it doesn't exist or isn't a directory.

---

### POST /api/admin/scan _(implemented — Phase 5)_
Trigger a library rescan as a background task.

**Query params:** `?root_id=1` (optional — scan only one root)

**Response:** `202 Accepted`
```json
{ "message": "Scan started", "root_id": null }
```

---

### GET /api/admin/scan/status _(implemented — Phase 5)_
Current scan status and last-scan metadata per root.

**Response**
```json
[
  {
    "root_id": 1,
    "label": "Music Library",
    "last_scanned_at": "2026-05-22T10:30:00Z",
    "file_count": 1243,
    "is_scanning": false
  }
]
```

---

### GET /api/admin/missing-count _(implemented)_
Number of media rows currently flagged `is_missing=True` because their files are no longer on disk. Media with a reported problem file is not counted (see `/api/admin/problem-files`). Admin only.

**Response**
```json
{ "count": 3 }
```

---

### POST /api/admin/missing/purge _(implemented)_
Permanently delete the media rows counted by `/api/admin/missing-count`, along with their `media_files` rows, queue entries, playlist items and play history. Media with a reported problem file is kept. Admin only. Irreversible.

**Response**
```json
{ "removed": 3 }
```

---

### GET /api/admin/problem-files _(implemented)_
List files reported through `POST /api/media/{id}/report-issue`, newest first. Admin only. If a file's media row no longer exists, `title` is the filename stem and `type`, `artist_name` and `album_title` are `null`.

**Response**
```json
[
  {
    "media_file_id": 12,
    "media_id": 34,
    "file_path": "/media/library1/Artist/Video.mp4",
    "title": "Video",
    "artist_name": "Artist",
    "album_title": null,
    "type": "video",
    "reported_at": "2026-10-30T17:26:02.084216"
  }
]
```

---

### DELETE /api/admin/problem-files/{media_file_id} _(implemented)_
Clear a report so the file can play again. If the file's media row no longer exists, the file row is deleted and the next scan re-adds the file. Admin only. Returns `204`.

---

### POST /api/admin/enrich _(implemented)_
Trigger a background MusicBrainz + Cover Art Archive lookup for albums with no cover art. Admin only. Returns immediately; progress is reported via `GET /api/admin/enrich/status` and the `enrichment_complete` WebSocket event.

**Response:** `202 Accepted`
```json
{ "status": "enrichment started" }
```

---

### GET /api/admin/enrich/status _(implemented)_
Return the result of the last cover-art enrichment run. Admin only.

**Response**
```json
{ "last_run": "2026-06-09T12:00:00+00:00", "found": 4, "skipped": 1, "failed": 2, "total_checked": 7 }
```

---

### POST /api/admin/enrich-metadata _(implemented)_
Trigger a background MusicBrainz lookup to fill in missing `genre`/`year` on media and `release_year` on albums. Only `NULL` fields are written — existing values are never overwritten, and nothing is written back to the media files. Admin only. Returns immediately; progress is reported via `GET /api/admin/enrich-metadata/status` and the `metadata_enrichment_complete` WebSocket event.

**Response:** `202 Accepted`
```json
{ "status": "metadata enrichment started" }
```

---

### GET /api/admin/enrich-metadata/status _(implemented)_
Return the result of the last metadata enrichment run. Admin only.

**Response**
```json
{ "last_run": "2026-06-09T12:00:00+00:00", "updated": 12, "skipped": 1, "failed": 5, "total_checked": 18 }
```

---

### POST /api/admin/ytdlp _(implemented — video post-v1, audio 2026-10)_
Start a yt-dlp download in the background. Advanced or Admin role. Returns immediately; the result arrives via the `ytdlp_complete` WebSocket event.

**Body**
```json
{ "url": "https://www.youtube.com/watch?v=...", "mode": "video", "artist": "Artist", "title": "Title" }
{ "url": "https://music.youtube.com/playlist?list=OLAK5uy_...", "mode": "audio" }
```

- `mode` — `"video"` (default) or `"audio"`.
- **Video:** `artist` and `title` are required. Single videos only — any playlist URL → `422`. Saved using the `ytdlp_path_template` config value in `ytdlp_preferred_format`.
- **Audio:** `artist`/`title` are ignored — tags come from yt-dlp's metadata. Accepts single tracks and YouTube Music albums (`list=OLAK5uy_…` or `/browse/MPREb_…`); any other playlist → `422` (`"Playlists aren't supported…"`). A URL with `v=` is treated as a single track even if it also has `list=`. Files are tagged (title, artist, album artist, album, track number, year) and saved as `{albumartist}/{album}/{NN} - {title}.{ext}`, or `{albumartist}/Singles/{title}.{ext}` when there's no album, in the `ytdlp_audio_format` config value (`m4a` default, or `mp3`). A file whose destination already exists is skipped. Audio uses its own archive file, `archive-audio.txt`.

**Response:** `202 Accepted`
```json
{ "status": "started" }
```

**`ytdlp_complete` event**
```json
{ "event": "ytdlp_complete", "mode": "video", "status": "success", "artist": "Artist", "title": "Title" }
{ "event": "ytdlp_complete", "mode": "audio", "status": "success", "added": 11, "skipped": 1, "errors": ["[youtube] abc: Video unavailable"], "album": "Album", "artist": "Album Artist" }
{ "event": "ytdlp_complete", "mode": "audio", "status": "error", "message": "Already in the audio download archive — nothing new to download." }
```

An audio album where some tracks fail still reports `success` as long as at least one track downloaded; the failures are listed in `errors`. A track that downloads but fails while being tagged or copied into the library is also listed in `errors`, and its ID is removed from `archive-audio.txt` so retrying the same URL picks it up again.

Audio mode only accepts YouTube hosts (`youtube.com`, `www.`, `m.`, `music.`, `youtu.be`; input without a scheme is treated as `https://`). Anything else → `422` (`"Only YouTube and YouTube Music links are supported."`). Both modes pass `--` before the URL so it can never be read as a yt-dlp option.

**Related config** (`GET`/`PATCH /api/admin/config`, Admin): `ytdlp_preferred_format` (`mkv`/`mp4`/`webm`/`mov`), `ytdlp_path_template` (video only), `ytdlp_audio_format` (`m4a`/`mp3`), `ytdlp_cookies_browser` (`""` = off / `firefox`; Chrome and Edge are rejected until their Windows-encrypted cookies can be read). With a browser set, each download first runs with `--cookies-from-browser` (profile from `JUKEBOX_YTDLP_BROWSER_PROFILE`) and, if that fails, retries with `cookies.txt`.

---

### GET /api/admin/ytdlp/convert/preview _(implemented — 2026-10)_
Count downloaded files (everything under the yt-dlp download root) that aren't in the preferred formats. Admin only.

**Response**
```json
{ "audio": 5, "video": 9, "total": 14, "running": false }
```

---

### POST /api/admin/ytdlp/convert _(implemented — 2026-10)_
Convert those files in the background. Admin only. `409` if a conversion is already running.

Video is remuxed losslessly when possible (`-c copy`), otherwise re-encoded at low priority (`nice -n 19`, 2 threads). Audio is always re-encoded (m4a ↔ mp3) with tags and cover art carried over. Each file is written to a hidden temp file, checked with ffprobe (duration within 1 s), swapped in, and the original is deleted. The `media_files` row is updated in place so play history, playlists and the queue keep working. The currently playing song and files whose target name already exists are skipped.

**Response:** `202 Accepted` — `{ "status": "started" }`

**WebSocket events**
```json
{ "event": "ytdlp_convert_progress", "done": 3, "total": 14, "current": "Song.webm" }
{ "event": "ytdlp_convert_complete", "converted": 12, "remuxed": 7, "reencoded": 1, "audio": 4, "skipped": 1, "failed": 1, "errors": ["Song.webm: currently playing", "Clip.mkv: duration mismatch (210.0s → 12.3s)"] }
```

---

## Public Config

### GET /api/config _(no auth)_
Settings every client needs, including a `/player` that isn't signed in.

**Response**
```json
{ "jukebox_name": "Jukebox", "player_up_next_seconds": 10, "player_name": "Living Room TV", "kiosk_video_preview": true }
```

`player_name` (added 2026-10, ≤40 chars, trimmed, default `""`) is what the Jukebox's "This screen is silent. Sound plays on the …" cue calls the Player. When it's blank the frontend uses `jukebox_name`. It's set in Admin → App → Player.

`player_up_next_seconds` (added 2026-10) is how many seconds before a track ends `/player` shows the Up Next card. `0` turns the card off. Admins set it via `PATCH /api/admin/config` (integer 0–30, otherwise `422`) or in Admin → App → Player. A Player reads it when the page loads.

`kiosk_video_preview` (added 2026-11, default `true`) controls whether the kiosk shows the playing video, muted, in its Now Playing card instead of the cover. It's public because the kiosk can't read `/api/admin/config`. Admins set it via `PATCH /api/admin/config` (boolean) or in Admin → App → Kiosk. Other users choose for themselves in Display settings (saved in the browser, not on the server).

### GET /api/config/default-cover _(no auth)_
The admin-uploaded fallback cover image. If none is set, or the file is missing, it returns a bundled neutral vinyl placeholder (`image/svg+xml`, `200`) instead of a `404` (changed 2026-10). The empty `/player` and the kiosk idle screen always have an image to show.

---

## Guest Onboarding

### GET /api/connect-info _(implemented — 2026-10)_
Info for the "Join from your phone" panel. Admins and the built-in `kiosk` account only; everyone else (including other Advanced users) gets `403`.

**Response**
```json
{ "jukebox_name": "Jukebox", "wifi_network_name": "HomeNet-5G", "guest_address": "192.168.1.50" }
```

Both onboarding values default to `""`. The frontend builds `http://<guest_address>` for the QR code (plain HTTP on purpose — the HTTPS cert is self-signed). If `guest_address` is blank it falls back to the page's own host, unless that's `localhost`/`127.0.0.1`/`[::1]`.

**Related config** (`GET`/`PATCH /api/admin/config`, Admin): `wifi_network_name` (≤64 chars, trimmed), `guest_address` (≤255 chars; a pasted scheme like `http://` and any path are stripped, so `https://10.0.0.5/player` is stored as `10.0.0.5`; whitespace inside → `422`).

---

## Smart Playlists

### GET /api/smart-playlists _(implemented)_
List available smart playlists (`top_songs`, `rare_gems`, `unplayed`). No auth required.

---

### GET /api/smart-playlists/{playlist_id}/preview _(implemented)_
Preview the tracks a smart playlist would enqueue. Requires Advanced role or higher.

**Query params**
- `count` — one of `5, 10, 15, 25, 50` (default `10`)
- `type` — `audio`, `video`, or `all` (default `all`) — restricts results to `Media.type`

---

### POST /api/smart-playlists/{playlist_id}/enqueue _(implemented)_
Enqueue the smart playlist's tracks. Requires Advanced role or higher.

**Query params**
- `type` — `audio`, `video`, or `all` (default `all`) — restricts results to `Media.type`

**Body**
```json
{ "count": 10, "shuffle": false }
```

**Response**
```json
{ "enqueued": 10 }
```

---

## Playlists (traditional)

Hand-curated, named playlists. Creating/editing/deleting requires the **Admin** role. Listing, previewing, and enqueuing require **Advanced** role or higher (this also covers the built-in Kiosk account, which is bootstrapped with the Advanced role).

### GET /api/playlists _(implemented)_
List playlists with `{id, name, track_count, updated_at}`, ordered by most recently updated.

### POST /api/playlists _(implemented)_
Create a playlist. **Body:** `{ "name": "Road Trip Mix" }`. **Response:** `{ "id": 1 }`.

### GET /api/playlists/{playlist_id} _(implemented)_
Full detail including ordered items: `{id, name, items: [{item_id, media_id, title, artist_name, cover_url, duration_seconds, type, sort_order}]}`.

### PATCH /api/playlists/{playlist_id} _(implemented)_
Rename a playlist. **Body:** `{ "name": "New Name" }`.

### DELETE /api/playlists/{playlist_id} _(implemented)_
Delete a playlist and all its items (cascade).

### POST /api/playlists/{playlist_id}/items _(implemented)_
Append a track. **Body:** `{ "media_id": 42 }`. Returns `409` if the track is already in the playlist, `404` if the media doesn't exist.

### PATCH /api/playlists/{playlist_id}/items/{item_id} _(implemented)_
Reposition an item. **Body:** `{ "sort_order": 1.5 }` — same float-midpoint reorder pattern as the queue.

### DELETE /api/playlists/{playlist_id}/items/{item_id} _(implemented)_
Remove an item from the playlist.

### GET /api/playlists/{playlist_id}/preview _(implemented)_
Preview the tracks a playlist would enqueue, in playlist order (or shuffled).

**Query params**
- `count` — one of `5, 10, 15, 25, 50`, or omitted for all tracks
- `shuffle` — `true`/`false` (default `false`)

### POST /api/playlists/{playlist_id}/enqueue _(implemented)_
Enqueue the playlist's tracks (source tagged `"playlist"` in the queue's `enqueue_source`).

**Body**
```json
{ "count": null, "shuffle": false }
```
`count: null` (or omitted) enqueues all tracks.

**Response**
```json
{ "enqueued": 2 }
```

---

## Internal (not exposed publicly)

### POST /api/internal/track-ended _(implemented — Phase 7)_
Called by Liquidsoap via webhook when the current track finishes. Triggers `queue_manager.advance_queue()`.

**Response:** `204 No Content`

---

## WebSocket

### WS /ws/state _(implemented — Phase 8)_
Connect for real-time state updates. The server pushes JSON messages; clients do not send messages.

**Reconnect behavior:** The server accepts reconnects at any time. Implement exponential backoff in the client (start at 1 s, cap at 30 s).

### Events

**playback_tick** — fired every 1 second while playing
```json
{ "event": "playback_tick", "media_id": 104, "position": 124.3, "duration": 210 }
```

**now_playing_changed** — fired when the track changes
```json
{
  "event": "now_playing_changed",
  "media": {
    "id": 105,
    "title": "Time",
    "artist": "Pink Floyd",
    "type": "audio",
    "duration_seconds": 421,
    "cover_url": "/api/library/media/105/cover"
  }
}
```

**queue_updated** — fired on any queue mutation (add, remove, reorder)
```json
{ "event": "queue_updated" }
```
Clients should re-fetch `GET /api/queue` on receiving this.

**library_scan_complete** — fired when a scan finishes
```json
{ "event": "library_scan_complete", "root_id": 1, "added": 42, "removed": 3, "total": 1243 }
```

**enrichment_complete** — fired when a cover-art enrichment run finishes
```json
{ "event": "enrichment_complete", "found": 4, "skipped": 1, "failed": 2 }
```

**metadata_enrichment_complete** — fired when a genre/year metadata enrichment run finishes
```json
{ "event": "metadata_enrichment_complete", "updated": 12, "skipped": 1, "failed": 5 }
```
