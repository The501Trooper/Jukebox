import { create } from 'zustand'
import { apiKioskLogin, apiLogin, apiLogout, apiMe, apiRegister, apiUpdateMe, type AuthUser } from '../api/auth'

interface AuthState {
  user: AuthUser | null
  /** True once the first checkAuth() has finished (route guards wait for it) */
  checked: boolean
  checkAuth: () => Promise<void>
  login: (username: string, pin: string) => Promise<void>
  register: (username: string, firstName: string, pin: string, confirmPin: string) => Promise<void>
  updateMe: (updates: { first_name?: string; pin?: string; current_pin?: string }) => Promise<void>
  kioskLogin: () => Promise<void>
  logout: () => Promise<void>
}

export const useAuthStore = create<AuthState>((set) => ({
  user: null,
  checked: false,

  checkAuth: async () => {
    try {
      const result = await apiMe()
      if ('id' in result) {
        set({ user: result as AuthUser, checked: true })
      } else {
        set({ user: null, checked: true })
      }
    } catch {
      set({ user: null, checked: true })
    }
  },

  login: async (username: string, pin: string) => {
    const user = await apiLogin(username, pin)
    set({ user })
  },

  register: async (username: string, firstName: string, pin: string, confirmPin: string) => {
    const user = await apiRegister(username, firstName, pin, confirmPin)
    set({ user })
  },

  updateMe: async (updates) => {
    const user = await apiUpdateMe(updates)
    set({ user })
  },

  kioskLogin: async () => {
    const user = await apiKioskLogin()
    set({ user })
  },

  logout: async () => {
    await apiLogout()
    set({ user: null })
  },
}))
