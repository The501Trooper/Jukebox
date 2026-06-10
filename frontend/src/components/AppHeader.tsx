import { IconHeadphones, IconUser, IconDeviceTv } from '@tabler/icons-react'
import { navigate } from '../router'
import { useUiStore } from '../store/uiStore'
import UserMenu from './UserMenu'

export default function AppHeader() {
  const { userMenuOpen, setUserMenuOpen } = useUiStore()

  return (
    <header style={styles.header}>
      <div style={styles.brand}>
        <IconHeadphones size={20} aria-hidden="true" />
        <span>Jukebox</span>
      </div>
      <div style={styles.actions}>
        <button
          style={styles.userBtn}
          aria-label="Open player view"
          onClick={() => navigate('/player')}
        >
          <IconDeviceTv size={16} aria-hidden="true" />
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
