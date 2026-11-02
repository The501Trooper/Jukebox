import { useSettingsDraft, type SettingsKey } from './settingsDraft'

/** Validation message under a settings field after a failed Save */
export default function FieldError({ k }: { k: SettingsKey }) {
  const msg = useSettingsDraft((st) => st.errors[k])
  if (!msg) return null
  return <div role="alert" style={{ fontSize: 13, color: 'var(--color-danger)', marginTop: 2 }}>{msg}</div>
}
