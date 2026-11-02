import { useEffect, useState, useCallback } from 'react'
import { XIcon, Trash2Icon, CheckIcon } from 'lucide-react'
import {
  apiListUsers, apiCreateUser, apiUpdateUser, apiDeleteUser, type ManagedUser,
} from '../../api/auth'
import { s } from './adminStyles'

const ROLE_OPTIONS = ['admin', 'advanced', 'basic'] as const

export default function UsersTab({ currentUserId }: { currentUserId: number }) {
  const [users, setUsers] = useState<ManagedUser[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  // New user form
  const [newUsername, setNewUsername] = useState('')
  const [newPin, setNewPin] = useState('')
  const [newRole, setNewRole] = useState<string>('basic')
  const [creating, setCreating] = useState(false)
  const [createError, setCreateError] = useState('')

  // Per-row inline PIN change state
  const [pinEditing, setPinEditing] = useState<Record<number, string>>({})
  const [pinSaving, setPinSaving] = useState<Record<number, boolean>>({})

  // Per-row delete confirm
  const [deleteConfirm, setDeleteConfirm] = useState<Record<number, boolean>>({})

  const load = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      setUsers(await apiListUsers())
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to load users')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => { load() }, [load])

  async function handleRoleChange(user: ManagedUser, role: string) {
    try {
      await apiUpdateUser(user.id, { role })
      setUsers(u => u.map(x => x.id === user.id ? { ...x, role } : x))
    } catch { /* silent — role reverts visually */ }
  }

  async function handleToggleActive(user: ManagedUser) {
    try {
      await apiUpdateUser(user.id, { is_active: !user.is_active })
      setUsers(u => u.map(x => x.id === user.id ? { ...x, is_active: !x.is_active } : x))
    } catch { /* silent */ }
  }

  async function handlePinSave(user: ManagedUser) {
    const pin = pinEditing[user.id] ?? ''
    if (pin.length < 4) return
    setPinSaving(p => ({ ...p, [user.id]: true }))
    try {
      await apiUpdateUser(user.id, { pin })
      setPinEditing(p => { const n = { ...p }; delete n[user.id]; return n })
    } catch { /* silent */ } finally {
      setPinSaving(p => ({ ...p, [user.id]: false }))
    }
  }

  async function handleDelete(user: ManagedUser) {
    if (!deleteConfirm[user.id]) {
      setDeleteConfirm(d => ({ ...d, [user.id]: true }))
      return
    }
    try {
      await apiDeleteUser(user.id)
      setUsers(u => u.filter(x => x.id !== user.id))
    } catch { /* silent */ } finally {
      setDeleteConfirm(d => { const n = { ...d }; delete n[user.id]; return n })
    }
  }

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault()
    if (!newUsername.trim() || newPin.length < 4) return
    setCreating(true)
    setCreateError('')
    try {
      const user = await apiCreateUser(newUsername.trim(), newPin, newRole)
      setUsers(u => [...u, user])
      setNewUsername('')
      setNewPin('')
      setNewRole('basic')
    } catch (e) {
      setCreateError(e instanceof Error ? e.message : 'Failed to create user')
    } finally {
      setCreating(false)
    }
  }

  if (loading) return <div style={s.dimText}>Loading users…</div>
  if (error) return <div style={s.errorText}>{error}</div>

  return (
    <div>
      <div style={s.sectionLabel}>Users</div>

      {/* User list */}
      <div style={s.userList}>
        {users.map(user => {
          const isSelf = user.id === currentUserId
          const pinVal = pinEditing[user.id]
          const isEditing = pinVal !== undefined

          return (
            <div key={user.id} style={{ ...s.userRow, opacity: user.is_active ? 1 : 0.5 }}>
              {/* Avatar */}
              <div style={s.avatar}>{(user.first_name ?? user.username).charAt(0).toUpperCase()}</div>

              {/* Name + badges */}
              <div style={s.userInfo}>
                <span style={s.userName}>{user.first_name ?? user.username}</span>
                <span style={{ fontSize: 11, color: 'var(--color-neutral-600)' }}>{user.username}</span>
                {isSelf && <span style={s.badge}>You</span>}
                {!user.is_active && <span style={{ ...s.badge, background: 'var(--color-warning-bg)', color: 'var(--color-warning-text)' }}>Inactive</span>}
              </div>

              {/* Role dropdown */}
              <select
                style={s.select}
                value={user.role}
                onChange={e => handleRoleChange(user, e.target.value)}
              >
                {ROLE_OPTIONS.map(r => (
                  <option key={r} value={r}>{r.charAt(0).toUpperCase() + r.slice(1)}</option>
                ))}
              </select>

              {/* PIN change */}
              {isEditing ? (
                <div style={s.pinRow}>
                  <input
                    style={{ ...s.input, width: 72 }}
                    type="password"
                    inputMode="numeric"
                    maxLength={6}
                    placeholder="New PIN"
                    value={pinVal}
                    onChange={e => setPinEditing(p => ({ ...p, [user.id]: e.target.value.replace(/\D/g, '') }))}
                    autoFocus
                  />
                  <button
                    style={s.iconBtn}
                    onClick={() => handlePinSave(user)}
                    disabled={pinSaving[user.id] || pinVal.length < 4}
                    aria-label="Save PIN"
                  >
                    <CheckIcon size={13} />
                  </button>
                  <button
                    style={s.iconBtn}
                    onClick={() => setPinEditing(p => { const n = { ...p }; delete n[user.id]; return n })}
                    aria-label="Cancel"
                  >
                    <XIcon size={13} />
                  </button>
                </div>
              ) : (
                <button
                  style={s.smallBtn}
                  onClick={() => setPinEditing(p => ({ ...p, [user.id]: '' }))}
                >
                  PIN
                </button>
              )}

              {/* Deactivate toggle */}
              {!isSelf && (
                <button
                  style={s.smallBtn}
                  onClick={() => handleToggleActive(user)}
                >
                  {user.is_active ? 'Deactivate' : 'Activate'}
                </button>
              )}

              {/* Delete */}
              {!isSelf && (
                <button
                  style={{
                    ...s.smallBtn,
                    // Spread, not undefined longhands: React would reset border-color to currentColor
                  ...(deleteConfirm[user.id] ? { color: 'var(--color-danger)', borderColor: 'var(--color-danger)' } : {}),
                  }}
                  onClick={() => handleDelete(user)}
                >
                  {deleteConfirm[user.id] ? 'Confirm?' : <Trash2Icon size={15} aria-label="Delete user" />}
                </button>
              )}
            </div>
          )
        })}
      </div>

      {/* Add user form */}
      <div style={s.sectionLabel2}>Add user</div>
      <form style={s.addForm} onSubmit={handleCreate}>
        <input
          style={{ ...s.input, flex: 1 }}
          type="text"
          placeholder="Username"
          value={newUsername}
          onChange={e => setNewUsername(e.target.value)}
          disabled={creating}
        />
        <input
          style={{ ...s.input, width: 80 }}
          type="password"
          inputMode="numeric"
          maxLength={6}
          placeholder="PIN"
          value={newPin}
          onChange={e => setNewPin(e.target.value.replace(/\D/g, ''))}
          disabled={creating}
        />
        <select
          style={{ ...s.select, height: 32 }}
          value={newRole}
          onChange={e => setNewRole(e.target.value)}
          disabled={creating}
        >
          {ROLE_OPTIONS.map(r => (
            <option key={r} value={r}>{r.charAt(0).toUpperCase() + r.slice(1)}</option>
          ))}
        </select>
        <button
          type="submit"
          style={{
            ...s.smallBtn,
            background: 'var(--color-accent)',
            color: 'var(--color-bg)',
            opacity: creating || !newUsername.trim() || newPin.length < 4 ? 0.4 : 1,
          }}
          disabled={creating || !newUsername.trim() || newPin.length < 4}
        >
          Add
        </button>
      </form>
      {createError && <div style={{ ...s.errorText, marginTop: 6 }}>{createError}</div>}
    </div>
  )
}
