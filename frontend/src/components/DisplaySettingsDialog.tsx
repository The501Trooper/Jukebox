import { useUiStore, UI_SCALE_OPTIONS, UI_SCALE_LABELS } from '../store/uiStore'
import { useAuthStore } from '../store/authStore'
import { Dialog } from './ui/Dialog'
import { SegmentedControl } from './ui/SegmentedControl'

type Theme = 'light' | 'dark' | 'auto'

const THEME_OPTIONS: { value: Theme; label: string }[] = [
  { value: 'auto', label: 'Auto' },
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' },
]

/**
 * Per-device appearance (formerly Settings → Appearance). The user menu cycles
 * theme and four text-size presets; this keeps the finer slider steps.
 */
export default function DisplaySettingsDialog() {
  const { theme, setTheme, uiScale, setUiScale, setDisplaySettingsOpen } = useUiStore()
  const user = useAuthStore((s) => s.user)
  const userId = user ? String(user.id) : null

  return (
    <Dialog title="Display settings" onClose={() => setDisplaySettingsOpen(false)} maxWidth={440}>
      <div style={st.row}>
        <div>
          <div style={st.label}>Theme</div>
          <div style={st.hint}>Auto follows this device's setting</div>
        </div>
        <SegmentedControl options={THEME_OPTIONS} value={theme} onChange={setTheme} aria-label="Theme" />
      </div>
      <div style={{ ...st.row, borderBottom: 'none' }}>
        <div>
          <div style={st.label}>Text size</div>
          <div style={st.hint}>Saved for {user ? 'your account' : 'guests'} on this device</div>
        </div>
        <div style={st.slider}>
          <input
            type="range"
            min={0}
            max={UI_SCALE_OPTIONS.length - 1}
            step={1}
            value={UI_SCALE_OPTIONS.indexOf(uiScale as typeof UI_SCALE_OPTIONS[number])}
            onChange={(e) => setUiScale(UI_SCALE_OPTIONS[Number(e.target.value)], userId)}
            style={{ flex: 1, accentColor: 'var(--color-accent)' }}
            aria-label="Text size"
          />
          <span style={st.value}>{UI_SCALE_LABELS[uiScale]}</span>
        </div>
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
  slider: { display: 'flex', alignItems: 'center', gap: 10, flex: '1 1 160px', maxWidth: 220 },
  value: { minWidth: 40, textAlign: 'right', fontSize: 13, fontVariantNumeric: 'tabular-nums' },
}
