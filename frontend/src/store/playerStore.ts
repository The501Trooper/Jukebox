import { create } from 'zustand'
import type { NowPlaying } from '../api/types'

/**
 * How long to delay the /player view's track display after a WS
 * `now_playing_changed` event.
 *
 * `now_playing_changed` fires the instant Liquidsoap starts encoding a new
 * track.  hls.js buffers ~2-3 segments before the browser actually hears the
 * new audio.  With the current GOP/segment size (~10 s each) that means the
 * audio lags encoding by roughly 20-30 s.
 *
 * The control-page NowPlayingCard always shows the incoming track immediately
 * (so you can see "what the jukebox queued").  The /player media viewer uses
 * `displayedTrack` which is held back by this delay so that what you SEE
 * matches (approximately) what you HEAR.
 */
const HLS_DISPLAY_DELAY_MS = 1_500

/** How close to its duration a track's last tick must be to count as a natural end. */
const END_TOLERANCE_S = 1.5

interface PlayerState {
  /** Immediate: updates as soon as `now_playing_changed` fires. Used by NowPlayingCard. */
  nowPlaying: NowPlaying | null
  /** Delayed: lags `nowPlaying` by ~HLS buffer depth. Used by PlayerView. */
  displayedTrack: NowPlaying | null
  status: 'playing' | 'paused' | 'idle'
  position: number
  duration: number
  volume: number
  /**
   * The track before the current change ran to its end (its last tick was
   * within END_TOLERANCE_S of its duration) rather than being skipped. Players
   * then let their buffer play out: it ends in the track's trailing silence,
   * and pausing at once clipped the end of the song for any player more than
   * ~3.5 s behind the live edge.
   */
  previousEndedNaturally: boolean

  setNowPlaying: (media: NowPlaying | null) => void
  setTick: (mediaId: number, position: number, duration: number) => void
  setStatus: (status: 'playing' | 'paused' | 'idle') => void
  setVolume: (volume: number) => void
}

// Module-level timer so we can cancel it across store updates without
// storing a non-serialisable value inside Zustand.
let _displayTimer: ReturnType<typeof setTimeout> | null = null

/** Direct reference to the HLS <video> element for immediate play/pause. */
export const videoElRef: { current: HTMLVideoElement | null } = { current: null }

/** Direct reference to the hls.js instance — used to flush the buffer on skip. */
export const hlsRef: { current: unknown } = { current: null }

export const usePlayerStore = create<PlayerState>((set, get) => ({
  nowPlaying: null,
  displayedTrack: null,
  status: 'idle',
  position: 0,
  duration: 0,
  volume: 100,
  previousEndedNaturally: false,

  setNowPlaying: (media) => {
    const prev = get()
    const prevNowPlaying = prev.nowPlaying

    // Cancel any pending delayed display update.
    if (_displayTimer !== null) {
      clearTimeout(_displayTimer)
      _displayTimer = null
    }

    // Always update the immediate nowPlaying + reset tick position.
    // If media includes a paused flag, respect it; otherwise assume playing.
    const status = !media ? 'idle' : media.paused ? 'paused' : 'playing'
    const changed = prevNowPlaying?.media_id !== media?.media_id
    set({
      nowPlaying: media,
      status,
      position: media?.position ?? 0,
      previousEndedNaturally: changed && prevNowPlaying !== null
        && prev.duration > 0 && prev.position >= prev.duration - END_TOLERANCE_S,
    })

    // If clearing (null) or this is the very first track, update displayedTrack
    // immediately — no need to hold back.
    if (!media || !prevNowPlaying) {
      set({ displayedTrack: media })
      return
    }

    // Track transition: delay the visual update so the display and audio
    // are approximately in sync (browser hears the new track ~20 s later).
    _displayTimer = setTimeout(() => {
      _displayTimer = null
      set({ displayedTrack: media })
    }, HLS_DISPLAY_DELAY_MS)
  },

  setTick: (mediaId, position, duration) =>
    set((s) => {
      if (s.nowPlaying?.media_id !== mediaId) return {}
      return { position, duration }
    }),

  setStatus: (status) => set({ status }),
  setVolume: (volume) => set({ volume }),
}))
