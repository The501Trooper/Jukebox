# Phase 1 Notes — Audio Streaming PoC

## Working Command Pair

**Liquidsoap** reads from `/media/music`, falls back to silence, pipes raw WAV to FFmpeg via `output.external`.

**FFmpeg** command (constructed in `jukebox.liq`):
```
ffmpeg \
  -f wav -i pipe:0 \
  -c:a aac -b:a 192k -ar 44100 -ac 2 \
  -f hls \
  -hls_time 4 \
  -hls_list_size 10 \
  -hls_flags delete_segments \
  -hls_segment_filename /tmp/hls/segment%03d.ts \
  /tmp/hls/stream.m3u8
```

Stream URL: `http://localhost:8080/stream.m3u8`

## Liquidsoap 2.1.3 API Differences (vs older docs)

The Debian Bookworm package ships Liquidsoap **2.1.3**. Several APIs changed from 1.x:

| Old (1.x) | New (2.1.3) | Notes |
|---|---|---|
| `settings.server.telnet := true` | `settings.server.telnet.set(true)` | All settings use `.set()` |
| `settings.server.telnet.port := 1234` | `settings.server.telnet.port.set(1234)` | — |
| `settings.log.stdout := true` | `settings.log.stdout.set(true)` | — |
| `output.external(restart=true, ...)` | `output.external(reopen_on_error=true, ...)` | `restart` renamed |
| `output.external(restart_delay=3, ...)` | `output.external(reopen_delay=3., ...)` | Float literal needed |
| *(ran as root without complaint)* | `settings.init.allow_root.set(true)` | Required inside Docker |

## Verified Behaviors

- Stream URL returns HTTP 200 with `Content-Type: application/vnd.apple.mpegurl` ✓
- HLS playlist has valid `#EXTM3U` header, `#EXT-X-TARGETDURATION:4`, 8-10 segments ✓
- Segments are AAC stereo 44100 Hz (confirmed via `ffprobe`) ✓
- Playlist `MEDIA-SEQUENCE` advances continuously (segments deleted as expected) ✓
- Track boundaries crossed without stream interruption (3 tracks cycled) ✓
- Fallback to `blank()` source configured for empty folder (not tested — requires removing test files)

## Test Corpus Used

Three synthetic sine-wave MP3s (440 Hz, 528 Hz, 639 Hz, each 30 s), generated with:
```
ffmpeg -f lavfi -i "sine=frequency=440:duration=30" -q:a 2 -ar 44100 -ac 2 track01-440hz.mp3
```

Located in `./test-media/`. Drop real music files here to replace them.

## Run Commands

```bash
# Start the Phase 1 stack
docker compose -f docker-compose.phase1.yml up --build

# Verify the stream
curl -s http://localhost:8080/stream.m3u8

# Play in VLC (after installing VLC)
vlc http://localhost:8080/stream.m3u8

# Check Liquidsoap logs
docker compose -f docker-compose.phase1.yml logs -f liquidsoap

# Telnet control (once it's running)
# Windows: use PuTTY, or: curl telnet://localhost:1234

## Telnet Notes (Phase 4 discoveries)
# - Default bind address is 127.0.0.1 -- add to jukebox.liq:
#     settings.server.telnet.bind_addr.set("0.0.0.0")
# - "request.skip" is not a valid command in 2.1.3; use output-level skip.
#   Add id="jukebox" to output.file.hls(...) to get the clean command: jukebox.skip
# - Response format: lines of output followed by bare "END\r\n" sentinel
```
