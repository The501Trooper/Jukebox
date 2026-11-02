import { useEffect, useRef, useState } from 'react'
import { Volume2Icon, Maximize2Icon, Minimize2Icon, RefreshCwIcon } from 'lucide-react'
import { usePlayerStore } from '../store/playerStore'
import { useQueueStore } from '../store/queueStore'
import { useUiStore } from '../store/uiStore'
import { useConfigStore } from '../store/configStore'
import type { NowPlaying } from '../api/types'
import CoverArt from './CoverArt'

/**
 * Passive 10-foot media viewer — displayed at /player. The only surface that
 * makes sound; no playback controls. Always black/grey/white, whatever the
 * app theme. Sizes are in vh/vw so it reads from a couch.
 *
 * Audio track:  cover plate top-right + a lower-third title card that stays
 *               up for the whole track.
 * Video track:  StreamPlayer's <video> fills the screen behind this overlay
 *               (coverFull is set in App.tsx); the lower-third shows for the
 *               first 5 s, then fades.
 * Up Next:      a card for the last N seconds of every track (admin setting
 *               player_up_next_seconds; 0 turns it off).
 *
 * Everything keys off `displayedTrack`, which is already held back to match
 * what the speakers are playing.
 */

const FADE_MS = 700
const VIDEO_TITLE_MS = 5000
const AUTO_HIDE_DELAY_MS = 5000

export default function PlayerView() {
  const displayedTrack = usePlayerStore((s) => s.displayedTrack)
  const nowPlaying = usePlayerStore((s) => s.nowPlaying)
  const position = usePlayerStore((s) => s.position)
  const tickDuration = usePlayerStore((s) => s.duration)
  const queueItems = useQueueStore((s) => s.items)
  const audioLocked = useUiStore((s) => s.audioLocked)
  const upNextSeconds = useConfigStore((s) => s.playerUpNextSeconds)

  // `shown` trails displayedTrack by one fade: on a track change the old
  // card fades out (leaving), then the content swaps and fades back in.
  const [shown, setShown] = useState<NowPlaying | null>(displayedTrack)
  const [prevDisplayed, setPrevDisplayed] = useState(displayedTrack)
  if (displayedTrack !== prevDisplayed) {
    setPrevDisplayed(displayedTrack)
    // Same track re-sent (e.g. a reconnect resync), or starting/stopping:
    // swap immediately — there's nothing to fade between.
    if (!displayedTrack || !shown || displayedTrack.media_id === shown.media_id) {
      setShown(displayedTrack)
    }
  }
  const leaving = !!shown && !!displayedTrack && shown.media_id !== displayedTrack.media_id

  useEffect(() => {
    if (!leaving) return
    const timer = setTimeout(() => setShown(displayedTrack), FADE_MS)
    return () => clearTimeout(timer)
  }, [leaving, displayedTrack])

  // Video lower-third: first 5 s of each video, then fade out
  const [videoTitleExpiredFor, setVideoTitleExpiredFor] = useState<number | null>(null)
  const shownId = shown?.media_id ?? null
  const shownIsVideo = shown?.type === 'video'
  useEffect(() => {
    if (shownId === null || !shownIsVideo) return
    const timer = setTimeout(() => setVideoTitleExpiredFor(shownId), VIDEO_TITLE_MS)
    return () => clearTimeout(timer)
  }, [shownId, shownIsVideo])

  if (!shown) {
    return (
      <div style={st.root}>
        <EmptyState />
        <TopControls />
      </div>
    )
  }

  const isVideo = shown.type === 'video'
  const isBumper = !!shown.is_bumper
  const playingItem = queueItems.find((i) => i.status === 'playing' && i.media_id === shown.media_id)

  // The backend has already moved on while the speakers finish the old track
  // (displayedTrack lags nowPlaying) — the "next" track is then nowPlaying.
  const backendAhead = !!nowPlaying && nowPlaying.media_id !== shown.media_id
  const duration = tickDuration || shown.duration_seconds || 0
  const remaining = backendAhead ? 0 : duration - position
  const progress = leaving || backendAhead ? 1 : duration > 0 ? Math.min(1, position / duration) : 0

  const upcoming = backendAhead
    ? (() => {
        const item = queueItems.find((i) => i.status === 'playing' && i.media_id === nowPlaying!.media_id)
        return { title: nowPlaying!.title, artist: nowPlaying!.artist_name, addedBy: item?.added_by ?? null }
      })()
    : (() => {
        const item = queueItems.find((i) => i.status === 'pending')
        return item ? { title: item.title, artist: item.artist_name, addedBy: item.added_by } : null
      })()

  const showTitle = !leaving && !isBumper && (!isVideo || videoTitleExpiredFor !== shown.media_id)
  const showNext = !leaving && !isBumper && upNextSeconds > 0 && !!upcoming && duration > 0 && remaining <= upNextSeconds
  const showCover = !leaving && !isVideo
  const showBar = !isVideo || showTitle || showNext

  const addedBy = playingItem?.added_by ? `Queued by ${playingItem.added_by}` : null
  const sub = [shown.artist_name, shown.album_title].filter(Boolean).join(' · ')

  return (
    <div style={{ ...st.root, background: isVideo ? 'transparent' : st.root.background }}>
      {isVideo && <div style={{ ...st.videoGradient, opacity: showTitle || showNext ? 1 : 0 }} />}

      {!isVideo && (
        <div
          style={{ ...st.coverPlate, opacity: showCover ? 1 : 0, transform: showCover ? 'scale(1)' : 'scale(0.97)' }}
          data-testid="player-cover"
        >
          <CoverArt url={shown.cover_url} type="audio" size="100%" radius={0} style={st.coverArt} />
        </div>
      )}

      {/* Audio: title and Up Next stack in the column left of the cover.
          Video: no wrapper box, the cards sit on the lower third. */}
      <div style={isVideo ? { display: 'contents' } : st.audioColumn}>
        <div
          style={{ ...st.titleCard, ...(isVideo ? null : st.titleCardAudio), ...fade(showTitle) }}
          data-testid="player-title-card"
          data-visible={showTitle}
          aria-hidden={!showTitle}
        >
          {isVideo && <div style={st.kicker}>Video</div>}
          <div style={{ ...st.title, ...(isVideo ? null : st.titleAudio) }}>{shown.title}</div>
          {sub && <div style={st.sub}>{sub}</div>}
          {addedBy && <div style={st.addedBy}>{addedBy}</div>}
        </div>

        <div
          style={{ ...st.nextCard, ...(isVideo ? null : st.nextCardAudio), ...fade(showNext) }}
          data-testid="player-up-next"
          data-visible={showNext}
          aria-hidden={!showNext}
        >
          {upcoming && (
            <>
              <div style={st.nextKicker}>Up next</div>
              <div style={st.nextTitle}>{upcoming.title}</div>
              {upcoming.artist && <div style={st.nextSub}>{upcoming.artist}</div>}
              {upcoming.addedBy && <div style={st.nextAddedBy}>Queued by {upcoming.addedBy}</div>}
            </>
          )}
        </div>
      </div>

      <div style={{ ...st.barTrack, opacity: showBar ? 1 : 0 }}>
        <div
          style={{ ...st.barFill, width: `${progress * 100}%` }}
          role="progressbar"
          aria-label="Track progress"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(progress * 100)}
        />
      </div>

      {audioLocked && <AudioLockedPlate />}
      <TopControls />
    </div>
  )
}

/** Card visibility: opacity + a small rise, matching the handoff's 700 ms fade */
function fade(visible: boolean): React.CSSProperties {
  return { opacity: visible ? 1 : 0, transform: visible ? 'translateY(0)' : 'translateY(2vh)' }
}

function EmptyState() {
  return (
    <div style={st.empty} data-testid="player-empty">
      <div style={st.emptyPlate}>
        <CoverArt url="/api/config/default-cover" type="audio" size="100%" radius={0} style={st.coverArt} />
      </div>
      <div style={st.emptyText}>
        <div style={st.emptyTitle}>Nothing queued</div>
        <div style={st.emptySub}>Add tracks from the library to begin</div>
      </div>
    </div>
  )
}

function AudioLockedPlate() {
  // StreamPlayer unlocks on any click/touch/keydown (document capture listeners)
  return (
    <div style={st.lockedBackdrop}>
      <div style={st.lockedPlate} role="status" aria-live="polite">
        <Volume2Icon size={40} aria-hidden="true" style={{ color: 'rgba(255,255,255,0.7)' }} />
        <div>
          <div style={st.lockedTitle}>Tap or press any key</div>
          <div style={st.lockedSub}>to unmute the speakers</div>
        </div>
      </div>
    </div>
  )
}

function TopControls() {
  const [visible, setVisible] = useState(true)
  const [isFullscreen, setIsFullscreen] = useState(() => !!document.fullscreenElement)
  const hideTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)

  useEffect(() => {
    const showAndScheduleHide = () => {
      setVisible(true)
      if (hideTimer.current) clearTimeout(hideTimer.current)
      hideTimer.current = setTimeout(() => setVisible(false), AUTO_HIDE_DELAY_MS)
    }

    showAndScheduleHide()

    window.addEventListener('mousemove', showAndScheduleHide)
    window.addEventListener('touchstart', showAndScheduleHide)
    return () => {
      window.removeEventListener('mousemove', showAndScheduleHide)
      window.removeEventListener('touchstart', showAndScheduleHide)
      if (hideTimer.current) clearTimeout(hideTimer.current)
    }
  }, [])

  // The cursor hides with the controls. Set on <html> because the overlay is
  // pointer-events: none over video, so its own cursor style wouldn't apply.
  useEffect(() => {
    const el = document.documentElement
    el.style.cursor = visible ? '' : 'none'
    return () => { el.style.cursor = '' }
  }, [visible])

  useEffect(() => {
    const onFullscreenChange = () => setIsFullscreen(!!document.fullscreenElement)
    document.addEventListener('fullscreenchange', onFullscreenChange)
    return () => document.removeEventListener('fullscreenchange', onFullscreenChange)
  }, [])

  const toggleFullscreen = () => {
    if (document.fullscreenElement) {
      document.exitFullscreen()
    } else {
      document.documentElement.requestFullscreen()
    }
  }

  return (
    <div style={{ ...st.topControls, opacity: visible ? 1 : 0, pointerEvents: visible ? 'auto' : 'none' }}>
      <button style={st.iconBtn} aria-label="Toggle fullscreen" onClick={toggleFullscreen}>
        {isFullscreen
          ? <Minimize2Icon size={20} aria-hidden="true" />
          : <Maximize2Icon size={20} aria-hidden="true" />
        }
      </button>
      <button style={st.iconBtn} aria-label="Refresh page" onClick={() => window.location.reload()}>
        <RefreshCwIcon size={20} aria-hidden="true" />
      </button>
    </div>
  )
}

// Fixed palette: the Player ignores the app theme (black, grey, white only).
const WHITE_20 = 'rgba(255,255,255,0.2)'
const FADE = `opacity ${FADE_MS}ms ease, transform ${FADE_MS}ms ease`

// Audio: the cover is the main thing on screen, as tall as the screen allows
const COVER_SIZE = 'min(80vh, 50vw)'
// Left of the cover, less the 6vw side margins and a 4vw gap
const AUDIO_COLUMN_WIDTH = `calc(88vw - ${COVER_SIZE} - 4vw)`

const st: Record<string, React.CSSProperties> = {
  root: {
    position: 'fixed',
    inset: 0,
    zIndex: 10,
    background: '#0a0a0a',
    color: '#fff',
    fontFamily: 'var(--font-body)',
    overflow: 'hidden',
    pointerEvents: 'none', // clicks fall through to the video; controls opt back in
  },
  videoGradient: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    height: '42vh',
    background: 'linear-gradient(transparent, rgba(0,0,0,0.8))',
    transition: 'opacity 0.8s ease',
  },
  coverPlate: {
    position: 'absolute',
    top: '7vh',
    right: '6vw',
    width: COVER_SIZE,
    height: COVER_SIZE,
    border: `1px solid ${WHITE_20}`,
    borderRadius: 'var(--radius-md)',
    background: '#1c1c1e',
    overflow: 'hidden',
    transition: FADE,
  },
  coverArt: { background: '#1c1c1e', color: 'rgba(255,255,255,0.35)' },
  titleCard: {
    position: 'absolute',
    left: '6vw',
    bottom: '11vh',
    maxWidth: '62vw',
    display: 'flex',
    flexDirection: 'column',
    gap: '1.2vh',
    borderLeft: '0.45vh solid #fff',
    paddingLeft: '2.4vh',
    transition: FADE,
  },
  kicker: {
    font: '600 2.2vh var(--font-heading)',
    letterSpacing: '0.22em',
    textTransform: 'uppercase',
    color: 'rgba(255,255,255,0.7)',
  },
  title: {
    font: '600 11vh/0.92 var(--font-heading)',
    textWrap: 'balance',
    overflowWrap: 'anywhere',
  },
  sub: { fontSize: '3.6vh', color: 'rgba(255,255,255,0.85)', overflowWrap: 'anywhere' },
  addedBy: { fontSize: '2.6vh', color: 'rgba(255,255,255,0.6)' },
  audioColumn: {
    position: 'absolute',
    left: '6vw',
    top: '7vh',
    bottom: '11vh',
    width: AUDIO_COLUMN_WIDTH,
    display: 'flex',
    flexDirection: 'column',
    justifyContent: 'flex-end',
    gap: '4vh',
  },
  titleCardAudio: { position: 'static', maxWidth: 'none', minHeight: 0 },
  // Narrower column than video's lower third: smaller type, wraps to several lines
  titleAudio: { fontSize: 'min(8vh, 4.6vw)', lineHeight: 0.98 },
  nextCardAudio: { position: 'static', width: 'auto' },
  nextCard: {
    position: 'absolute',
    right: '6vw',
    bottom: '11vh',
    width: 'min(45vh, 34vw)',
    padding: '2vh 2.4vh',
    background: 'rgba(0,0,0,0.35)',
    border: '1px solid rgba(255,255,255,0.25)',
    borderRadius: 'var(--radius-md)',
    display: 'flex',
    flexDirection: 'column',
    gap: '0.6vh',
    transition: FADE,
  },
  nextKicker: {
    font: '600 1.9vh var(--font-heading)',
    letterSpacing: '0.22em',
    textTransform: 'uppercase',
    color: 'rgba(255,255,255,0.55)',
  },
  nextTitle: { font: '600 3.6vh/1.05 var(--font-heading)', overflowWrap: 'anywhere' },
  nextSub: { fontSize: '2.4vh', color: 'rgba(255,255,255,0.7)' },
  nextAddedBy: { fontSize: '2vh', color: 'rgba(255,255,255,0.55)' },
  barTrack: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    height: '0.45vh',
    background: 'rgba(255,255,255,0.14)',
    transition: 'opacity 0.8s ease',
  },
  barFill: { height: '100%', background: '#fff', transition: 'width 1s linear' },
  empty: {
    position: 'absolute',
    inset: 0,
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'center',
    justifyContent: 'center',
    gap: '3.5vh',
    padding: '0 6vw',
    textAlign: 'center',
  },
  emptyPlate: {
    width: '45vh',
    height: '45vh',
    border: `1px solid ${WHITE_20}`,
    borderRadius: 'var(--radius-md)',
    background: '#1c1c1e',
    overflow: 'hidden',
  },
  emptyText: { display: 'flex', flexDirection: 'column', gap: '1vh', alignItems: 'center' },
  emptyTitle: { font: '600 6vh/1 var(--font-heading)' },
  emptySub: { fontSize: '2.6vh', color: 'rgba(255,255,255,0.7)' },
  lockedBackdrop: {
    position: 'absolute',
    inset: 0,
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    background: 'rgba(0,0,0,0.35)',
  },
  lockedPlate: {
    display: 'flex',
    alignItems: 'center',
    gap: '3vh',
    padding: '3vh 4vh',
    background: 'rgba(0,0,0,0.55)',
    border: '1px solid rgba(255,255,255,0.35)',
    borderRadius: 'var(--radius-md)',
  },
  lockedTitle: { font: '600 5vh/1 var(--font-heading)' },
  lockedSub: { fontSize: '2.4vh', color: 'rgba(255,255,255,0.7)', marginTop: '0.6vh' },
  topControls: {
    position: 'absolute',
    top: '2.4vh',
    right: '2.4vw',
    display: 'flex',
    gap: 10,
    transition: 'opacity 0.8s ease',
  },
  iconBtn: {
    width: 44,
    height: 44,
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    background: 'rgba(0,0,0,0.45)',
    color: '#fff',
    border: `1px solid ${WHITE_20}`,
    borderRadius: 'var(--radius-sm)',
    cursor: 'pointer',
  },
}
