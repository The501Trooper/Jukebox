import { useEffect, useRef } from 'react'
import Hls from 'hls.js'
import { useUiStore } from '../store/uiStore'
import { videoElRef, hlsRef, usePlayerStore } from '../store/playerStore'

type HlsLike = {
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

/**
 * Full hls.js pipeline reset: detach → loadSource → attach, then resume
 * playback once enough data is buffered. Used after a track change, a fatal
 * network error, or a WS reconnect (any of which can leave the
 * MediaSource/SourceBuffers in a stale or stuck state even though segment
 * requests keep returning 200).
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
function resetHlsPipeline(label: string) {
  const hls = hlsRef.current as HlsLike | null
  const video = videoElRef.current
  if (!hls || !video) return
  console.debug(`[StreamPlayer] pipeline reset (${label})`)
  hls.detachMedia()
  hls.loadSource('/stream.m3u8')
  hls.attachMedia(video)

  const deadline = Date.now() + RESUME_BUFFER_TIMEOUT_MS
  let pollTimer: ReturnType<typeof setTimeout> | null = null

  const bufferedAhead = (): number => {
    const buf = video.buffered
    for (let i = 0; i < buf.length; i++) {
      if (buf.start(i) <= video.currentTime && buf.end(i) >= video.currentTime) {
        return buf.end(i) - video.currentTime
      }
    }
    return 0
  }

  const tryResume = () => {
    if (bufferedAhead() >= RESUME_BUFFER_TARGET || Date.now() >= deadline) {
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
      hls.loadSource('/stream.m3u8')
      hls.attachMedia(video)

      // Always start playing muted to buffer the stream.
      // The second useEffect will handle unmuting when navigating to /player.
      video.muted = true
      video.play().catch(() => {})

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
        hls.stopLoad()
        video.pause()
      }
    }

    if (resumingFromIdle || normalTrackChange) {
      const hls = hlsRef.current as HlsLike | null
      const video = videoElRef.current
      if (hls && video) {
        // Two-phase pipeline reset on track change:
        //
        // Phase 1 (immediate): stop fetching segments and freeze video on the
        // current frame so no more of the old track loads into the buffer or
        // continues to play out of it.  We intentionally do NOT call
        // detachMedia() here — that would fire a fatal hls.js NETWORK_ERROR
        // which triggers the error handler 1000 ms later, causing a competing
        // reconnect before FFmpeg has written any new-track segments.  By only
        // calling stopLoad(), hls.js internal state isn't disturbed in a way
        // that triggers the error path.
        resettingRef.current = true
        hls.stopLoad()
        video.pause()

        // Phase 2 (delayed): full pipeline reset once FFmpeg has had enough
        // time to start and write new segments.
        //
        // Timeline after a skip (warm FFmpeg, normalTrackChange):
        //   T+0:      WS now_playing_changed fires; FFmpeg B process is spawned
        //   T+200ms:  FFmpeg B finishes startup (codec init, file open)
        //   T+700ms:  FFmpeg B writes first 0.5 s segment + manifest
        //   T+2500ms: we reconnect → 3+ B segments on disk → live edge is B
        //
        // resumingFromIdle is a cold start instead — no warm codec pipeline or
        // open file handle, so FFmpeg startup can take meaningfully longer
        // (especially for large files on a slow NAS). Use a longer delay so
        // we don't reconnect to a manifest with zero valid new-track segments.
        //
        // If we reconnect too early the manifest still belongs to the
        // previous track, so hls.js fetches the old track's segments and the
        // video stays on the wrong track.
        //
        // Order matters: loadSource BEFORE attachMedia — reversing it leaves
        // hls.js's BufferController waiting for an event that only fires in the
        // loadSource→attachMedia order, causing MANIFEST_PARSED without
        // SourceBuffer creation → no segment requests (rs=0 stall).
        const resetDelay = resumingFromIdle ? 4500 : 2500
        setTimeout(() => {
          resettingRef.current = false
          resetHlsPipeline('track change')
        }, resetDelay)
      }
    }
    prevIdRef.current = nowPlayingId
  }, [nowPlayingId]) // eslint-disable-line react-hooks/exhaustive-deps

  // --- Recover from a WS reconnect (likely a network blip) ---
  //
  // A transient network blip on this client can drop the WebSocket *and*
  // leave hls.js's audio SourceBuffer stalled in a non-fatal error state —
  // the video continues decoding/rendering (so segment requests keep
  // returning 200) but audio output stays dead forever, since nothing else
  // recovers a non-fatal error and no track change occurs to trigger the
  // effect above. The WS reconnecting (false -> true) is the signal that the
  // blip is over, so use it to force a full pipeline reset.
  const wsConnected = useUiStore((s) => s.wsConnected)
  const prevWsConnectedRef = useRef(wsConnected)
  useEffect(() => {
    const wasConnected = prevWsConnectedRef.current
    prevWsConnectedRef.current = wsConnected

    if (!wasConnected && wsConnected && !resettingRef.current) {
      resettingRef.current = true
      resetHlsPipeline('ws reconnect')
      resettingRef.current = false
    }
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
