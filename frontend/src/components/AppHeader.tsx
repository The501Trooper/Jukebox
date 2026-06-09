import { IconHeadphones, IconUser } from '@tabler/icons-react'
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
