import { create } from 'zustand'
import { apiGetConfig, apiUpdateConfig, type AppConfig } from '../../api/admin'
import { useConfigStore } from '../../store/configStore'

/**
 * Admin settings (App + Downloader tabs) are edited as one draft and saved
 * together from the page header's Save button. Inputs hold strings; save()
 * validates, converts and PATCHes only the changed keys.
 */
export interface SettingsDraft {
  jukebox_name: string
  player_name: string
  player_up_next_seconds: string
  guest_queue_limit_per_hour: string
  wifi_network_name: string
  guest_address: string
  bumpers_enabled: boolean
  bumper_interval_songs: string
  ytdlp_preferred_format: string
  ytdlp_audio_format: string
  ytdlp_cookies_browser: string
  ytdlp_path_template: string
  kiosk_video_preview: boolean
}

export type SettingsKey = keyof SettingsDraft

function fromConfig(cfg: AppConfig): SettingsDraft {
  return {
    jukebox_name: cfg.jukebox_name,
    player_name: cfg.player_name,
    player_up_next_seconds: String(cfg.player_up_next_seconds),
    guest_queue_limit_per_hour: String(cfg.guest_queue_limit_per_hour),
    wifi_network_name: cfg.wifi_network_name,
    guest_address: cfg.guest_address,
    bumpers_enabled: cfg.bumpers_enabled,
    bumper_interval_songs: String(cfg.bumper_interval_songs),
    ytdlp_preferred_format: cfg.ytdlp_preferred_format,
    ytdlp_audio_format: cfg.ytdlp_audio_format,
    ytdlp_cookies_browser: cfg.ytdlp_cookies_browser,
    ytdlp_path_template: cfg.ytdlp_path_template,
    kiosk_video_preview: cfg.kiosk_video_preview,
  }
}

function intIn(value: string, min: number, max: number): number | null {
  const n = Number(value.trim())
  return Number.isInteger(n) && n >= min && n <= max ? n : null
}

/** Client-side checks matching the backend, so most mistakes never round-trip */
function validate(d: SettingsDraft): Partial<Record<SettingsKey, string>> {
  const errors: Partial<Record<SettingsKey, string>> = {}
  if (!d.jukebox_name.trim()) errors.jukebox_name = 'Name cannot be empty'
  if (intIn(d.player_up_next_seconds, 0, 30) === null) errors.player_up_next_seconds = 'Use 0–30'
  if (intIn(d.guest_queue_limit_per_hour, 1, 20) === null) errors.guest_queue_limit_per_hour = 'Use 1–20'
  if (intIn(d.bumper_interval_songs, 1, 1000) === null) errors.bumper_interval_songs = 'Use 1 or more'
  if (!d.ytdlp_path_template.trim()) errors.ytdlp_path_template = 'Path template cannot be empty'
  return errors
}

function toPatch(d: SettingsDraft, keys: SettingsKey[]): Partial<AppConfig> {
  const all: Partial<AppConfig> = {
    jukebox_name: d.jukebox_name.trim(),
    player_name: d.player_name.trim(),
    player_up_next_seconds: Number(d.player_up_next_seconds),
    guest_queue_limit_per_hour: Number(d.guest_queue_limit_per_hour),
    wifi_network_name: d.wifi_network_name,
    guest_address: d.guest_address,
    bumpers_enabled: d.bumpers_enabled,
    bumper_interval_songs: Number(d.bumper_interval_songs),
    ytdlp_preferred_format: d.ytdlp_preferred_format,
    ytdlp_audio_format: d.ytdlp_audio_format,
    ytdlp_cookies_browser: d.ytdlp_cookies_browser,
    ytdlp_path_template: d.ytdlp_path_template.trim(),
    kiosk_video_preview: d.kiosk_video_preview,
  }
  return Object.fromEntries(keys.map((k) => [k, all[k]])) as Partial<AppConfig>
}

interface SettingsDraftState {
  saved: SettingsDraft | null
  draft: SettingsDraft | null
  saving: boolean
  /** Per-field validation messages from the last Save attempt */
  errors: Partial<Record<SettingsKey, string>>
  /** Server-side failure from the last Save attempt */
  saveError: string
  /** "Saved" confirmation, cleared on the next edit */
  justSaved: boolean
  /** Where the admin tried to go with unsaved changes (shows the leave dialog) */
  pendingLeave: string | null
  load: () => Promise<void>
  set: <K extends SettingsKey>(key: K, value: SettingsDraft[K]) => void
  save: () => Promise<boolean>
  discard: () => void
  setPendingLeave: (to: string | null) => void
}

export function changedKeys(saved: SettingsDraft | null, draft: SettingsDraft | null): SettingsKey[] {
  if (!saved || !draft) return []
  return (Object.keys(draft) as SettingsKey[]).filter((k) => draft[k] !== saved[k])
}

export const useSettingsDraft = create<SettingsDraftState>((set, get) => ({
  saved: null,
  draft: null,
  saving: false,
  errors: {},
  saveError: '',
  justSaved: false,
  pendingLeave: null,

  load: async () => {
    const cfg = await apiGetConfig()
    // Never clobber edits in progress (e.g. remounting after Back was blocked)
    if (changedKeys(get().saved, get().draft).length) return
    const values = fromConfig(cfg)
    set({ saved: values, draft: values, errors: {}, saveError: '' })
  },

  set: (key, value) => set((s) => ({
    draft: s.draft ? { ...s.draft, [key]: value } : s.draft,
    errors: { ...s.errors, [key]: undefined },
    saveError: '',
    justSaved: false,
  })),

  save: async () => {
    const { saved, draft } = get()
    const keys = changedKeys(saved, draft)
    if (!draft || !keys.length) return true
    const errors = validate(draft)
    const relevant = Object.fromEntries(Object.entries(errors).filter(([k]) => keys.includes(k as SettingsKey)))
    if (Object.keys(relevant).length) {
      set({ errors: relevant, saveError: 'Fix the highlighted settings, then save' })
      return false
    }
    set({ saving: true, saveError: '' })
    try {
      await apiUpdateConfig(toPatch(draft, keys))
      // Show what the server stored (it trims and strips pasted URLs)
      const values = fromConfig(await apiGetConfig())
      set({ saved: values, draft: values, saving: false, errors: {}, justSaved: true })
      const config = useConfigStore.getState()
      config.setJukeboxName(values.jukebox_name)
      config.setPlayerName(values.player_name)
      config.setPlayerUpNextSeconds(Number(values.player_up_next_seconds))
      config.setKioskVideoPreview(values.kiosk_video_preview)
      return true
    } catch (err) {
      set({ saving: false, saveError: err instanceof Error ? err.message : 'Failed to save' })
      return false
    }
  },

  discard: () => set((s) => ({ draft: s.saved, errors: {}, saveError: '', justSaved: false })),

  setPendingLeave: (pendingLeave) => set({ pendingLeave }),
}))

/** True when the draft differs from what's saved */
export function useSettingsDirty(): boolean {
  return useSettingsDraft((s) => changedKeys(s.saved, s.draft).length > 0)
}
