# Playback Bugs — 2026-11

Found after the v2.0 party weekend (three reported videos played a black
screen with no sound) and during the playback test passes that followed:
format sampling across the library, soaks of 81 minutes (headless Chrome)
and 3 hours (visible Chrome), control stress tests (skip/pause/resume/
clear/reorder) and scripted live runs in a visible Chrome window.

Numbers match the reports given to the user: #1–#6 are the original test
findings, #7–#15 were listed alongside them, and #16 onwards turned up while
fixing and re-testing.

## Summary

| # | Bug | Status |
|---|---|---|
| 1 | 5.1(side) audio: black screen and silence (199 videos) | Fixed |
| 2 | `/player` opened while idle replays the last track with sound, on a loop | Fixed |
| 3 | `/player` opened during a pause repeats the last ~3 s with sound | Fixed |
| 4 | GIF cover art: FFmpeg fails, track skipped instantly and logged as completed | Fixed |
| 5 | Very large cover art: encoder runs below real time, music stutters | Fixed |
| 6 | Every resume stalls the browser, which resets the stream 3–6 s later | Fixed |
| 7 | Queue row stuck as `PLAYING`; `database is locked` during library scans | Fixed |
| 8 | `play_duration_seconds` never recorded; failed FFmpeg runs count as completed | Fixed |
| 9 | Browser joins each track 0.5–1.5 s in, so the start is lost | Fixed |
| 10 | Deleting the playing item: server says nothing plays, FFmpeg keeps going | Fixed |
| 11 | Wrong durations for header-less VBR MP3s ("Dirty Women" 46 min, plays 7:15) | Fixed (28 rows corrected) |
| 12 | `_SYNCAPP/Versioning` backup folder scanned into the library (98 rows) | Fixed |
| 13 | A page opened mid-song shows ~4.5 s of black before the first frame | Fixed |
| 14 | `player.spec.ts` tests fail on v2.0 (flaky tick race, unstubbed cover) | Fixed (tests) |
| 15 | Damaged file (Chevelle "Door to Door Cannibals"): ~20 s of silence | Not a code bug |
| 16 | The last 1–2.5 s of every song that ends naturally is cut off | Fixed |
| 17 | After a skip, `stream.m3u8` is empty or ends in `ENDLIST` for ~0.9 s | Fixed |
| 18 | Any exception in the playback loop stops playback until a restart | Fixed |
| 19 | A library scan blocks the server's event loop (API and WebSocket lag 1–3 s) | Fixed |
| 20 | Every scan of `/media/library2` fails on the 40 files of the nested Bumpers root | Fixed |
| 21 | 5.6–7.5 s of silence before a music video starts | Improved (2.4–4.7 s) |
| 22 | After a backend restart, segment numbers start again at 0; the next song joins late | Fixed |
| 23 | A WebSocket reconnect reloads the old playlist and replays its last seconds | Fixed |
| 24 | A resume can leave a hidden, throttled tab paused while the server plays | Fixed |

## Fixed

### 1. 5.1(side) audio — black screen and silence
- **Seen:** the three reported videos (Five Finger Death Punch "Welcome To
  The Circus", Ozzy Osbourne "Bark at the Moon", Ice Nine Kills "Hip To Be
  Scared") and 196 more, mostly AC-3 music videos.
- **Cause:** FFmpeg kept the 5.1(side) layout when encoding AAC. ADTS can't
  signal it, so it wrote `channel_config=0`; the browser rejected the audio
  SourceBuffer and hls.js stalled with no picture either.
- **Fix:** `-ac 2` on every encode (`_build_cmd` in
  `backend/app/services/ffmpeg_player.py`). Test: `test_ffmpeg_stereo.py`.
- **Note:** the three reported videos are still flagged in Admin → Issues
  and can't be queued until cleared.

### 2 and 3. Stale stream replayed when `/player` opens while idle or paused
- **Cause:** `stream.m3u8` and its last segments stay on disk after a track
  ends and while FFmpeg is SIGSTOPped. `StreamPlayer` loaded the stream at
  mount whatever the server state.
- **Fix:** `StreamPlayer.tsx` loads only while the store says `playing`; a
  page opened during a pause loads on resume. `GET /api/now-playing`
  reports `ffmpeg_player.holding_pause`. `websocket.ts` retries a failed
  first sync. Test: `frontend/tests/stream-idle.spec.ts`.

### 4 and 5. Cover art: GIF data, and very large images
- **Seen:** 25 tracks (Puya "Fundamental", RHCP "Mother's Milk") skipped
  instantly; 46 tracks on 4–13 MP covers encoded at 0.37–0.74x real time.
- **Cause:** two albums' covers are GIF data saved as `.jpg`; FFmpeg picks
  the `gif` demuxer, which has no `-loop` option. And `-loop 1` decodes and
  scales the full-size image again for every output frame (25 a second).
- **Fix:** `FFmpegPlayer._prepare_cover()` renders each cover once to a
  1280x720 JPEG (cached in `/tmp/jukebox-covers`, last 64 kept) and the
  encode loops that. A cover that can't be rendered plays over the plain
  background instead of failing the track.
- **Verified:** the 12.8 MP cover went from 0.36x to 4.8x real time
  (bench) and streams at 1.0x live; the GIF-cover track plays with picture
  and sound. Tests: `test_ffmpeg_cover_resume.py`.

### 6. Resume stall
- **Cause:** resume restarts FFmpeg with `-ss <position>`, and the new
  process's timestamps started at zero again. hls.js appended the new
  segments far behind where the paused player stood, stalled, and only
  recovered when the stall watchdog reset the stream 3–6 s later.
- **Fix, in layers** (each found by re-testing the one before):
  - `-output_ts_offset <seek>` keeps the track's timeline continuous
    (`-avoid_negative_ts make_non_negative` on a seeked video, since
    `make_zero` undoes the offset).
  - The restart seeks to where the last *published* segment ends
    (`_published_end()`), never the clock: the segment in progress at the
    pause is never published, and FFmpeg's output trails the clock by its
    startup time, so the clock skipped 1–4 s.
  - Its segments are numbered straight on from the last published one
    (`_continue_after_segment()`, which deletes the unpublished partial).
    hls.js lines up a playlist with nothing in common with the last one
    only when it starts at the old last + 1; past a gap it guesses each
    missing segment at the 1 s target duration (real: 0.52 s), placing the
    new segments seconds out, so players waited, stalled or jumped a hole.
  - Players keep loading for 4 s after a pause (`PAUSE_DRAIN_MS`) so they
    hold everything published before FFmpeg froze, and on resume play at
    once only with 2 s buffered, else wait up to 4 s for new segments
    (`resumeWithCushion()`); each restart otherwise ate into the cushion
    until a later resume ran dry.
  - Video encodes use `-tune zerolatency` (#21): a restart publishes its
    first segment in 0.9–1.3 s instead of 3.4–4.5 s. (Pacing restarts with
    `realtime`/`arealtime` filters instead of `-re` was tried and dropped:
    on an MPEG-PS file `arealtime` held the first segment 8 s, then burst,
    and the soak saw a 3.9 s jump on that file.)
- **Verified:** four pause/resume cycles (8, 45, 20, 5 s) on a music video
  in an unthrottled Chrome: each restart point matched the player's buffer
  end to within 0.04 s, no stall, no seek; and the 3-hour soak (see the
  report). Tests: `test_ffmpeg_cover_resume.py`, `test_ffmpeg_watchdog.py`.
- **Known limit:** some MPEG-PS files seek slowly over the NAS (Eminem
  "Cleaning Out My Closet": 8–9 s to the first segment at any seek point,
  10 s between keyframes). A resume on such a file waits up to 4 s and can
  then stall a few seconds; the timeline stays continuous.

### 7. Stuck `PLAYING` row and `database is locked`
- **Seen:** during the full scan after a container restart, writes failed
  with `database is locked`: `POST /api/queue` returned 500, and a lost
  `_finish_track` write left a row `PLAYING`, so `/api/now-playing`
  reported a ghost track and clients loaded the old playlist as live.
- **Causes:**
  - The scanner committed every 10 *upserted* files. Other changes (fast
    scan directory rows, files found again) were flushed by the next query
    and then held SQLite's single write lock until that 10th upsert, which
    could be minutes of walking unchanged NAS folders away.
  - `_finish_track` is fire-and-forget, so a failed write was never retried.
  - Nothing cleared a `PLAYING` row left by a restart mid-song, and the
    duplicate check in `POST /api/queue` counts it, blocking that song.
- **Fix:**
  - `scan_root` commits after every upserted file and at the end of every
    folder.
  - `_finish_track` retries (6 attempts, 10 s apart).
  - `_retire_stale_playing()` marks leftover `PLAYING` rows `PLAYED` at
    startup and whenever a track starts.
  - `/api/now-playing` reports `ffmpeg_player.now_playing`, not whichever
    row says `PLAYING`.
- **Verified:** scripted runs during the post-restart scan had 0 lock
  errors, and queue adds returned in under 60 ms (two earlier runs: 500s).

### 8. Play stats
- `play_duration_seconds` is now recorded from `ffmpeg_player.last_position`
  (`get_position()` is None once `run_track` returns). A run where FFmpeg
  exits non-zero (and wasn't skipped or stalled) returns "not completed".

### 9. Start of each track lost
- **Cause:** after a track change the player waited a fixed 2.5 s (4.5 s
  from idle), then joined at the live edge, ~1.5 s behind it: about 1 s
  into the song.
- **Fix:** `loadNewTrack()` in `StreamPlayer.tsx` checks `stream.m3u8` from
  1 s after the change. Once the new track's playlist is up (its first
  segment number is above any this client loaded before the change) and
  lists 4 segments, it loads with `startPosition: 0`: the first segment.
  If another reset already loaded the new track it does nothing; after 7 s
  (9 s from idle) it falls back to the live edge.
- **Verified:** after skips, natural ends and from idle, the first segment
  fetched is the new playlist's first. Sound starts ~2.6 s after a skip,
  ~3.3 s after the first add from idle.

### 10. Deleting the playing item
- `DELETE /api/queue/{id}` for the item FFmpeg is playing now skips it.

### 11. Wrong durations for header-less VBR MP3s
- **Cause:** an MP3 with no Xing/Info/VBRI header has its length estimated
  from the first frame's bitrate. All 8 tracks of Black Sabbath's
  "Technical Ecstasy" are VBR with no header: "Dirty Women" (7:15) was
  listed at 45.9 min, "She's Gone" (4:58) at 27 min. Wrong durations break
  the progress bar and the Up Next card.
- **Fix:** the scanner counts the frames of a header-less MP3
  (`_count_mp3_duration()`, demux only). Test:
  `test_scanner_mp3_duration.py`.
- **Existing rows:** a survey of all 43,913 MP3s found 35 VBR files with no
  length header, 28 of them off by more than 2 s (from 46 min listed for
  7:15 to 0.8 min listed for 1:57), on six albums: Black Sabbath
  "Technical Ecstasy" (8) and "Sabotage" (2), The Offspring "Greatest
  Hits" (6), The Runaways "The Best of the Runaways" (5), Twisted Sister
  "You Can't Stop Rock 'n' Roll" (5) and "Under the Blade" (2). Their `media.duration_seconds` was corrected from the frame
  counts on 2026-11-03; the old values are in
  `/data/duration-fix-1793747555.json`.

### 12. Backup folder in the library
- The scanner skips `SKIPPED_DIRS` (`_SYNCAPP`, `#recycle`, `@eaDir`,
  `$RECYCLE.BIN`, ...). The 98 `_SYNCAPP` rows are marked missing on the
  next scan; Admin → Library → Remove Missing purges them.

### 13. Black before the first frame when joining mid-song
- A page whose first sync says the track has run 4 s or more loads at once
  (the segments already exist) instead of waiting the cold-start delay.

### 14. `player.spec.ts`
- Both failures also happen on untouched v2.0. Three tests sent
  `playback_tick` before the mocked now-playing sync landed, so the app
  ignored it (a real client gets the next tick a second later). The empty
  state's `<img>` failed because `/api/config/default-cover` wasn't stubbed
  and `CoverArt` fell back to its icon. The helper now stubs the cover and
  waits for the track to load before sending events.

### 16. End of every naturally-ending song cut off
- **Cause:** `-re` paces reading the input, but `apad`'s 4 s of trailing
  silence was generated all at once when the input ended. FFmpeg exited
  ~0.6 s after the music, and players (1.5–3 s behind) froze on the track
  change before the song's last seconds. The live edge also jumped ~5 s,
  past hls.js's latency limit, so it sometimes skipped ahead and stalled.
- **Fix:** `apad=pad_dur=4,arealtime` paces the silence; FFmpeg now exits
  ~3.6 s after the music ends. And after a natural end players no longer
  pause on the track change (`previousEndedNaturally` in `playerStore`: the
  last tick reached the duration): they play out their buffer, the rest
  of the song and the silence, until the next track loads. Only a skip
  pauses at once. Test: `stream-idle.spec.ts` ("Track change").
- **Cost:** the gap between songs is ~4.5–5 s of silence (it was about
  the same, but included the clipped end of the song).

### 17. Broken playlist after a skip
- **Cause:** on SIGTERM FFmpeg writes a final playlist. `skip()` sent
  SIGTERM and `run_track` sent a second one while that write was under way,
  leaving `stream.m3u8` empty (or ending in `EXT-X-ENDLIST`) for ~0.9 s.
  A player reloading then got a fatal `levelParsingError`.
- **Fix:** skips SIGKILL FFmpeg, leaving the last live playlist in place,
  and `-hls_flags +omit_endlist` covers natural ends.

### 18. Unguarded playback loop
- `_playback_loop()` ran as a bare task: any exception (e.g. `database is
  locked` while marking a row `PLAYING`) ended playback until the container
  restarted. `_supervise_playback_loop()` restarts it after 2 s.

### 19. Scans block the event loop
- `scan_root` called `os.walk`, `os.stat` and `os.path.getmtime` on the
  event loop. Over the NAS, a post-restart scan held up API requests and
  WebSocket broadcasts by 1–3 s for minutes (pause and resume took effect
  late; `/api/now-playing` took up to 2.7 s). The walk, the folder stat and
  each folder's file mtimes now run in a worker thread.

### 20. Nested media root
- `/media/library2/Bumpers` is its own root inside `/media/library2`.
  Scanning library2 walked into it, probed its 40 clips again and failed to
  insert each one (`UNIQUE constraint failed: media_files.file_path`). A
  root's scan no longer enters another root's folder.

### 21. Silence before a music video
- A new video encode took 5.6–7.5 s to publish the 4 segments players
  wait for (x264's look-ahead and B-frames). `-tune zerolatency` on video
  encodes takes it to 2.4–4.7 s, at ~33–50% more bitrate (1–2.3 Mb/s).

### 22 and 23. Backend restart (container still up)
- **Seen:** `supervisorctl restart backend` mid-song (as after a crash).
  The server recovered on its own (the interrupted song's `PLAYING` row
  retired, the next song started), but players didn't, cleanly.
- **#22:** a fresh `FFmpegPlayer` numbered segments from 0, because the
  counter was only synced from disk at the end of a track. Its playlist
  looked older than what players had loaded, so they never took it for the
  next track and fell back to the live edge (12.9 s into the song), and
  `stream00000.ts`… overwrote old files. `run_track` now syncs the counter
  from disk first.
- **#23:** on WebSocket reconnect `StreamPlayer` reset the stream at once,
  before the now-playing sync. With the next song not yet started, that
  reloaded the old playlist and replayed ~2.6 s of the interrupted song.
  The reset now waits 1.5 s and is skipped if the sync brought a track
  change. The track-change fallback was also raised to 15 s (20 s from
  idle): a just-restarted backend can take ~10 s to start the next song.
- **Verified:** after the restart the player stopped at the end of its
  buffer and played the next song from its first segment 7 s later.

### 24. Resume in a hidden tab
- In the soak, a visible-but-covered Chrome tab stayed paused after a
  resume until the next song: the resume polled with `setTimeout`, which
  Chrome throttles hard in a silent, hidden tab. `resumeWithCushion()`
  (`components/streamResume.ts`) now reacts to the media element's
  `progress`/`canplaythrough` events, and each `playback_tick` restarts a
  player found paused with 2 s buffered while the server plays.

## Not a code bug

### 15. Damaged file
- Chevelle "Door to Door Cannibals" is corrupt: ~20 s of silence, then the
  stall watchdog moves on as designed. Re-rip or delete the file.

## Also noted
- After a skip, an idle player makes about one quiet playlist retry per
  second. Harmless.
- Some videos report odd sizes such as 1280x788. Output is always padded
  to 1280x720.
- Test plays are in `play_history`, slightly skewing global stats.

## Long-session results (2026-11-03)
A 3-hour soak (182 min, ~162 min of playback) with a driver keeping 2–4 real
tracks queued (60% audio, 40% video, plus the GIF/large-cover, 5.1 and
32-minute special cases), random pauses (5 s to 3 min), skips and an idle
gap, watched by an unthrottled Chrome on `/player`, the user's Chrome on
`/player` with sound, and a Chrome on `/`:
- 37 track changes, every one loaded from the new track's first segment
  ~3 s after the change; 27 pause/resume cycles and 9 skips.
- No fatal player errors, no server errors, no `database is locked`.
- Duration had no visible effect: backend memory flat at 139–141 MB,
  `/api/now-playing` median 4 ms (max 14 ms), HLS folder 4–63 MB, browser
  JS heap flat (~10 MB), 6 dropped frames of 69,072 in the user's Chrome.
- Two problems, both fixed afterwards: a 3.9 s jump on one resume (#6,
  filter pacing on an MPEG-PS file) and a hidden tab left paused (#24).
  The ~1–2 s "stalls" the analysis counted were all track-change handovers.

## Not covered by testing
Real TVs, phones and the kiosk; Safari's native HLS path (unchanged, always
muted); a network drop on the client side (a backend restart was tested,
#22/#23).
