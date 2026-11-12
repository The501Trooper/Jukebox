import { videoElRef, usePlayerStore } from '../store/playerStore'

// Buffer to rebuild before playing after a resume (see resumeWithCushion).
export const RESUME_CUSHION_S = 2
const RESUME_CUSHION_TIMEOUT_MS = 4000

export function serverIsPlaying(): boolean {
  return usePlayerStore.getState().status === 'playing'
}

/** Seconds buffered ahead of the playhead. */
export function bufferedAhead(video: HTMLVideoElement): number {
  const buf = video.buffered
  for (let i = 0; i < buf.length; i++) {
    if (buf.start(i) <= video.currentTime && buf.end(i) >= video.currentTime) {
      return buf.end(i) - video.currentTime
    }
  }
  return 0
}

/**
 * Resume playback after a pause (playback_resumed). The server restarts
 * FFmpeg, whose first new segment takes 1–1.5 s, and the player plays its
 * buffer meanwhile, so each resume left it closer to the live edge: by the
 * second or third it ran dry before new segments came and stalled. Play at
 * once with RESUME_CUSHION_S buffered; otherwise wait (up to
 * RESUME_CUSHION_TIMEOUT_MS) for new segments to rebuild it.
 */
export function resumeWithCushion() {
  const video = videoElRef.current
  if (!video) return
  const deadline = Date.now() + RESUME_CUSHION_TIMEOUT_MS
  let timer: ReturnType<typeof setTimeout> | null = null
  const stop = () => {
    video.removeEventListener('progress', attempt)
    video.removeEventListener('canplaythrough', attempt)
    if (timer) clearTimeout(timer)
  }
  // Driven by the media element's own events as new segments land, with a
  // timer as the fallback: Chrome throttles timers hard in a silent, hidden
  // tab, and a timer-only loop left one player paused through the rest of
  // the song after a resume.
  function attempt() {
    if (!serverIsPlaying() || !video!.paused) { stop(); return }
    if (bufferedAhead(video!) >= RESUME_CUSHION_S || Date.now() >= deadline) {
      stop()
      video!.play().catch((err) => console.warn('[StreamPlayer] resume play() failed', err?.name))
      return
    }
    if (timer) clearTimeout(timer)
    timer = setTimeout(attempt, 250)
  }
  video.addEventListener('progress', attempt)
  video.addEventListener('canplaythrough', attempt)
  attempt()
}
