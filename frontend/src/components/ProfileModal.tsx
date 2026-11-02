import { useState, useCallback } from 'react'
import { PlusIcon, SquarePenIcon, CheckIcon, XIcon } from 'lucide-react'
import { useUiStore } from '../store/uiStore'
import { useAuthStore } from '../store/authStore'
import { apiRecentHistory, apiTopHistory, type HistoryEntry } from '../api/history'
import { enqueueWithFeedback } from '../api/enqueueWithFeedback'
import { Dialog } from './ui/Dialog'
import { IconButton } from './ui/Button'
import { Kicker } from './ui/Kicker'
import { SegmentedControl } from './ui/SegmentedControl'
import CoverArt from './CoverArt'

type ProfileTab = 'profile' | 'recent' | 'top'

const ROLE_LABELS: Record<string, string> = {
  admin: 'Admin',
  advanced: 'Advanced',
  basic: 'Basic',
}

// ---------------------------------------------------------------------------
// History list (shared by Recent and Top)
// ---------------------------------------------------------------------------
function HistoryList({ entries, loading, showCount }: {
  entries: HistoryEntry[]
  loading: boolean
  showCount: boolean
}) {
  const [enqueueing, setEnqueueing] = useState<Record<number, boolean>>({})

  async function handleEnqueue(entry: HistoryEntry) {
    setEnqueueing(e => ({ ...e, [entry.media_id]: true }))
    // Same toast as the library: where it landed, or "already in the queue"
    await enqueueWithFeedback({ id: entry.media_id, title: entry.title })
    setEnqueueing(e => ({ ...e, [entry.media_id]: false }))
  }

  if (loading) return <div style={st.dim}>Loading…</div>
  if (!entries.length) return <div style={st.dim}>Nothing here yet. Play some music!</div>

  return (
    <div role="list">
      {entries.map((e, i) => (
        <div key={e.media_id} role="listitem" style={st.row}>
          {showCount && <span style={st.rank}>{String(i + 1).padStart(2, '0')}</span>}
          <CoverArt url={e.cover_url} type="audio" size={40} radius={4} style={st.thumb} />
          <div style={st.rowInfo}>
            <div style={st.rowTitle}>{e.title}</div>
            {e.artist_name && <div style={st.rowSub}>{e.artist_name}</div>}
          </div>
          {showCount && <span style={st.count}>{e.play_count} {e.play_count === 1 ? 'play' : 'plays'}</span>}
          <IconButton
            aria-label={`Add ${e.title} to queue`}
            onClick={() => handleEnqueue(e)}
            disabled={!!enqueueing[e.media_id]}
            style={{ width: 40, minHeight: 40 }}
          >
            <PlusIcon size={18} aria-hidden="true" />
          </IconButton>
        </div>
      ))}
    </div>
  )
}

// ---------------------------------------------------------------------------
// Dialog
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

  function selectTab(next: ProfileTab) {
    setTab(next)
    if (next === 'recent') loadRecent()
    else if (next === 'top') loadTop()
  }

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
  const roleLabel = user ? (ROLE_LABELS[user.role] ?? user.role) : 'Not signed in'

  const tabs: { value: ProfileTab; label: string }[] = user
    ? [{ value: 'profile', label: 'Profile' }, { value: 'recent', label: 'Recent' }, { value: 'top', label: 'Top' }]
    : []

  return (
    <Dialog title="Profile & history" ariaLabel="Profile" onClose={() => setProfileOpen(false)} maxWidth={480}>
      {tabs.length > 0 && (
        <div style={st.tabs}>
          <SegmentedControl options={tabs} value={tab} onChange={selectTab} aria-label="Profile sections" />
        </div>
      )}

      {tab === 'profile' && (
        <>
          <div style={st.identity}>
            <div style={st.avatar} aria-hidden="true">{initials}</div>
            <div style={{ flex: 1, minWidth: 0 }}>
              {editingName ? (
                <div style={st.nameRow}>
                  <input
                    style={st.nameInput}
                    autoFocus
                    aria-label="First name"
                    value={nameInput}
                    onChange={e => setNameInput(e.target.value)}
                    onKeyDown={e => {
                      if (e.key === 'Enter') saveFirstName()
                      // Escape cancels the edit, not the dialog
                      if (e.key === 'Escape') { e.stopPropagation(); setEditingName(false) }
                    }}
                    disabled={savingName}
                    maxLength={64}
                  />
                  <IconButton aria-label="Save name" onClick={saveFirstName} disabled={savingName} style={st.smallIcon}>
                    <CheckIcon size={16} aria-hidden="true" />
                  </IconButton>
                  <IconButton aria-label="Cancel" onClick={() => setEditingName(false)} disabled={savingName} style={st.smallIcon}>
                    <XIcon size={16} aria-hidden="true" />
                  </IconButton>
                </div>
              ) : (
                <div style={st.nameRow}>
                  <div style={st.name}>{displayFirstName}</div>
                  {user && (
                    <IconButton
                      variant="ghost"
                      aria-label="Edit first name"
                      onClick={() => { setNameInput(user.first_name ?? user.username); setNameError(''); setEditingName(true) }}
                      style={st.smallIcon}
                    >
                      <SquarePenIcon size={16} aria-hidden="true" />
                    </IconButton>
                  )}
                </div>
              )}
              {nameError && <div role="alert" style={st.error}>{nameError}</div>}
            </div>
          </div>

          <div style={st.facts}>
            {user && (
              <div style={st.fact}>
                <Kicker tone="muted">Username</Kicker>
                <div style={st.factValue}>{user.username}</div>
              </div>
            )}
            <div style={st.fact}>
              <Kicker tone="muted">Account</Kicker>
              <div style={st.factValue}>{roleLabel}</div>
            </div>
          </div>

          {!user && (
            <div style={st.note}>Sign in or register from the user menu to keep a play history.</div>
          )}
        </>
      )}
      {tab === 'recent' && <HistoryList entries={recent} loading={loadingRecent} showCount={false} />}
      {tab === 'top' && <HistoryList entries={top} loading={loadingTop} showCount={true} />}
    </Dialog>
  )
}

const st: Record<string, React.CSSProperties> = {
  tabs: { marginBottom: 16 },
  identity: { display: 'flex', alignItems: 'center', gap: 14, marginBottom: 16 },
  avatar: {
    width: 56,
    height: 56,
    borderRadius: '50%',
    background: 'var(--color-accent)',
    color: 'var(--color-bg)',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    font: '600 26px var(--font-heading)',
    flexShrink: 0,
  },
  nameRow: { display: 'flex', alignItems: 'center', gap: 6 },
  name: { font: '600 28px/1.1 var(--font-heading)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
  nameInput: {
    flex: 1,
    minWidth: 0,
    height: 40,
    padding: '0 10px',
    font: 'inherit',
    fontSize: 18,
    border: '1px solid var(--color-divider)',
    borderRadius: 'var(--radius-sm)',
    background: 'var(--color-surface)',
    color: 'var(--color-text)',
  },
  smallIcon: { width: 36, minHeight: 36 },
  error: { fontSize: 14, color: 'var(--color-danger)', marginTop: 4 },
  facts: { display: 'flex', gap: 24, flexWrap: 'wrap', padding: '12px 0', borderTop: '1px solid var(--color-divider)' },
  fact: { display: 'flex', flexDirection: 'column', gap: 2 },
  factValue: { fontSize: 17 },
  note: {
    marginTop: 12,
    padding: '10px 12px',
    fontSize: 15,
    color: 'var(--color-neutral-700)',
    border: '1px solid var(--color-divider)',
    borderRadius: 'var(--radius-md)',
  },
  row: {
    display: 'flex',
    alignItems: 'center',
    gap: 12,
    minHeight: 56,
    borderBottom: '1px solid var(--color-divider)',
  },
  rank: { width: 26, font: '600 18px var(--font-heading)', color: 'var(--color-accent-700)', flexShrink: 0 },
  thumb: { border: '1px solid var(--color-divider)', flexShrink: 0 },
  rowInfo: { flex: 1, minWidth: 0 },
  rowTitle: { fontSize: 17, fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
  rowSub: { fontSize: 15, color: 'var(--color-neutral-700)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
  count: { fontSize: 14, color: 'var(--color-neutral-700)', flexShrink: 0, fontVariantNumeric: 'tabular-nums' },
  dim: { fontSize: 15, color: 'var(--color-neutral-700)', padding: '12px 0' },
}
