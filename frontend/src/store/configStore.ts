import { create } from 'zustand'

interface ConfigStore {
  jukeboxName: string
  /** Seconds before a track ends that /player shows the Up Next card; 0 = off */
  playerUpNextSeconds: number
  /** Admin-set name for the Player ("Living Room TV"); '' = use jukeboxName */
  playerName: string
  /** Admin setting: the kiosk shows the playing video in its Now Playing card */
  kioskVideoPreview: boolean
  setJukeboxName: (name: string) => void
  setPlayerUpNextSeconds: (seconds: number) => void
  setPlayerName: (name: string) => void
  setKioskVideoPreview: (on: boolean) => void
}

export const useConfigStore = create<ConfigStore>()((set) => ({
  jukeboxName: 'Jukebox',
  playerUpNextSeconds: 10,
  playerName: '',
  kioskVideoPreview: true,
  setJukeboxName: (name) => set({ jukeboxName: name }),
  setPlayerUpNextSeconds: (seconds) => set({ playerUpNextSeconds: seconds }),
  setPlayerName: (name) => set({ playerName: name }),
  setKioskVideoPreview: (on) => set({ kioskVideoPreview: on }),
}))

/** What the remote cue calls the Player: the admin-set name, else the jukebox name */
export const usePlayerName = () => useConfigStore((s) => s.playerName || s.jukeboxName)
