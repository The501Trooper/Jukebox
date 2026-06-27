import { useEffect, useRef, useState } from 'react'
import { IconX, IconDownload, IconCheck, IconAlertCircle } from '@tabler/icons-react'
import { useUiStore } from '../store/uiStore'
import { downloadVideo } from '../api/client'

type Step = 'url' | 'meta' | 'loading' | 'success' | 'error'

const YT_HOST_RE = /^(www\.|music\.)?youtube\.com$|^youtu\.be$/
const YT_ID_RE = /^[A-Za-z0-9_-]{11}$/

function sanitizeYouTubeUrl(raw: string): { url: string; error?: string } {
  let parsed: URL
  try {
    parsed = new URL(raw.trim())
  } catch {
    return { url: raw }  // not a URL at all — let the backend handle it
  }

  if (!YT_HOST_RE.test(parsed.hostname)) {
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
  const [url, setUrl] = useState('')
  const [urlError, setUrlError] = useState('')
  const [artist, setArtist] = useState('')
  const [title, setTitle] = useState('')
  const [errorMsg, setErrorMsg] = useState('')
  const urlInputRef = useRef<HTMLInputElement>(null)
  const artistInputRef = useRef<HTMLInputElement>(null)

  function handleUrlChange(e: React.ChangeEvent<HTMLInputElement>) {
    const raw = e.target.value
    const { url: cleaned, error } = sanitizeYouTubeUrl(raw)
    setUrl(cleaned)
    setUrlError(error ?? '')
  }

  function close() {
    setDownloadVideoOpen(false)
    setYtdlpResult(null)
    // Reset state for next open
    setTimeout(() => {
      setStep('url')
      setUrl('')
      setUrlError('')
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

  // Escape key to close
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') close()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  // React to WebSocket result while in loading state
  useEffect(() => {
    if (step !== 'loading' || ytdlpResult === null) return
    if (ytdlpResult.status === 'success') {
      setStep('success')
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
      await downloadVideo(url.trim(), artist.trim(), title.trim())
      // Result arrives via WebSocket ytdlp_complete event → useEffect above handles it
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to start download.'
      setErrorMsg(msg)
      setStep('error')
    }
  }

  return (
    <div
      style={styles.overlay}
      onMouseDown={(e) => { if (e.target === e.currentTarget) close() }}
    >
      <div style={styles.card}>
        {/* Header */}
        <div style={styles.header}>
          <span style={styles.headerTitle}>
            <IconDownload size={14} aria-hidden="true" style={{ marginRight: 6 }} />
            Download Music Video
          </span>
          <button style={styles.closeBtn} onClick={close} aria-label="Close">
            <IconX size={14} aria-hidden="true" />
          </button>
        </div>

        {/* Step 1: URL */}
        {step === 'url' && (
          <>
            <div style={styles.body}>
              <label style={styles.label} htmlFor="yt-url">YouTube URL</label>
              <input
                id="yt-url"
                ref={urlInputRef}
                type="url"
                value={url}
                onChange={handleUrlChange}
                onKeyDown={(e) => { if (e.key === 'Enter' && url.trim() && !urlError) setStep('meta') }}
                placeholder="https://www.youtube.com/watch?v=..."
                style={styles.input}
              />
              {urlError && (
                <div style={{ fontSize: 11, color: 'var(--text-danger)', marginTop: 6 }}>
                  {urlError}
                </div>
              )}
            </div>
            <div style={styles.footer}>
              <button style={styles.secondaryBtn} onClick={close}>Cancel</button>
              <button
                style={{ ...styles.primaryBtn, opacity: url.trim() && !urlError ? 1 : 0.4 }}
                disabled={!url.trim() || !!urlError}
                onClick={() => setStep('meta')}
              >
                Next →
              </button>
            </div>
          </>
        )}

        {/* Step 2: Metadata */}
        {step === 'meta' && (
          <>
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
            <div style={styles.footer}>
              <button style={styles.secondaryBtn} onClick={() => setStep('url')}>← Back</button>
              <button
                style={{ ...styles.primaryBtn, opacity: artist.trim() && title.trim() ? 1 : 0.4 }}
                disabled={!artist.trim() || !title.trim()}
                onClick={handleDownload}
              >
                Download
              </button>
            </div>
          </>
        )}

        {/* Step 3: Loading */}
        {step === 'loading' && (
          <div style={styles.centeredBody}>
            <div style={styles.spinner} />
            <div style={styles.statusText}>Downloading…</div>
            <div style={styles.statusSub}>This may take a minute. You can close this dialog — the download will continue in the background.</div>
            <button style={{ ...styles.secondaryBtn, marginTop: 16 }} onClick={close}>Close</button>
          </div>
        )}

        {/* Step 4: Success */}
        {step === 'success' && (
          <div style={styles.centeredBody}>
            <IconCheck size={32} style={{ color: 'var(--text-primary)', marginBottom: 8 }} aria-hidden="true" />
            <div style={styles.statusText}>Added to library!</div>
            <div style={styles.statusSub}>
              {ytdlpResult?.artist && ytdlpResult?.title
                ? `${ytdlpResult.artist} — ${ytdlpResult.title}`
                : 'The video is now available in the library.'}
            </div>
          </div>
        )}

        {/* Step 5: Error */}
        {step === 'error' && (
          <>
            <div style={styles.centeredBody}>
              <IconAlertCircle size={32} style={{ color: 'var(--text-danger)', marginBottom: 8 }} aria-hidden="true" />
              <div style={{ ...styles.statusText, color: 'var(--text-danger)' }}>Download failed</div>
              <div style={{ ...styles.statusSub, maxHeight: 120, overflowY: 'auto', textAlign: 'left', background: 'var(--bg-secondary)', padding: '8px 10px', borderRadius: 6, marginTop: 8 }}>
                {errorMsg}
              </div>
            </div>
            <div style={styles.footer}>
              <button style={styles.secondaryBtn} onClick={close}>Close</button>
              <button style={styles.primaryBtn} onClick={() => { setStep('url'); setYtdlpResult(null) }}>Try Again</button>
            </div>
          </>
        )}
      </div>
    </div>
  )
}

const styles: Record<string, React.CSSProperties> = {
  overlay: {
    position: 'fixed',
    inset: 0,
    background: 'rgba(0,0,0,0.4)',
    zIndex: 100,
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
  },
  card: {
    background: 'var(--bg-primary)',
    border: '0.5px solid var(--border-tertiary)',
    borderRadius: 'var(--radius-lg)',
    width: 380,
    maxWidth: 'calc(100vw - 32px)',
    display: 'flex',
    flexDirection: 'column',
    boxShadow: '0 8px 32px rgba(0,0,0,0.18)',
  },
  header: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    padding: '14px 16px 12px',
    borderBottom: '0.5px solid var(--border-tertiary)',
    flexShrink: 0,
  },
  headerTitle: {
    fontSize: 13,
    fontWeight: 600,
    display: 'flex',
    alignItems: 'center',
  },
  closeBtn: {
    background: 'transparent',
    border: 'none',
    cursor: 'pointer',
    color: 'var(--text-secondary)',
    display: 'flex',
    alignItems: 'center',
    padding: 4,
    borderRadius: 4,
  },
  body: {
    padding: '16px 16px 8px',
    display: 'flex',
    flexDirection: 'column',
  },
  centeredBody: {
    padding: '24px 20px',
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'center',
    textAlign: 'center',
  },
  label: {
    fontSize: 11,
    fontWeight: 600,
    textTransform: 'uppercase' as const,
    letterSpacing: '0.5px',
    color: 'var(--text-secondary)',
    marginBottom: 6,
  },
  input: {
    background: 'var(--bg-secondary)',
    border: '0.5px solid var(--border-secondary)',
    borderRadius: 'var(--radius-md)',
    padding: '7px 10px',
    fontSize: 13,
    color: 'var(--text-primary)',
    fontFamily: 'inherit',
    outline: 'none',
    width: '100%',
    boxSizing: 'border-box' as const,
  },
  footer: {
    display: 'flex',
    justifyContent: 'flex-end',
    gap: 8,
    padding: '12px 16px 14px',
    borderTop: '0.5px solid var(--border-tertiary)',
    flexShrink: 0,
  },
  primaryBtn: {
    background: 'var(--text-primary)',
    color: 'var(--bg-primary)',
    border: 'none',
    borderRadius: 6,
    padding: '6px 14px',
    fontSize: 13,
    fontWeight: 600,
    cursor: 'pointer',
    fontFamily: 'inherit',
  },
  secondaryBtn: {
    background: 'transparent',
    color: 'var(--text-secondary)',
    border: '0.5px solid var(--border-secondary)',
    borderRadius: 6,
    padding: '6px 14px',
    fontSize: 13,
    cursor: 'pointer',
    fontFamily: 'inherit',
  },
  statusText: {
    fontSize: 15,
    fontWeight: 600,
    marginBottom: 6,
  },
  statusSub: {
    fontSize: 12,
    color: 'var(--text-secondary)',
    lineHeight: 1.5,
  },
  spinner: {
    width: 28,
    height: 28,
    border: '3px solid var(--bg-tertiary)',
    borderTopColor: 'var(--text-primary)',
    borderRadius: '50%',
    animation: 'spin 0.7s linear infinite',
    marginBottom: 12,
  },
}
