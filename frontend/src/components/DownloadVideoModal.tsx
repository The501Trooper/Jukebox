import { useEffect, useRef, useState } from 'react'
import { DownloadIcon, CheckIcon, CircleAlertIcon } from 'lucide-react'
import { useUiStore } from '../store/uiStore'
import { startDownload } from '../api/client'
import { Dialog } from './ui/Dialog'
import { Button } from './ui/Button'
import { SegmentedControl } from './ui/SegmentedControl'

type Step = 'url' | 'meta' | 'loading' | 'success' | 'error'
type Mode = 'video' | 'audio'

const YT_HOST_RE = /^(www\.|music\.|m\.)?youtube\.com$|^youtu\.be$/
const YT_ID_RE = /^[A-Za-z0-9_-]{11}$/
const ALBUM_LIST_PREFIX = 'OLAK5uy_'
const ALBUM_BROWSE_PREFIX = 'MPREb_'
const YT_LIST_ID_RE = /^[A-Za-z0-9_-]+$/
const ONLY_YOUTUBE_ERROR = 'Only YouTube and YouTube Music links are supported.'

function sanitizeYouTubeUrl(raw: string, mode: Mode): { url: string; error?: string } {
  const trimmed = raw.trim()
  // Audio mode mirrors the backend: scheme-less input is treated as https, and
  // anything that isn't a YouTube host is rejected rather than passed through.
  const input = mode === 'audio' && !trimmed.includes('://') ? `https://${trimmed}` : trimmed
  let parsed: URL
  try {
    parsed = new URL(input)
  } catch {
    if (mode === 'audio') return { url: raw, error: ONLY_YOUTUBE_ERROR }
    return { url: raw }  // not a URL at all — let the backend handle it
  }

  if (!YT_HOST_RE.test(parsed.hostname)) {
    if (mode === 'audio') return { url: raw, error: ONLY_YOUTUBE_ERROR }
    return { url: raw }  // not YouTube — pass through
  }

  let videoId: string | null = null

  const vParam = parsed.searchParams.get('v')
  if (vParam) {
    videoId = vParam
  } else if (parsed.hostname === 'youtu.be') {
    videoId = parsed.pathname.slice(1).split('/')[0]
  } else {
    const segments = parsed.pathname.split('/').filter(Boolean)
    if (['shorts', 'live', 'embed'].includes(segments[0]) && segments[1]) {
      videoId = segments[1]
    }
  }

  if (!videoId) {
    if (mode === 'audio') {
      const listId = parsed.searchParams.get('list') ?? ''
      if (listId.startsWith(ALBUM_LIST_PREFIX) && YT_LIST_ID_RE.test(listId)) {
        return { url: `https://music.youtube.com/playlist?list=${listId}` }
      }
      const segments = parsed.pathname.split('/').filter(Boolean)
      if (segments[0] === 'browse' && segments[1]?.startsWith(ALBUM_BROWSE_PREFIX) && YT_LIST_ID_RE.test(segments[1])) {
        return { url: `https://music.youtube.com/browse/${segments[1]}` }
      }
      return {
        url: raw,
        error: "Playlists aren't supported. Paste a single track or a YouTube Music album link.",
      }
    }
    return {
      url: raw,
      error: 'This looks like a playlist URL. Paste a single video URL instead.',
    }
  }

  if (!YT_ID_RE.test(videoId)) {
    return {
      url: raw,
      error: 'Could not extract a valid YouTube video ID from this URL.',
    }
  }

  return { url: `https://www.youtube.com/watch?v=${videoId}` }
}

export default function DownloadVideoModal() {
  const { setDownloadVideoOpen, ytdlpResult, setYtdlpResult } = useUiStore()
  const [step, setStep] = useState<Step>('url')
  const [mode, setMode] = useState<Mode>('video')
  const [rawUrl, setRawUrl] = useState('')
  const sanitized = sanitizeYouTubeUrl(rawUrl, mode)
  const urlError = rawUrl.trim() ? sanitized.error ?? '' : ''
  const urlReady = !!rawUrl.trim() && !urlError
  const [artist, setArtist] = useState('')
  const [title, setTitle] = useState('')
  const [errorMsg, setErrorMsg] = useState('')
  const urlInputRef = useRef<HTMLInputElement>(null)
  const artistInputRef = useRef<HTMLInputElement>(null)

  function close() {
    setDownloadVideoOpen(false)
    setYtdlpResult(null)
    // Reset state for next open
    setTimeout(() => {
      setStep('url')
      setMode('video')
      setRawUrl('')
      setArtist('')
      setTitle('')
      setErrorMsg('')
    }, 200)
  }

  // Focus appropriate input when step changes
  useEffect(() => {
    if (step === 'url') urlInputRef.current?.focus()
    if (step === 'meta') artistInputRef.current?.focus()
  }, [step])

  // React to WebSocket result while in loading state
  useEffect(() => {
    if (step !== 'loading' || ytdlpResult === null) return
    if (ytdlpResult.status === 'success') {
      setStep('success')
      if (ytdlpResult.errors?.length) return
      // Auto-close after 2.5 s
      const t = setTimeout(close, 2500)
      return () => clearTimeout(t)
    } else {
      setErrorMsg(ytdlpResult.message ?? 'Download failed.')
      setStep('error')
    }
  }, [ytdlpResult, step]) // eslint-disable-line react-hooks/exhaustive-deps

  async function handleDownload() {
    setStep('loading')
    setYtdlpResult(null)
    try {
      await startDownload(
        mode === 'audio'
          ? { url: sanitized.url.trim(), mode }
          : { url: sanitized.url.trim(), mode, artist: artist.trim(), title: title.trim() },
      )
      // Result arrives via WebSocket ytdlp_complete event → useEffect above handles it
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to start download.'
      setErrorMsg(msg)
      setStep('error')
    }
  }

  function handleUrlSubmit() {
    if (!urlReady) return
    if (mode === 'audio') handleDownload()
    else setStep('meta')
  }

  const footer =
    step === 'url' ? (
      <>
        <Button onClick={close}>Cancel</Button>
        <Button variant="primary" disabled={!urlReady} onClick={handleUrlSubmit}>
          {mode === 'audio' ? 'Download' : 'Next →'}
        </Button>
      </>
    ) : step === 'meta' ? (
      <>
        <Button onClick={() => setStep('url')}>← Back</Button>
        <Button variant="primary" disabled={!artist.trim() || !title.trim()} onClick={handleDownload}>
          Download
        </Button>
      </>
    ) : step === 'error' ? (
      <>
        <Button onClick={close}>Close</Button>
        <Button variant="primary" onClick={() => { setStep('url'); setYtdlpResult(null) }}>Try Again</Button>
      </>
    ) : undefined

  return (
    <Dialog
      ariaLabel="Download from YouTube"
      onClose={close}
      maxWidth={420}
      footer={footer}
      title={
        <span style={styles.headerTitle}>
          <DownloadIcon size={18} aria-hidden="true" style={{ color: 'var(--color-accent-700)' }} />
          Download from YouTube
        </span>
      }
    >
      {/* Step 1: URL */}
      {step === 'url' && (
        <div style={styles.body}>
          <div style={{ marginBottom: 14 }}>
            <SegmentedControl
              aria-label="Download type"
              value={mode}
              onChange={setMode}
              options={[{ value: 'video', label: 'Video' }, { value: 'audio', label: 'Audio' }]}
            />
          </div>
          <label style={styles.label} htmlFor="yt-url">YouTube URL</label>
          <input
            id="yt-url"
            ref={urlInputRef}
            type="url"
            value={rawUrl}
            onChange={(e) => setRawUrl(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') handleUrlSubmit() }}
            placeholder={mode === 'audio'
              ? 'Track or YouTube Music album URL'
              : 'https://www.youtube.com/watch?v=...'}
            style={styles.input}
          />
          {urlError && (
            <div style={{ fontSize: 12, color: 'var(--color-danger)', marginTop: 6 }}>
              {urlError}
            </div>
          )}
          {mode === 'audio' && (
            <div style={{ fontSize: 12, color: 'var(--color-neutral-700)', marginTop: 6 }}>
              Artist, album, and track info are filled in automatically.
            </div>
          )}
        </div>
      )}

      {/* Step 2: Metadata */}
      {step === 'meta' && (
        <div style={styles.body}>
          <label style={styles.label} htmlFor="yt-artist">Artist</label>
          <input
            id="yt-artist"
            ref={artistInputRef}
            type="text"
            value={artist}
            onChange={(e) => setArtist(e.target.value)}
            placeholder="Artist name"
            style={{ ...styles.input, marginBottom: 12 }}
          />
          <label style={styles.label} htmlFor="yt-title">Title</label>
          <input
            id="yt-title"
            type="text"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && artist.trim() && title.trim()) handleDownload()
            }}
            placeholder="Song / video title"
            style={styles.input}
          />
        </div>
      )}

      {/* Step 3: Loading */}
      {step === 'loading' && (
        <div style={styles.centeredBody}>
          <div style={styles.spinner} />
          <div style={styles.statusText}>Downloading…</div>
          <div style={styles.statusSub}>This may take a minute. You can close this dialog — the download will continue in the background.</div>
          <Button onClick={close} style={{ marginTop: 16 }}>Close</Button>
        </div>
      )}

      {/* Step 4: Success */}
      {step === 'success' && (
        <div style={styles.centeredBody}>
          <CheckIcon size={32} style={{ color: 'var(--color-accent-700)', marginBottom: 8 }} aria-hidden="true" />
          <div style={styles.statusText}>
            {ytdlpResult?.mode === 'audio' && !ytdlpResult.added ? 'Already in library' : 'Added to library!'}
          </div>
          <div style={styles.statusSub}>
            {ytdlpResult?.mode === 'audio'
              ? [
                  `${ytdlpResult.added ?? 0} track${ytdlpResult.added === 1 ? '' : 's'} added`
                    + (ytdlpResult.album ? ` — ${ytdlpResult.album}` : ''),
                  ytdlpResult.skipped ? `${ytdlpResult.skipped} already existed` : null,
                  ytdlpResult.errors?.length ? `${ytdlpResult.errors.length} failed` : null,
                ].filter(Boolean).join(' · ')
              : ytdlpResult?.artist && ytdlpResult?.title
                ? `${ytdlpResult.artist} — ${ytdlpResult.title}`
                : 'The video is now available in the library.'}
          </div>
          {!!ytdlpResult?.errors?.length && (
            <div style={{ ...styles.statusSub, ...styles.detailBox, maxHeight: 90 }}>
              {ytdlpResult.errors.map((e, i) => <div key={i}>{e}</div>)}
            </div>
          )}
        </div>
      )}

      {/* Step 5: Error */}
      {step === 'error' && (
        <div style={styles.centeredBody}>
          <CircleAlertIcon size={32} style={{ color: 'var(--color-danger)', marginBottom: 8 }} aria-hidden="true" />
          <div style={{ ...styles.statusText, color: 'var(--color-danger)' }}>Download failed</div>
          <div style={{ ...styles.statusSub, ...styles.detailBox, maxHeight: 120 }}>
            {errorMsg}
          </div>
        </div>
      )}
    </Dialog>
  )
}

const styles: Record<string, React.CSSProperties> = {
  headerTitle: { display: 'flex', alignItems: 'center', gap: 8 },
  body: { display: 'flex', flexDirection: 'column' },
  centeredBody: {
    padding: '8px 0',
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'center',
    textAlign: 'center',
  },
  label: {
    font: '600 11px var(--font-heading)',
    textTransform: 'uppercase',
    letterSpacing: '0.14em',
    color: 'var(--color-neutral-700)',
    marginBottom: 6,
  },
  input: {
    background: 'var(--color-surface)',
    border: '1px solid var(--color-divider)',
    borderRadius: 'var(--radius-sm)',
    minHeight: 40,
    padding: '6px 10px',
    fontSize: 14,
    color: 'var(--color-text)',
    fontFamily: 'inherit',
    width: '100%',
    boxSizing: 'border-box',
  },
  statusText: { font: '600 20px var(--font-heading)', marginBottom: 6 },
  statusSub: { fontSize: 12.5, color: 'var(--color-neutral-700)', lineHeight: 1.5 },
  detailBox: {
    overflowY: 'auto',
    textAlign: 'left',
    background: 'var(--color-surface)',
    padding: '8px 10px',
    borderRadius: 'var(--radius-sm)',
    marginTop: 8,
    alignSelf: 'stretch',
  },
  spinner: {
    width: 28,
    height: 28,
    border: '3px solid var(--color-divider)',
    borderTopColor: 'var(--color-accent)',
    borderRadius: '50%',
    animation: 'spin 0.7s linear infinite',
    marginBottom: 12,
  },
}
