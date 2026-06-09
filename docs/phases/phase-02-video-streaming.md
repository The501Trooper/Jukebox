# Phase 2 -- Video Streaming PoC

**Completed:** 2026-05-23

## What Was Built

Extended `liquidsoap/jukebox.liq` to produce a unified H.264/AAC HLS stream from
a mixed library of audio and video files:

- Audio files (`/media/music`) get a **black video background** via `mux_video`
- Video files (`/media/video`) play with their **native video track**
- All output is normalized to 1280x720 @ 25 fps via `settings.frame.video.*`
- Portrait-format video (e.g. 720x1280) is auto-scaled to fit the 1280x720 frame
- Encoding: `output.file.hls` with `%ffmpeg(format="mpegts", libx264, aac)`

## Files Changed / Added

- `liquidsoap/jukebox.liq` -- rewrote for Phase 2 A/V pipeline
- `docker-compose.phase2.yml` -- mounts audio and video subdirectories separately
- `test-media/audio/` -- test MP3 files (moved from test-media/)
- `test-media/video/` -- 3 test MP4s: red/blue 1280x720, green 720x1280 portrait
- `notes/phase1.md` (already existed) -- Phase 1 API notes still apply
- `docs/phases/phase-02-video-streaming.md` -- this file

## Architecture

```
/media/music  -->  playlist (audio)
                       |
                   mux_video(video=blank()) --> audio+black-bg
                       |
                   fallback(track_sensitive=false)  --> unified A/V source
                       |                                       |
/media/video  -->  playlist (video, A/V) -+                   |
                                          |                    |
                                     output.file.hls
                                          |
                                  /tmp/hls/stream.m3u8
                                  /tmp/hls/stream_N.ts
                                          |
                                     Nginx :8080
```

## Key Decisions

**Why `output.file.hls` + `%ffmpeg` instead of `output.external`?**
Phase 1 piped raw WAV to external FFmpeg. For video, piping raw AV frames over a
pipe is error-prone (sync, format negotiation). Liquidsoap 2.1.3's built-in
`%ffmpeg` encoder handles AV encoding and HLS segmentation natively without pipes.

**Why two separate playlists instead of one mixed playlist?**
`mux_video(video=blank(), source)` requires the unlabeled source to be `video=none`.
If the playlist mixes audio and video files, Liquidsoap resolves the source type
to include video, violating `mux_video`'s type constraint. Two separate playlists
gives each source a consistent, known type.

**Why black background instead of cover art?**
Cover art extraction is Phase 5 (library scanner). For Phase 2 PoC, a black
background proves the pipeline works. Phase 9 will wire in real cover art.

## Liquidsoap 2.1.3 -- Additional Notes (Phase 2)

- `output.file.hls`: specific HLS operator, preferred over `output.file` + format
  - `segment_duration=4.` -- 4-second target; actual segments ~10s due to keyframe
    interval (gop_size). Fine for PoC; Phase 10 tuning will add `-g 100` to set 4s GOP.
  - Default segment naming: `stream_N.ts` (not `segmentNNN.ts` as in Phase 1)
  - Default playlist name: `stream.m3u8` -- served at `http://localhost:8080/stream.m3u8`
- `mux_video(video=V, S)`: V must be video-only (`audio=none`), S must be audio-only
  (`video=none`). `blank()` is polymorphic and adapts to either.
- `fallback(track_sensitive=false, ...)`: switches sources between tracks without
  waiting for a track boundary. Critical for V->A transitions.
- `settings.frame.video.width/height.set(...)`: normalizes ALL video sources to the
  given resolution -- portrait videos are scaled (with letterboxing or stretching).

## Verified Transition Types

All four HLS stream transitions verified without stream interruption:

| Transition | How verified |
|---|---|
| A->A | Audio tracks cycling (440Hz -> 528Hz -> 639Hz) in music playlist |
| V->V | Three 30s video files cycling (red -> blue -> green portrait) |
| A->V | Startup: music played ~1s, then video source became ready and took over |
| V->A | Removed video file from mounted dir; after current track ended, switched to audio+bg |

## How to Run

```bash
# Start the Phase 2 stack (audio + video files must be in test-media/audio/ and test-media/video/)
docker compose -f docker-compose.phase2.yml up --build

# Verify
curl -s http://localhost:8080/stream.m3u8
vlc http://localhost:8080/stream.m3u8

# Check codec
ffprobe -v quiet -print_format json -show_streams http://localhost:8080/stream.m3u8
# Expect: video h264 1280 720, audio aac
```
