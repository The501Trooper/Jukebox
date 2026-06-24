import { useEffect, useState, useCallback } from 'react'
import { IconX, IconArrowLeft, IconSparkles, IconPlaylist, IconPlus, IconPencil } from '@tabler/icons-react'
import { navigate } from '../router'
import { useUiStore } from '../store/uiStore'
import { useAuthStore } from '../store/authStore'
import { useQueueStore } from '../store/queueStore'
import {
  apiGetSmartPlaylists, apiPreviewSmartPlaylist, apiEnqueueSmartPlaylist,
  type SmartPlaylist, type SmartPlaylistEntry, type SmartPlaylistMediaType,
} from '../api/smartplaylists'
import {
  apiGetPlaylists, apiPreviewPlaylist, apiEnqueuePlaylist,
  type PlaylistMeta, type PlaylistItemDetail,
} from '../api/playlists'

const COUNT_OPTIONS = [5, 10, 15, 25, 50] as const
type Count = typeof COUNT_OPTIONS[number]

const TYPE_OPTIONS: { value: SmartPlaylistMediaType; label: string }[] = [
  { value: 'all', label: 'Both' },
  { value: 'audio', label: 'Audio' },
  { value: 'video', label: 'Video' },
]

type View = 'type' | 'smart-list' | 'smart-config' | 'playlist-list' | 'playlist-config'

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
export default function PlaylistsModal() {
  const { setPlaylistsOpen, setLoginOpen } = useUiStore()
  const { user } = useAuthStore()
  const { refetch } = useQueueStore()

  const [view, setView] = useState<View>('type')

  // Smart playlist state
  const [smartPlaylists, setSmartPlaylists] = useState<SmartPlaylist[]>([])
  const [selectedSmart, setSelectedSmart] = useState<SmartPlaylist | null>(null)
  const [smartCount, setSmartCount] = useState<Count>(10)
  const [mediaType, setMediaType] = useState<SmartPlaylistMediaType>('all')
  const [smartShuffle, setSmartShuffle] = useState(false)
  const [smartPreview, setSmartPreview] = useState<SmartPlaylistEntry[]>([])

  // Traditional playlist state
  const [playlists, setPlaylists] = useState<PlaylistMeta[]>([])
  const [selectedPlaylist, setSelectedPlaylist] = useState<PlaylistMeta | null>(null)
  const [plCount, setPlCount] = useState<Count | 'all'>('all')
  const [plShuffle, setPlShuffle] = useState(false)
  const [plPreview, setPlPreview] = useState<PlaylistItemDetail[]>([])

  const [loadingPreview, setLoadingPreview] = useState(false)
  const [enqueueing, setEnqueueing] = useState(false)
  const [doneMsg, setDoneMsg] = useState('')

  const isGuest = !user
  const canUsePlaylists = user?.role === 'admin' || user?.role === 'advanced'
  const isAdmin = user?.role === 'admin'

  useEffect(() => {
    function handleEsc(e: KeyboardEvent) {
      if (e.key === 'Escape') setPlaylistsOpen(false)
    }
    document.addEventListener('keydown', handleEsc)
    return () => document.removeEventListener('keydown', handleEsc)
  }, [setPlaylistsOpen])

  // --- Smart playlist logic --------------------------------------------

  const loadSmartPreview = useCallback(async (playlist: SmartPlaylist, n: Count, type: SmartPlaylistMediaType) => {
    setLoadingPreview(true)
    setSmartPreview([])
    try {
      setSmartPreview(await apiPreviewSmartPlaylist(playlist.id, n, type))
    } catch { /* silent */ }
    finally { setLoadingPreview(false) }
  }, [])

  function openSmartList() {
    setView('smart-list')
    apiGetSmartPlaylists().then(setSmartPlaylists).catch(() => {})
  }

  function selectSmart(pl: SmartPlaylist) {
    setSelectedSmart(pl)
    setDoneMsg('')
    setView('smart-config')
    loadSmartPreview(pl, smartCount, mediaType)
  }

  function handleSmartCountChange(n: Count) {
    setSmartCount(n)
    if (selectedSmart) loadSmartPreview(selectedSmart, n, mediaType)
  }

  function handleMediaTypeChange(type: SmartPlaylistMediaType) {
    setMediaType(type)
    if (selectedSmart) loadSmartPreview(selectedSmart, smartCount, type)
  }

  async function handleEnqueueSmart() {
    if (!selectedSmart) return
    setEnqueueing(true)
    try {
      const result = await apiEnqueueSmartPlaylist(selectedSmart.id, smartCount, smartShuffle, mediaType)
      await refetch()
      setDoneMsg(`Added ${result.enqueued} tracks to the queue.`)
      setTimeout(() => setPlaylistsOpen(false), 1200)
    } catch (e) {
      setDoneMsg(e instanceof Error ? e.message : 'Failed to enqueue')
    } finally {
      setEnqueueing(false)
    }
  }

  // --- Traditional playlist logic ---------------------------------------

  function openPlaylistList() {
    setView('playlist-list')
    apiGetPlaylists().then(setPlaylists).catch(() => {})
  }

  const loadPlPreview = useCallback(async (pl: PlaylistMeta, n: Count | 'all', shuffle: boolean) => {
    setLoadingPreview(true)
    setPlPreview([])
    try {
      setPlPreview(await apiPreviewPlaylist(pl.id, n === 'all' ? null : n, shuffle))
    } catch { /* silent */ }
    finally { setLoadingPreview(false) }
  }, [])

  function selectPlaylist(pl: PlaylistMeta) {
    setSelectedPlaylist(pl)
    setDoneMsg('')
    setView('playlist-config')
    loadPlPreview(pl, plCount, plShuffle)
  }

  function handlePlCountChange(n: Count | 'all') {
    setPlCount(n)
    if (selectedPlaylist) loadPlPreview(selectedPlaylist, n, plShuffle)
  }

  function handlePlShuffleChange(v: boolean) {
    setPlShuffle(v)
    if (selectedPlaylist) loadPlPreview(selectedPlaylist, plCount, v)
  }

  async function handleEnqueuePlaylist() {
    if (!selectedPlaylist) return
    setEnqueueing(true)
    try {
      const result = await apiEnqueuePlaylist(selectedPlaylist.id, plCount === 'all' ? null : plCount, plShuffle)
      await refetch()
      setDoneMsg(`Added ${result.enqueued} tracks to the queue.`)
      setTimeout(() => setPlaylistsOpen(false), 1200)
    } catch (e) {
      setDoneMsg(e instanceof Error ? e.message : 'Failed to enqueue')
    } finally {
      setEnqueueing(false)
    }
  }

  // --- Header back/title -------------------------------------------------

  function handleBack() {
    if (view === 'smart-config') { setView('smart-list'); setSelectedSmart(null); setSmartPreview([]); return }
    if (view === 'smart-list') { setView('type'); return }
    if (view === 'playlist-config') { setView('playlist-list'); setSelectedPlaylist(null); setPlPreview([]); return }
    if (view === 'playlist-list') { setView('type'); return }
  }

  const title =
    view === 'type' ? 'Playlists'
    : view === 'smart-list' ? 'Smart Playlists'
    : view === 'smart-config' ? selectedSmart?.name ?? 'Smart Playlist'
    : view === 'playlist-list' ? 'Playlists'
    : selectedPlaylist?.name ?? 'Playlist'

  return (
    <div
      style={s.overlay}
      onMouseDown={(e) => { if (e.target === e.currentTarget) setPlaylistsOpen(false) }}
    >
      <div style={s.card} role="dialog" aria-modal="true" aria-label="Playlists">
        <div style={s.header}>
          {view !== 'type' ? (
            <button style={s.backBtn} onClick={handleBack} aria-label="Back">
              <IconArrowLeft size={16} />
            </button>
          ) : (
            <IconPlaylist size={16} style={{ color: 'var(--text-secondary)', flexShrink: 0 }} aria-hidden="true" />
          )}
          <span style={s.title}>{title}</span>
          <button style={s.closeBtn} aria-label="Close" onClick={() => setPlaylistsOpen(false)}>
            <IconX size={18} />
          </button>
        </div>

        <div style={s.body}>
          {isGuest || !canUsePlaylists ? (
            <div style={s.gate}>
              <div style={s.gateText}>
                {isGuest ? 'Sign in to use playlists.' : 'Playlists require Advanced access or higher.'}
              </div>
              {isGuest && (
                <button style={s.signInBtn} onClick={() => { setPlaylistsOpen(false); setLoginOpen(true) }}>
                  Sign in
                </button>
              )}
            </div>
          ) : view === 'type' ? (
            <div style={s.pickerList}>
              <button style={s.card2} onClick={openSmartList}>
                <div style={s.card2Name}><IconSparkles size={14} style={{ marginRight: 6 }} aria-hidden="true" />Smart Playlists</div>
                <div style={s.card2Desc}>Auto-generated from your listening history.</div>
              </button>
              <button style={s.card2} onClick={openPlaylistList}>
                <div style={s.card2Name}><IconPlaylist size={14} style={{ marginRight: 6 }} aria-hidden="true" />Playlists</div>
                <div style={s.card2Desc}>Hand-picked playlists created by an admin.</div>
              </button>
            </div>
          ) : view === 'smart-list' ? (
            <div style={s.pickerList}>
              {smartPlaylists.map(pl => (
                <button key={pl.id} style={s.card2} onClick={() => selectSmart(pl)}>
                  <div style={s.card2Name}>{pl.name}</div>
                  <div style={s.card2Desc}>{pl.description}</div>
                </button>
              ))}
            </div>
          ) : view === 'smart-config' ? (
            <>
              <div style={s.configRow}>
                <span style={s.configLabel}>Songs</span>
                <div style={s.countGroup}>
                  {COUNT_OPTIONS.map(n => (
                    <button
                      key={n}
                      style={{ ...s.countBtn, ...(smartCount === n ? s.countBtnActive : {}) }}
                      onClick={() => handleSmartCountChange(n)}
                    >
                      {n}
                    </button>
                  ))}
                </div>
              </div>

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

              <div style={s.configRow}>
                <Toggle checked={smartShuffle} onChange={setSmartShuffle} label="Shuffle order" />
              </div>

              <div style={s.previewHeader}>Preview</div>
              <div style={s.previewList}>
                {loadingPreview ? (
                  <div style={s.dimText}>Loading…</div>
                ) : smartPreview.length === 0 ? (
                  <div style={s.dimText}>No tracks available for this playlist yet.</div>
                ) : (
                  smartPreview.map((entry, i) => (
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

              {doneMsg ? (
                <div style={s.doneMsg}>{doneMsg}</div>
              ) : (
                <button
                  style={{ ...s.addBtn, opacity: enqueueing || smartPreview.length === 0 ? 0.5 : 1 }}
                  disabled={enqueueing || smartPreview.length === 0}
                  onClick={handleEnqueueSmart}
                >
                  {enqueueing ? 'Adding…' : `Add ${smartPreview.length} tracks to queue`}
                </button>
              )}
            </>
          ) : view === 'playlist-list' ? (
            <div style={s.pickerList}>
              {isAdmin && (
                <button style={s.card2} onClick={() => { setPlaylistsOpen(false); navigate('/playlists') }}>
                  <div style={s.card2Name}><IconPlus size={14} style={{ marginRight: 6 }} aria-hidden="true" />New Playlist</div>
                  <div style={s.card2Desc}>Build a new playlist from the library.</div>
                </button>
              )}
              {playlists.map(pl => (
                <button key={pl.id} style={s.card2} onClick={() => selectPlaylist(pl)}>
                  <div style={s.card2Name}>{pl.name}</div>
                  <div style={s.card2Desc}>{pl.track_count} track{pl.track_count === 1 ? '' : 's'}</div>
                </button>
              ))}
              {playlists.length === 0 && (
                <div style={s.dimText}>No playlists yet.</div>
              )}
            </div>
          ) : (
            <>
              <div style={s.configRow}>
                <span style={s.configLabel}>Songs</span>
                <div style={s.countGroup}>
                  <button
                    style={{ ...s.countBtn, ...(plCount === 'all' ? s.countBtnActive : {}) }}
                    onClick={() => handlePlCountChange('all')}
                  >
                    All
                  </button>
                  {COUNT_OPTIONS.map(n => (
                    <button
                      key={n}
                      style={{ ...s.countBtn, ...(plCount === n ? s.countBtnActive : {}) }}
                      onClick={() => handlePlCountChange(n)}
                    >
                      {n}
                    </button>
                  ))}
                </div>
              </div>

              <div style={s.configRow}>
                <Toggle checked={plShuffle} onChange={handlePlShuffleChange} label="Shuffle order" />
              </div>

              {isAdmin && selectedPlaylist && (
                <button
                  style={s.editBtn}
                  onClick={() => { setPlaylistsOpen(false); navigate(`/playlists?id=${selectedPlaylist.id}`) }}
                >
                  <IconPencil size={13} aria-hidden="true" style={{ marginRight: 6 }} />
                  Edit playlist
                </button>
              )}

              <div style={s.previewHeader}>Preview</div>
              <div style={s.previewList}>
                {loadingPreview ? (
                  <div style={s.dimText}>Loading…</div>
                ) : plPreview.length === 0 ? (
                  <div style={s.dimText}>This playlist has no tracks yet.</div>
                ) : (
                  plPreview.map((entry, i) => (
                    <div key={entry.item_id} style={s.previewRow}>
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
                    </div>
                  ))
                )}
              </div>

              {doneMsg ? (
                <div style={s.doneMsg}>{doneMsg}</div>
              ) : (
                <button
                  style={{ ...s.addBtn, opacity: enqueueing || plPreview.length === 0 ? 0.5 : 1 }}
                  disabled={enqueueing || plPreview.length === 0}
                  onClick={handleEnqueuePlaylist}
                >
                  {enqueueing ? 'Adding…' : `Add ${plPreview.length} tracks to queue`}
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
  gateText: { fontSize: 13, color: 'var(--text-secondary)', textAlign: 'center' },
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
  card2Name: { fontSize: 14, fontWeight: 600, color: 'var(--text-primary)', marginBottom: 4, display: 'flex', alignItems: 'center' },
  card2Desc: { fontSize: 12, color: 'var(--text-secondary)', lineHeight: 1.4 },
  configRow: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  configLabel: { fontSize: 13, color: 'var(--text-primary)', fontWeight: 500 },
  countGroup: { display: 'flex', gap: 4, flexWrap: 'wrap' },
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
  editBtn: {
    display: 'flex', alignItems: 'center', justifyContent: 'center',
    padding: '8px 12px', borderRadius: 6,
    border: '0.5px solid var(--border-secondary)', background: 'var(--bg-secondary)',
    color: 'var(--text-primary)', fontSize: 13, fontWeight: 500, cursor: 'pointer', fontFamily: 'inherit',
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
