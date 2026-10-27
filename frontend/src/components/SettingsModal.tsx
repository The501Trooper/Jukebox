import { useEffect, useState, useCallback, useRef } from 'react'
import { XIcon, Trash2Icon, CheckIcon, ChevronDownIcon, ChevronRightIcon } from 'lucide-react'
import { useUiStore, UI_SCALE_OPTIONS, UI_SCALE_LABELS } from '../store/uiStore'
import { useConfigStore } from '../store/configStore'
import { useAuthStore } from '../store/authStore'
import {
  apiListUsers, apiCreateUser, apiUpdateUser, apiDeleteUser,
  type ManagedUser,
} from '../api/auth'
import {
  apiGetConfig, apiUpdateConfig,
  apiListMediaRoots, apiAddMediaRoot, apiDeleteMediaRoot, apiUpdateMediaRoot, apiTriggerScan, apiScanStatus,
  apiEnrichStatus, apiMissingCount, apiPurgeMissing,
  apiEnrichMetadataStatus, apiTriggerUpdateMetadata,
  apiCreateBackup, apiListBackups, apiRestoreBackup, apiUploadBackup,
  apiUploadDefaultCover, apiDeleteDefaultCover,
  apiListProblemFiles, apiClearProblemFile,
  apiBumpersStatus,
  apiGetConvertPreview, apiStartConvert, type ConvertPreview,
  type ScanStatus, type EnrichStatus, type EnrichMetadataStatus, type BackupEntry, type ProblemFile,
} from '../api/admin'
import DirectoryBrowserModal from './DirectoryBrowserModal'

type Theme = 'light' | 'dark' | 'auto'
type Tab = 'appearance' | 'users' | 'app' | 'library' | 'issues' | 'downloader'

const THEME_OPTIONS: { value: Theme; label: string }[] = [
  { value: 'auto', label: 'Auto' },
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' },
]

const ROLE_OPTIONS = ['admin', 'advanced', 'basic'] as const

// ---------------------------------------------------------------------------
// Appearance tab
// ---------------------------------------------------------------------------
function AppearanceTab() {
  const { theme, setTheme, uiScale, setUiScale } = useUiStore()
  const { user } = useAuthStore()
  const userId = user ? String(user.id) : null
  return (
    <div style={s.section}>
      <div style={s.sectionLabel}>Appearance</div>
      <div style={s.row}>
        <span style={s.fieldLabel}>Theme</span>
        <div style={s.themeButtons}>
          {THEME_OPTIONS.map(({ value, label }) => (
            <button
              key={value}
              style={{ ...s.themeBtn, ...(theme === value ? s.themeBtnActive : {}) }}
              onClick={() => setTheme(value)}
            >
              {label}
            </button>
          ))}
        </div>
      </div>
      <div style={s.row}>
        <span style={s.fieldLabel}>Text size</span>
        <div style={s.scaleSlider}>
          <input
            type="range"
            min={0}
            max={UI_SCALE_OPTIONS.length - 1}
            step={1}
            value={UI_SCALE_OPTIONS.indexOf(uiScale as typeof UI_SCALE_OPTIONS[number])}
            onChange={(e) => setUiScale(UI_SCALE_OPTIONS[Number(e.target.value)], userId)}
            style={{ flex: 1, accentColor: 'var(--text-primary)' }}
            aria-label="Text size"
          />
          <span style={s.scaleValue}>{UI_SCALE_LABELS[uiScale]}</span>
        </div>
      </div>
    </div>
  )
}

// ---------------------------------------------------------------------------
// Users tab
// ---------------------------------------------------------------------------
function UsersTab({ currentUserId }: { currentUserId: number }) {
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
                <span style={{ fontSize: 11, color: 'var(--text-tertiary)' }}>{user.username}</span>
                {isSelf && <span style={s.badge}>You</span>}
                {!user.is_active && <span style={{ ...s.badge, background: 'var(--bg-warning)', color: 'var(--text-warning)' }}>Inactive</span>}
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
                    color: deleteConfirm[user.id] ? 'var(--text-danger)' : undefined,
                    borderColor: deleteConfirm[user.id] ? 'var(--text-danger)' : undefined,
                  }}
                  onClick={() => handleDelete(user)}
                >
                  {deleteConfirm[user.id] ? 'Confirm?' : <Trash2Icon size={13} />}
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
            background: 'var(--text-primary)',
            color: 'var(--bg-primary)',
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

// ---------------------------------------------------------------------------
// App tab
// ---------------------------------------------------------------------------
function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

function BackupsSection() {
  const [backups, setBackups] = useState<BackupEntry[]>([])
  const [creating, setCreating] = useState(false)
  const [uploading, setUploading] = useState(false)
  const [confirmRestore, setConfirmRestore] = useState<string | null>(null)
  const [restoring, setRestoring] = useState(false)
  const [feedback, setFeedback] = useState('')
  const [feedbackOk, setFeedbackOk] = useState(true)

  function showFeedback(msg: string, ok = true) {
    setFeedbackOk(ok)
    setFeedback(msg)
    setTimeout(() => setFeedback(''), ok ? 3000 : 5000)
  }

  function loadBackups() {
    apiListBackups().then(setBackups).catch(() => {})
  }

  useEffect(() => { loadBackups() }, [])

  async function handleCreate() {
    setCreating(true)
    try {
      const entry = await apiCreateBackup()
      showFeedback(`Backup created: ${entry.filename}`)
      loadBackups()
    } catch (e: any) {
      showFeedback(e.message ?? 'Backup failed', false)
    } finally {
      setCreating(false)
    }
  }

  async function handleRestore(filename: string) {
    setRestoring(true)
    try {
      await apiRestoreBackup(filename)
      showFeedback('Restored. Restart the container to apply changes.')
      setConfirmRestore(null)
    } catch (e: any) {
      showFeedback(e.message ?? 'Restore failed', false)
    } finally {
      setRestoring(false)
    }
  }

  function handleUploadClick() {
    const input = document.createElement('input')
    input.type = 'file'
    input.accept = '.db'
    input.onchange = async () => {
      const file = input.files?.[0]
      if (!file) return
      setUploading(true)
      try {
        await apiUploadBackup(file)
        showFeedback('Backup imported successfully')
        loadBackups()
      } catch (e: any) {
        showFeedback(e.message ?? 'Upload failed', false)
      } finally {
        setUploading(false)
      }
    }
    input.click()
  }

  return (
    <div style={s.section}>
      <div style={s.sectionLabel}>Backups</div>

      <div style={{ display: 'flex', gap: 8, marginBottom: 12, flexWrap: 'wrap', alignItems: 'center' }}>
        <button
          style={{ ...s.smallBtn, background: 'var(--text-primary)', color: 'var(--bg-primary)', opacity: creating ? 0.5 : 1 }}
          onClick={handleCreate}
          disabled={creating}
        >
          {creating ? 'Creating…' : 'Create Backup'}
        </button>
        <button
          style={{ ...s.smallBtn, opacity: uploading ? 0.5 : 1 }}
          onClick={handleUploadClick}
          disabled={uploading}
        >
          {uploading ? 'Uploading…' : 'Import Backup'}
        </button>
        {feedback && (
          <span style={{ fontSize: 11, color: feedbackOk ? 'var(--text-info)' : 'var(--text-danger)' }}>
            {feedback}
          </span>
        )}
      </div>

      {backups.length === 0 ? (
        <div style={s.dimText}>No backups yet.</div>
      ) : (
        <div style={s.rootList}>
          {backups.map(b => (
            <div key={b.filename} style={s.rootRow}>
              <div style={s.rootInfo}>
                <div style={s.rootPath}>{b.filename}</div>
                <div style={s.rootMeta}>
                  {formatBytes(b.size_bytes)} · {new Date(b.created_at).toLocaleString()}
                </div>
              </div>
              {confirmRestore === b.filename ? (
                <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                  <span style={{ fontSize: 11, color: 'var(--text-danger)' }}>Overwrite live DB?</span>
                  <button
                    style={{ ...s.smallBtn, background: 'var(--text-danger)', color: '#fff', opacity: restoring ? 0.5 : 1 }}
                    onClick={() => handleRestore(b.filename)}
                    disabled={restoring}
                  >
                    {restoring ? 'Restoring…' : 'Confirm'}
                  </button>
                  <button style={s.smallBtn} onClick={() => setConfirmRestore(null)} disabled={restoring}>
                    Cancel
                  </button>
                </div>
              ) : (
                <button style={s.smallBtn} onClick={() => setConfirmRestore(b.filename)}>
                  Restore
                </button>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

function AppTab() {
  const { setJukeboxName } = useConfigStore()

  const [limit, setLimit] = useState<number | null>(null)
  const [draft, setDraft] = useState('')

  const [nameValue, setNameValue] = useState<string | null>(null)
  const [nameDraft, setNameDraft] = useState('')
  const [nameError, setNameError] = useState('')

  const [saving, setSaving] = useState(false)
  const [feedback, setFeedback] = useState('')

  const [hasDefaultCover, setHasDefaultCover] = useState(false)
  const [coverKey, setCoverKey] = useState(0) // bumped to bust the img cache
  const [coverUploading, setCoverUploading] = useState(false)
  const [coverFeedback, setCoverFeedback] = useState('')

  // Bumper settings
  const [bumpersEnabled, setBumpersEnabled] = useState(false)
  const [bumperInterval, setBumperInterval] = useState('5')
  const [bumperEligible, setBumperEligible] = useState<number | null>(null)
  const [bumperFeedback, setBumperFeedback] = useState('')

  // Player name ("Living Room TV"); blank = use the jukebox name
  const [playerNameDraft, setPlayerNameDraft] = useState('')
  const [playerNameSaving, setPlayerNameSaving] = useState(false)
  const [playerNameFeedback, setPlayerNameFeedback] = useState('')

  // Player: Up Next card duration in seconds (loaded with the rest, see connectLoaded)
  const [upNextDraft, setUpNextDraft] = useState('')
  const [upNextSaving, setUpNextSaving] = useState(false)
  const [upNextFeedback, setUpNextFeedback] = useState('')

  // Guest onboarding ("Join from your phone")
  const [connectLoaded, setConnectLoaded] = useState(false)
  const [wifiDraft, setWifiDraft] = useState('')
  const [addressDraft, setAddressDraft] = useState('')
  const [connectSaving, setConnectSaving] = useState(false)
  const [connectFeedback, setConnectFeedback] = useState('')

  useEffect(() => {
    // Under StrictMode this effect runs twice. Without the guard, the first
    // run's response enables the fields and the second overwrites whatever
    // the admin typed in between.
    let cancelled = false
    apiGetConfig().then(cfg => {
      if (cancelled) return
      setWifiDraft(cfg.wifi_network_name)
      setAddressDraft(cfg.guest_address)
      setConnectLoaded(true)
      setLimit(cfg.guest_queue_limit_per_hour)
      setDraft(String(cfg.guest_queue_limit_per_hour))
      setNameValue(cfg.jukebox_name)
      setNameDraft(cfg.jukebox_name)
      setHasDefaultCover(cfg.has_default_cover_art)
      setBumpersEnabled(cfg.bumpers_enabled)
      setBumperInterval(String(cfg.bumper_interval_songs))
      setUpNextDraft(String(cfg.player_up_next_seconds))
      setPlayerNameDraft(cfg.player_name)
    }).catch(() => {})
    apiBumpersStatus().then(bs => setBumperEligible(bs.eligible_count)).catch(() => {})
    return () => { cancelled = true }
  }, [])

  async function handleToggleBumpersEnabled(next: boolean) {
    setBumpersEnabled(next)
    setBumperFeedback('')
    try {
      await apiUpdateConfig({ bumpers_enabled: next })
    } catch {
      setBumpersEnabled(!next) // revert optimistic update on failure
      setBumperFeedback('Failed to save')
      setTimeout(() => setBumperFeedback(''), 2000)
    }
  }

  async function handleSaveConnect() {
    setConnectSaving(true)
    setConnectFeedback('')
    try {
      await apiUpdateConfig({ wifi_network_name: wifiDraft, guest_address: addressDraft })
      // Backend trims and strips any pasted http:// or path — show what was stored
      const cfg = await apiGetConfig()
      setWifiDraft(cfg.wifi_network_name)
      setAddressDraft(cfg.guest_address)
      setConnectFeedback('Saved')
      setTimeout(() => setConnectFeedback(''), 2000)
    } catch (err: unknown) {
      setConnectFeedback(err instanceof Error ? err.message : 'Failed to save')
    } finally {
      setConnectSaving(false)
    }
  }

  async function handleSaveBumperSettings() {
    const interval = parseInt(bumperInterval, 10)
    if (!Number.isFinite(interval) || interval < 1) return
    setBumperFeedback('')
    try {
      await apiUpdateConfig({ bumpers_enabled: bumpersEnabled, bumper_interval_songs: interval })
      setBumperFeedback('Saved')
      setTimeout(() => setBumperFeedback(''), 2000)
    } catch {
      setBumperFeedback('Failed to save')
    }
  }

  async function handleUploadCover(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    if (!file) return
    e.target.value = ''
    setCoverUploading(true)
    setCoverFeedback('')
    try {
      await apiUploadDefaultCover(file)
      setHasDefaultCover(true)
      setCoverKey(k => k + 1)
      setCoverFeedback('Saved')
      setTimeout(() => setCoverFeedback(''), 2000)
    } catch (err: unknown) {
      setCoverFeedback(err instanceof Error ? err.message : 'Upload failed')
    } finally {
      setCoverUploading(false)
    }
  }

  async function handleRemoveCover() {
    setCoverUploading(true)
    setCoverFeedback('')
    try {
      await apiDeleteDefaultCover()
      setHasDefaultCover(false)
      setCoverKey(k => k + 1)
      setCoverFeedback('Removed')
      setTimeout(() => setCoverFeedback(''), 2000)
    } catch {
      setCoverFeedback('Failed to remove')
    } finally {
      setCoverUploading(false)
    }
  }

  async function handleSavePlayerName() {
    setPlayerNameSaving(true)
    setPlayerNameFeedback('')
    try {
      await apiUpdateConfig({ player_name: playerNameDraft })
      const stored = playerNameDraft.trim()
      setPlayerNameDraft(stored)
      useConfigStore.getState().setPlayerName(stored)
      setPlayerNameFeedback('Saved')
      setTimeout(() => setPlayerNameFeedback(''), 2000)
    } catch {
      setPlayerNameFeedback('Failed to save')
    } finally {
      setPlayerNameSaving(false)
    }
  }

  async function handleSaveUpNext() {
    const val = parseInt(upNextDraft, 10)
    if (isNaN(val) || val < 0 || val > 30) {
      setUpNextFeedback('Use 0–30')
      return
    }
    setUpNextSaving(true)
    setUpNextFeedback('')
    try {
      await apiUpdateConfig({ player_up_next_seconds: val })
      setUpNextDraft(String(val))
      setUpNextFeedback('Saved')
      setTimeout(() => setUpNextFeedback(''), 2000)
    } catch {
      setUpNextFeedback('Failed to save')
    } finally {
      setUpNextSaving(false)
    }
  }

  async function handleSaveLimit() {
    const val = parseInt(draft, 10)
    if (isNaN(val) || val < 1 || val > 20) return
    setSaving(true)
    setFeedback('')
    try {
      await apiUpdateConfig({ guest_queue_limit_per_hour: val })
      setLimit(val)
      setFeedback('Saved')
      setTimeout(() => setFeedback(''), 2000)
    } catch {
      setFeedback('Failed to save')
    } finally {
      setSaving(false)
    }
  }

  async function handleSaveName() {
    const trimmed = nameDraft.trim()
    if (!trimmed) {
      setNameError('Name cannot be empty')
      return
    }
    setNameError('')
    setSaving(true)
    setFeedback('')
    try {
      await apiUpdateConfig({ jukebox_name: trimmed })
      setNameValue(trimmed)
      setNameDraft(trimmed)
      setJukeboxName(trimmed)
      setFeedback('Saved')
      setTimeout(() => setFeedback(''), 2000)
    } catch {
      setFeedback('Failed to save')
    } finally {
      setSaving(false)
    }
  }

  return (
    <>
      <div style={s.section}>
        <div style={s.sectionLabel}>Branding</div>
        <div style={s.row}>
          <div>
            <div style={s.fieldLabel}>Jukebox Name</div>
            <div style={s.fieldHint}>Displayed in the header and browser tab title</div>
            {nameError && (
              <div style={{ fontSize: 11, color: 'var(--text-danger)', marginTop: 2 }}>{nameError}</div>
            )}
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <input
              style={{ ...s.input, width: 140 }}
              type="text"
              value={nameDraft}
              onChange={e => { setNameDraft(e.target.value); setNameError('') }}
              disabled={nameValue === null || saving}
              maxLength={64}
            />
            <button
              style={{
                ...s.smallBtn,
                background: 'var(--text-primary)',
                color: 'var(--bg-primary)',
                opacity: saving ? 0.5 : 1,
              }}
              onClick={handleSaveName}
              disabled={saving || nameValue === null}
            >
              Save
            </button>
            {feedback && (
              <span style={{ fontSize: 11, color: feedback === 'Saved' ? 'var(--text-info)' : 'var(--text-danger)' }}>
                {feedback}
              </span>
            )}
          </div>
        </div>
      </div>
      <div style={s.section}>
        <div style={s.sectionLabel}>Default Cover Art</div>
        <div style={s.row}>
          <div>
            <div style={s.fieldLabel}>Fallback image</div>
            <div style={s.fieldHint}>Shown when a track has no cover art. Leave unset to use the default icon.</div>
            {coverFeedback && (
              <div style={{ fontSize: 11, marginTop: 4, color: coverFeedback === 'Saved' || coverFeedback === 'Removed' ? 'var(--text-info)' : 'var(--text-danger)' }}>
                {coverFeedback}
              </div>
            )}
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            {hasDefaultCover && (
              <img
                key={coverKey}
                src={`/api/admin/config/default-cover?v=${coverKey}`}
                alt="Default cover"
                style={{ width: 48, height: 48, objectFit: 'cover', borderRadius: 4, border: '1px solid var(--border)' }}
              />
            )}
            <label style={{ ...s.smallBtn, cursor: coverUploading ? 'not-allowed' : 'pointer', opacity: coverUploading ? 0.5 : 1, display: 'inline-block' }}>
              {hasDefaultCover ? 'Replace…' : 'Upload image…'}
              <input
                type="file"
                accept="image/jpeg,image/png,image/gif,image/webp"
                style={{ display: 'none' }}
                disabled={coverUploading}
                onChange={handleUploadCover}
              />
            </label>
            {hasDefaultCover && (
              <button
                style={{ ...s.smallBtn, background: 'var(--text-danger)', color: '#fff', opacity: coverUploading ? 0.5 : 1 }}
                onClick={handleRemoveCover}
                disabled={coverUploading}
              >
                Remove
              </button>
            )}
          </div>
        </div>
      </div>
      <div style={s.section}>
        <div style={s.sectionLabel}>Player</div>
        <div style={s.row}>
          <div>
            <label style={s.fieldLabel} htmlFor="cfg-player-name">Player name</label>
            <div style={s.fieldHint}>
              What remotes call the screen that plays the sound, e.g. "Living Room TV". Leave blank to use the jukebox name.
            </div>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <input
              id="cfg-player-name"
              style={{ ...s.input, width: 160 }}
              type="text"
              maxLength={40}
              value={playerNameDraft}
              onChange={e => setPlayerNameDraft(e.target.value)}
              disabled={!connectLoaded || playerNameSaving}
            />
            <button
              style={{
                ...s.smallBtn,
                background: 'var(--text-primary)',
                color: 'var(--bg-primary)',
                opacity: playerNameSaving ? 0.5 : 1,
              }}
              onClick={handleSavePlayerName}
              disabled={!connectLoaded || playerNameSaving}
            >
              Save
            </button>
            {playerNameFeedback && (
              <span style={{ fontSize: 11, color: playerNameFeedback === 'Saved' ? 'var(--text-info)' : 'var(--text-danger)' }}>
                {playerNameFeedback}
              </span>
            )}
          </div>
        </div>
        <div style={s.row}>
          <div>
            <label style={s.fieldLabel} htmlFor="cfg-up-next">Up Next card</label>
            <div style={s.fieldHint}>
              {upNextDraft === '0'
                ? 'Turned off. The Player never shows the Up Next card.'
                : 'Seconds before a track ends that the Player shows the Up Next card. Use 0 to turn it off.'}
              {' '}A Player picks up changes the next time it loads.
            </div>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <input
              id="cfg-up-next"
              style={{ ...s.input, width: 56, textAlign: 'center' }}
              type="number"
              min={0}
              max={30}
              value={upNextDraft}
              onChange={e => setUpNextDraft(e.target.value)}
              disabled={!connectLoaded || upNextSaving}
            />
            <button
              style={{
                ...s.smallBtn,
                background: 'var(--text-primary)',
                color: 'var(--bg-primary)',
                opacity: upNextSaving ? 0.5 : 1,
              }}
              onClick={handleSaveUpNext}
              disabled={!connectLoaded || upNextSaving}
            >
              Save
            </button>
            {upNextFeedback && (
              <span style={{ fontSize: 11, color: upNextFeedback === 'Saved' ? 'var(--text-info)' : 'var(--text-danger)' }}>
                {upNextFeedback}
              </span>
            )}
          </div>
        </div>
      </div>
      <div style={s.section}>
        <div style={s.sectionLabel}>Guest Access</div>
        <div style={s.row}>
          <div>
            <div style={s.fieldLabel}>Queue limit per hour</div>
            <div style={s.fieldHint}>Max tracks a Guest (not signed in) can add per hour</div>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <input
              style={{ ...s.input, width: 56, textAlign: 'center' }}
              type="number"
              min={1}
              max={20}
              value={draft}
              onChange={e => setDraft(e.target.value)}
              disabled={limit === null || saving}
            />
            <button
              style={{
                ...s.smallBtn,
                background: 'var(--text-primary)',
                color: 'var(--bg-primary)',
                opacity: saving ? 0.5 : 1,
              }}
              onClick={handleSaveLimit}
              disabled={saving || limit === null}
            >
              Save
            </button>
            {feedback && (
              <span style={{ fontSize: 11, color: feedback === 'Saved' ? 'var(--text-info)' : 'var(--text-danger)' }}>
                {feedback}
              </span>
            )}
          </div>
        </div>
      </div>
      <div style={s.section}>
        <div style={s.sectionLabel}>Guest Onboarding</div>
        <div style={s.fieldHint}>Shown in "Join from your phone" (Kiosk and Admins, in the user menu)</div>
        <div style={s.row}>
          <div>
            <label style={s.fieldLabel} htmlFor="cfg-wifi-name">Wi-Fi network name</label>
            <div style={s.fieldHint}>The network guests should join. Leave blank to hide this step.</div>
          </div>
          <input
            id="cfg-wifi-name"
            style={{ ...s.input, width: 160 }}
            type="text"
            value={wifiDraft}
            onChange={e => setWifiDraft(e.target.value)}
            disabled={!connectLoaded || connectSaving}
            maxLength={64}
          />
        </div>
        <div style={s.row}>
          <div>
            <label style={s.fieldLabel} htmlFor="cfg-guest-address">Guest address</label>
            <div style={s.fieldHint}>This machine's LAN IP or hostname, e.g. 192.168.1.50. Used for the QR code.</div>
            {connectFeedback && (
              <div style={{ fontSize: 11, marginTop: 2, color: connectFeedback === 'Saved' ? 'var(--text-info)' : 'var(--text-danger)' }}>
                {connectFeedback}
              </div>
            )}
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <input
              id="cfg-guest-address"
              style={{ ...s.input, width: 160 }}
              type="text"
              value={addressDraft}
              onChange={e => setAddressDraft(e.target.value)}
              disabled={!connectLoaded || connectSaving}
              maxLength={255}
              placeholder="192.168.1.50"
            />
            <button
              style={{
                ...s.smallBtn,
                background: 'var(--text-primary)',
                color: 'var(--bg-primary)',
                opacity: connectSaving ? 0.5 : 1,
              }}
              onClick={handleSaveConnect}
              disabled={connectSaving || !connectLoaded}
            >
              Save
            </button>
          </div>
        </div>
      </div>
      <div style={s.section}>
        <div style={s.sectionLabel}>Bumpers</div>
        <div style={s.row}>
          <div>
            <div style={s.fieldLabel}>Enable bumper videos</div>
            <div style={s.fieldHint}>Play a short video between songs, MTV-style. Pick which library to draw from in the Library tab.</div>
          </div>
          <input
            type="checkbox"
            checked={bumpersEnabled}
            onChange={e => handleToggleBumpersEnabled(e.target.checked)}
          />
        </div>
        <div style={s.row}>
          <div>
            <div style={s.fieldLabel}>Songs between bumpers</div>
            <div style={s.fieldHint}>How many songs play before each bumper</div>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <input
              style={{ ...s.input, width: 56, textAlign: 'center' }}
              type="number"
              min={1}
              value={bumperInterval}
              onChange={e => setBumperInterval(e.target.value)}
            />
            <button
              style={{
                ...s.smallBtn,
                background: 'var(--text-primary)',
                color: 'var(--bg-primary)',
              }}
              onClick={handleSaveBumperSettings}
            >
              Save
            </button>
            {bumperFeedback && (
              <span style={{ fontSize: 11, color: bumperFeedback === 'Saved' ? 'var(--text-info)' : 'var(--text-danger)' }}>
                {bumperFeedback}
              </span>
            )}
          </div>
        </div>
        <div style={s.dimText}>
          {bumperEligible === null
            ? 'Checking eligible bumper videos…'
            : bumperEligible === 0
              ? 'No eligible bumper videos found — flag a library as the bumper library in the Library tab and scan it. Only videos longer than 10s are used.'
              : `${bumperEligible} eligible bumper video${bumperEligible === 1 ? '' : 's'} found (longer than 10s).`}
        </div>
      </div>
      <BackupsSection />
    </>
  )
}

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

function LibraryTab() {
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
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 12 }}>
        <div style={s.sectionLabel}>Library Roots</div>
        <div style={{ display: 'flex', gap: 6 }}>
          <button
            style={{ ...s.smallBtn, ...(Object.keys(scanProgress).length > 0 ? { opacity: 0.6 } : {}) }}
            onClick={() => handleScan()}
            disabled={Object.keys(scanProgress).length > 0}
          >
            {Object.keys(scanProgress).length > 0 ? 'Scanning…' : 'Scan All'}
          </button>
          <button
            style={{ ...s.smallBtn, ...(updatingMetadata ? { opacity: 0.6 } : {}) }}
            onClick={handleUpdateMetadata}
            disabled={updatingMetadata}
            title="Re-read tags from files, then fill in missing genre/year and cover art from MusicBrainz"
          >
            {updatingMetadata ? 'Updating…' : 'Update Metadata'}
          </button>
          <button
            style={{
              ...s.smallBtn,
              ...(purging || missingCount === 0 ? { opacity: 0.6 } : {}),
              ...(purgeConfirm ? { color: 'var(--text-danger)', borderColor: 'var(--text-danger)' } : {}),
            }}
            onClick={handlePurgeMissing}
            disabled={purging || missingCount === 0}
            title="Permanently remove media that is no longer found on disk"
          >
            {purging ? 'Removing…' : purgeConfirm ? 'Confirm?' : `Remove Missing (${missingCount})`}
          </button>
        </div>
      </div>

      {rows.length === 0 ? (
        <div style={{ ...s.dimText, marginBottom: 16 }}>No library roots added yet.</div>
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
                  <div style={{ ...s.rootMeta, color: 'var(--text-tertiary)' }}>
                    Scanning… {scanProgress[row.root_id].foldersScanned} folders, {scanProgress[row.root_id].filesUpserted} files
                  </div>
                )}
              </div>
              <label
                style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 11, color: 'var(--text-tertiary)', cursor: 'pointer' }}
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
                  color: deleteConfirm[row.root_id] ? 'var(--text-danger)' : undefined,
                  borderColor: deleteConfirm[row.root_id] ? 'var(--text-danger)' : undefined,
                }}
                onClick={() => handleDelete(row.root_id)}
              >
                {deleteConfirm[row.root_id] ? 'Confirm?' : <Trash2Icon size={13} />}
              </button>
            </div>
          ))}
        </div>
      )}

      {(enrichStatus?.last_run || enrichMetaStatus?.last_run) && (
        <div style={{ fontSize: 11, color: 'var(--text-tertiary)', marginBottom: 8 }}>
          Last "Update Metadata" run ({formatRelativeTime(enrichStatus?.last_run ?? enrichMetaStatus?.last_run ?? null)}):{' '}
          {enrichMetaStatus?.updated ?? 0} genre/year filled · {enrichStatus?.found ?? 0} cover art found{' · '}
          {(enrichStatus?.failed ?? 0) + (enrichMetaStatus?.failed ?? 0)} not found{' · '}
          {(enrichStatus?.skipped ?? 0) + (enrichMetaStatus?.skipped ?? 0)} skipped
        </div>
      )}

      <div style={s.sectionLabel2}>Add Root</div>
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
            background: 'var(--text-primary)',
            color: 'var(--bg-primary)',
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

// ---------------------------------------------------------------------------
// Issues tab
// ---------------------------------------------------------------------------
function IssuesTab() {
  const [files, setFiles] = useState<ProblemFile[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [expanded, setExpanded] = useState(false)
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
    <div>
      <div style={s.section}>
        <button
          style={{ ...s.smallBtn, justifyContent: 'space-between', width: '100%' }}
          onClick={() => setExpanded(e => !e)}
          aria-expanded={expanded}
        >
          <span>Problem Files ({files.length})</span>
          {expanded ? <ChevronDownIcon size={13} /> : <ChevronRightIcon size={13} />}
        </button>

        {expanded && (
          files.length === 0 ? (
            <div style={{ ...s.dimText, marginTop: 8 }}>No problem files reported.</div>
          ) : (
            <div style={{ ...s.rootList, marginTop: 8, maxHeight: 240, overflowY: 'auto' }}>
              {files.map(f => (
                <div key={f.media_file_id} style={s.rootRow}>
                  <div style={s.rootInfo}>
                    <div style={s.rootPath}>{f.title}</div>
                    <div style={s.rootMeta}>
                      {[f.artist_name, f.album_title].filter(Boolean).join(' — ')}
                    </div>
                    <div style={{ ...s.rootMeta, fontFamily: 'monospace' }}>
                      {f.file_path}
                    </div>
                  </div>
                  <button
                    style={{
                      ...s.smallBtn,
                      color: removeConfirm[f.media_file_id] ? 'var(--text-danger)' : undefined,
                      borderColor: removeConfirm[f.media_file_id] ? 'var(--text-danger)' : undefined,
                    }}
                    onClick={() => handleRemoveStatus(f.media_file_id)}
                  >
                    {removeConfirm[f.media_file_id] ? 'Remove Status?' : <XIcon size={13} />}
                  </button>
                </div>
              ))}
            </div>
          )
        )}
      </div>
    </div>
  )
}

// ---------------------------------------------------------------------------
// Downloader tab
// ---------------------------------------------------------------------------

function ConvertMaintenance({ formats }: { formats: string }) {
  const { convertProgress, convertResult, setConvertResult } = useUiStore()
  const [preview, setPreview] = useState<ConvertPreview | null>(null)
  const [confirming, setConfirming] = useState(false)
  const [startError, setStartError] = useState('')

  useEffect(() => {
    apiGetConvertPreview().then(setPreview).catch(() => setPreview(null))
  }, [formats, convertResult])

  const running = !!convertProgress || !!preview?.running
  const total = preview?.total ?? 0

  let summary = 'Checking…'
  if (running) summary = 'Conversion in progress…'
  else if (preview && total === 0) summary = 'All downloaded files are already in your preferred formats.'
  else if (preview) {
    summary = `${total} downloaded file${total === 1 ? '' : 's'} aren't in your preferred formats `
      + `(${preview.video} video, ${preview.audio} audio).`
  }

  async function start() {
    setConfirming(false)
    setStartError('')
    setConvertResult(null)
    try {
      await apiStartConvert()
      setPreview((p) => (p ? { ...p, running: true } : p))
    } catch (err: unknown) {
      setStartError(err instanceof Error ? err.message : 'Failed to start conversion')
    }
  }

  return (
    <div style={s.section}>
      <div style={s.sectionLabel}>Maintenance</div>
      <div style={s.row}>
        <div>
          <div style={s.fieldLabel}>Convert downloads to preferred format</div>
          <div style={s.fieldHint}>{summary}</div>
        </div>
        <button
          style={{ ...s.smallBtn, opacity: running || total === 0 ? 0.5 : 1 }}
          disabled={running || total === 0}
          onClick={() => setConfirming(true)}
        >
          Convert…
        </button>
      </div>

      {confirming && (
        <div role="alertdialog" aria-label="Confirm conversion" style={{ ...s.row, flexDirection: 'column', alignItems: 'stretch', gap: 8 }}>
          <div style={s.fieldHint}>
            Originals are replaced. Audio conversions are lossy. Videos that can't be remuxed are
            re-encoded at low priority and can take several minutes each.
          </div>
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 6 }}>
            <button style={s.smallBtn} onClick={() => setConfirming(false)}>Cancel</button>
            <button style={s.smallBtn} onClick={start}>Convert {total} files</button>
          </div>
        </div>
      )}

      {startError && <div style={s.errorText}>{startError}</div>}

      {convertProgress && (
        <div style={{ ...s.row, flexDirection: 'column', alignItems: 'stretch', gap: 4 }}>
          <progress value={convertProgress.done} max={convertProgress.total} aria-label="Conversion progress" style={{ width: '100%' }} />
          <div style={s.fieldHint}>{convertProgress.done}/{convertProgress.total} — {convertProgress.current}</div>
        </div>
      )}

      {convertResult && !convertProgress && (
        <div style={{ ...s.row, flexDirection: 'column', alignItems: 'stretch', gap: 4 }}>
          <div style={s.fieldHint}>
            Converted {convertResult.converted} ({convertResult.remuxed} remuxed, {convertResult.reencoded} re-encoded,{' '}
            {convertResult.audio} audio) · {convertResult.skipped} skipped · {convertResult.failed} failed
          </div>
          {convertResult.errors.length > 0 && (
            <div style={{ ...s.fieldHint, maxHeight: 90, overflowY: 'auto' }}>
              {convertResult.errors.map((e, i) => <div key={i}>{e}</div>)}
            </div>
          )}
        </div>
      )}
    </div>
  )
}

function DownloaderTab() {
  const [format, setFormat] = useState('mkv')
  const [formatFeedback, setFormatFeedback] = useState('')

  const [audioFormat, setAudioFormat] = useState('m4a')
  const [audioFormatFeedback, setAudioFormatFeedback] = useState('')

  const [templateValue, setTemplateValue] = useState<string | null>(null)
  const [templateDraft, setTemplateDraft] = useState('')
  const [templateFeedback, setTemplateFeedback] = useState('')

  useEffect(() => {
    apiGetConfig().then(cfg => {
      setFormat(cfg.ytdlp_preferred_format)
      setAudioFormat(cfg.ytdlp_audio_format)
      setTemplateValue(cfg.ytdlp_path_template)
      setTemplateDraft(cfg.ytdlp_path_template)
    }).catch(() => {})
  }, [])

  async function handleFormatChange(e: React.ChangeEvent<HTMLSelectElement>) {
    const val = e.target.value
    setFormat(val)
    setFormatFeedback('')
    try {
      await apiUpdateConfig({ ytdlp_preferred_format: val })
      setFormatFeedback('Saved')
      setTimeout(() => setFormatFeedback(''), 2000)
    } catch {
      setFormatFeedback('Failed to save')
    }
  }

  async function handleAudioFormatChange(e: React.ChangeEvent<HTMLSelectElement>) {
    const val = e.target.value
    setAudioFormat(val)
    setAudioFormatFeedback('')
    try {
      await apiUpdateConfig({ ytdlp_audio_format: val })
      setAudioFormatFeedback('Saved')
      setTimeout(() => setAudioFormatFeedback(''), 2000)
    } catch {
      setAudioFormatFeedback('Failed to save')
    }
  }

  async function saveTemplate() {
    const trimmed = templateDraft.trim()
    setTemplateFeedback('')
    try {
      await apiUpdateConfig({ ytdlp_path_template: trimmed })
      setTemplateValue(trimmed)
      setTemplateDraft(trimmed)
      setTemplateFeedback('Saved')
    } catch (err: unknown) {
      setTemplateFeedback(err instanceof Error ? err.message : 'Invalid template')
      setTemplateDraft(templateValue ?? trimmed)
    }
    setTimeout(() => setTemplateFeedback(''), 2500)
  }

  return (
    <>
      <div style={s.section}>
        <div style={s.sectionLabel}>YouTube Downloader</div>
        <div style={s.row}>
          <div>
            <div style={s.fieldLabel}>Preferred Video Format</div>
            <div style={s.fieldHint}>Container yt-dlp targets for downloads. Falls back to MKV if the streams can't be muxed into it.</div>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <select
              style={s.select}
              value={format}
              onChange={handleFormatChange}
              disabled={templateValue === null}
            >
              <option value="mkv">MKV (default — most compatible)</option>
              <option value="mp4">MP4</option>
              <option value="webm">WebM</option>
              <option value="mov">MOV</option>
            </select>
            {formatFeedback && (
              <span style={{ fontSize: 11, color: formatFeedback === 'Saved' ? 'var(--text-info)' : 'var(--text-danger)' }}>
                {formatFeedback}
              </span>
            )}
          </div>
        </div>
        <div style={s.row}>
          <div>
            <div style={s.fieldLabel}>Preferred Audio Format</div>
            <div style={s.fieldHint}>Format for audio-only downloads. Saved as Artist/Album/NN - Title.</div>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <select
              style={s.select}
              value={audioFormat}
              onChange={handleAudioFormatChange}
              disabled={templateValue === null}
              aria-label="Preferred audio format"
            >
              <option value="m4a">M4A / AAC (default — no re-encode)</option>
              <option value="mp3">MP3 (re-encoded)</option>
            </select>
            {audioFormatFeedback && (
              <span style={{ fontSize: 11, color: audioFormatFeedback === 'Saved' ? 'var(--text-info)' : 'var(--text-danger)' }}>
                {audioFormatFeedback}
              </span>
            )}
          </div>
        </div>
        <div style={s.row}>
          <div>
            <div style={s.fieldLabel}>Download Path Template</div>
            <div style={s.fieldHint}>
              Video downloads only. Relative path within the download folder. Variables: <code>{'{artist}'}</code>, <code>{'{title}'}</code>.
              Default: <code>{'{artist}/{artist} - {title}'}</code>
            </div>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <input
              style={{ ...s.input, width: 200 }}
              type="text"
              value={templateDraft}
              onChange={e => setTemplateDraft(e.target.value)}
              onBlur={saveTemplate}
              disabled={templateValue === null}
              placeholder="{artist}/{artist} - {title}"
            />
            {templateFeedback && (
              <span style={{ fontSize: 11, color: templateFeedback === 'Saved' ? 'var(--text-info)' : 'var(--text-danger)' }}>
                {templateFeedback}
              </span>
            )}
          </div>
        </div>
      </div>
      <ConvertMaintenance formats={`${format}/${audioFormat}`} />
    </>
  )
}

// ---------------------------------------------------------------------------
// Main modal
// ---------------------------------------------------------------------------
export default function SettingsModal() {
  const { setSettingsOpen, settingsTab, setSettingsTab } = useUiStore()
  const { user } = useAuthStore()
  const isAdmin = user?.role === 'admin'

  const TABS: { id: Tab; label: string }[] = [
    { id: 'appearance', label: 'Appearance' },
    ...(isAdmin ? [
      { id: 'users' as Tab, label: 'Users' },
      { id: 'app' as Tab, label: 'App' },
      { id: 'library' as Tab, label: 'Library' },
      { id: 'downloader' as Tab, label: 'Downloader' },
      { id: 'issues' as Tab, label: 'Issues' },
    ] : []),
  ]

  useEffect(() => {
    function handleEsc(e: KeyboardEvent) {
      if (e.key === 'Escape') setSettingsOpen(false)
    }
    document.addEventListener('keydown', handleEsc)
    return () => document.removeEventListener('keydown', handleEsc)
  }, [setSettingsOpen])

  return (
    <div
      style={s.overlay}
      onMouseDown={(e) => { if (e.target === e.currentTarget) setSettingsOpen(false) }}
    >
      <div style={s.card} role="dialog" aria-modal="true" aria-label="Settings">
        {/* Header */}
        <div style={s.header}>
          <span style={s.title}>Settings</span>
          <button style={s.close} aria-label="Close settings" onClick={() => setSettingsOpen(false)}>
            <XIcon size={18} />
          </button>
        </div>

        {/* Tab bar — only shown when there are multiple tabs */}
        {TABS.length > 1 && (
          <div style={s.tabBar}>
            {TABS.map(tab => (
              <button
                key={tab.id}
                style={{
                  ...s.tabBtn,
                  ...(settingsTab === tab.id ? s.tabBtnActive : {}),
                }}
                onClick={() => setSettingsTab(tab.id)}
              >
                {tab.label}
              </button>
            ))}
          </div>
        )}

        {/* Body */}
        <div style={s.body}>
          {settingsTab === 'appearance' && <AppearanceTab />}
          {settingsTab === 'users' && isAdmin && <UsersTab currentUserId={user!.id} />}
          {settingsTab === 'app' && isAdmin && <AppTab />}
          {settingsTab === 'library' && isAdmin && <LibraryTab />}
          {settingsTab === 'downloader' && isAdmin && <DownloaderTab />}
          {settingsTab === 'issues' && isAdmin && <IssuesTab />}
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
    width: '100%',
    maxWidth: 520,
    margin: 16,
    boxShadow: '0 8px 32px rgba(0,0,0,0.18)',
    display: 'flex',
    flexDirection: 'column',
    maxHeight: '85vh',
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
  tabBar: {
    display: 'flex',
    borderBottom: '0.5px solid var(--border-tertiary)',
    padding: '0 8px',
    flexShrink: 0,
  },
  tabBtn: {
    padding: '9px 12px',
    fontSize: 13,
    fontWeight: 500,
    cursor: 'pointer',
    background: 'transparent',
    border: 'none',
    borderBottom: '2px solid transparent',
    color: 'var(--text-secondary)',
    fontFamily: 'inherit',
    marginBottom: -1,
  },
  tabBtnActive: {
    color: 'var(--text-primary)',
    borderBottom: '2px solid var(--text-primary)',
  },
  body: {
    padding: 16,
    overflowY: 'auto',
    flex: 1,
  },
  section: { marginBottom: 8 },
  sectionLabel: {
    fontSize: 11,
    fontWeight: 600,
    textTransform: 'uppercase',
    letterSpacing: '0.6px',
    color: 'var(--text-tertiary)',
    marginBottom: 12,
  },
  sectionLabel2: {
    fontSize: 11,
    fontWeight: 600,
    textTransform: 'uppercase',
    letterSpacing: '0.6px',
    color: 'var(--text-tertiary)',
    marginTop: 16,
    marginBottom: 8,
  },
  row: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  fieldLabel: { fontSize: 13, color: 'var(--text-primary)' },
  fieldHint: { fontSize: 11, color: 'var(--text-tertiary)', marginTop: 2 },
  themeButtons: { display: 'flex', gap: 4 },
  themeBtn: {
    fontSize: 12,
    padding: '5px 12px',
    borderRadius: 6,
    border: '0.5px solid var(--border-secondary)',
    background: 'var(--bg-secondary)',
    color: 'var(--text-secondary)',
    cursor: 'pointer',
    fontFamily: 'inherit',
  },
  themeBtnActive: {
    background: 'var(--text-primary)',
    color: 'var(--bg-primary)',
    border: '0.5px solid var(--text-primary)',
  },
  scaleSlider: {
    display: 'flex',
    alignItems: 'center',
    gap: 10,
    flex: 1,
    maxWidth: 200,
  },
  scaleValue: {
    fontSize: 12,
    color: 'var(--text-secondary)',
    minWidth: 36,
    textAlign: 'right',
  },
  userList: {
    display: 'flex',
    flexDirection: 'column',
    gap: 6,
    marginBottom: 4,
  },
  userRow: {
    display: 'flex',
    alignItems: 'center',
    gap: 8,
    padding: '6px 4px',
    borderRadius: 6,
  },
  avatar: {
    width: 28,
    height: 28,
    borderRadius: '50%',
    background: 'var(--bg-tertiary)',
    border: '0.5px solid var(--border-secondary)',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    fontSize: 12,
    fontWeight: 600,
    color: 'var(--text-secondary)',
    flexShrink: 0,
  },
  userInfo: {
    flex: 1,
    display: 'flex',
    alignItems: 'center',
    gap: 6,
    minWidth: 0,
  },
  userName: {
    fontSize: 13,
    fontWeight: 500,
    color: 'var(--text-primary)',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  badge: {
    fontSize: 10,
    fontWeight: 600,
    padding: '1px 5px',
    borderRadius: 4,
    background: 'var(--bg-info)',
    color: 'var(--text-info)',
    flexShrink: 0,
  },
  select: {
    fontSize: 12,
    padding: '3px 6px',
    borderRadius: 5,
    border: '0.5px solid var(--border-secondary)',
    background: 'var(--bg-secondary)',
    color: 'var(--text-primary)',
    fontFamily: 'inherit',
    cursor: 'pointer',
  },
  pinRow: { display: 'flex', alignItems: 'center', gap: 4 },
  input: {
    padding: '5px 8px',
    borderRadius: 6,
    border: '0.5px solid var(--border-secondary)',
    background: 'var(--bg-secondary)',
    color: 'var(--text-primary)',
    fontSize: 13,
    fontFamily: 'inherit',
    outline: 'none',
    boxSizing: 'border-box',
  },
  smallBtn: {
    fontSize: 11,
    padding: '4px 8px',
    borderRadius: 5,
    border: '0.5px solid var(--border-secondary)',
    background: 'var(--bg-secondary)',
    color: 'var(--text-secondary)',
    cursor: 'pointer',
    fontFamily: 'inherit',
    display: 'flex',
    alignItems: 'center',
    gap: 3,
    whiteSpace: 'nowrap',
    flexShrink: 0,
  },
  iconBtn: {
    display: 'flex',
    alignItems: 'center',
    padding: 4,
    borderRadius: 4,
    border: '0.5px solid var(--border-secondary)',
    background: 'var(--bg-secondary)',
    color: 'var(--text-secondary)',
    cursor: 'pointer',
    flexShrink: 0,
  },
  addForm: {
    display: 'flex',
    gap: 6,
    alignItems: 'center',
    flexWrap: 'wrap',
  },
  dimText: { fontSize: 13, color: 'var(--text-tertiary)' },
  errorText: { fontSize: 12, color: 'var(--text-danger)' },
  rootList: {
    display: 'flex',
    flexDirection: 'column',
    gap: 6,
    marginBottom: 4,
  },
  rootRow: {
    display: 'flex',
    alignItems: 'center',
    gap: 8,
    padding: '8px 4px',
    borderRadius: 6,
    borderBottom: '0.5px solid var(--border-tertiary)',
  },
  rootInfo: {
    flex: 1,
    minWidth: 0,
  },
  rootPath: {
    fontSize: 12,
    fontFamily: 'monospace',
    color: 'var(--text-primary)',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  rootLabel: {
    fontSize: 13,
    fontWeight: 600,
    color: 'var(--text-primary)',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  rootSubPath: {
    fontSize: 11,
    fontFamily: 'monospace',
    color: 'var(--text-tertiary)',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  rootMeta: {
    fontSize: 11,
    color: 'var(--text-tertiary)',
    marginTop: 2,
  },
}
