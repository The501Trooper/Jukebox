import { useEffect, useRef, useState } from 'react'
import { IconX, IconDownload, IconCheck, IconAlertCircle } from '@tabler/icons-react'
import { useUiStore } from '../store/uiStore'
import { startDownload } from '../api/client'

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

  return (
    <div
      style={styles.overlay}
      onMouseDown={(e) => { if (e.target === e.currentTarget) close() }}
    >
      <div style={styles.card} role="dialog" aria-modal="true" aria-label="Download">
        {/* Header */}
        <div style={styles.header}>
          <span style={styles.headerTitle}>
            <IconDownload size={14} aria-hidden="true" style={{ marginRight: 6 }} />
            Download from YouTube
          </span>
          <button style={styles.closeBtn} onClick={close} aria-label="Close">
            <IconX size={14} aria-hidden="true" />
          </button>
        </div>

        {/* Step 1: URL */}
        {step === 'url' && (
          <>
            <div style={styles.body}>
              <div style={styles.modeToggle} role="group" aria-label="Download type">
                {(['video', 'audio'] as const).map((m) => (
                  <button
                    key={m}
                    type="button"
                    aria-pressed={mode === m}
                    onClick={() => setMode(m)}
                    style={{ ...styles.modeBtn, ...(mode === m ? styles.modeBtnActive : {}) }}
                  >
                    {m === 'video' ? 'Video' : 'Audio'}
                  </button>
                ))}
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
                <div style={{ fontSize: 11, color: 'var(--text-danger)', marginTop: 6 }}>
                  {urlError}
                </div>
              )}
              {mode === 'audio' && (
                <div style={{ fontSize: 11, color: 'var(--text-secondary)', marginTop: 6 }}>
                  Artist, album, and track info are filled in automatically.
                </div>
              )}
            </div>
            <div style={styles.footer}>
              <button style={styles.secondaryBtn} onClick={close}>Cancel</button>
              <button
                style={{ ...styles.primaryBtn, opacity: urlReady ? 1 : 0.4 }}
                disabled={!urlReady}
                onClick={handleUrlSubmit}
              >
                {mode === 'audio' ? 'Download' : 'Next →'}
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
              <div style={{ ...styles.statusSub, maxHeight: 90, overflowY: 'auto', textAlign: 'left', background: 'var(--bg-secondary)', padding: '8px 10px', borderRadius: 6, marginTop: 8 }}>
                {ytdlpResult.errors.map((e, i) => <div key={i}>{e}</div>)}
              </div>
            )}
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
  modeToggle: {
    display: 'flex',
    gap: 4,
    padding: 3,
    marginBottom: 14,
    background: 'var(--bg-secondary)',
    borderRadius: 'var(--radius-md)',
  },
  modeBtn: {
    flex: 1,
    background: 'transparent',
    border: 'none',
    borderRadius: 6,
    padding: '5px 0',
    fontSize: 12,
    fontWeight: 600,
    color: 'var(--text-secondary)',
    cursor: 'pointer',
    fontFamily: 'inherit',
  },
  modeBtnActive: {
    background: 'var(--bg-primary)',
    color: 'var(--text-primary)',
    boxShadow: '0 1px 2px rgba(0,0,0,0.12)',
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
