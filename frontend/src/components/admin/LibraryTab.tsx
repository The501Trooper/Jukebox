import { useEffect, useState, useCallback, useRef } from 'react'
import { Trash2Icon } from 'lucide-react'
import { useUiStore } from '../../store/uiStore'
import {
  apiListMediaRoots, apiAddMediaRoot, apiDeleteMediaRoot, apiUpdateMediaRoot, apiTriggerScan, apiScanStatus, apiEnrichStatus, apiMissingCount, apiPurgeMissing, apiEnrichMetadataStatus, apiTriggerUpdateMetadata, type ScanStatus, type EnrichStatus, type EnrichMetadataStatus,
} from '../../api/admin'
import DirectoryBrowserModal from '../DirectoryBrowserModal'
import { s } from './adminStyles'

// ---------------------------------------------------------------------------
// Library tab
// ---------------------------------------------------------------------------

function formatRelativeTime(iso: string | null): string {
  if (!iso) return 'Never'
  const diff = Date.now() - new Date(iso).getTime()
  const mins = Math.floor(diff / 60000)
  if (mins < 1) return 'Just now'
  if (mins < 60) return `${mins}m ago`
  const hrs = Math.floor(mins / 60)
  if (hrs < 24) return `${hrs}h ago`
  return `${Math.floor(hrs / 24)}d ago`
}

type RootRow = ScanStatus & { enabled: boolean; is_bumper_root: boolean }

export default function LibraryTab() {
  const [rows, setRows] = useState<RootRow[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const scanProgress = useUiStore(s => s.scanProgress)
  const [refreshing, setRefreshing] = useState<Record<number | 'all', boolean>>({} as Record<number | 'all', boolean>)
  const [deleteConfirm, setDeleteConfirm] = useState<Record<number, boolean>>({})
  const [updatingMetadata, setUpdatingMetadata] = useState(false)
  const [enrichStatus, setEnrichStatus] = useState<EnrichStatus | null>(null)
  const [enrichMetaStatus, setEnrichMetaStatus] = useState<EnrichMetadataStatus | null>(null)
  const [missingCount, setMissingCount] = useState(0)
  const [purging, setPurging] = useState(false)
  const [purgeConfirm, setPurgeConfirm] = useState(false)
  const [bumperUpdating, setBumperUpdating] = useState<number | null>(null)

  // Add-root form
  const [newPath, setNewPath] = useState('')
  const [newLabel, setNewLabel] = useState('')
  const [adding, setAdding] = useState(false)
  const [addError, setAddError] = useState('')
  const [browserOpen, setBrowserOpen] = useState(false)

  const load = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      const [roots, statuses, es, ems, mc] = await Promise.all([
        apiListMediaRoots(), apiScanStatus(), apiEnrichStatus().catch(() => null),
        apiEnrichMetadataStatus().catch(() => null),
        apiMissingCount().catch(() => null),
      ])
      const statusMap = Object.fromEntries(statuses.map(s => [s.root_id, s]))
      setRows(roots.map(r => ({
        root_id: r.id,
        path: r.path,
        label: r.label,
        enabled: r.enabled,
        is_bumper_root: r.is_bumper_root,
        last_scanned_at: statusMap[r.id]?.last_scanned_at ?? null,
        audio_count: statusMap[r.id]?.audio_count ?? 0,
        video_count: statusMap[r.id]?.video_count ?? 0,
      })))
      if (es) setEnrichStatus(es)
      if (ems) setEnrichMetaStatus(ems)
      if (mc) setMissingCount(mc.count)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to load library roots')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => { load() }, [load])

  // Refresh counts/timestamps once a root's scan finishes (its entry
  // disappears from scanProgress, set by the library_scan_complete WS event).
  const prevScanningIdsRef = useRef<Set<number>>(new Set())
  useEffect(() => {
    const currentIds = new Set(Object.keys(scanProgress).map(Number))
    const justFinished = [...prevScanningIdsRef.current].some(id => !currentIds.has(id))
    if (justFinished) load()
    prevScanningIdsRef.current = currentIds
  }, [scanProgress, load])

  async function handleUpdateMetadata() {
    setUpdatingMetadata(true)
    try { await apiTriggerUpdateMetadata() } catch { /* silent */ }
    // Revert button after 3s, refresh status after a longer delay since this
    // chains a forced scan + two MusicBrainz enrichment passes
    setTimeout(() => setUpdatingMetadata(false), 3000)
    setTimeout(() => load(), 8000)
  }

  async function handlePurgeMissing() {
    if (!purgeConfirm) {
      setPurgeConfirm(true)
      return
    }
    setPurging(true)
    try {
      await apiPurgeMissing()
      await load()
    } catch { /* silent */ } finally {
      setPurging(false)
      setPurgeConfirm(false)
    }
  }

  // Auto-fill label from path
  function handlePathChange(val: string) {
    setNewPath(val)
    const segment = val.replace(/[/\\]+$/, '').split(/[/\\]/).pop() ?? ''
    if (segment) setNewLabel(segment)
  }

  async function handleScan(rootId?: number) {
    try {
      await apiTriggerScan(rootId)
    } catch { /* silent */ }
    // No optimistic/timeout-based state needed — the library_scan_started /
    // library_scan_progress / library_scan_complete WS events drive
    // scanProgress directly, and the effect above refreshes load() on completion.
  }

  async function handleRefreshMetadata(rootId?: number) {
    const key = rootId ?? 'all'
    setRefreshing(s => ({ ...s, [key]: true }))
    try {
      await apiTriggerScan(rootId, true)
    } catch { /* silent */ }
    // Revert button after 3s, refresh status after 5s
    setTimeout(() => setRefreshing(s => ({ ...s, [key]: false })), 3000)
    setTimeout(() => load(), 5000)
  }

  async function handleDelete(rootId: number) {
    if (!deleteConfirm[rootId]) {
      setDeleteConfirm(d => ({ ...d, [rootId]: true }))
      return
    }
    try {
      await apiDeleteMediaRoot(rootId)
      setRows(r => r.filter(x => x.root_id !== rootId))
    } catch { /* silent */ } finally {
      setDeleteConfirm(d => { const n = { ...d }; delete n[rootId]; return n })
    }
  }

  async function handleToggleBumperRoot(rootId: number, next: boolean) {
    setBumperUpdating(rootId)
    // Only one root can be flagged at a time — optimistically clear the flag
    // on every other row when setting one to true.
    setRows(r => r.map(x => ({
      ...x,
      is_bumper_root: x.root_id === rootId ? next : (next ? false : x.is_bumper_root),
    })))
    try {
      await apiUpdateMediaRoot(rootId, { is_bumper_root: next })
    } catch {
      await load()
    } finally {
      setBumperUpdating(null)
    }
  }

  async function handleAdd(e: React.FormEvent) {
    e.preventDefault()
    if (!newPath.trim()) return
    setAdding(true)
    setAddError('')
    try {
      await apiAddMediaRoot(newPath.trim(), newLabel.trim() || newPath.trim().split(/[/\\]/).pop() || newPath.trim())
      setNewPath('')
      setNewLabel('')
      await load()
    } catch (e) {
      setAddError(e instanceof Error ? e.message : 'Failed to add root')
    } finally {
      setAdding(false)
    }
  }

  if (loading) return <div style={s.dimText}>Loading…</div>
  if (error) return <div style={s.errorText}>{error}</div>

  return (
    <div>
      <div>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginBottom: 8 }}>
          <button
            style={{ ...s.smallBtn, background: 'var(--color-accent)', borderColor: 'var(--color-accent)', color: 'var(--color-bg)', ...(Object.keys(scanProgress).length > 0 ? { opacity: 0.6 } : {}) }}
            onClick={() => handleScan()}
            disabled={Object.keys(scanProgress).length > 0}
          >
            {Object.keys(scanProgress).length > 0 ? 'Scanning…' : 'Scan all'}
          </button>
          <button
            style={{ ...s.smallBtn, ...(updatingMetadata ? { opacity: 0.6 } : {}) }}
            onClick={handleUpdateMetadata}
            disabled={updatingMetadata}
            title="Re-read tags from files, then fill in missing genre/year and cover art from MusicBrainz"
          >
            {updatingMetadata ? 'Updating…' : 'Update metadata'}
          </button>
          <button
            style={{
              ...s.smallBtn,
              ...(purging || missingCount === 0 ? { opacity: 0.6 } : {}),
              ...(purgeConfirm ? { color: 'var(--color-danger)', borderColor: 'var(--color-danger)' } : {}),
            }}
            onClick={handlePurgeMissing}
            disabled={purging || missingCount === 0}
            title="Permanently remove media that is no longer found on disk"
          >
            {purging ? 'Removing…' : purgeConfirm ? 'Confirm?' : `Remove missing (${missingCount})`}
          </button>
        </div>
      </div>
      {(enrichStatus?.last_run || enrichMetaStatus?.last_run) && (
        <div style={{ ...s.fieldHint, maxWidth: 'none', marginBottom: 20 }}>
          Last "Update metadata" run ({formatRelativeTime(enrichStatus?.last_run ?? enrichMetaStatus?.last_run ?? null)}):{' '}
          {enrichMetaStatus?.updated ?? 0} genre/year filled · {enrichStatus?.found ?? 0} cover art found{' · '}
          {(enrichStatus?.failed ?? 0) + (enrichMetaStatus?.failed ?? 0)} not found{' · '}
          {(enrichStatus?.skipped ?? 0) + (enrichMetaStatus?.skipped ?? 0)} skipped
        </div>
      )}

      <div style={{ ...s.sectionLabel, marginTop: 16 }}>Media folders</div>
      {rows.length === 0 ? (
        <div style={{ ...s.dimText, padding: '14px 0' }}>No media folders added yet.</div>
      ) : (
        <div style={s.rootList}>
          {rows.map(row => (
            <div key={row.root_id} style={s.rootRow}>
              <div style={s.rootInfo}>
                <div style={s.rootLabel}>{row.label}</div>
                <div style={s.rootSubPath}>{row.path}</div>
                <div style={s.rootMeta}>
                  {row.audio_count} audio · {row.video_count} video · scanned {formatRelativeTime(row.last_scanned_at)}
                </div>
                {scanProgress[row.root_id] && (
                  <div style={{ ...s.rootMeta, color: 'var(--color-neutral-600)' }}>
                    Scanning… {scanProgress[row.root_id].foldersScanned} folders, {scanProgress[row.root_id].filesUpserted} files
                  </div>
                )}
              </div>
              <label
                style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 11, color: 'var(--color-neutral-600)', cursor: 'pointer' }}
                title="Use this library as the source of bumper videos"
              >
                <input
                  type="checkbox"
                  checked={row.is_bumper_root}
                  disabled={bumperUpdating === row.root_id}
                  onChange={e => handleToggleBumperRoot(row.root_id, e.target.checked)}
                />
                Bumper library
              </label>
              <button
                style={{ ...s.smallBtn, ...(scanProgress[row.root_id] ? { opacity: 0.6 } : {}) }}
                onClick={() => handleScan(row.root_id)}
                disabled={!!scanProgress[row.root_id]}
              >
                {scanProgress[row.root_id] ? 'Scanning…' : 'Scan'}
              </button>
              <button
                style={{ ...s.smallBtn, ...(refreshing[row.root_id] ? { opacity: 0.6 } : {}) }}
                onClick={() => handleRefreshMetadata(row.root_id)}
                disabled={!!refreshing[row.root_id]}
                title="Re-read tags from files and update title/artist/album/genre/year/track/duration (no file changes, no MusicBrainz lookups)"
              >
                {refreshing[row.root_id] ? 'Refreshing…' : 'Refresh'}
              </button>
              <button
                style={{
                  ...s.smallBtn,
                  // Spread, not undefined longhands: React would reset border-color to currentColor
                  ...(deleteConfirm[row.root_id] ? { color: 'var(--color-danger)', borderColor: 'var(--color-danger)' } : {}),
                }}
                onClick={() => handleDelete(row.root_id)}
              >
                {deleteConfirm[row.root_id] ? 'Confirm?' : <Trash2Icon size={15} aria-label="Remove folder" />}
              </button>
            </div>
          ))}
        </div>
      )}


      <div style={s.sectionLabel2}>Add media folder</div>
      <form style={s.addForm} onSubmit={handleAdd}>
        <input
          style={{ ...s.input, flex: 2, minWidth: 0 }}
          type="text"
          placeholder="/path/to/media"
          value={newPath}
          onChange={e => handlePathChange(e.target.value)}
          disabled={adding}
        />
        <input
          style={{ ...s.input, flex: 1, minWidth: 0 }}
          type="text"
          placeholder="Label"
          value={newLabel}
          onChange={e => setNewLabel(e.target.value)}
          disabled={adding}
        />
        <button
          type="button"
          style={{ ...s.smallBtn, flexShrink: 0 }}
          onClick={() => setBrowserOpen(true)}
          disabled={adding}
        >
          Browse…
        </button>
        <button
          type="submit"
          style={{
            ...s.smallBtn,
            background: 'var(--color-accent)',
            color: 'var(--color-bg)',
            opacity: adding || !newPath.trim() ? 0.4 : 1,
            flexShrink: 0,
          }}
          disabled={adding || !newPath.trim()}
        >
          Add
        </button>
      </form>
      {addError && <div style={{ ...s.errorText, marginTop: 6 }}>{addError}</div>}

      {browserOpen && (
        <DirectoryBrowserModal
          initialPath={newPath || undefined}
          onSelect={handlePathChange}
          onClose={() => setBrowserOpen(false)}
        />
      )}
    </div>
  )
}
