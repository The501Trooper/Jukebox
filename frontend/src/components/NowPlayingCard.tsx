import { useEffect, useRef, useState } from 'react'
import { SkipForwardIcon, PlayIcon, PauseIcon, TvIcon, FlagIcon, LockIcon } from 'lucide-react'
import { usePlayerStore, hlsRef, videoElRef } from '../store/playerStore'
import { useQueueStore } from '../store/queueStore'
import { useAuthStore } from '../store/authStore'
import { useUiStore } from '../store/uiStore'
import { usePlayerName } from '../store/configStore'
import { useIsNarrow } from '../hooks/useMediaQuery'
import { skip, pause, resume, setVolume as apiSetVolume, reportIssue } from '../api/client'
import { canEditQueue } from '../api/enqueueWithFeedback'
import { Button } from './ui/Button'
import { Kicker } from './ui/Kicker'
import CoverArt from './CoverArt'
import VideoPreview from './VideoPreview'
import { useVideoPreviewEnabled } from '../hooks/useVideoPreviewEnabled'

function fmtTime(s: number) {
  const m = Math.floor(s / 60)
  const sec = Math.floor(s % 60)
  return `${m}:${sec.toString().padStart(2, '0')}`
}

const REPORT_CONFIRM_MS = 4000

/**
 * Top of the Queue column: what's on the Player right now, plus transport
 * controls (Advanced/Admin/Kiosk). Progress is display-only, from server ticks.
 */
export default function NowPlayingCard() {
  const { nowPlaying, status, position, duration, volume, setStatus, setVolume } = usePlayerStore()
  const queueItems = useQueueStore((s) => s.items)
  const { user } = useAuthStore()
  const { showToast, setLoginOpen } = useUiStore()
  const playerName = usePlayerName()
  const narrow = useIsNarrow()
  const [showVolume, setShowVolume] = useState(false)
  const [reportConfirm, setReportConfirm] = useState(false)
  const reportConfirmTimeout = useRef<ReturnType<typeof setTimeout> | null>(null)

  // Only admin and advanced roles (incl. the kiosk) can control playback
  const canControl = canEditQueue(user?.role)
  // Any logged-in user (basic/advanced/admin/kiosk) can report a problem file; guests cannot
  const canReport = !!user

  useEffect(() => {
    return () => {
      if (reportConfirmTimeout.current) clearTimeout(reportConfirmTimeout.current)
    }
  }, [])

  const addedBy = nowPlaying
    ? queueItems.find((i) => i.status === 'playing' && i.media_id === nowPlaying.media_id)?.added_by
    : null

  async function handlePlayPause() {
    try {
      if (status === 'playing') {
        setStatus('paused')
        await pause()
        showToast('Paused. The room goes quiet in about 2 s')
      } else {
        setStatus('playing')
        await resume()
        showToast(`Resuming on the ${playerName}`)
      }
    } catch { /* ignore */ }
  }

  async function handleSkip() {
    const next = queueItems.find((i) => i.status === 'pending')
    try {
      await skip()
      showToast(next ? `Skipped. ${next.title} is next on the ${playerName}` : 'Skipped. The queue is empty')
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
      reportConfirmTimeout.current = setTimeout(() => setReportConfirm(false), REPORT_CONFIRM_MS)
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

  const progress = duration > 0 ? Math.min(100, (position / duration) * 100) : 0
  const kicker = nowPlaying
    ? [status === 'paused' ? 'Paused' : 'Now playing', addedBy && `Added by ${addedBy}`].filter(Boolean).join(' · ')
    : 'Nothing playing'
  const sub = nowPlaying
    ? [nowPlaying.artist_name, nowPlaying.album_title].filter(Boolean).join(' · ')
    : 'Add something from the library'
  const coverSize = narrow ? 84 : 132
  // Videos show muted in place of the cover (per-user setting; admin decides for the kiosk)
  const videoPreview = useVideoPreviewEnabled()
  const [previewFailedFor, setPreviewFailedFor] = useState<number | null>(null)
  const showVideo = videoPreview && nowPlaying?.type === 'video' && previewFailedFor !== nowPlaying.media_id

  const actions = (
    <>
      {(canControl || canReport) && (
        <div style={st.controls}>
          {canControl && (
            <>
              <Button
                variant="primary"
                size="lg"
                disabled={!nowPlaying}
                onClick={handlePlayPause}
                style={{ minWidth: 104 }}
              >
                {status === 'playing'
                  ? <><PauseIcon size={18} aria-hidden="true" />Pause</>
                  : <><PlayIcon size={18} aria-hidden="true" />Resume</>}
              </Button>
              <Button size="lg" disabled={!nowPlaying} onClick={handleSkip} aria-label="Skip forward">
                <SkipForwardIcon size={18} aria-hidden="true" />Skip
              </Button>
              <Button
                size="lg"
                aria-expanded={showVolume}
                aria-label={`Speaker volume, ${volume} percent`}
                onClick={() => setShowVolume(!showVolume)}
              >
                <TvIcon size={17} aria-hidden="true" />Speaker {volume}%
              </Button>
            </>
          )}
          {canReport && (
            <Button
              variant={reportConfirm ? 'danger' : 'ghost'}
              size="lg"
              disabled={!nowPlaying}
              onClick={handleReportIssue}
              aria-label={reportConfirm ? 'Confirm report problem' : 'Report problem with this file'}
              title={reportConfirm ? 'Click again to confirm' : 'Report problem with this file'}
              style={reportConfirm ? undefined : { color: 'var(--color-neutral-700)' }}
            >
              <FlagIcon size={16} aria-hidden="true" />
              {reportConfirm ? 'Report?' : narrow ? null : 'Report'}
            </Button>
          )}
        </div>
      )}

      {canControl && showVolume && (
        <div style={st.volumeRow}>
          <TvIcon size={16} aria-hidden="true" />
          <span>{playerName}</span>
          <input
            type="range"
            min={0}
            max={100}
            value={volume}
            onChange={handleVolume}
            aria-label="Volume level"
            style={{ flex: 1, minWidth: 80, accentColor: 'var(--color-accent)' }}
          />
          <b style={{ minWidth: 38, textAlign: 'right', color: 'var(--color-text)' }}>{volume}%</b>
        </div>
      )}

      {!canControl && (
        <div style={st.lockLine}>
          <LockIcon size={14} aria-hidden="true" />
          <span>Pause and skip need an Advanced account.</span>
          {!user && (
            <Button variant="ghost" onClick={() => setLoginOpen(true)} style={st.inlineBtn}>
              Sign in
            </Button>
          )}
        </div>
      )}
    </>
  )

  return (
    <div style={{ ...st.card, margin: narrow ? 12 : 18, alignItems: narrow ? 'flex-start' : 'flex-end' }} data-testid="now-playing-bar">
      {showVideo ? (
        <VideoPreview
          key={nowPlaying!.media_id}
          size={coverSize}
          radius="var(--radius-sm)"
          style={st.cover}
          onUnavailable={() => setPreviewFailedFor(nowPlaying!.media_id)}
        />
      ) : (
        <CoverArt
          url={nowPlaying?.cover_url ?? '/api/config/default-cover'}
          type={nowPlaying?.type}
          size={coverSize}
          radius="var(--radius-sm)"
          style={st.cover}
        />
      )}

      {/* Narrower basis on phones keeps the 84px cover beside the text instead of wrapping above it */}
      <div style={{ ...st.body, flexBasis: narrow ? 180 : 220 }}>
        <Kicker>{kicker}</Kicker>
        <div style={{ ...st.title, fontSize: narrow ? 28 : 38 }} data-testid="now-playing-title">
          {nowPlaying?.title ?? 'Silence'}
        </div>
        {sub && <div style={st.sub}>{sub}</div>}

        {nowPlaying && (
          <>
            <div style={st.progressRow}>
              <span style={st.time}>{fmtTime(position)}</span>
              <div
                style={st.progressTrack}
                role="progressbar"
                aria-label="Playback progress"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={Math.round(progress)}
              >
                <div style={{ ...st.progressFill, width: `${progress}%` }} />
              </div>
              <span style={{ ...st.time, textAlign: 'right' }}>{fmtTime(duration || nowPlaying.duration_seconds || 0)}</span>
            </div>
            <div style={st.status}>On the {playerName} · speakers about 2 s behind</div>
          </>
        )}

        {!narrow && actions}
      </div>
      {/* Phones: cover + info side by side, actions on their own full-width row */}
      {narrow && <div style={st.actionsRow}>{actions}</div>}
    </div>
  )
}

const st: Record<string, React.CSSProperties> = {
  card: {
    padding: 12,
    display: 'flex',
    gap: 14,
    alignItems: 'flex-end',
    flexWrap: 'wrap',
    flexShrink: 0,
    border: '1px solid var(--color-divider)',
    borderRadius: 'var(--radius-md)',
  },
  cover: {
    border: '1px solid var(--color-divider)',
    background: 'var(--color-accent-100)',
    color: 'var(--color-accent)',
  },
  body: { flex: '1 1 220px', minWidth: 0, display: 'flex', flexDirection: 'column', gap: 4 },
  title: {
    fontFamily: 'var(--font-heading)',
    fontWeight: 600,
    lineHeight: 1,
    overflowWrap: 'anywhere',
  },
  sub: { fontSize: 16, color: 'var(--color-neutral-700)' },
  progressRow: { display: 'flex', alignItems: 'center', gap: 10, marginTop: 8, fontSize: 13.5, color: 'var(--color-neutral-600)' },
  time: { minWidth: 30 },
  progressTrack: { flex: 1, height: 3, background: 'var(--color-divider)', position: 'relative' },
  progressFill: { position: 'absolute', left: 0, top: 0, bottom: 0, background: 'var(--color-accent)', transition: 'width 1s linear' },
  status: { fontSize: 13.5, color: 'var(--color-neutral-600)' },
  controls: { display: 'flex', gap: 8, marginTop: 8, flexWrap: 'wrap' },
  volumeRow: { display: 'flex', alignItems: 'center', gap: 10, marginTop: 6, fontSize: 14, color: 'var(--color-neutral-700)' },
  actionsRow: { flexBasis: '100%', display: 'flex', flexDirection: 'column', gap: 4, marginTop: -8 },
  lockLine: { display: 'flex', alignItems: 'center', gap: 8, marginTop: 10, fontSize: 14, color: 'var(--color-neutral-700)', flexWrap: 'wrap' },
  inlineBtn: { minHeight: 0, padding: '2px 4px', fontFamily: 'var(--font-body)', fontSize: 14 },
}
