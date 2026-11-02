import { useState, useCallback } from 'react'
import { ArrowLeftIcon, SparklesIcon, ListMusicIcon, PlusIcon, PencilIcon } from 'lucide-react'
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
import { Dialog } from './ui/Dialog'
import { Button, IconButton } from './ui/Button'
import { Kicker } from './ui/Kicker'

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
    <div style={s.toggleLabel}>
      <span>{label}</span>
      <button
        type="button"
        className="switch"
        role="switch"
        aria-checked={checked}
        aria-label={label}
        onClick={() => onChange(!checked)}
      />
    </div>
  )
}

/** Single-choice option buttons (song count, media type) */
function Options<T extends string | number>({ label, options, value, onChange }: {
  label: string
  options: { value: T; label: string }[]
  value: T
  onChange: (v: T) => void
}) {
  return (
    <div style={s.configRow}>
      <span style={s.configLabel}>{label}</span>
      <div className="seg" role="group" aria-label={label} style={{ flexWrap: 'wrap' }}>
        {options.map((opt) => (
          <button
            key={String(opt.value)}
            type="button"
            className="seg-opt"
            aria-pressed={value === opt.value}
            onClick={() => onChange(opt.value)}
          >
            {opt.label}
          </button>
        ))}
      </div>
    </div>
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
  const close = () => setPlaylistsOpen(false)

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
      setTimeout(close, 1200)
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
      setTimeout(close, 1200)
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

  const countOptions = COUNT_OPTIONS.map((n) => ({ value: n, label: String(n) }))

  return (
    <Dialog
      ariaLabel="Playlists"
      onClose={close}
      maxWidth={460}
      title={
        <span style={s.titleRow}>
          {view !== 'type' ? (
            <IconButton variant="ghost" onClick={handleBack} aria-label="Back" style={{ width: 32, minHeight: 32 }}>
              <ArrowLeftIcon size={16} aria-hidden="true" />
            </IconButton>
          ) : (
            <ListMusicIcon size={18} style={{ color: 'var(--color-accent-700)', flexShrink: 0 }} aria-hidden="true" />
          )}
          <span style={s.titleText}>{title}</span>
        </span>
      }
    >
      <div style={s.body}>
        {isGuest || !canUsePlaylists ? (
          <div style={s.gate}>
            <div style={s.gateText}>
              {isGuest ? 'Sign in to use playlists.' : 'Playlists require Advanced access or higher.'}
            </div>
            {isGuest && (
              <Button variant="primary" onClick={() => { close(); setLoginOpen(true) }}>
                Sign in
              </Button>
            )}
          </div>
        ) : view === 'type' ? (
          <div style={s.pickerList}>
            <button className="choice" onClick={openSmartList}>
              <div style={s.choiceName}><SparklesIcon size={15} aria-hidden="true" />Smart Playlists</div>
              <div style={s.choiceDesc}>Auto-generated from your listening history.</div>
            </button>
            <button className="choice" onClick={openPlaylistList}>
              <div style={s.choiceName}><ListMusicIcon size={15} aria-hidden="true" />Playlists</div>
              <div style={s.choiceDesc}>Hand-picked playlists created by an admin.</div>
            </button>
          </div>
        ) : view === 'smart-list' ? (
          <div style={s.pickerList}>
            {smartPlaylists.map(pl => (
              <button key={pl.id} className="choice" onClick={() => selectSmart(pl)}>
                <div style={s.choiceName}>{pl.name}</div>
                <div style={s.choiceDesc}>{pl.description}</div>
              </button>
            ))}
          </div>
        ) : view === 'smart-config' ? (
          <>
            <Options label="Songs" options={countOptions} value={smartCount} onChange={handleSmartCountChange} />
            <Options label="Type" options={TYPE_OPTIONS} value={mediaType} onChange={handleMediaTypeChange} />
            <Toggle checked={smartShuffle} onChange={setSmartShuffle} label="Shuffle order" />

            <Kicker tone="muted">Preview</Kicker>
            <div style={s.previewList}>
              {loadingPreview ? (
                <div style={s.dimText}>Loading…</div>
              ) : smartPreview.length === 0 ? (
                <div style={s.dimText}>No tracks available for this playlist yet.</div>
              ) : (
                smartPreview.map((entry, i) => (
                  <div key={entry.media_id} style={s.previewRow}>
                    <div style={s.previewNum}>{String(i + 1).padStart(2, '0')}</div>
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
              <Button
                variant="primary"
                size="lg"
                disabled={enqueueing || smartPreview.length === 0}
                onClick={handleEnqueueSmart}
              >
                {enqueueing ? 'Adding…' : `Add ${smartPreview.length} tracks to queue`}
              </Button>
            )}
          </>
        ) : view === 'playlist-list' ? (
          <div style={s.pickerList}>
            {isAdmin && (
              <button className="choice" onClick={() => { close(); navigate('/playlists') }}>
                <div style={s.choiceName}><PlusIcon size={15} aria-hidden="true" />New Playlist</div>
                <div style={s.choiceDesc}>Build a new playlist from the library.</div>
              </button>
            )}
            {playlists.map(pl => (
              <button key={pl.id} className="choice" onClick={() => selectPlaylist(pl)}>
                <div style={s.choiceName}>{pl.name}</div>
                <div style={s.choiceDesc}>{pl.track_count} track{pl.track_count === 1 ? '' : 's'}</div>
              </button>
            ))}
            {playlists.length === 0 && (
              <div style={s.dimText}>No playlists yet.</div>
            )}
          </div>
        ) : (
          <>
            <Options
              label="Songs"
              options={[{ value: 'all' as const, label: 'All' }, ...countOptions]}
              value={plCount}
              onChange={handlePlCountChange}
            />
            <Toggle checked={plShuffle} onChange={handlePlShuffleChange} label="Shuffle order" />

            {isAdmin && selectedPlaylist && (
              <Button onClick={() => { close(); navigate(`/playlists?id=${selectedPlaylist.id}`) }}>
                <PencilIcon size={14} aria-hidden="true" />
                Edit playlist
              </Button>
            )}

            <Kicker tone="muted">Preview</Kicker>
            <div style={s.previewList}>
              {loadingPreview ? (
                <div style={s.dimText}>Loading…</div>
              ) : plPreview.length === 0 ? (
                <div style={s.dimText}>This playlist has no tracks yet.</div>
              ) : (
                plPreview.map((entry, i) => (
                  <div key={entry.item_id} style={s.previewRow}>
                    <div style={s.previewNum}>{String(i + 1).padStart(2, '0')}</div>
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
              <Button
                variant="primary"
                size="lg"
                disabled={enqueueing || plPreview.length === 0}
                onClick={handleEnqueuePlaylist}
              >
                {enqueueing ? 'Adding…' : `Add ${plPreview.length} tracks to queue`}
              </Button>
            )}
          </>
        )}
      </div>
    </Dialog>
  )
}

// ---------------------------------------------------------------------------
// Styles
// ---------------------------------------------------------------------------
const s: Record<string, React.CSSProperties> = {
  titleRow: { display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 },
  titleText: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
  body: { display: 'flex', flexDirection: 'column', gap: 14 },
  gate: { display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 12, padding: '24px 0' },
  gateText: { fontSize: 13.5, color: 'var(--color-neutral-700)', textAlign: 'center' },
  pickerList: { display: 'flex', flexDirection: 'column', gap: 8 },
  choiceName: {
    display: 'flex', alignItems: 'center', gap: 6, marginBottom: 3,
    font: '600 16px var(--font-heading)', letterSpacing: '0.02em',
  },
  choiceDesc: { fontSize: 12.5, color: 'var(--color-neutral-700)', lineHeight: 1.4 },
  configRow: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' },
  configLabel: { fontSize: 13.5, fontWeight: 500 },
  toggleLabel: {
    display: 'flex', alignItems: 'center', gap: 10, width: '100%',
    justifyContent: 'space-between', fontSize: 13.5, fontWeight: 500,
  },
  previewList: { display: 'flex', flexDirection: 'column', flex: 1, overflowY: 'auto', marginTop: -6 },
  previewRow: {
    display: 'flex', alignItems: 'center', gap: 10, minHeight: 44,
    borderBottom: '1px solid var(--color-divider)',
  },
  previewNum: { font: '600 15px var(--font-heading)', color: 'var(--color-accent-700)', width: 22, flexShrink: 0 },
  previewThumb: {
    width: 32, height: 32, objectFit: 'cover', flexShrink: 0,
    borderRadius: 'var(--radius-sm)', background: 'var(--color-surface)',
  },
  previewInfo: { flex: 1, minWidth: 0 },
  previewTitle: { fontSize: 13.5, fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
  previewArtist: { fontSize: 12, color: 'var(--color-neutral-700)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
  playCountBadge: {
    fontSize: 11, fontWeight: 600, color: 'var(--color-accent-800)',
    background: 'var(--color-accent-100)', padding: '2px 6px', borderRadius: 'var(--radius-sm)', flexShrink: 0,
  },
  doneMsg: { fontSize: 13.5, color: 'var(--color-accent-700)', textAlign: 'center', padding: '8px 0', fontWeight: 600 },
  dimText: { fontSize: 13, color: 'var(--color-neutral-600)', padding: '6px 0' },
}
