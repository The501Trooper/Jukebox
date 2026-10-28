import { useEffect, useState, useCallback } from 'react'
import {
  apiListProblemFiles, apiClearProblemFile, type ProblemFile,
} from '../../api/admin'
import { s } from './adminStyles'

// ---------------------------------------------------------------------------
// Issues tab
// ---------------------------------------------------------------------------
export default function IssuesTab() {
  const [files, setFiles] = useState<ProblemFile[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [removeConfirm, setRemoveConfirm] = useState<Record<number, boolean>>({})

  const load = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      setFiles(await apiListProblemFiles())
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to load problem files')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => { load() }, [load])

  async function handleRemoveStatus(mediaFileId: number) {
    if (!removeConfirm[mediaFileId]) {
      setRemoveConfirm(c => ({ ...c, [mediaFileId]: true }))
      return
    }
    try {
      await apiClearProblemFile(mediaFileId)
      setFiles(f => f.filter(x => x.media_file_id !== mediaFileId))
    } catch { /* silent */ } finally {
      setRemoveConfirm(c => { const n = { ...c }; delete n[mediaFileId]; return n })
    }
  }

  if (loading) return <div style={s.dimText}>Loading…</div>
  if (error) return <div style={s.errorText}>{error}</div>

  return (
    <div style={s.section}>
      <p style={{ ...s.fieldHint, fontSize: 14, margin: '0 0 12px', maxWidth: 600 }}>
        Files someone reported from the Now Playing bar. Reporting skips the track; clearing a file here makes it playable again.
      </p>
      <div style={s.sectionLabel}>Problem files · {files.length}</div>
      {files.length === 0 ? (
        <div style={{ ...s.dimText, padding: '14px 0' }}>No problem files reported.</div>
      ) : (
        <div style={s.rootList}>
          {files.map(f => (
            <div key={f.media_file_id} style={s.rootRow}>
              <div style={s.rootInfo}>
                <div style={s.rootLabel}>{f.title}</div>
                <div style={s.rootMeta}>
                  {[f.artist_name, f.album_title].filter(Boolean).join(' · ')}
                </div>
                <div style={s.rootSubPath}>{f.file_path}</div>
              </div>
              <button
                style={{
                  ...s.smallBtn,
                  ...(removeConfirm[f.media_file_id] ? { color: 'var(--color-danger)', borderColor: 'var(--color-danger)' } : {}),
                }}
                onClick={() => handleRemoveStatus(f.media_file_id)}
                aria-label={removeConfirm[f.media_file_id] ? `Confirm clear ${f.title}` : `Clear ${f.title}`}
              >
                {removeConfirm[f.media_file_id] ? 'Clear status?' : 'Clear'}
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
