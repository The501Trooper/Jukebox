# HLS Playback Fixes — 2026-06-27/28

Fixes for four interacting HLS playback bugs reported by the user, originally
diagnosed in a prior session and consolidated into a standalone doc (not part
of this repo). Summary kept here since the roadmap and `CLAUDE.md` reference
it.

## Issues fixed

1. **Buffer kept playing after queue emptied** — `StreamPlayer.tsx`'s
   `nowPlayingId` effect had no branch for the `number → null` transition, so
   hls.js kept draining its existing buffer (up to `maxBufferLength`) after
   FFmpeg stopped producing audio. Fixed by adding a `queueBecameEmpty` case
   that calls `hls.stopLoad()` + `video.pause()`.
2. **First song after an idle queue often failed to play** — the post-track
   pipeline reset used a fixed 2500ms delay regardless of whether FFmpeg was
   starting cold (idle resume) or warm (skip). Fixed with a `resumingFromIdle
   ? 4500 : 2500` delay, plus raised `RESUME_BUFFER_TIMEOUT_MS` 4000→6000.
3. **Half-second stutter at the start of every track** — producer/consumer
   rate mismatch between FFmpeg's real-time encode and hls.js's fetch speed.
   Fixed by raising `RESUME_BUFFER_TARGET` 1.5→2.5.
4. **Player reverted to the previous track's buffer after a song finished /
   was skipped** — `stopLoad()` alone doesn't flush already-buffered
   SourceBuffer data; the video element kept playing old-track content for up
   to several seconds while the UI already showed the new track. Fixed by
   adding `video.pause()` to the track-change reset's Phase 1.
5. **Audio/video cut off in the last second of a track** — FFmpeg's
   `-shortest` flag truncates the final HLS segment mid-GOP when the audio
   input ends exactly there. Fixed by adding `apad=pad_dur=4` (audio) and
   `tpad=stop_mode=clone:stop_duration=4` + `apad=pad_dur=4` (video, which
   previously had no padding at all) in `ffmpeg_player.py`'s `_build_cmd()`.
6. **nginx HTTPS `.ts` cache headers** — the HTTPS server block cached
   segments for 1 hour (`public, max-age=3600, immutable`) while the HTTP
   block correctly disabled caching. Since `.ts` filenames are reused across
   different track cycles, this could make browsers replay stale segment
   content. Fixed to match the HTTP block's `no-cache, no-store,
   must-revalidate`.

## Regressions found and fixed during testing

- **Issue 4's `video.pause()` fix clipped real content near natural
  track-end.** hls.js intentionally trails ~1.5-2s behind the live edge
  (`liveSyncDurationCount: 3`), so pausing immediately on `now_playing_changed`
  landed inside real audio/video, not dead time. Fixed by widening the
  trailing FFmpeg padding (see fix #5 above) so the pause lands inside
  padding instead of content.
- **Queue-empty fix caused the last few seconds of a track to repeat in a
  loop.** The `queueBecameEmpty` branch set `resettingRef.current = true`
  then immediately back to `false` in the same tick, so it never actually
  suppressed the stall watchdog. A stray `waiting` event after `pause()`
  (e.g. from MSE buffer eviction) passed the watchdog's guard, and its
  exponential-backoff loop kept calling `resetHlsPipeline()` against the
  same static, never-advancing manifest — replaying its tail segments on
  each attempt. Fixed by leaving `resettingRef.current = true` for the
  entire idle stretch, clearing it only when a new track actually starts.

## Known issue, not reproduced after fixes

A `manifestLoadError` burst (repeated fatal 404s on `stream.m3u8`) was
observed once mid-song, with backend `playback_tick` broadcasts confirmed
healthy (no gaps) through the same window — ruling out the backend/FFmpeg
event loop as the cause. Root cause not confirmed; nginx access logging was
temporarily enabled live in the running container (not committed to
`nginx.conf`) to capture the next occurrence, but it didn't recur during the
session. See `CLAUDE.md`'s "Known Risks and Gotchas" section.

## Files changed

- `frontend/src/components/StreamPlayer.tsx`
- `backend/app/services/ffmpeg_player.py`
- `nginx/nginx.conf`
