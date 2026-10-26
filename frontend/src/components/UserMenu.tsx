import { useEffect, useRef } from 'react'
import {
  IconUser,
  IconSettings,
  IconMoon,
  IconLogout,
  IconLogin,
  IconDeviceTv,
  IconQrcode,
} from '@tabler/icons-react'
import { useUiStore } from '../store/uiStore'
import { useAuthStore } from '../store/authStore'

const THEME_CYCLE = { auto: 'light', light: 'dark', dark: 'auto' } as const

export default function UserMenu() {
  const { setUserMenuOpen, theme, setTheme, setSettingsOpen, setProfileOpen, setConnectOpen, setLoginOpen } = useUiStore()
  const { user, logout, kioskLogin } = useAuthStore()
  const isKiosk = user?.username === 'kiosk'
  const canShowConnect = isKiosk || user?.role === 'admin'
  const menuRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    function handleOutside(e: MouseEvent) {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setUserMenuOpen(false)
      }
    }
    function handleEsc(e: KeyboardEvent) {
      if (e.key === 'Escape') setUserMenuOpen(false)
    }
    document.addEventListener('mousedown', handleOutside)
    document.addEventListener('keydown', handleEsc)
    return () => {
      document.removeEventListener('mousedown', handleOutside)
      document.removeEventListener('keydown', handleEsc)
    }
  }, [setUserMenuOpen])

  function openSettings() {
    setUserMenuOpen(false)
    setSettingsOpen(true)
  }

  function openProfile() {
    setUserMenuOpen(false)
    setProfileOpen(true)
  }

  function openConnect() {
    setUserMenuOpen(false)
    setConnectOpen(true)
  }

  function cycleTheme() {
    setTheme(THEME_CYCLE[theme])
  }

  function handleSignIn() {
    setUserMenuOpen(false)
    setLoginOpen(true)
  }

  async function handleSignOut() {
    setUserMenuOpen(false)
    await logout()
  }

  const themeLabel = theme === 'auto' ? 'Auto' : theme === 'light' ? 'Light' : 'Dark'
  const displayName = user ? (user.first_name ?? user.username) : 'Guest'
  const displaySub = user ? user.role.charAt(0).toUpperCase() + user.role.slice(1) : 'Not signed in'

  return (
    <div ref={menuRef} style={styles.menu} role="menu">
      <div style={styles.head}>
        <div style={styles.name}>{displayName}</div>
        <div style={styles.sub}>{displaySub}</div>
      </div>
      <div style={styles.section}>
        {canShowConnect && (
          <button role="menuitem" style={styles.item} onClick={openConnect}>
            <IconQrcode size={16} aria-hidden="true" style={{ color: 'var(--text-secondary)' }} />
            <span>Join from your phone</span>
          </button>
        )}
        <button role="menuitem" style={styles.item} onClick={openProfile}>
          <IconUser size={16} aria-hidden="true" style={{ color: 'var(--text-secondary)' }} />
          <span>Profile</span>
        </button>
        <button role="menuitem" style={styles.item} onClick={openSettings}>
          <IconSettings size={16} aria-hidden="true" style={{ color: 'var(--text-secondary)' }} />
          <span>Settings</span>
        </button>
        <button role="menuitem" style={styles.item} onClick={cycleTheme}>
          <IconMoon size={16} aria-hidden="true" style={{ color: 'var(--text-secondary)' }} />
          <span>Theme: {themeLabel}</span>
        </button>
        {!isKiosk && (
          <button role="menuitem" style={styles.item} onClick={async () => { setUserMenuOpen(false); await kioskLogin() }}>
            <IconDeviceTv size={16} aria-hidden="true" style={{ color: 'var(--text-secondary)' }} />
            <span>Switch to Kiosk</span>
          </button>
        )}
      </div>
      <div style={styles.section}>
        {user ? (
          <button
            role="menuitem"
            style={{ ...styles.item, color: 'var(--text-danger)' }}
            onClick={handleSignOut}
          >
            <IconLogout size={16} aria-hidden="true" style={{ color: 'var(--text-danger)' }} />
            <span>Sign out</span>
          </button>
        ) : (
          <button role="menuitem" style={styles.item} onClick={handleSignIn}>
            <IconLogin size={16} aria-hidden="true" style={{ color: 'var(--text-secondary)' }} />
            <span>Sign in</span>
          </button>
        )}
      </div>
    </div>
  )
}

const styles: Record<string, React.CSSProperties> = {
  menu: {
    position: 'absolute',
    top: 36,
    right: 0,
    background: 'var(--bg-primary)',
    border: '0.5px solid var(--border-tertiary)',
    borderRadius: 'var(--radius-md)',
    minWidth: 200,
    zIndex: 10,
    boxShadow: '0 4px 12px rgba(0,0,0,0.12)',
  },
  head: { padding: '10px 12px', borderBottom: '0.5px solid var(--border-tertiary)' },
  name: { fontSize: 13, fontWeight: 500 },
  sub: { fontSize: 11, color: 'var(--text-secondary)' },
  section: { padding: 4 },
  item: {
    display: 'flex',
    alignItems: 'center',
    gap: 10,
    padding: '8px 10px',
    borderRadius: 6,
    fontSize: 13,
    cursor: 'pointer',
    width: '100%',
    background: 'transparent',
    border: 'none',
    color: 'var(--text-primary)',
    fontFamily: 'inherit',
    textAlign: 'left',
  },
}
