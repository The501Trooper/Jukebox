import { create } from 'zustand'

type Theme = 'light' | 'dark' | 'auto'
/** Colour palette, independent of light/dark. Black is the default; Blue is the original steel accent. */
export type Palette = 'blue' | 'black'
/** Mobile bottom-bar tabs (<768px). Desktop shows Library and Queue side by side. */
export type MobileTab = 'queue' | 'search' | 'library'

export const UI_SCALE_OPTIONS = [0.85, 0.9, 0.95, 1.0, 1.1, 1.15, 1.2, 1.3, 1.5] as const
export const UI_SCALE_LABELS: Record<number, string> = {
  0.85: '85%', 0.9: '90%', 0.95: '95%', 1.0: '100%', 1.1: '110%', 1.15: '115%', 1.2: '120%', 1.3: '130%', 1.5: '150%',
}

/** Text-size buttons (user menu + Display settings). Older in-between values still load. */
export const TEXT_SIZE_PRESETS = [0.85, 1.0, 1.15, 1.3, 1.5] as const

/** Extra CSS zoom for the shared kiosk touchscreen, on top of its text size */
export const KIOSK_TOUCH_SCALE = 1.25

function videoPreviewStorageKey(userId: string | null) {
  return `jukebox_video_preview_${userId ?? 'guest'}`
}

/** Per-user "Video in Now Playing card"; on unless turned off */
export function loadStoredVideoPreview(userId: string | null): boolean {
  try {
    return localStorage.getItem(videoPreviewStorageKey(userId)) !== 'off'
  } catch { /* ignore */ }
  return true
}

function paletteStorageKey(userId: string | null) {
  return `jukebox_palette_${userId ?? 'guest'}`
}

export function loadStoredPalette(userId: string | null): Palette {
  try {
    if (localStorage.getItem(paletteStorageKey(userId)) === 'blue') return 'blue'
  } catch { /* ignore */ }
  return 'black'
}

function scaleStorageKey(userId: string | null) {
  return `jukebox_scale_${userId ?? 'guest'}`
}

export function loadStoredScale(userId: string | null): number {
  try {
    const raw = localStorage.getItem(scaleStorageKey(userId))
    if (raw) {
      const n = parseFloat(raw)
      if (UI_SCALE_OPTIONS.includes(n as typeof UI_SCALE_OPTIONS[number])) return n
    }
  } catch { /* ignore */ }
  return 1.0
}

export interface YtdlpResult {
  status: 'success' | 'error'
  mode?: 'video' | 'audio'
  message?: string
  title?: string
  artist?: string
  album?: string
  added?: number
  skipped?: number
  errors?: string[]
}

export interface ConvertProgress {
  done: number
  total: number
  current: string
}

export interface ConvertResult {
  converted: number
  remuxed: number
  reencoded: number
  audio: number
  skipped: number
  failed: number
  errors: string[]
}

export interface ToastAction {
  label: string
  onClick: () => void
}

interface UiState {
  activeTab: MobileTab
  userMenuOpen: boolean
  theme: Theme
  uiScale: number
  palette: Palette
  videoPreview: boolean
  /** Bumped by the kiosk idle reset; keyed components remount to drop local state */
  idleResetCount: number
  wsConnected: boolean
  audioLocked: boolean
  displaySettingsOpen: boolean
  profileOpen: boolean
  connectOpen: boolean
  loginOpen: boolean
  playlistsOpen: boolean
  downloadVideoOpen: boolean
  ytdlpResult: YtdlpResult | null
  convertProgress: ConvertProgress | null
  convertResult: ConvertResult | null
  toast: { id: number; message: string; type: 'success' | 'error'; action?: ToastAction } | null
  /** "Why is this device silent?" explainer */
  explainOpen: boolean
  scanProgress: Record<number, { label: string; foldersScanned: number; filesUpserted: number }>
  setActiveTab: (tab: MobileTab) => void
  setUserMenuOpen: (open: boolean) => void
  setTheme: (theme: Theme) => void
  setUiScale: (scale: number, userId: string | null) => void
  loadUiScale: (userId: string | null) => void
  setPalette: (palette: Palette, userId: string | null) => void
  loadPalette: (userId: string | null) => void
  setVideoPreview: (on: boolean, userId: string | null) => void
  loadVideoPreview: (userId: string | null) => void
  /** Kiosk idle: close menus and dialogs, go back to the Queue tab, reset the library */
  resetForIdle: () => void
  setWsConnected: (connected: boolean) => void
  setAudioLocked: (locked: boolean) => void
  setDisplaySettingsOpen: (open: boolean) => void
  setProfileOpen: (open: boolean) => void
  setConnectOpen: (open: boolean) => void
  setLoginOpen: (open: boolean) => void
  setPlaylistsOpen: (open: boolean) => void
  setDownloadVideoOpen: (open: boolean) => void
  setYtdlpResult: (result: YtdlpResult | null) => void
  setConvertProgress: (progress: ConvertProgress | null) => void
  setConvertResult: (result: ConvertResult | null) => void
  showToast: (message: string, type?: 'success' | 'error', action?: ToastAction) => void
  setExplainOpen: (open: boolean) => void
  hideToast: () => void
  setScanProgress: (rootId: number, progress: { label: string; foldersScanned: number; filesUpserted: number } | null) => void
}

let toastIdCounter = 0

export const useUiStore = create<UiState>((set) => ({
  activeTab: 'queue',
  userMenuOpen: false,
  theme: 'auto',
  uiScale: 1.0,
  palette: 'black',
  videoPreview: true,
  idleResetCount: 0,
  wsConnected: true,
  audioLocked: false,
  displaySettingsOpen: false,
  profileOpen: false,
  connectOpen: false,
  loginOpen: false,
  playlistsOpen: false,
  downloadVideoOpen: false,
  ytdlpResult: null,
  convertProgress: null,
  convertResult: null,
  toast: null,
  explainOpen: false,
  scanProgress: {},
  setActiveTab: (activeTab) => set({ activeTab }),
  setUserMenuOpen: (userMenuOpen) => set({ userMenuOpen }),
  setTheme: (theme) => set({ theme }),
  setUiScale: (scale, userId) => {
    try { localStorage.setItem(scaleStorageKey(userId), String(scale)) } catch { /* ignore */ }
    set({ uiScale: scale })
  },
  loadUiScale: (userId) => set({ uiScale: loadStoredScale(userId) }),
  setPalette: (palette, userId) => {
    try { localStorage.setItem(paletteStorageKey(userId), palette) } catch { /* ignore */ }
    set({ palette })
  },
  loadPalette: (userId) => set({ palette: loadStoredPalette(userId) }),
  setVideoPreview: (videoPreview, userId) => {
    try { localStorage.setItem(videoPreviewStorageKey(userId), videoPreview ? 'on' : 'off') } catch { /* ignore */ }
    set({ videoPreview })
  },
  loadVideoPreview: (userId) => set({ videoPreview: loadStoredVideoPreview(userId) }),
  resetForIdle: () => set((s) => ({
    userMenuOpen: false,
    displaySettingsOpen: false,
    profileOpen: false,
    connectOpen: false,
    loginOpen: false,
    playlistsOpen: false,
    downloadVideoOpen: false,
    explainOpen: false,
    activeTab: 'queue',
    idleResetCount: s.idleResetCount + 1,
  })),
  setWsConnected: (wsConnected) => set({ wsConnected }),
  setAudioLocked: (audioLocked) => set({ audioLocked }),
  setDisplaySettingsOpen: (displaySettingsOpen) => set({ displaySettingsOpen }),
  setProfileOpen: (profileOpen) => set({ profileOpen }),
  setConnectOpen: (connectOpen) => set({ connectOpen }),
  setLoginOpen: (loginOpen) => set({ loginOpen }),
  setPlaylistsOpen: (playlistsOpen) => set({ playlistsOpen }),
  setDownloadVideoOpen: (downloadVideoOpen) => set({ downloadVideoOpen }),
  setYtdlpResult: (ytdlpResult) => set({ ytdlpResult }),
  setConvertProgress: (convertProgress) => set({ convertProgress }),
  setConvertResult: (convertResult) => set({ convertResult }),
  showToast: (message, type = 'success', action) => set({ toast: { id: ++toastIdCounter, message, type, action } }),
  setExplainOpen: (explainOpen) => set({ explainOpen }),
  hideToast: () => set({ toast: null }),
  setScanProgress: (rootId, progress) => set((s) => {
    const next = { ...s.scanProgress }
    if (progress === null) {
      delete next[rootId]
    } else {
      next[rootId] = progress
    }
    return { scanProgress: next }
  }),
}))
