import { useEffect, useRef, useState } from 'react'
import {
  IconPlayerSkipForward,
  IconPlayerPlay,
  IconPlayerPause,
  IconVolume,
  IconAlertTriangle,
} from '@tabler/icons-react'
import { usePlayerStore, hlsRef, videoElRef } from '../store/playerStore'
import { useAuthStore } from '../store/authStore'
import { useUiStore } from '../store/uiStore'
import { skip, pause, resume, setVolume as apiSetVolume, reportIssue } from '../api/client'
import CoverArt from './CoverArt'

function fmtTime(s: number) {
  const m = Math.floor(s / 60)
  const sec = Math.floor(s % 60)
  return `${m}:${sec.toString().padStart(2, '0')}`
}

export default function NowPlayingBar() {
  const { nowPlaying, status, position, duration, volume, setStatus, setVolume } = usePlayerStore()
  const { user } = useAuthStore()
  const { showToast } = useUiStore()
  const [showVolume, setShowVolume] = useState(false)
  const [reportConfirm, setReportConfirm] = useState(false)
  const reportConfirmTimeout = useRef<ReturnType<typeof setTimeout> | null>(null)

  // Only admin and advanced roles can control playback
  const canControl = user?.role === 'admin' || user?.role === 'advanced'
  // Any logged-in user (basic/advanced/admin/kiosk) can report a problem file; guests cannot
  const canReport = !!user

  useEffect(() => {
    return () => {
      if (reportConfirmTimeout.current) clearTimeout(reportConfirmTimeout.current)
    }
  }, [])

  async function handlePlayPause() {
    try {
      if (status === 'playing') {
        setStatus('paused')
        await pause()
      } else {
        setStatus('playing')
        await resume()
      }
    } catch { /* ignore */ }
  }

  async function handleSkip() {
    try {
      await skip()
      // Reload the HLS source entirely to flush all SourceBuffer state.
      // stopLoad+seek alone doesn't clear decoded audio frames already queued
      // in the <video> element — loadSource() destroys and rebuilds from scratch,
      // then startLoad(-1) jumps straight to the live edge of the new track.
      const hls = hlsRef.current as { loadSource(src: string): void; startLoad(pos?: number): void } | null
      if (hls) {
        // Small delay so the new FFmpeg process has written its first segment.
        setTimeout(() => {
          hls.loadSource('/stream.m3u8')
          hls.startLoad(-1)
        }, 600)
      }
    } catch { /* ignore */ }
  }

  async function handleReportIssue() {
    if (!nowPlaying) return
    if (!reportConfirm) {
      setReportConfirm(true)
      reportConfirmTimeout.current = setTimeout(() => setReportConfirm(false), 4000)
      return
    }
    if (reportConfirmTimeout.current) clearTimeout(reportConfirmTimeout.current)
    setReportConfirm(false)
    try {
      await reportIssue(nowPlaying.media_id)
      showToast('Issue reported — skipping track')
    } catch {
      showToast('Failed to report issue', 'error')
    }
  }

  async function handleVolume(e: React.ChangeEvent<HTMLInputElement>) {
    const level = Number(e.target.value)
    setVolume(level)
    // Apply immediately to the local element — no buffer drain needed.
    if (videoElRef.current) videoElRef.current.volume = level / 100
    try { await apiSetVolume(level) } catch { /* ignore */ }
  }

  const progress = duration > 0 ? (position / duration) * 100 : 0

  return (
    <div style={styles.bar} data-testid="now-playing-bar">
      <div style={styles.row}>
        <div style={{ position: 'relative', flexShrink: 0 }}>
          <CoverArt
            url={nowPlaying?.cover_url ?? '/api/config/default-cover'}
            type={nowPlaying?.type}
            size={72}
            radius="var(--radius-md)"
            style={{ background: '#000' }}
          />
        </div>

        <div style={styles.info}>
          <div style={styles.title}>{nowPlaying?.title ?? 'Nothing playing'}</div>
          {nowPlaying && nowPlaying.artist_name && (
            <div style={styles.sub}>{nowPlaying.artist_name}</div>
          )}
          {nowPlaying && nowPlaying.album_title && (
            <div style={styles.album}>{nowPlaying.album_title}</div>
          )}
          {nowPlaying && !nowPlaying.artist_name && !nowPlaying.album_title && (
            <div style={styles.sub}>{fmtTime(duration)}</div>
          )}
        </div>

        {canControl && (
          <>
            <div style={styles.controls}>
              <button
                style={{ ...styles.ctrl, ...styles.ctrlPrimary, ...(nowPlaying ? {} : styles.ctrlPrimaryDisabled) }}
                aria-label={status === 'playing' ? 'Pause' : 'Play'}
                disabled={!nowPlaying}
                onClick={handlePlayPause}
              >
                {status === 'playing'
                  ? <IconPlayerPause size={18} aria-hidden="true" />
                  : <IconPlayerPlay size={18} aria-hidden="true" />
                }
              </button>
              <button style={{ ...styles.ctrl, ...(nowPlaying ? {} : styles.ctrlDisabled) }} aria-label="Skip forward" disabled={!nowPlaying} onClick={handleSkip}>
                <IconPlayerSkipForward size={18} aria-hidden="true" />
              </button>
            </div>

            <div style={{ position: 'relative', flexShrink: 0 }}>
              <button
                style={styles.ctrl}
                aria-label="Volume"
                onClick={() => setShowVolume(!showVolume)}
              >
                <IconVolume size={18} aria-hidden="true" />
              </button>
              {showVolume && (
                <div style={styles.volumePopover}>
                  <input
                    type="range"
                    min={0}
                    max={100}
                    value={volume}
                    onChange={handleVolume}
                    style={{ width: '100%', accentColor: 'var(--text-primary)' }}
                    aria-label="Volume level"
                  />
                  <div style={{ textAlign: 'center', fontSize: 11, color: 'var(--text-secondary)' }}>
                    {volume}%
                  </div>
                </div>
              )}
            </div>
          </>
        )}

      </div>

      <div style={styles.progressRow}>
        <span style={styles.time}>{fmtTime(position)}</span>
        <div style={styles.progressBar} aria-label="Playback progress">
          <div style={{ ...styles.progressFill, width: `${progress}%` }} />
        </div>
        <span style={styles.time}>{fmtTime(duration)}</span>
        {canReport && (
          <button
            style={{
              ...styles.ctrlSmall,
              ...(nowPlaying ? {} : styles.ctrlDisabled),
              ...(reportConfirm ? { color: 'var(--text-danger)' } : {}),
            }}
            aria-label={reportConfirm ? 'Confirm report problem' : 'Report problem with this file'}
            title={reportConfirm ? 'Click again to confirm' : 'Report problem with this file'}
            disabled={!nowPlaying}
            onClick={handleReportIssue}
          >
            <IconAlertTriangle size={14} aria-hidden="true" />
            {reportConfirm && <span style={{ fontSize: 11, marginLeft: 4 }}>Issue?</span>}
          </button>
        )}
      </div>
    </div>
  )
}

const styles: Record<string, React.CSSProperties> = {
  bar: {
    borderTop: '0.5px solid var(--border-tertiary)',
    padding: '10px 16px',
    flexShrink: 0,
    background: 'var(--bg-primary)',
  },
  row: { display: 'flex', alignItems: 'center', gap: 12 },
  info: { flex: 1, minWidth: 0 },
  title: { fontSize: 16, fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
  sub: { fontSize: 13, color: 'var(--text-secondary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
  album: { fontSize: 12, color: 'var(--text-tertiary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontStyle: 'italic' },
  controls: { display: 'flex', alignItems: 'center', gap: 2, flexShrink: 0 },
  ctrl: {
    background: 'transparent',
    border: 'none',
    padding: 6,
    borderRadius: 6,
    cursor: 'pointer',
    color: 'var(--text-primary)',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
  },
  ctrlSmall: {
    background: 'transparent',
    border: 'none',
    padding: 2,
    borderRadius: 4,
    cursor: 'pointer',
    color: 'var(--text-tertiary)',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
  ctrlPrimary: {
    background: 'var(--text-primary)',
    color: 'var(--bg-primary)',
    width: 36,
    height: 36,
    borderRadius: '50%',
    padding: 0,
  },
  ctrlDisabled: {
    opacity: 0.3,
    cursor: 'default',
  },
  ctrlPrimaryDisabled: {
    opacity: 0.3,
    cursor: 'default',
  },
  volumePopover: {
    position: 'absolute',
    bottom: 40,
    right: 0,
    background: 'var(--bg-primary)',
    border: '0.5px solid var(--border-tertiary)',
    borderRadius: 'var(--radius-md)',
    padding: '12px 16px',
    width: 160,
    zIndex: 10,
    boxShadow: '0 4px 12px rgba(0,0,0,0.12)',
  },
  progressRow: { display: 'flex', alignItems: 'center', gap: 10, marginTop: 8 },
  time: { fontSize: 11, color: 'var(--text-tertiary)', minWidth: 32 },
  progressBar: {
    flex: 1,
    height: 4,
    background: 'var(--bg-secondary)',
    borderRadius: 2,
    position: 'relative',
  },
  progressFill: {
    position: 'absolute',
    top: 0,
    left: 0,
    height: '100%',
    background: 'var(--text-primary)',
    borderRadius: 2,
    transition: 'width 1s linear',
  },
}
