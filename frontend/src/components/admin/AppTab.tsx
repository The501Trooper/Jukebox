import { useEffect, useState } from 'react'
import { useConfigStore } from '../../store/configStore'
import {
  apiGetConfig, apiUpdateConfig, apiCreateBackup, apiListBackups, apiRestoreBackup, apiUploadBackup, apiUploadDefaultCover, apiDeleteDefaultCover, apiBumpersStatus, type BackupEntry,
} from '../../api/admin'
import { s } from './adminStyles'
import SaveFeedback from './SaveFeedback'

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
    } catch (e) {
      showFeedback(e instanceof Error ? e.message : 'Backup failed', false)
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
    } catch (e) {
      showFeedback(e instanceof Error ? e.message : 'Restore failed', false)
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
      } catch (e) {
        showFeedback(e instanceof Error ? e.message : 'Upload failed', false)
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
          style={{ ...s.smallBtn, background: 'var(--color-accent)', color: 'var(--color-bg)', opacity: creating ? 0.5 : 1 }}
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
          <span style={{ fontSize: 11, color: feedbackOk ? 'var(--color-accent-700)' : 'var(--color-danger)' }}>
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
                  <span style={{ fontSize: 11, color: 'var(--color-danger)' }}>Overwrite live DB?</span>
                  <button
                    style={{ ...s.smallBtn, background: 'var(--color-danger)', color: '#fff', opacity: restoring ? 0.5 : 1 }}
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

export default function AppTab() {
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
              <div style={{ fontSize: 11, color: 'var(--color-danger)', marginTop: 2 }}>{nameError}</div>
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
                background: 'var(--color-accent)',
                color: 'var(--color-bg)',
                opacity: saving ? 0.5 : 1,
              }}
              onClick={handleSaveName}
              disabled={saving || nameValue === null}
            >
              Save
            </button>
            <SaveFeedback text={feedback} />
          </div>
        </div>
      </div>
      <div style={s.section}>
        <div style={s.sectionLabel}>Default Cover Art</div>
        <div style={s.row}>
          <div>
            <div style={s.fieldLabel}>Fallback image</div>
            <div style={s.fieldHint}>Shown when a track has no cover art, and on the Player when nothing is queued.</div>
            <SaveFeedback text={coverFeedback} />
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            {hasDefaultCover && (
              <img
                key={coverKey}
                src={`/api/admin/config/default-cover?v=${coverKey}`}
                alt="Default cover"
                style={{ width: 48, height: 48, objectFit: 'cover', borderRadius: 4, border: '1px solid var(--color-divider)' }}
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
                style={{ ...s.smallBtn, background: 'var(--color-danger)', color: '#fff', opacity: coverUploading ? 0.5 : 1 }}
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
                background: 'var(--color-accent)',
                color: 'var(--color-bg)',
                opacity: playerNameSaving ? 0.5 : 1,
              }}
              onClick={handleSavePlayerName}
              disabled={!connectLoaded || playerNameSaving}
            >
              Save
            </button>
            <SaveFeedback text={playerNameFeedback} />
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
                background: 'var(--color-accent)',
                color: 'var(--color-bg)',
                opacity: upNextSaving ? 0.5 : 1,
              }}
              onClick={handleSaveUpNext}
              disabled={!connectLoaded || upNextSaving}
            >
              Save
            </button>
            <SaveFeedback text={upNextFeedback} />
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
                background: 'var(--color-accent)',
                color: 'var(--color-bg)',
                opacity: saving ? 0.5 : 1,
              }}
              onClick={handleSaveLimit}
              disabled={saving || limit === null}
            >
              Save
            </button>
            <SaveFeedback text={feedback} />
          </div>
        </div>
      </div>
      <div style={s.section}>
        <div style={s.sectionLabel}>Guest Onboarding</div>
        <div style={s.fieldHint}>Shown in "Join from your phone" (the kiosk header button, and the admin user menu)</div>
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
            <SaveFeedback text={connectFeedback} />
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
                background: 'var(--color-accent)',
                color: 'var(--color-bg)',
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
          <button
            type="button"
            className="switch"
            role="switch"
            aria-checked={bumpersEnabled}
            aria-label="Enable bumper videos"
            onClick={() => handleToggleBumpersEnabled(!bumpersEnabled)}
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
                background: 'var(--color-accent)',
                color: 'var(--color-bg)',
              }}
              onClick={handleSaveBumperSettings}
            >
              Save
            </button>
            <SaveFeedback text={bumperFeedback} />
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
