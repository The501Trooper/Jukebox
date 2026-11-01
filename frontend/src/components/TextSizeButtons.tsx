import { useUiStore, TEXT_SIZE_PRESETS, UI_SCALE_LABELS } from '../store/uiStore'
import { SegmentedControl } from './ui/SegmentedControl'

const OPTIONS = TEXT_SIZE_PRESETS.map((p) => ({ value: String(p), label: UI_SCALE_LABELS[p] }))

/** Pick a text size directly (no cycling). Saved per user on this device. */
export default function TextSizeButtons({ userId, fill }: { userId: string | null; fill?: boolean }) {
  const { uiScale, setUiScale } = useUiStore()
  return (
    <SegmentedControl
      options={OPTIONS}
      value={String(uiScale)}
      onChange={(v) => setUiScale(Number(v), userId)}
      aria-label="Text size"
      fill={fill}
    />
  )
}
