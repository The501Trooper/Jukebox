import { useEffect, useState, useCallback } from 'react'
import { XIcon, PlusIcon, SquarePenIcon, CheckIcon } from 'lucide-react'
import { useUiStore } from '../store/uiStore'
import { useAuthStore } from '../store/authStore'
import { apiRecentHistory, apiTopHistory, type HistoryEntry } from '../api/history'
import { enqueue } from '../api/client'

type ProfileTab = 'profile' | 'recent' | 'top'

const ROLE_LABELS: Record<string, string> = {
  admin: 'Admin',
  advanced: 'Advanced',
  basic: 'Basic',
}

// ---------------------------------------------------------------------------
// History list (shared by Recent and Top tabs)
// ---------------------------------------------------------------------------
function HistoryList({ entries, loading, showCount }: {
  entries: HistoryEntry[]
  loading: boolean
  showCount: boolean
}) {
  const [enqueueing, setEnqueueing] = useState<Record<number, boolean>>({})

  async function handleEnqueue(mediaId: number) {
    setEnqueueing(e => ({ ...e, [mediaId]: true }))
    try { await enqueue(mediaId) } catch { /* silent */ }
    setTimeout(() => setEnqueueing(e => ({ ...e, [mediaId]: false })), 1200)
  }

  if (loading) return <div style={st.dim}>Loading…</div>
  if (!entries.length) return <div style={st.dim}>Nothing here yet — play some music!</div>

  return (
    <div style={st.list}>
      {entries.map(e => (
        <div key={e.media_id} style={st.row}>
          <img
            src={e.cover_url}
            alt=""
            style={st.thumb}
            onError={(ev) => { (ev.target as HTMLImageElement).style.display = 'none' }}
          />
          <div style={st.rowInfo}>
            <div style={st.rowTitle}>{e.title}</div>
            {e.artist_name && <div style={st.rowArtist}>{e.artist_name}</div>}
          </div>
          {showCount && (
            <div style={st.badge}>{e.play_count}×</div>
          )}
          <button
            style={{ ...st.addBtn, opacity: enqueueing[e.media_id] ? 0.4 : 1 }}
            aria-label={`Add ${e.title} to queue`}
            onClick={() => handleEnqueue(e.media_id)}
            disabled={!!enqueueing[e.media_id]}
          >
            <PlusIcon size={14} />
          </button>
        </div>
      ))}
    </div>
  )
}

// ---------------------------------------------------------------------------
// Main modal
// ---------------------------------------------------------------------------
export default function ProfileModal() {
  const { setProfileOpen } = useUiStore()
  const { user, updateMe } = useAuthStore()

  const [tab, setTab] = useState<ProfileTab>('profile')
  const [recent, setRecent] = useState<HistoryEntry[]>([])
  const [top, setTop] = useState<HistoryEntry[]>([])
  const [loadingRecent, setLoadingRecent] = useState(false)
  const [loadingTop, setLoadingTop] = useState(false)

  const [editingName, setEditingName] = useState(false)
  const [nameInput, setNameInput] = useState('')
  const [savingName, setSavingName] = useState(false)
  const [nameError, setNameError] = useState('')

  useEffect(() => {
    function handleEsc(e: KeyboardEvent) {
      if (e.key === 'Escape') setProfileOpen(false)
    }
    document.addEventListener('keydown', handleEsc)
    return () => document.removeEventListener('keydown', handleEsc)
  }, [setProfileOpen])

  const loadRecent = useCallback(async () => {
    if (!user) return
    setLoadingRecent(true)
    try { setRecent(await apiRecentHistory()) } catch { /* silent */ }
    finally { setLoadingRecent(false) }
  }, [user])

  const loadTop = useCallback(async () => {
    if (!user) return
    setLoadingTop(true)
    try { setTop(await apiTopHistory()) } catch { /* silent */ }
    finally { setLoadingTop(false) }
  }, [user])

  useEffect(() => {
    if (tab === 'recent') loadRecent()
    else if (tab === 'top') loadTop()
  }, [tab, loadRecent, loadTop])

  async function saveFirstName() {
    if (!nameInput.trim()) { setNameError('Name cannot be empty'); return }
    setSavingName(true)
    setNameError('')
    try {
      await updateMe({ first_name: nameInput.trim() })
      setEditingName(false)
    } catch (e) {
      setNameError(e instanceof Error ? e.message : 'Failed to save')
    } finally {
      setSavingName(false)
    }
  }

  const displayFirstName = user ? (user.first_name ?? user.username) : 'Guest'
  const initials = displayFirstName.charAt(0).toUpperCase()
  const displaySub = user ? (ROLE_LABELS[user.role] ?? user.role) : 'Not signed in'

  const TABS: { id: ProfileTab; label: string }[] = user
    ? [{ id: 'profile', label: 'Profile' }, { id: 'recent', label: 'Recent' }, { id: 'top', label: 'Top' }]
    : [{ id: 'profile', label: 'Profile' }]

  return (
    <div
      style={st.overlay}
      onMouseDown={(e) => { if (e.target === e.currentTarget) setProfileOpen(false) }}
    >
      <div style={st.card} role="dialog" aria-modal="true" aria-label="Profile">
        {/* Header */}
        <div style={st.header}>
          <span style={st.title}>Profile</span>
          <button style={st.close} aria-label="Close profile" onClick={() => setProfileOpen(false)}>
            <XIcon size={18} />
          </button>
        </div>

        {/* Tab bar — only shown when logged in */}
        {TABS.length > 1 && (
          <div style={st.tabBar}>
            {TABS.map(t => (
              <button
                key={t.id}
                style={{ ...st.tabBtn, ...(tab === t.id ? st.tabBtnActive : {}) }}
                onClick={() => setTab(t.id)}
              >
                {t.label}
              </button>
            ))}
          </div>
        )}

        {/* Body */}
        <div style={st.body}>
          {tab === 'profile' && (
            <>
              <div style={st.avatarRow}>
                <div style={st.avatar}>{initials}</div>
                <div style={{ flex: 1, minWidth: 0 }}>
                  {editingName ? (
                    <div style={st.nameEditRow}>
                      <input
                        style={st.nameInput}
                        autoFocus
                        value={nameInput}
                        onChange={e => setNameInput(e.target.value)}
                        onKeyDown={e => { if (e.key === 'Enter') saveFirstName(); if (e.key === 'Escape') setEditingName(false) }}
                        disabled={savingName}
                        maxLength={64}
                      />
                      <button style={st.iconBtn} aria-label="Save name" onClick={saveFirstName} disabled={savingName}>
                        <CheckIcon size={14} />
                      </button>
                      <button style={st.iconBtn} aria-label="Cancel" onClick={() => setEditingName(false)} disabled={savingName}>
                        <XIcon size={14} />
                      </button>
                    </div>
                  ) : (
                    <div style={st.nameRow}>
                      <div style={st.name}>{displayFirstName}</div>
                      {user && (
                        <button
                          style={st.iconBtn}
                          aria-label="Edit first name"
                          onClick={() => { setNameInput(user.first_name ?? user.username); setNameError(''); setEditingName(true) }}
                        >
                          <SquarePenIcon size={14} />
                        </button>
                      )}
                    </div>
                  )}
                  {nameError && <div style={{ fontSize: 11, color: 'var(--color-danger)', marginTop: 2 }}>{nameError}</div>}
                  <div style={st.sub}>{user ? user.username : ''} · {displaySub}</div>
                </div>
              </div>
              {!user && (
                <div style={st.note}>User accounts and sign-in are available — click the user icon to get started.</div>
              )}
            </>
          )}
          {tab === 'recent' && <HistoryList entries={recent} loading={loadingRecent} showCount={false} />}
          {tab === 'top' && <HistoryList entries={top} loading={loadingTop} showCount={true} />}
        </div>
      </div>
    </div>
  )
}

const st: Record<string, React.CSSProperties> = {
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
    background: 'var(--color-bg)',
    border: '1px solid var(--color-divider)',
    borderRadius: 'var(--radius-md)',
    width: '100%',
    maxWidth: 400,
    margin: 16,
    boxShadow: '0 8px 32px rgba(0,0,0,0.18)',
    display: 'flex',
    flexDirection: 'column',
    maxHeight: '80vh',
  },
  header: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    padding: '14px 16px',
    borderBottom: '1px solid var(--color-divider)',
    flexShrink: 0,
  },
  title: { fontSize: 14, fontWeight: 600, color: 'var(--color-text)' },
  close: {
    background: 'transparent', border: 'none', cursor: 'pointer',
    color: 'var(--color-neutral-700)', display: 'flex', alignItems: 'center', padding: 4, borderRadius: 6,
  },
  tabBar: {
    display: 'flex',
    borderBottom: '1px solid var(--color-divider)',
    padding: '0 8px',
    flexShrink: 0,
  },
  tabBtn: {
    padding: '9px 12px', fontSize: 13, fontWeight: 500, cursor: 'pointer',
    background: 'transparent', border: 'none',
    borderBottom: '2px solid transparent',
    color: 'var(--color-neutral-700)', fontFamily: 'inherit', marginBottom: -1,
  },
  tabBtnActive: {
    color: 'var(--color-text)',
    borderBottom: '2px solid var(--color-text)',
  },
  body: { padding: 16, overflowY: 'auto', flex: 1 },
  avatarRow: { display: 'flex', alignItems: 'center', gap: 14, marginBottom: 12 },
  avatar: {
    width: 48, height: 48, borderRadius: '50%',
    background: 'var(--color-surface)', border: '1px solid var(--color-divider)',
    display: 'flex', alignItems: 'center', justifyContent: 'center',
    fontSize: 20, fontWeight: 600, color: 'var(--color-neutral-700)', flexShrink: 0,
  },
  nameRow: { display: 'flex', alignItems: 'center', gap: 6 },
  nameEditRow: { display: 'flex', alignItems: 'center', gap: 4, marginBottom: 2 },
  name: { fontSize: 15, fontWeight: 600, color: 'var(--color-text)' },
  sub: { fontSize: 12, color: 'var(--color-neutral-700)', marginTop: 2 },
  nameInput: {
    flex: 1, minWidth: 0, padding: '3px 7px', fontSize: 14, fontWeight: 600,
    borderRadius: 5, border: '1px solid var(--color-divider)',
    background: 'var(--color-surface)', color: 'var(--color-text)', fontFamily: 'inherit', outline: 'none',
  },
  iconBtn: {
    display: 'flex', alignItems: 'center', justifyContent: 'center',
    width: 24, height: 24, borderRadius: 5, border: '1px solid var(--color-divider)',
    background: 'var(--color-surface)', color: 'var(--color-neutral-700)', cursor: 'pointer', flexShrink: 0,
  },
  note: {
    fontSize: 12, color: 'var(--color-neutral-600)', lineHeight: 1.5,
    padding: '10px 12px', background: 'var(--color-surface)', borderRadius: 6,
  },
  list: { display: 'flex', flexDirection: 'column', gap: 2 },
  row: {
    display: 'flex', alignItems: 'center', gap: 10,
    padding: '6px 4px', borderRadius: 6,
  },
  thumb: { width: 36, height: 36, borderRadius: 4, objectFit: 'cover', flexShrink: 0, background: 'var(--color-surface)' },
  rowInfo: { flex: 1, minWidth: 0 },
  rowTitle: { fontSize: 13, fontWeight: 500, color: 'var(--color-text)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
  rowArtist: { fontSize: 11, color: 'var(--color-neutral-700)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
  badge: {
    fontSize: 11, fontWeight: 600, color: 'var(--color-accent-700)',
    background: 'var(--color-accent-100)', padding: '2px 6px', borderRadius: 4, flexShrink: 0,
  },
  addBtn: {
    display: 'flex', alignItems: 'center', justifyContent: 'center',
    width: 26, height: 26, borderRadius: 5,
    border: '1px solid var(--color-divider)',
    background: 'var(--color-surface)', color: 'var(--color-neutral-700)',
    cursor: 'pointer', flexShrink: 0,
  },
  dim: { fontSize: 13, color: 'var(--color-neutral-600)', padding: '8px 0' },
}
