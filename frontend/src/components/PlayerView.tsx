import { useEffect, useState } from 'react'
import { IconMusic, IconVolume } from '@tabler/icons-react'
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
              size={280}
              radius={12}
              style={{ boxShadow: '0 8px 32px rgba(0,0,0,0.5)' }}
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
    gap: 20,
    padding: '0 32px',
    textAlign: 'center',
    maxWidth: 400,
  },
  emptyIcon: {
    width: 280,
    height: 280,
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    background: 'rgba(255,255,255,0.04)',
    borderRadius: 12,
  },
  audioTitle: {
    fontSize: 22,
    fontWeight: 700,
    color: '#fff',
    lineHeight: 1.3,
  },
  audioArtist: {
    fontSize: 15,
    fontWeight: 400,
    color: 'rgba(255,255,255,0.55)',
    marginTop: -8,
  },
  audioAlbum: {
    fontSize: 13,
    fontWeight: 400,
    color: 'rgba(255,255,255,0.35)',
    marginTop: -4,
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
    padding: '40px 32px 28px',
    background: 'linear-gradient(transparent, rgba(0,0,0,0.75))',
    pointerEvents: 'none',
  },
  videoTitle: {
    fontSize: 20,
    fontWeight: 700,
    color: '#fff',
    textShadow: '0 1px 4px rgba(0,0,0,0.6)',
  },
  videoArtist: {
    fontSize: 14,
    color: 'rgba(255,255,255,0.7)',
    marginTop: 4,
    textShadow: '0 1px 4px rgba(0,0,0,0.6)',
  },
  videoAlbum: {
    fontSize: 12,
    color: 'rgba(255,255,255,0.5)',
    marginTop: 2,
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
}
