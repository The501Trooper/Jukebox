import { create } from 'zustand'

interface ConfigStore {
  jukeboxName: string
  setJukeboxName: (name: string) => void
}

export const useConfigStore = create<ConfigStore>()((set) => ({
  jukeboxName: 'Jukebox',
  setJukeboxName: (name) => set({ jukeboxName: name }),
}))
