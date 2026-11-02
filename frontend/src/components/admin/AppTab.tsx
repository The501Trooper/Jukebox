import { useEffect, useState } from 'react'
import {
  apiGetConfig, apiCreateBackup, apiListBackups, apiRestoreBackup, apiUploadBackup, apiUploadDefaultCover, apiDeleteDefaultCover, apiBumpersStatus, type BackupEntry,
} from '../../api/admin'
import { s } from './adminStyles'
import SaveFeedback from './SaveFeedback'
import { useSettingsDraft } from './settingsDraft'
import FieldError from './FieldError'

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
  const { draft, saving, set } = useSettingsDraft()
  const disabled = !draft || saving

  const [hasDefaultCover, setHasDefaultCover] = useState(false)
  const [coverKey, setCoverKey] = useState(0) // bumped to bust the img cache
  const [coverUploading, setCoverUploading] = useState(false)
  const [coverFeedback, setCoverFeedback] = useState('')
  const [bumperEligible, setBumperEligible] = useState<number | null>(null)

  useEffect(() => {
    let cancelled = false
    apiGetConfig().then(cfg => { if (!cancelled) setHasDefaultCover(cfg.has_default_cover_art) }).catch(() => {})
    apiBumpersStatus().then(bs => { if (!cancelled) setBumperEligible(bs.eligible_count) }).catch(() => {})
    return () => { cancelled = true }
  }, [])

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

  return (
    <>
      <div style={s.section}>
        <div style={s.sectionLabel}>Branding</div>
        <div style={s.row}>
          <div>
            <label style={s.fieldLabel} htmlFor="cfg-jukebox-name">Jukebox Name</label>
            <div style={s.fieldHint}>Displayed in the header and browser tab title</div>
            <FieldError k="jukebox_name" />
          </div>
          <input
            id="cfg-jukebox-name"
            style={{ ...s.input, width: 160 }}
            type="text"
            value={draft?.jukebox_name ?? ''}
            onChange={e => set('jukebox_name', e.target.value)}
            disabled={disabled}
            maxLength={64}
          />
        </div>
      </div>
      <div style={s.section}>
        <div style={s.sectionLabel}>Default Cover Art</div>
        <div style={s.row}>
          <div>
            <div style={s.fieldLabel}>Fallback image</div>
            <div style={s.fieldHint}>Shown when a track has no cover art, and on the Player when nothing is queued. Uploads apply right away.</div>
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
          <input
            id="cfg-player-name"
            style={{ ...s.input, width: 160 }}
            type="text"
            maxLength={40}
            value={draft?.player_name ?? ''}
            onChange={e => set('player_name', e.target.value)}
            disabled={disabled}
          />
        </div>
        <div style={s.row}>
          <div>
            <label style={s.fieldLabel} htmlFor="cfg-up-next">Up Next card</label>
            <div style={s.fieldHint}>
              {draft?.player_up_next_seconds === '0'
                ? 'Turned off. The Player never shows the Up Next card.'
                : 'Seconds before a track ends that the Player shows the Up Next card. Use 0 to turn it off.'}
              {' '}A Player picks up changes the next time it loads.
            </div>
            <FieldError k="player_up_next_seconds" />
          </div>
          <input
            id="cfg-up-next"
            style={{ ...s.input, width: 64, textAlign: 'center' }}
            type="number"
            min={0}
            max={30}
            value={draft?.player_up_next_seconds ?? ''}
            onChange={e => set('player_up_next_seconds', e.target.value)}
            disabled={disabled}
          />
        </div>
      </div>
      <div style={s.section}>
        <div style={s.sectionLabel}>Kiosk</div>
        <div style={s.row}>
          <div>
            <div style={s.fieldLabel} id="cfg-kiosk-video-label">Video in Now Playing card</div>
            <div style={s.fieldHint}>The kiosk shows music videos, muted, instead of the cover. Turn off if the kiosk struggles to keep up. Everyone else picks for themselves in Display settings.</div>
          </div>
          <button
            type="button"
            className="switch"
            role="switch"
            aria-checked={draft?.kiosk_video_preview ?? true}
            aria-labelledby="cfg-kiosk-video-label"
            onClick={() => draft && set('kiosk_video_preview', !draft.kiosk_video_preview)}
            disabled={disabled}
          />
        </div>
      </div>
      <div style={s.section}>
        <div style={s.sectionLabel}>Guest Access</div>
        <div style={s.row}>
          <div>
            <label style={s.fieldLabel} htmlFor="cfg-guest-limit">Queue limit per hour</label>
            <div style={s.fieldHint}>Max tracks a Guest (not signed in) can add per hour</div>
            <FieldError k="guest_queue_limit_per_hour" />
          </div>
          <input
            id="cfg-guest-limit"
            style={{ ...s.input, width: 64, textAlign: 'center' }}
            type="number"
            min={1}
            max={20}
            value={draft?.guest_queue_limit_per_hour ?? ''}
            onChange={e => set('guest_queue_limit_per_hour', e.target.value)}
            disabled={disabled}
          />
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
            value={draft?.wifi_network_name ?? ''}
            onChange={e => set('wifi_network_name', e.target.value)}
            disabled={disabled}
            maxLength={64}
          />
        </div>
        <div style={s.row}>
          <div>
            <label style={s.fieldLabel} htmlFor="cfg-guest-address">Guest address</label>
            <div style={s.fieldHint}>This machine's LAN IP or hostname, e.g. 192.168.1.50. Used for the QR code.</div>
          </div>
          <input
            id="cfg-guest-address"
            style={{ ...s.input, width: 160 }}
            type="text"
            value={draft?.guest_address ?? ''}
            onChange={e => set('guest_address', e.target.value)}
            disabled={disabled}
            maxLength={255}
            placeholder="192.168.1.50"
          />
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
            aria-checked={draft?.bumpers_enabled ?? false}
            aria-label="Enable bumper videos"
            onClick={() => draft && set('bumpers_enabled', !draft.bumpers_enabled)}
            disabled={disabled}
          />
        </div>
        <div style={s.row}>
          <div>
            <label style={s.fieldLabel} htmlFor="cfg-bumper-interval">Songs between bumpers</label>
            <div style={s.fieldHint}>How many songs play before each bumper</div>
            <FieldError k="bumper_interval_songs" />
          </div>
          <input
            id="cfg-bumper-interval"
            style={{ ...s.input, width: 64, textAlign: 'center' }}
            type="number"
            min={1}
            value={draft?.bumper_interval_songs ?? ''}
            onChange={e => set('bumper_interval_songs', e.target.value)}
            disabled={disabled}
          />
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
