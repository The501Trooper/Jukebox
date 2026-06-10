import { useEffect, useState, useCallback } from 'react'
import { IconX, IconArrowLeft, IconSparkles } from '@tabler/icons-react'
import { useUiStore } from '../store/uiStore'
import { useAuthStore } from '../store/authStore'
import { useQueueStore } from '../store/queueStore'
import {
  apiGetSmartPlaylists, apiPreviewSmartPlaylist, apiEnqueueSmartPlaylist,
  type SmartPlaylist, type SmartPlaylistEntry, type SmartPlaylistMediaType,
} from '../api/smartplaylists'

const COUNT_OPTIONS = [5, 10, 15, 25, 50] as const
type Count = typeof COUNT_OPTIONS[number]

const TYPE_OPTIONS: { value: SmartPlaylistMediaType; label: string }[] = [
  { value: 'all', label: 'Both' },
  { value: 'audio', label: 'Audio' },
  { value: 'video', label: 'Video' },
]

// ---------------------------------------------------------------------------
// Toggle switch
// ---------------------------------------------------------------------------
function Toggle({ checked, onChange, label }: { checked: boolean; onChange: (v: boolean) => void; label: string }) {
  return (
    <label style={s.toggleLabel}>
      <span>{label}</span>
      <div
        style={{ ...s.track, background: checked ? 'var(--text-primary)' : 'var(--bg-tertiary)' }}
        onClick={() => onChange(!checked)}
        role="checkbox"
        aria-checked={checked}
        aria-label={label}
      >
        <div style={{ ...s.thumb, transform: checked ? 'translateX(16px)' : 'translateX(2px)', background: checked ? 'var(--bg-primary)' : 'var(--text-secondary)' }} />
      </div>
    </label>
  )
}

// ---------------------------------------------------------------------------
// Main modal
// ---------------------------------------------------------------------------
export default function SmartPlaylistModal() {
  const { setSmartPlaylistOpen, setLoginOpen } = useUiStore()
  const { user } = useAuthStore()
  const { refetch } = useQueueStore()

  const [playlists, setPlaylists] = useState<SmartPlaylist[]>([])
  const [selected, setSelected] = useState<SmartPlaylist | null>(null)
  const [count, setCount] = useState<Count>(10)
  const [mediaType, setMediaType] = useState<SmartPlaylistMediaType>('all')
  const [shuffle, setShuffle] = useState(false)
  const [preview, setPreview] = useState<SmartPlaylistEntry[]>([])
  const [loadingPreview, setLoadingPreview] = useState(false)
  const [enqueueing, setEnqueueing] = useState(false)
  const [doneMsg, setDoneMsg] = useState('')

  useEffect(() => {
    function handleEsc(e: KeyboardEvent) {
      if (e.key === 'Escape') setSmartPlaylistOpen(false)
    }
    document.addEventListener('keydown', handleEsc)
    apiGetSmartPlaylists().then(setPlaylists).catch(() => {})
    return () => document.removeEventListener('keydown', handleEsc)
  }, [setSmartPlaylistOpen])

  const loadPreview = useCallback(async (playlist: SmartPlaylist, n: Count, type: SmartPlaylistMediaType) => {
    if (!user) return
    setLoadingPreview(true)
    setPreview([])
    try {
      setPreview(await apiPreviewSmartPlaylist(playlist.id, n, type))
    } catch { /* silent */ }
    finally { setLoadingPreview(false) }
  }, [user])

  function selectPlaylist(pl: SmartPlaylist) {
    setSelected(pl)
    setDoneMsg('')
    loadPreview(pl, count, mediaType)
  }

  function handleCountChange(n: Count) {
    setCount(n)
    if (selected) loadPreview(selected, n, mediaType)
  }

  function handleMediaTypeChange(type: SmartPlaylistMediaType) {
    setMediaType(type)
    if (selected) loadPreview(selected, count, type)
  }

  async function handleEnqueue() {
    if (!selected || !user) return
    setEnqueueing(true)
    try {
      const result = await apiEnqueueSmartPlaylist(selected.id, count, shuffle, mediaType)
      await refetch()
      setDoneMsg(`Added ${result.enqueued} tracks to the queue.`)
      setTimeout(() => setSmartPlaylistOpen(false), 1200)
    } catch (e) {
      setDoneMsg(e instanceof Error ? e.message : 'Failed to enqueue')
    } finally {
      setEnqueueing(false)
    }
  }

  const isGuest = !user

  return (
    <div
      style={s.overlay}
      onMouseDown={(e) => { if (e.target === e.currentTarget) setSmartPlaylistOpen(false) }}
    >
      <div style={s.card} role="dialog" aria-modal="true" aria-label="Smart playlists">

        {/* Header */}
        <div style={s.header}>
          {selected ? (
            <button style={s.backBtn} onClick={() => { setSelected(null); setPreview([]) }} aria-label="Back">
              <IconArrowLeft size={16} />
            </button>
          ) : (
            <IconSparkles size={16} style={{ color: 'var(--text-secondary)', flexShrink: 0 }} aria-hidden="true" />
          )}
          <span style={s.title}>{selected ? selected.name : 'Smart Playlists'}</span>
          <button style={s.closeBtn} aria-label="Close" onClick={() => setSmartPlaylistOpen(false)}>
            <IconX size={18} />
          </button>
        </div>

        {/* Body */}
        <div style={s.body}>
          {/* Guest gate */}
          {isGuest ? (
            <div style={s.gate}>
              <div style={s.gateText}>Sign in to use smart playlists.</div>
              <button
                style={s.signInBtn}
                onClick={() => { setSmartPlaylistOpen(false); setLoginOpen(true) }}
              >
                Sign in
              </button>
            </div>
          ) : !selected ? (
            /* View 1 — playlist picker */
            <div style={s.pickerList}>
              {playlists.map(pl => (
                <button key={pl.id} style={s.card2} onClick={() => selectPlaylist(pl)}>
                  <div style={s.card2Name}>{pl.name}</div>
                  <div style={s.card2Desc}>{pl.description}</div>
                </button>
              ))}
            </div>
          ) : (
            /* View 2 — configurator */
            <>
              {/* Count selector */}
              <div style={s.configRow}>
                <span style={s.configLabel}>Songs</span>
                <div style={s.countGroup}>
                  {COUNT_OPTIONS.map(n => (
                    <button
                      key={n}
                      style={{ ...s.countBtn, ...(count === n ? s.countBtnActive : {}) }}
                      onClick={() => handleCountChange(n)}
                    >
                      {n}
                    </button>
                  ))}
                </div>
              </div>

              {/* Media type selector */}
              <div style={s.configRow}>
                <span style={s.configLabel}>Type</span>
                <div style={s.countGroup}>
                  {TYPE_OPTIONS.map(({ value, label }) => (
                    <button
                      key={value}
                      style={{ ...s.countBtn, ...(mediaType === value ? s.countBtnActive : {}) }}
                      onClick={() => handleMediaTypeChange(value)}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>

              {/* Shuffle toggle */}
              <div style={s.configRow}>
                <Toggle checked={shuffle} onChange={setShuffle} label="Shuffle order" />
              </div>

              {/* Preview list */}
              <div style={s.previewHeader}>Preview</div>
              <div style={s.previewList}>
                {loadingPreview ? (
                  <div style={s.dimText}>Loading…</div>
                ) : preview.length === 0 ? (
                  <div style={s.dimText}>No tracks available for this playlist yet.</div>
                ) : (
                  preview.map((entry, i) => (
                    <div key={entry.media_id} style={s.previewRow}>
                      <div style={s.previewNum}>{i + 1}</div>
                      <img
                        src={entry.cover_url}
                        alt=""
                        style={s.previewThumb}
                        onError={(ev) => { (ev.target as HTMLImageElement).style.display = 'none' }}
                      />
                      <div style={s.previewInfo}>
                        <div style={s.previewTitle}>{entry.title}</div>
                        {entry.artist_name && <div style={s.previewArtist}>{entry.artist_name}</div>}
                      </div>
                      <div style={s.playCountBadge}>{entry.play_count}×</div>
                    </div>
                  ))
                )}
              </div>

              {/* Add button */}
              {doneMsg ? (
                <div style={s.doneMsg}>{doneMsg}</div>
              ) : (
                <button
                  style={{ ...s.addBtn, opacity: enqueueing || preview.length === 0 ? 0.5 : 1 }}
                  disabled={enqueueing || preview.length === 0}
                  onClick={handleEnqueue}
                >
                  {enqueueing ? 'Adding…' : `Add ${preview.length} tracks to queue`}
                </button>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  )
}

// ---------------------------------------------------------------------------
// Styles
// ---------------------------------------------------------------------------
const s: Record<string, React.CSSProperties> = {
  overlay: {
    position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.4)',
    zIndex: 100, display: 'flex', alignItems: 'center', justifyContent: 'center',
  },
  card: {
    background: 'var(--bg-primary)', border: '0.5px solid var(--border-tertiary)',
    borderRadius: 'var(--radius-lg)', width: '100%', maxWidth: 420, margin: 16,
    boxShadow: '0 8px 32px rgba(0,0,0,0.18)', display: 'flex', flexDirection: 'column',
    maxHeight: '85vh',
  },
  header: {
    display: 'flex', alignItems: 'center', gap: 8,
    padding: '14px 16px', borderBottom: '0.5px solid var(--border-tertiary)', flexShrink: 0,
  },
  title: { fontSize: 14, fontWeight: 600, color: 'var(--text-primary)', flex: 1 },
  backBtn: {
    background: 'transparent', border: 'none', cursor: 'pointer',
    color: 'var(--text-secondary)', display: 'flex', alignItems: 'center', padding: 2, borderRadius: 4,
  },
  closeBtn: {
    background: 'transparent', border: 'none', cursor: 'pointer',
    color: 'var(--text-secondary)', display: 'flex', alignItems: 'center', padding: 4, borderRadius: 6,
  },
  body: { padding: 16, overflowY: 'auto', flex: 1, display: 'flex', flexDirection: 'column', gap: 12 },
  gate: { display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 12, padding: '24px 0' },
  gateText: { fontSize: 13, color: 'var(--text-secondary)' },
  signInBtn: {
    padding: '8px 20px', borderRadius: 6, border: 'none',
    background: 'var(--text-primary)', color: 'var(--bg-primary)',
    fontSize: 13, fontWeight: 600, cursor: 'pointer', fontFamily: 'inherit',
  },
  pickerList: { display: 'flex', flexDirection: 'column', gap: 8 },
  card2: {
    padding: '12px 14px', borderRadius: 8,
    border: '0.5px solid var(--border-tertiary)',
    background: 'var(--bg-secondary)', cursor: 'pointer',
    textAlign: 'left', fontFamily: 'inherit',
    transition: 'background 0.1s',
  },
  card2Name: { fontSize: 14, fontWeight: 600, color: 'var(--text-primary)', marginBottom: 4 },
  card2Desc: { fontSize: 12, color: 'var(--text-secondary)', lineHeight: 1.4 },
  configRow: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  configLabel: { fontSize: 13, color: 'var(--text-primary)', fontWeight: 500 },
  countGroup: { display: 'flex', gap: 4 },
  countBtn: {
    fontSize: 12, padding: '5px 10px', borderRadius: 6,
    border: '0.5px solid var(--border-secondary)',
    background: 'var(--bg-secondary)', color: 'var(--text-secondary)',
    cursor: 'pointer', fontFamily: 'inherit',
  },
  countBtnActive: {
    background: 'var(--text-primary)', color: 'var(--bg-primary)',
    border: '0.5px solid var(--text-primary)',
  },
  toggleLabel: {
    display: 'flex', alignItems: 'center', gap: 10,
    fontSize: 13, color: 'var(--text-primary)', cursor: 'pointer', width: '100%',
    justifyContent: 'space-between',
  },
  track: {
    width: 36, height: 20, borderRadius: 10, cursor: 'pointer',
    border: '1px solid var(--border-secondary)',
    transition: 'background 0.2s', position: 'relative', flexShrink: 0,
  },
  thumb: {
    position: 'absolute', top: 2, width: 16, height: 16,
    borderRadius: '50%',
    transition: 'transform 0.2s, background 0.2s',
  },
  previewHeader: { fontSize: 11, fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.6px', color: 'var(--text-tertiary)' },
  previewList: { display: 'flex', flexDirection: 'column', gap: 2, flex: 1, overflowY: 'auto' },
  previewRow: { display: 'flex', alignItems: 'center', gap: 8, padding: '4px 2px' },
  previewNum: { fontSize: 11, color: 'var(--text-tertiary)', width: 18, textAlign: 'right', flexShrink: 0 },
  previewThumb: { width: 32, height: 32, borderRadius: 4, objectFit: 'cover', flexShrink: 0, background: 'var(--bg-tertiary)' },
  previewInfo: { flex: 1, minWidth: 0 },
  previewTitle: { fontSize: 13, fontWeight: 500, color: 'var(--text-primary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
  previewArtist: { fontSize: 11, color: 'var(--text-secondary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
  playCountBadge: {
    fontSize: 11, fontWeight: 600, color: 'var(--text-info)',
    background: 'var(--bg-info)', padding: '2px 6px', borderRadius: 4, flexShrink: 0,
  },
  addBtn: {
    padding: '10px 16px', borderRadius: 6, border: 'none',
    background: 'var(--text-primary)', color: 'var(--bg-primary)',
    fontSize: 13, fontWeight: 600, cursor: 'pointer', fontFamily: 'inherit', flexShrink: 0,
  },
  doneMsg: { fontSize: 13, color: 'var(--text-info)', textAlign: 'center', padding: '8px 0' },
  dimText: { fontSize: 13, color: 'var(--text-tertiary)' },
}
