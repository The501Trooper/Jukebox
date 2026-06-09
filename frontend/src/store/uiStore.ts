import { create } from 'zustand'

type Theme = 'light' | 'dark' | 'auto'

interface UiState {
  activeTab: 'library' | 'queue'
  userMenuOpen: boolean
  theme: Theme
  wsConnected: boolean
  audioLocked: boolean
  settingsOpen: boolean
  settingsTab: 'appearance' | 'users' | 'app' | 'library'
  profileOpen: boolean
  loginOpen: boolean
  smartPlaylistOpen: boolean
  downloadVideoOpen: boolean
  ytdlpResult: { status: 'success' | 'error'; message?: string; title?: string; artist?: string } | null
  setActiveTab: (tab: 'library' | 'queue') => void
  setUserMenuOpen: (open: boolean) => void
  setTheme: (theme: Theme) => void
  setWsConnected: (connected: boolean) => void
  setAudioLocked: (locked: boolean) => void
  setSettingsOpen: (open: boolean) => void
  setSettingsTab: (tab: 'appearance' | 'users' | 'app' | 'library') => void
  setProfileOpen: (open: boolean) => void
  setLoginOpen: (open: boolean) => void
  setSmartPlaylistOpen: (open: boolean) => void
  setDownloadVideoOpen: (open: boolean) => void
  setYtdlpResult: (result: { status: 'success' | 'error'; message?: string; title?: string; artist?: string } | null) => void
}

export const useUiStore = create<UiState>((set) => ({
  activeTab: 'library',
  userMenuOpen: false,
  theme: 'auto',
  wsConnected: true,
  audioLocked: false,
  settingsOpen: false,
  settingsTab: 'appearance',
  profileOpen: false,
  loginOpen: false,
  smartPlaylistOpen: false,
  downloadVideoOpen: false,
  ytdlpResult: null,
  setActiveTab: (activeTab) => set({ activeTab }),
  setUserMenuOpen: (userMenuOpen) => set({ userMenuOpen }),
  setTheme: (theme) => set({ theme }),
  setWsConnected: (wsConnected) => set({ wsConnected }),
  setAudioLocked: (audioLocked) => set({ audioLocked }),
  setSettingsOpen: (settingsOpen) => set({ settingsOpen, settingsTab: 'appearance' }),
  setSettingsTab: (settingsTab) => set({ settingsTab }),
  setProfileOpen: (profileOpen) => set({ profileOpen }),
  setLoginOpen: (loginOpen) => set({ loginOpen }),
  setSmartPlaylistOpen: (smartPlaylistOpen) => set({ smartPlaylistOpen }),
  setDownloadVideoOpen: (downloadVideoOpen) => set({ downloadVideoOpen }),
  setYtdlpResult: (ytdlpResult) => set({ ytdlpResult }),
}))
