import { create } from 'zustand'

interface ConfigStore {
  jukeboxName: string
  /** Seconds before a track ends that /player shows the Up Next card; 0 = off */
  playerUpNextSeconds: number
  setJukeboxName: (name: string) => void
  setPlayerUpNextSeconds: (seconds: number) => void
}

export const useConfigStore = create<ConfigStore>()((set) => ({
  jukeboxName: 'Jukebox',
  playerUpNextSeconds: 10,
  setJukeboxName: (name) => set({ jukeboxName: name }),
  setPlayerUpNextSeconds: (seconds) => set({ playerUpNextSeconds: seconds }),
}))
