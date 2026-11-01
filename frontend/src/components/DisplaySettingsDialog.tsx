import { useUiStore, type Palette } from '../store/uiStore'
import TextSizeButtons from './TextSizeButtons'
import { useConfigStore } from '../store/configStore'
import { useAuthStore } from '../store/authStore'
import { Dialog } from './ui/Dialog'
import { SegmentedControl } from './ui/SegmentedControl'

type Theme = 'light' | 'dark' | 'auto'

const PALETTE_OPTIONS: { value: Palette; label: string }[] = [
  { value: 'blue', label: 'Blue' },
  { value: 'black', label: 'Black' },
]

const THEME_OPTIONS: { value: Theme; label: string }[] = [
  { value: 'auto', label: 'Auto' },
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' },
]

/**
 * Per-device appearance (formerly Settings → Appearance): colour theme,
 * light/dark, and text size.
 */
export default function DisplaySettingsDialog() {
  const { theme, setTheme, palette, setPalette, videoPreview, setVideoPreview, setDisplaySettingsOpen } = useUiStore()
  const kioskVideoPreview = useConfigStore((s) => s.kioskVideoPreview)
  const user = useAuthStore((s) => s.user)
  const userId = user ? String(user.id) : null
  const isKiosk = user?.username === 'kiosk'
  // The kiosk follows the admin's setting
  const videoOn = isKiosk ? kioskVideoPreview : videoPreview

  return (
    <Dialog title="Display settings" onClose={() => setDisplaySettingsOpen(false)} maxWidth={440}>
      <div style={st.row}>
        <div>
          <div style={st.label}>Theme</div>
          <div style={st.hint}>Saved for {user ? 'your account' : 'guests'} on this device</div>
        </div>
        <SegmentedControl
          options={PALETTE_OPTIONS}
          value={palette}
          onChange={(p) => setPalette(p, userId)}
          aria-label="Colour theme"
        />
      </div>
      <div style={st.row}>
        <div>
          <div style={st.label}>Light or dark</div>
          <div style={st.hint}>Auto follows this device's setting</div>
        </div>
        <SegmentedControl options={THEME_OPTIONS} value={theme} onChange={setTheme} aria-label="Light or dark" />
      </div>
      <div style={st.row}>
        <div>
          <div style={st.label} id="video-preview-label">Video in Now Playing card</div>
          <div style={st.hint}>
            {isKiosk
              ? 'Set by an admin for the kiosk (Admin settings → App)'
              : 'Shows music videos, muted, instead of the cover'}
          </div>
        </div>
        <button
          type="button"
          className="switch"
          role="switch"
          aria-checked={videoOn}
          aria-labelledby="video-preview-label"
          onClick={() => setVideoPreview(!videoPreview, userId)}
          disabled={isKiosk}
        />
      </div>
      <div style={{ ...st.row, borderBottom: 'none' }}>
        <div>
          <div style={st.label}>Text size</div>
          <div style={st.hint}>Saved for {user ? 'your account' : 'guests'} on this device</div>
        </div>
        <TextSizeButtons userId={userId} />
      </div>
    </Dialog>
  )
}

const st: Record<string, React.CSSProperties> = {
  row: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    flexWrap: 'wrap',
    gap: 12,
    padding: '12px 0',
    borderBottom: '1px solid var(--color-divider)',
  },
  label: { fontSize: 15, fontWeight: 500 },
  hint: { fontSize: 12.5, color: 'var(--color-neutral-700)', marginTop: 2 },
}
