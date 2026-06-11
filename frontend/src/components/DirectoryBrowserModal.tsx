import { useEffect, useState, useCallback } from 'react'
import { IconFolder, IconCornerLeftUp, IconX } from '@tabler/icons-react'
import { apiBrowseDirectories, type BrowseEntry } from '../api/admin'

interface Props {
  initialPath?: string
  onSelect: (path: string) => void
  onClose: () => void
}

export default function DirectoryBrowserModal({ initialPath, onSelect, onClose }: Props) {
  const [path, setPath] = useState<string | null>(null)
  const [parent, setParent] = useState<string | null>(null)
  const [directories, setDirectories] = useState<BrowseEntry[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  const load = useCallback(async (target?: string) => {
    setLoading(true)
    setError('')
    try {
      const result = await apiBrowseDirectories(target)
      setPath(result.path)
      setParent(result.parent)
      setDirectories(result.directories)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to browse directory')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => { load(initialPath) }, [load, initialPath])

  useEffect(() => {
    function handleEsc(e: KeyboardEvent) {
      if (e.key === 'Escape') onClose()
    }
    document.addEventListener('keydown', handleEsc)
    return () => document.removeEventListener('keydown', handleEsc)
  }, [onClose])

  return (
    <div
      style={s.overlay}
      onMouseDown={(e) => { if (e.target === e.currentTarget) onClose() }}
    >
      <div style={s.card} role="dialog" aria-modal="true" aria-label="Choose a folder">
        <div style={s.header}>
          <span style={s.title}>Choose a Folder</span>
          <button style={s.close} aria-label="Close" onClick={onClose}>
            <IconX size={18} />
          </button>
        </div>

        <div style={s.pathBar}>{path ?? ' '}</div>

        <div style={s.body}>
          {loading ? (
            <div style={s.dimText}>Loading…</div>
          ) : error ? (
            <div style={s.errorText}>{error}</div>
          ) : (
            <div style={s.list}>
              {parent !== null && (
                <button style={s.row} onClick={() => load(parent)}>
                  <IconCornerLeftUp size={16} />
                  <span>..</span>
                </button>
              )}
              {directories.length === 0 && parent === null ? (
                <div style={s.dimText}>No subdirectories found.</div>
              ) : (
                directories.map(dir => (
                  <button key={dir.path} style={s.row} onClick={() => load(dir.path)}>
                    <IconFolder size={16} />
                    <span style={s.rowName}>{dir.name}</span>
                  </button>
                ))
              )}
            </div>
          )}
        </div>

        <div style={s.footer}>
          <button style={s.btn} onClick={onClose}>Cancel</button>
          <button
            style={{ ...s.btn, ...s.btnPrimary, opacity: path ? 1 : 0.4 }}
            disabled={!path}
            onClick={() => { if (path) { onSelect(path); onClose() } }}
          >
            Select This Folder
          </button>
        </div>
      </div>
    </div>
  )
}

const s: Record<string, React.CSSProperties> = {
  overlay: {
    position: 'fixed',
    inset: 0,
    background: 'rgba(0,0,0,0.4)',
    zIndex: 200,
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
  },
  card: {
    background: 'var(--bg-primary)',
    border: '0.5px solid var(--border-tertiary)',
    borderRadius: 'var(--radius-lg)',
    width: '100%',
    maxWidth: 440,
    margin: 16,
    boxShadow: '0 8px 32px rgba(0,0,0,0.18)',
    display: 'flex',
    flexDirection: 'column',
    maxHeight: '75vh',
  },
  header: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    padding: '14px 16px',
    borderBottom: '0.5px solid var(--border-tertiary)',
    flexShrink: 0,
  },
  title: { fontSize: 14, fontWeight: 600, color: 'var(--text-primary)' },
  close: {
    background: 'transparent',
    border: 'none',
    cursor: 'pointer',
    color: 'var(--text-secondary)',
    display: 'flex',
    alignItems: 'center',
    padding: 4,
    borderRadius: 6,
  },
  pathBar: {
    padding: '8px 16px',
    fontSize: 12,
    fontFamily: 'monospace',
    color: 'var(--text-secondary)',
    borderBottom: '0.5px solid var(--border-tertiary)',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
    flexShrink: 0,
  },
  body: {
    padding: 8,
    overflowY: 'auto',
    flex: 1,
  },
  list: {
    display: 'flex',
    flexDirection: 'column',
    gap: 2,
  },
  row: {
    display: 'flex',
    alignItems: 'center',
    gap: 8,
    padding: '8px 8px',
    borderRadius: 6,
    border: 'none',
    background: 'transparent',
    color: 'var(--text-primary)',
    fontSize: 13,
    fontFamily: 'inherit',
    cursor: 'pointer',
    textAlign: 'left',
    width: '100%',
  },
  rowName: {
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  dimText: { fontSize: 13, color: 'var(--text-tertiary)', padding: '8px' },
  errorText: { fontSize: 12, color: 'var(--text-danger)', padding: '8px' },
  footer: {
    display: 'flex',
    justifyContent: 'flex-end',
    gap: 8,
    padding: '12px 16px',
    borderTop: '0.5px solid var(--border-tertiary)',
    flexShrink: 0,
  },
  btn: {
    fontSize: 12,
    padding: '6px 12px',
    borderRadius: 6,
    border: '0.5px solid var(--border-secondary)',
    background: 'var(--bg-secondary)',
    color: 'var(--text-secondary)',
    cursor: 'pointer',
    fontFamily: 'inherit',
  },
  btnPrimary: {
    background: 'var(--text-primary)',
    color: 'var(--bg-primary)',
    border: '0.5px solid var(--text-primary)',
  },
}
