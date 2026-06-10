import { useEffect, useRef, useState } from 'react'
import { IconMusic, IconVolume, IconArrowsMaximize, IconArrowsMinimize, IconRefresh } from '@tabler/icons-react'
import { usePlayerStore } from '../store/playerStore'
import { useUiStore } from '../store/uiStore'
import type { NowPlaying } from '../api/types'
import CoverArt from './CoverArt'

/**
 * Passive media viewer — displayed at /player.
 *
 * Audio track:  full-page black background with centered cover art, title,
 *               and artist name; thin progress bar at the bottom.
 * Video track:  StreamPlayer's <video> is already visible behind this overlay
 *               (coverFull={true} is set in App.tsx when a video is playing on
 *               /player).  This component renders only a subtle gradient overlay
 *               with the title/artist text at the bottom.
 *
 * No playback controls are shown — this is a display-only view.
 */
export default function PlayerView() {
  // displayedTrack lags nowPlaying by ~HLS buffer depth so that
  // what you see matches what you actually hear.
  const displayedTrack = usePlayerStore((s) => s.displayedTrack)
  const audioLocked = useUiStore((s) => s.audioLocked)
  const isVideo = displayedTrack?.type === 'video'

  if (isVideo) {
    return (
      <>
        <VideoOverlay nowPlaying={displayedTrack} />
        <TopControls />
        {audioLocked && <AudioLockedOverlay />}
      </>
    )
  }

  return (
    <div style={styles.audioRoot}>
      {/* Centered content */}
      <div style={styles.audioContent}>
        {displayedTrack ? (
          <>
            <CoverArt
              url={displayedTrack.cover_url}
              type="audio"
              size="min(45vw, 45vh)"
              radius={16}
              style={{ boxShadow: '0 8px 48px rgba(0,0,0,0.6)' }}
            />
            <div style={styles.audioTitle}>{displayedTrack.title}</div>
            {displayedTrack.artist_name && (
              <div style={styles.audioArtist}>{displayedTrack.artist_name}</div>
            )}
            {displayedTrack.album_title && (
              <div style={styles.audioAlbum}>{displayedTrack.album_title}</div>
            )}
          </>
        ) : (
          <>
            <div style={styles.emptyIcon} aria-hidden="true">
              <IconMusic size={80} color="rgba(255,255,255,0.2)" />
            </div>
            <div style={styles.audioTitle}>Nothing queued</div>
            <div style={styles.audioArtist}>Add tracks from the library to begin</div>
          </>
        )}
      </div>

      <TopControls />
      {audioLocked && displayedTrack && <AudioLockedOverlay />}
    </div>
  )
}

const AUTO_HIDE_DELAY_MS = 5000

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

  const refresh = () => {
    window.location.reload()
  }

  return (
    <div style={{ ...styles.topControls, opacity: visible ? 1 : 0, pointerEvents: visible ? 'auto' : 'none' }}>
      <button
        style={styles.iconBtn}
        aria-label="Toggle fullscreen"
        onClick={toggleFullscreen}
      >
        {isFullscreen
          ? <IconArrowsMinimize size={20} aria-hidden="true" />
          : <IconArrowsMaximize size={20} aria-hidden="true" />
        }
      </button>
      <button
        style={styles.iconBtn}
        aria-label="Refresh page"
        onClick={refresh}
      >
        <IconRefresh size={20} aria-hidden="true" />
      </button>
    </div>
  )
}

function AudioLockedOverlay() {
  return (
    <div style={styles.lockedOverlay} role="status" aria-live="polite">
      <IconVolume size={28} color="rgba(255,255,255,0.8)" aria-hidden="true" />
      <span style={styles.lockedText}>Tap anywhere to enable audio</span>
    </div>
  )
}

interface VideoOverlayProps {
  nowPlaying: NowPlaying | null
}

function VideoOverlay({ nowPlaying }: VideoOverlayProps) {
  const [visible, setVisible] = useState(true)

  // Show title for 5 s whenever the track changes, then fade out
  useEffect(() => {
    if (!nowPlaying) return
    setVisible(true)
    const timer = setTimeout(() => setVisible(false), 5000)
    return () => clearTimeout(timer)
  }, [nowPlaying?.media_id])

  return (
    <div style={styles.videoRoot}>
      {/* Bottom gradient overlay with title/artist — fades out after 5 s */}
      {nowPlaying && (
        <div style={{ ...styles.videoOverlay, opacity: visible ? 1 : 0, transition: 'opacity 0.8s ease' }}>
          <div style={styles.videoTitle}>{nowPlaying.title}</div>
          {nowPlaying.artist_name && (
            <div style={styles.videoArtist}>{nowPlaying.artist_name}</div>
          )}
          {nowPlaying.album_title && (
            <div style={styles.videoAlbum}>{nowPlaying.album_title}</div>
          )}
        </div>
      )}
    </div>
  )
}

const styles: Record<string, React.CSSProperties> = {
  /* ---- Audio mode ---- */
  audioRoot: {
    position: 'fixed',
    inset: 0,
    background: '#0a0a0a',
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'center',
    justifyContent: 'center',
    zIndex: 10,
  },
  audioContent: {
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'center',
    gap: 'clamp(16px, 2.5vh, 40px)',
    padding: '0 5vw',
    textAlign: 'center',
    maxWidth: '80vw',
  },
  emptyIcon: {
    width: 'min(45vw, 45vh)',
    height: 'min(45vw, 45vh)',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    background: 'rgba(255,255,255,0.04)',
    borderRadius: 16,
  },
  audioTitle: {
    fontSize: 'clamp(24px, 4vw, 72px)',
    fontWeight: 700,
    color: '#fff',
    lineHeight: 1.2,
  },
  audioArtist: {
    fontSize: 'clamp(16px, 2.5vw, 48px)',
    fontWeight: 400,
    color: 'rgba(255,255,255,0.55)',
  },
  audioAlbum: {
    fontSize: 'clamp(13px, 2vw, 36px)',
    fontWeight: 400,
    color: 'rgba(255,255,255,0.35)',
    fontStyle: 'italic',
  },
  /* ---- Video mode ---- */
  videoRoot: {
    position: 'fixed',
    inset: 0,
    zIndex: 10,
    pointerEvents: 'none',   // let clicks pass through to the video element
  },
  videoOverlay: {
    position: 'absolute',
    bottom: 0,
    left: 0,
    right: 0,
    padding: 'clamp(24px, 5vh, 60px) clamp(24px, 4vw, 80px) clamp(20px, 3vh, 48px)',
    background: 'linear-gradient(transparent, rgba(0,0,0,0.8))',
    pointerEvents: 'none',
  },
  videoTitle: {
    fontSize: 'clamp(22px, 3.5vw, 64px)',
    fontWeight: 700,
    color: '#fff',
    textShadow: '0 1px 4px rgba(0,0,0,0.6)',
  },
  videoArtist: {
    fontSize: 'clamp(15px, 2vw, 40px)',
    color: 'rgba(255,255,255,0.7)',
    marginTop: 'clamp(4px, 0.8vh, 12px)',
    textShadow: '0 1px 4px rgba(0,0,0,0.6)',
  },
  videoAlbum: {
    fontSize: 'clamp(13px, 1.6vw, 32px)',
    color: 'rgba(255,255,255,0.5)',
    marginTop: 'clamp(2px, 0.4vh, 8px)',
    fontStyle: 'italic',
    textShadow: '0 1px 4px rgba(0,0,0,0.6)',
  },
  lockedOverlay: {
    position: 'fixed',
    bottom: 32,
    left: '50%',
    transform: 'translateX(-50%)',
    display: 'flex',
    alignItems: 'center',
    gap: 10,
    background: 'rgba(0,0,0,0.65)',
    backdropFilter: 'blur(6px)',
    borderRadius: 24,
    padding: '10px 20px',
    zIndex: 20,
    pointerEvents: 'none',
  },
  lockedText: {
    fontSize: 14,
    fontWeight: 500,
    color: 'rgba(255,255,255,0.85)',
  },
  /* ---- Top-right controls (fullscreen / refresh) ---- */
  topControls: {
    position: 'fixed',
    top: 'clamp(12px, 2vh, 24px)',
    right: 'clamp(12px, 2vw, 24px)',
    zIndex: 10,
    display: 'flex',
    gap: 10,
    transition: 'opacity 0.8s ease',
  },
  iconBtn: {
    width: 40,
    height: 40,
    borderRadius: '50%',
    background: 'rgba(0,0,0,0.45)',
    backdropFilter: 'blur(6px)',
    border: 'none',
    color: '#fff',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    cursor: 'pointer',
    padding: 0,
  },
}
