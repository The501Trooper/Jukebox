import { IconUser, IconMusic, IconMaximize, IconMinimize } from '@tabler/icons-react'
import { useState, useEffect } from 'react'
import { navigate } from '../router'
import { useUiStore } from '../store/uiStore'
import { useAuthStore } from '../store/authStore'
import { useConfigStore } from '../store/configStore'
import UserMenu from './UserMenu'

export default function AppHeader() {
  const { userMenuOpen, setUserMenuOpen } = useUiStore()
  const { user } = useAuthStore()
  const jukeboxName = useConfigStore((s) => s.jukeboxName)
  const isKiosk = user?.username === 'kiosk'
  const [isFullscreen, setIsFullscreen] = useState(!!document.fullscreenElement)

  useEffect(() => {
    const handler = () => setIsFullscreen(!!document.fullscreenElement)
    document.addEventListener('fullscreenchange', handler)
    return () => document.removeEventListener('fullscreenchange', handler)
  }, [])

  const toggleFullscreen = () => {
    if (document.fullscreenElement) {
      document.exitFullscreen()
    } else {
      document.documentElement.requestFullscreen()
    }
  }

  return (
    <header style={styles.header}>
      <div style={styles.brand}>
        <span>{jukeboxName}</span>
      </div>
      <div style={styles.actions}>
        {isKiosk && (
          <button
            style={styles.userBtn}
            aria-label={isFullscreen ? 'Exit fullscreen' : 'Enter fullscreen'}
            onClick={toggleFullscreen}
          >
            {isFullscreen
              ? <IconMinimize size={16} aria-hidden="true" />
              : <IconMaximize size={16} aria-hidden="true" />}
          </button>
        )}
        <button
          style={styles.userBtn}
          aria-label="Open player view"
          onClick={() => navigate('/player')}
        >
          <IconMusic size={16} aria-hidden="true" />
        </button>
        <div style={{ position: 'relative' }}>
          <button
            style={styles.userBtn}
            aria-label="User menu"
            aria-expanded={userMenuOpen}
            onClick={() => setUserMenuOpen(!userMenuOpen)}
          >
            <IconUser size={16} aria-hidden="true" />
          </button>
          {userMenuOpen && <UserMenu />}
        </div>
      </div>
    </header>
  )
}

const styles: Record<string, React.CSSProperties> = {
  header: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    padding: '10px 16px',
    borderBottom: '0.5px solid var(--border-tertiary)',
    position: 'relative',
    flexShrink: 0,
    background: 'var(--bg-primary)',
  },
  brand: {
    display: 'flex',
    alignItems: 'center',
    gap: 8,
    fontWeight: 500,
    fontSize: 15,
  },
  actions: {
    display: 'flex',
    alignItems: 'center',
    gap: 8,
  },
  userBtn: {
    background: 'transparent',
    border: '0.5px solid var(--border-tertiary)',
    borderRadius: '50%',
    width: 32,
    height: 32,
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    cursor: 'pointer',
    color: 'var(--text-primary)',
  },
}
