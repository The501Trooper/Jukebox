import { useEffect, useRef, useState } from 'react'
import { IconArrowsMaximize, IconArrowsMinimize, IconMusic, IconRefresh, IconVolume } from '@tabler/icons-react'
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

  const [showControls, setShowControls] = useState(false)
  const hideTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => {
    function handleMouseMove() {
      setShowControls(true)
      if (hideTimer.current) clearTimeout(hideTimer.current)
      hideTimer.current = setTimeout(() => setShowControls(false), 5000)
    }
    window.addEventListener('mousemove', handleMouseMove)
    return () => {
      window.removeEventListener('mousemove', handleMouseMove)
      if (hideTimer.current) clearTimeout(hideTimer.current)
    }
  }, [])

  if (isVideo) {
    return (
      <>
        <VideoOverlay nowPlaying={displayedTrack} />
        {audioLocked && <AudioLockedOverlay />}
        <ControlsOverlay visible={showControls} />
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

      {audioLocked && displayedTrack && <AudioLockedOverlay />}
      <ControlsOverlay visible={showControls} />
    </div>
  )
}

function ControlsOverlay({ visible }: { visible: boolean }) {
  const [isFullscreen, setIsFullscreen] = useState(!!document.fullscreenElement)

  useEffect(() => {
    function onFsChange() { setIsFullscreen(!!document.fullscreenElement) }
    document.addEventListener('fullscreenchange', onFsChange)
    return () => document.removeEventListener('fullscreenchange', onFsChange)
  }, [])

  function toggleFullscreen() {
    if (document.fullscreenElement) {
      document.exitFullscreen().catch(() => {})
    } else {
      document.documentElement.requestFullscreen().catch(() => {})
    }
  }

  return (
    <div
      style={{
        ...styles.controlsOverlay,
        opacity: visible ? 1 : 0,
        pointerEvents: visible ? 'auto' : 'none',
      }}
      aria-hidden={!visible}
    >
      <button
        style={styles.controlBtn}
        onClick={() => window.location.reload()}
        aria-label="Refresh page"
        title="Refresh"
      >
        <IconRefresh size={20} />
      </button>
      <button
        style={styles.controlBtn}
        onClick={toggleFullscreen}
        aria-label={isFullscreen ? 'Exit fullscreen' : 'Enter fullscreen'}
        title={isFullscreen ? 'Exit fullscreen' : 'Fullscreen'}
      >
        {isFullscreen ? <IconArrowsMinimize size={20} /> : <IconArrowsMaximize size={20} />}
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
  /* ---- Controls overlay (top-right, fade on mousemove) ---- */
  controlsOverlay: {
    position: 'fixed',
    top: 16,
    right: 16,
    zIndex: 30,
    display: 'flex',
    gap: 8,
    transition: 'opacity 0.4s ease',
  },
  controlBtn: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    width: 40,
    height: 40,
    borderRadius: 8,
    border: 'none',
    background: 'rgba(0,0,0,0.55)',
    backdropFilter: 'blur(6px)',
    color: 'rgba(255,255,255,0.85)',
    cursor: 'pointer',
  },
}
