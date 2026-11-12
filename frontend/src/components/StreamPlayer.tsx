import { useEffect, useRef } from 'react'
import Hls from 'hls.js'
import { useUiStore } from '../store/uiStore'
import { videoElRef, hlsRef, usePlayerStore } from '../store/playerStore'
import { RESUME_CUSHION_S, bufferedAhead, serverIsPlaying } from './streamResume'

type HlsLike = {
  config: { startPosition: number }
  stopLoad(): void
  detachMedia(): void
  attachMedia(el: HTMLVideoElement): void
  loadSource(src: string): void
}

// Minimum buffer ahead of currentTime (seconds) before resuming playback
// after a pipeline reset — see resetHlsPipeline below.
const RESUME_BUFFER_TARGET = 2.5
// Safety cap: resume even if the buffer target was never reached.
const RESUME_BUFFER_TIMEOUT_MS = 6000
// After a resume the backend respawns FFmpeg; same wait as a warm track change.
const RESUME_LOAD_DELAY_MS = 2500
// After a pause, how long hls.js keeps loading before it stops (see the status effect).
const PAUSE_DRAIN_MS = 4000
// A track that has played this long (seconds) has segments to load right away.
const JOIN_LOAD_NOW_POSITION = 4
// After a track change: when to first check for the new track's playlist, how
// often, and how long before falling back to loading at the live edge.
// The playlist check is reliable, so the fallback is for real failures: a
// backend that has just restarted can take ~10 s to start the next track.
const NEW_TRACK_FIRST_CHECK_MS = 1000
const NEW_TRACK_POLL_MS = 300
const NEW_TRACK_WAIT_MS = 15000
const NEW_TRACK_WAIT_FROM_IDLE_MS = 20000  // FFmpeg starts cold
// After a WebSocket reconnect, time for the now-playing sync before resetting.
const WS_RECONNECT_RESET_DELAY_MS = 1500
// Segments (0.52 s each) the new track needs before loading it from the start:
// enough buffer to start on, and ~2–2.6 s behind the live edge. That has to stay
// under the 4 s of silence that ends each track (players freeze in it on the
// next track change) and hls.js's 6 s latency limit.
const NEW_TRACK_MIN_SEGMENTS = 4

// True once this client has loaded the stream at least once. A client that
// joined while idle or paused has nothing loaded, so a resume needs a full load.
let streamLoaded = false

// Highest segment number this client has loaded. Segment numbers keep rising
// across tracks, so a playlist that starts above it belongs to a newer track.
let lastLoadedSn = -1

// Bumped on every track change so a superseded wait for the playlist gives up.
let trackChangeGen = 0

type PlaylistInfo = { seq: number; segments: number }

/** stream.m3u8's first segment number and length, or null if there's no usable playlist. */
async function readPlaylist(): Promise<PlaylistInfo | null> {
  try {
    const res = await fetch('/stream.m3u8', { cache: 'no-store' })
    if (!res.ok) return null
    const text = await res.text()
    const seq = text.match(/#EXT-X-MEDIA-SEQUENCE:(\d+)/)
    const segments = (text.match(/\.ts\b/g) ?? []).length
    return seq !== null && segments > 0 ? { seq: Number(seq[1]), segments } : null
  } catch {
    return null
  }
}

/** What the playlist looked like when the track changed (see loadNewTrack). */
type TrackChangeStart = {
  /** lastLoadedSn at the change; -1 if this client had loaded nothing */
  loadedSn: number
  /** The playlist's sequence at the change, for clients with nothing loaded */
  seq: Promise<number | null>
}

/**
 * Track-change load. Starts at the new track's first segment once its playlist
 * is up, so the song plays from its first note. Joining at the live edge (as
 * before) began each song 0.5–1.5 s in.
 *
 * The new track's FFmpeg replaces the playlist, and segment numbers keep
 * rising, so its playlist starts above anything loaded before the change (or,
 * for a client that had loaded nothing, differs from the playlist at the
 * change). Before that, starting from the top of the playlist would replay
 * the old track's last minute. If another reset (e.g. after a fatal error) has
 * already loaded the new track, this leaves it alone.
 */
function loadNewTrack(gen: number, deadline: number, start: TrackChangeStart, done: () => void) {
  if (!serverIsPlaying()) {
    // Paused or idle: nothing new is being written. A client that joined
    // during a pause loads on resume instead (see the status effect).
    done()
    return
  }
  void Promise.all([readPlaylist(), start.seq]).then(([playlist, seqAtChange]) => {
    if (gen !== trackChangeGen) return
    const seq = playlist?.seq ?? null
    if (seq !== null && lastLoadedSn >= seq && lastLoadedSn > start.loadedSn) {
      done()
      console.debug('[StreamPlayer] new track already loaded')
      return
    }
    const isNewTrack = seq !== null && (
      start.loadedSn >= 0 ? seq > start.loadedSn : seqAtChange === null || seq !== seqAtChange
    )
    const ready = isNewTrack && playlist !== null && playlist.segments >= NEW_TRACK_MIN_SEGMENTS
    if (ready || Date.now() >= deadline) {
      done()
      resetHlsPipeline(ready ? 'track change, from the start' : 'track change', ready)
      return
    }
    setTimeout(() => loadNewTrack(gen, deadline, start, done), NEW_TRACK_POLL_MS)
  })
}

/**
 * Full hls.js pipeline reset: detach → loadSource → attach, then resume
 * playback once enough data is buffered. Used after a track change, a fatal
 * network error, or a WS reconnect (any of which can leave the
 * MediaSource/SourceBuffers in a stale or stuck state even though segment
 * requests keep returning 200).
 *
 * Does nothing unless the server says a track is playing. While idle or paused
 * no new segments are being written, but stream.m3u8 still lists the old ones:
 * loading it replays them with sound, then stalls, then resets, in a loop.
 *
 * attachMedia() creates a brand-new, empty MediaSource — hls.js's stall
 * poller fires a `bufferStalledError` (non-fatal) almost immediately because
 * there is zero buffer at that instant. Calling play() on the very first
 * `canplay` (as soon as a sliver of data lands) resumes into that near-empty
 * buffer and visibly stutters ~0.5s later when playback catches back up to
 * it. Instead, wait for ~RESUME_BUFFER_TARGET seconds of buffer ahead of
 * currentTime (roughly the liveSyncDurationCount cushion) before calling
 * play(), so playback starts with enough of a runway to avoid that stutter.
 */
function resetHlsPipeline(label: string, fromStart = false) {
  const hls = hlsRef.current as HlsLike | null
  const video = videoElRef.current
  if (!hls || !video) return
  if (!serverIsPlaying()) {
    console.debug(`[StreamPlayer] pipeline reset skipped, nothing playing (${label})`)
    return
  }
  console.debug(`[StreamPlayer] pipeline reset (${label})`)
  streamLoaded = true
  // 0 = the first segment in the playlist; -1 = the live edge.
  hls.config.startPosition = fromStart ? 0 : -1
  hls.detachMedia()
  hls.loadSource('/stream.m3u8')
  hls.attachMedia(video)

  const deadline = Date.now() + RESUME_BUFFER_TIMEOUT_MS
  let pollTimer: ReturnType<typeof setTimeout> | null = null

  const tryResume = () => {
    if (!serverIsPlaying()) return
    if (bufferedAhead(video) >= RESUME_BUFFER_TARGET || Date.now() >= deadline) {
      video.play().catch(() => {})
      return
    }
    pollTimer = setTimeout(tryResume, 150)
  }

  video.addEventListener('canplay', () => {
    if (pollTimer) clearTimeout(pollTimer)
    tryResume()
  }, { once: true })
}

/**
 * Hidden, persistent HLS stream player.
 *
 * Must never unmount — hls.js buffers the stream continuously so there is
 * no gap when the user switches tabs or navigates within the SPA.
 *
 * audioEnabled controls whether this instance produces sound:
 *   false (/): Jukebox control UI — video stays permanently muted; the stream
 *              is still buffered so navigating to /player is gap-free.
 *   true (/player): Player UI — unmutes after the first user gesture (browsers
 *              block autoplay with sound until the user has interacted).
 */
export default function StreamPlayer({
  coverFull = false,
  audioEnabled = false,
}: {
  coverFull?: boolean
  audioEnabled?: boolean
}) {
  const videoRef = useRef<HTMLVideoElement>(null)
  const setAudioLocked = useUiStore((s) => s.setAudioLocked)

  // Keep a ref in sync with the prop so closures always see the current value.
  const audioEnabledRef = useRef(audioEnabled)
  audioEnabledRef.current = audioEnabled

  // Set to true while a deliberate track-change reset is in flight so the
  // NETWORK_ERROR handler does not race against it with its own reconnect.
  const resettingRef = useRef(false)

  // Tracks whether the component has completed its initial mount so the
  // track-change effect can distinguish "first render" from "resumed after idle".
  const hasMountedRef = useRef(false)

  // --- HLS setup (runs once on mount) ---
  useEffect(() => {
    const video = videoRef.current
    if (!video) return

    videoElRef.current = video

    if (Hls.isSupported()) {
      const hls = new Hls({
        enableWorker: true,
        // Sync to 3 segments (~1.5 s) behind live edge, allow up to 6 segments
        // of drift before resyncing. With 0.5 s segments and FFmpeg encoding
        // in real time (-re), a tighter sync target (previously 1 segment)
        // left almost no buffer cushion after the post-track-change pipeline
        // reset below — playback would catch up to FFmpeg's real-time encode
        // pace within ~1 s and stall for ~0.5 s waiting for the next segment.
        // The extra ~1 s of latency is an acceptable tradeoff to avoid that
        // stutter at the start of every track.
        liveSyncDurationCount: 3,
        liveMaxLatencyDurationCount: 6,
        // Keep only 6 s of forward buffer.
        maxBufferLength: 6,
        maxMaxBufferLength: 12,
        // Faster segment-error recovery: give up on a 404'd segment after 2
        // retries (1 s total) instead of the default 6 retries (6+ s). With a
        // 0.5 s segment and 120-segment window (60 s), a single failed segment
        // is always followed by a newer one that IS available — no need to burn
        // 6 seconds retrying a segment that's been deleted.
        fragLoadingMaxRetry: 2,
        fragLoadingRetryDelay: 500,
        // After recovering from a fatal error, immediately jump to the live edge
        // rather than trying to resume from where the error occurred (which is
        // probably already outside the sliding window).
        liveDurationInfinity: true,
      })
      hlsRef.current = hls

      // Always start muted. The second useEffect will handle unmuting when
      // navigating to /player.
      video.muted = true

      // Nothing loads here on a fresh page: the server's state isn't known yet,
      // and it may be idle or paused. The first now-playing sync triggers the
      // load through the nowPlayingId effect below. The state is already known
      // only if this component was remounted.
      resetHlsPipeline('mount')

      hls.on(Hls.Events.FRAG_LOADED, (_evt, data) => {
        if (typeof data.frag.sn === 'number' && data.frag.sn > lastLoadedSn) lastLoadedSn = data.frag.sn
      })

      // No position-sync on manifest parsed: this is a live HLS stream and
      // seeking to np.position would land in an old buffer window, causing
      // ~20 s of stale audio before catching up to the live edge.

      hls.on(Hls.Events.ERROR, (_evt, data) => {
        if (!data.fatal) {
          // TEMP DIAGNOSTICS: non-fatal errors (e.g. audio buffer stalls
          // after a network blip) were previously swallowed silently.
          console.warn('[StreamPlayer] non-fatal hls.js error', {
            type: data.type,
            details: data.details,
          })
          return
        }
        // TEMP DIAGNOSTICS: log every fatal hls.js error, including ones
        // suppressed below during a track-change reset window.
        console.warn('[StreamPlayer] fatal hls.js error', {
          type: data.type,
          details: data.details,
          resetting: resettingRef.current,
        })
        // A deliberate track-change reset is in progress — let it finish.
        // Its Phase 2 reconnect will handle recovering the pipeline; firing
        // a competing reconnect here would race and likely reconnect to the
        // old track's manifest before FFmpeg has written new segments.
        if (resettingRef.current) return
        if (data.type === Hls.ErrorTypes.MEDIA_ERROR) {
          hls.recoverMediaError()
          // recoverMediaError() resets the MediaSource, which pauses the video element.
          // Re-call play() so playback resumes automatically after recovery.
          setTimeout(() => { video.play().catch(() => {}) }, 100)
        } else {
          // NETWORK_ERROR (e.g. 404 while stream.m3u8 doesn't exist yet) or other
          // fatal errors: full pipeline reset after a short delay. Uses the same
          // detach → loadSource → attach pattern as the track-change handler below
          // to guarantee a clean MediaSource and SourceBuffer state.
          // Wait for canplay before calling play() — readyState may be 0 and an
          // immediate play() silently fails (AbortError).
          setTimeout(() => {
            hls.stopLoad()
            resetHlsPipeline('fatal network error')
          }, 1000)
        }
      })

      return () => {
        hlsRef.current = null
        videoElRef.current = null
        hls.destroy()
      }
    } else if (video.canPlayType('application/vnd.apple.mpegurl')) {
      // Safari native HLS - always play muted
      video.src = '/stream.m3u8'
      video.muted = true
      video.play().catch(() => {})
      return () => {
        videoElRef.current = null
      }
    }
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  // --- Reload HLS on every track change (skip, natural end, or external trigger) ---
  //
  // The HLS stream is continuous — when the backend switches tracks the live edge
  // advances but hls.js may be buffering a stale position.  We need a FULL pipeline
  // reset: detachMedia() destroys the old MediaSource (clearing stale buffered data
  // from the previous track), attachMedia() creates a fresh one, then loadSource +
  // startLoad(-1) reconnects at the live edge.
  //
  // Using loadSource() alone is NOT sufficient: it reuses the existing MediaSource,
  // so segments from the new track get appended to a buffer that already holds data
  // from the old track. When the codec profile or timestamp sequence differs (e.g.
  // audio → video transition) hls.js enters a NETWORK_LOADING stall because it
  // can't append the new segments to the incompatible buffer.
  //
  // This also handles the "queue emptied mid-session then refilled" case: when
  // prevId transitions null→id after mount, a full reset is triggered so hls.js
  // exits any NETWORK_ERROR retry loop it entered while the stream was gone.
  const nowPlayingId = usePlayerStore((s) => s.nowPlaying?.media_id ?? null)
  const prevIdRef = useRef<number | null>(null)
  useEffect(() => {
    // Skip on initial mount: the HLS setup effect handles page-load, and the
    // NETWORK_ERROR handler retries when the stream is idle on first load.
    // Triggering a reset on first mount would interrupt initial setup before its
    // async operations complete, causing a permanent rs=0 stall.
    //
    // After mount, fire on two cases:
    //   1. Normal track change (prevId known, different from new id)
    //   2. Resume after idle (prevId was null — queue emptied mid-session — and
    //      a new track has started). hls.js may be stuck in its NETWORK_ERROR
    //      retry loop from when the stream went away; a deliberate pipeline reset
    //      here guarantees a clean reconnect once FFmpeg has written new segments.
    const isInitialMount = !hasMountedRef.current
    hasMountedRef.current = true

    const resumingFromIdle = !isInitialMount && nowPlayingId !== null && prevIdRef.current === null
    const normalTrackChange = nowPlayingId !== null && prevIdRef.current !== null && prevIdRef.current !== nowPlayingId
    const queueBecameEmpty = !isInitialMount && nowPlayingId === null && prevIdRef.current !== null

    // TEMP DIAGNOSTICS: log every nowPlayingId transition and whether it
    // triggers a pipeline reset.
    console.debug('[StreamPlayer] nowPlayingId transition', {
      prevId: prevIdRef.current,
      nowPlayingId,
      isInitialMount,
      resumingFromIdle,
      normalTrackChange,
      queueBecameEmpty,
    })

    if (queueBecameEmpty) {
      const hls = hlsRef.current as HlsLike | null
      const video = videoElRef.current
      if (hls && video) {
        // Queue drained: stop fetching new segments and freeze the video on
        // the current frame instead of letting hls.js drain its existing
        // buffer (up to maxBufferLength = 6s) into the speakers after the
        // backend has stopped producing audio. No Phase-2 reset is scheduled
        // here — the existing NETWORK_ERROR handler already owns idle-stream
        // recovery, and a fresh reset fires naturally on the next
        // resumingFromIdle transition when a track is added back.
        //
        // resettingRef stays true for the entire idle stretch (cleared only
        // when resumingFromIdle's Phase 2 fires below). Previously this was
        // reset to false immediately, which left the stall watchdog active
        // while genuinely idle: a 'waiting' event firing after pause() (e.g.
        // from MSE buffer eviction with no new segments arriving) would pass
        // its `resettingRef.current` guard, and the watchdog's backoff loop
        // would repeatedly resetHlsPipeline() against the same static,
        // never-advancing manifest — replaying its tail segments (the
        // trailing padding/last few seconds of the finished track) on each
        // attempt, which is exactly the "last section keeps repeating" bug.
        resettingRef.current = true
        trackChangeGen++  // a pending track-change load must not clear resettingRef now
        hls.stopLoad()
        // After a natural end the buffer is the rest of the song and the
        // track's trailing silence (see previousEndedNaturally): let it run
        // out. Nothing more loads, so it stops at the end of the silence.
        if (!usePlayerStore.getState().previousEndedNaturally) video.pause()
      }
    }

    if (resumingFromIdle || normalTrackChange) {
      const hls = hlsRef.current as HlsLike | null
      const video = videoElRef.current
      if (hls && video) {
        // Two-phase pipeline reset on track change:
        //
        // Phase 1 (immediate): stop fetching segments and, after a skip,
        // freeze video on the current frame so no more of the old track loads
        // into the buffer or continues to play out of it.  We intentionally do NOT call
        // detachMedia() here — that would fire a fatal hls.js NETWORK_ERROR
        // which triggers the error handler 1000 ms later, causing a competing
        // reconnect before FFmpeg has written any new-track segments.  By only
        // calling stopLoad(), hls.js internal state isn't disturbed in a way
        // that triggers the error path.
        resettingRef.current = true
        hls.stopLoad()
        // A natural end leaves the rest of the song and the track's trailing
        // silence in the buffer: let it play until Phase 2 replaces it.
        if (!usePlayerStore.getState().previousEndedNaturally) video.pause()

        // Phase 2: full pipeline reset once FFmpeg B has written enough of the
        // new track (see loadNewTrack).
        //
        // Timeline after a skip (warm FFmpeg, normalTrackChange):
        //   T+0:      WS now_playing_changed fires; FFmpeg B process is spawned
        //   T+200ms:  FFmpeg B finishes startup (codec init, file open)
        //   T+700ms:  FFmpeg B writes first 0.5 s segment + manifest
        //   T+~2.3s:  4 B segments listed → load from B's first segment
        //
        // resumingFromIdle is a cold start (no warm codec pipeline or open
        // file handle; slow on a NAS), so it gets longer before falling back.
        //
        // If we reconnect too early the manifest still belongs to the
        // previous track, so hls.js fetches the old track's segments and the
        // video stays on the wrong track. That used to be guarded by fixed
        // delays (2.5 s, 4.5 s from idle); loadNewTrack checks the playlist.
        //
        // Order matters: loadSource BEFORE attachMedia — reversing it leaves
        // hls.js's BufferController waiting for an event that only fires in the
        // loadSource→attachMedia order, causing MANIFEST_PARSED without
        // SourceBuffer creation → no segment requests (rs=0 stall).
        //
        // A page opened mid-track learns the track from the REST sync, whose
        // position says how long it has been running. Past a few seconds its
        // segments are already on disk, so load at once instead of showing
        // black for the cold-start wait.
        //
        // Otherwise the load waits for the new track's playlist (loadNewTrack)
        // rather than a fixed 2.5 s (4.5 s from idle).
        const runningFor = usePlayerStore.getState().nowPlaying?.position ?? 0
        const joiningMidTrack = resumingFromIdle && runningFor >= JOIN_LOAD_NOW_POSITION
        const gen = ++trackChangeGen
        const start: TrackChangeStart = {
          loadedSn: lastLoadedSn,
          seq: joiningMidTrack || lastLoadedSn >= 0 || !serverIsPlaying()
            ? Promise.resolve(null)
            : readPlaylist().then((p) => p?.seq ?? null),
        }
        const waitMs = resumingFromIdle ? NEW_TRACK_WAIT_FROM_IDLE_MS : NEW_TRACK_WAIT_MS
        setTimeout(() => {
          if (gen !== trackChangeGen) return
          if (joiningMidTrack) {
            resettingRef.current = false
            resetHlsPipeline('joined mid-track')
            return
          }
          loadNewTrack(gen, Date.now() + waitMs, start, () => { resettingRef.current = false })
        }, joiningMidTrack ? 0 : NEW_TRACK_FIRST_CHECK_MS)
      }
    }
    prevIdRef.current = nowPlayingId
  }, [nowPlayingId]) // eslint-disable-line react-hooks/exhaustive-deps

  // --- Follow the server's pause state ---
  //
  // Connected clients also get playback_paused / playback_resumed (websocket.ts).
  // This covers what those events can't: a pause learned from a re-sync, and a
  // resume on a client that joined during the pause and so has nothing loaded,
  // where startLoad() alone has no manifest to work from.
  const status = usePlayerStore((s) => s.status)
  const prevStatusRef = useRef(status)
  useEffect(() => {
    const wasPaused = prevStatusRef.current === 'paused'
    prevStatusRef.current = status

    if (status === 'paused') {
      videoElRef.current?.pause()
      // Keep loading briefly: FFmpeg is frozen, so the playlist can't grow,
      // but this player may not have fetched its last few segments yet. A
      // resume restarts FFmpeg where the last published segment ends, so
      // stopping at once left a hole (up to ~3.7 s seen) that hls.js stalled
      // on and then jumped, skipping that part of the song. Then stop, so
      // live sync can't move the paused video.
      const timer = setTimeout(() => {
        (hlsRef.current as HlsLike | null)?.stopLoad()
      }, PAUSE_DRAIN_MS)
      return () => clearTimeout(timer)
    }

    if (status === 'playing' && wasPaused && !streamLoaded) {
      const timer = setTimeout(() => {
        if (!streamLoaded) resetHlsPipeline('resumed after joining while paused')
      }, RESUME_LOAD_DELAY_MS)
      return () => clearTimeout(timer)
    }
  }, [status])

  // --- Safety net: playing on the server, paused here ---
  //
  // Each playback_tick (1/s over the WebSocket, which Chrome doesn't throttle
  // like timers) checks for a player left paused with enough buffered while
  // the server plays, e.g. a resume whose play() never ran in a hidden tab.
  // Not during a deliberate reset (resettingRef), and only with a cushion.
  const position = usePlayerStore((s) => s.position)
  useEffect(() => {
    const video = videoElRef.current
    if (!video || !video.paused || resettingRef.current || !streamLoaded) return
    if (!serverIsPlaying() || bufferedAhead(video) < RESUME_CUSHION_S) return
    console.debug('[StreamPlayer] playing on the server but paused here; resuming')
    video.play().catch(() => {})
  }, [position])

  // --- Recover from a WS reconnect (likely a network blip) ---
  //
  // A transient network blip on this client can drop the WebSocket *and*
  // leave hls.js's audio SourceBuffer stalled in a non-fatal error state —
  // the video continues decoding/rendering (so segment requests keep
  // returning 200) but audio output stays dead forever, since nothing else
  // recovers a non-fatal error and no track change occurs to trigger the
  // effect above. The WS reconnecting (false -> true) is the signal that the
  // blip is over, so use it to force a full pipeline reset.
  //
  // The reset waits for the reconnect's now-playing sync. If the track changed
  // meanwhile (e.g. the backend restarted and moved on), the track-change load
  // above takes over; resetting at once reloaded the old track's playlist and
  // replayed its last seconds.
  const wsConnected = useUiStore((s) => s.wsConnected)
  const prevWsConnectedRef = useRef(wsConnected)
  useEffect(() => {
    const wasConnected = prevWsConnectedRef.current
    prevWsConnectedRef.current = wsConnected
    if (wasConnected || !wsConnected) return

    const gen = trackChangeGen
    const timer = setTimeout(() => {
      if (gen !== trackChangeGen || resettingRef.current) return
      resettingRef.current = true
      resetHlsPipeline('ws reconnect')
      resettingRef.current = false
    }, WS_RECONNECT_RESET_DELAY_MS)
    return () => clearTimeout(timer)
  }, [wsConnected])

  // --- Stall watchdog ---
  //
  // hls.js's non-fatal `bufferStalledError` (logged above) means the video
  // element's `waiting` event fired and playback stopped advancing. hls.js's
  // own gap-jumping doesn't always recover (e.g. the live edge itself hasn't
  // produced the next segment yet, or the buffered ranges are desynced from
  // the manifest). If the element is still stalled a few seconds later, force
  // a full pipeline reconnect at the live edge — the same recovery already
  // used for track changes, fatal errors, and WS reconnects.
  useEffect(() => {
    const video = videoRef.current
    if (!video) return

    let stallTimer: ReturnType<typeof setTimeout> | null = null
    let recoveredTimer: ReturnType<typeof setTimeout> | null = null
    // Exponential backoff (4s, 8s, 16s, capped at 30s) so that if the live
    // edge genuinely isn't advancing (e.g. FFmpeg is starved of CPU/IO by a
    // concurrent library scan), resetting doesn't just re-buffer the same
    // few stagnant segments on a tight loop — which sounds like the same
    // 1-2s of audio repeating with silence in between.
    let consecutiveStalls = 0

    const onWaiting = () => {
      if (resettingRef.current || stallTimer) return
      if (recoveredTimer) {
        clearTimeout(recoveredTimer)
        recoveredTimer = null
      }
      const delay = Math.min(4000 * 2 ** consecutiveStalls, 30000)
      stallTimer = setTimeout(() => {
        stallTimer = null
        if (resettingRef.current) return
        consecutiveStalls += 1
        resettingRef.current = true
        resetHlsPipeline(`stalled playback (attempt ${consecutiveStalls})`)
        resettingRef.current = false
      }, delay)
    }

    const onPlaying = () => {
      if (stallTimer) {
        clearTimeout(stallTimer)
        stallTimer = null
      }
      // Only clear the backoff after a sustained run of real playback —
      // a stream stuck replaying the same segments would otherwise fire
      // `playing` on every loop and never back off.
      if (recoveredTimer) clearTimeout(recoveredTimer)
      recoveredTimer = setTimeout(() => {
        recoveredTimer = null
        consecutiveStalls = 0
      }, 8000)
    }

    video.addEventListener('waiting', onWaiting)
    video.addEventListener('playing', onPlaying)
    return () => {
      if (stallTimer) clearTimeout(stallTimer)
      if (recoveredTimer) clearTimeout(recoveredTimer)
      video.removeEventListener('waiting', onWaiting)
      video.removeEventListener('playing', onPlaying)
    }
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  // --- Reactive mute/unmute on SPA navigation (/ ↔ /player) ---
  useEffect(() => {
    // Always keep the ref in sync with the prop
    audioEnabledRef.current = audioEnabled

    const video = videoRef.current
    if (!video) return

    if (!audioEnabled) {
      // Navigated to Jukebox UI: silence immediately.
      video.muted = true
      return
    }

    if (!video.muted) return  // already playing with audio

    // Navigated to Player UI: DON'T unmute automatically (browser blocks it without
    // user interaction on THIS tab). Just show the message and wait for a click.
    setAudioLocked(true)
    function navUnlock() {
      document.removeEventListener('click', navUnlock, true)
      document.removeEventListener('keydown', navUnlock, true)
      document.removeEventListener('touchstart', navUnlock, true)
      if (!video || !audioEnabledRef.current) return
      video.muted = false
      // Must call play() from within the user-gesture handler to activate the
      // browser's audio output context. If the stream hasn't buffered yet
      // (readyState=0), play() rejects with NotSupportedError — don't re-mute,
      // just wait for canplay and try again. AbortError means another play()
      // is already pending, which is also fine.
      video.play().catch(err => {
        if (err.name === 'AbortError') return
        // Stream not ready yet — keep unmuted and retry when data arrives
        const retry = () => { video!.play().catch(() => {}) }
        video!.addEventListener('canplay', retry, { once: true })
      })
      setAudioLocked(false)
    }
    document.addEventListener('click', navUnlock, true)
    document.addEventListener('keydown', navUnlock, true)
    document.addEventListener('touchstart', navUnlock, true)
  }, [audioEnabled]) // eslint-disable-line react-hooks/exhaustive-deps

  const videoStyle: React.CSSProperties = coverFull
    ? {
        position: 'fixed',
        inset: 0,
        width: '100%',
        height: '100%',
        background: '#000',
        objectFit: 'contain',
        zIndex: 0,
      }
    : { position: 'absolute', width: 0, height: 0, opacity: 0, pointerEvents: 'none' }

  return (
    <video
      ref={videoRef}
      autoPlay
      muted    // starts muted; unmuted programmatically after user gesture on /player
      playsInline
      style={videoStyle}
      aria-hidden={coverFull ? undefined : 'true'}
      data-testid="stream-player"
    />
  )
}
