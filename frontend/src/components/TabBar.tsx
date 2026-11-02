import { ListMusicIcon, SearchIcon, LibraryIcon } from 'lucide-react'
import { useUiStore, type MobileTab } from '../store/uiStore'
import { useQueueStore } from '../store/queueStore'

/** Mobile-only bottom tab bar: Queue · n / Search / Library. Hidden ≥768px via `.app-tabbar`. */
export default function TabBar() {
  const { activeTab, setActiveTab } = useUiStore()
  const items = useQueueStore((s) => s.items)
  const pendingCount = items.filter((i) => i.status === 'pending').length

  const tabs: { id: MobileTab; label: string; Icon: typeof SearchIcon }[] = [
    { id: 'queue', label: pendingCount > 0 ? `Queue · ${pendingCount}` : 'Queue', Icon: ListMusicIcon },
    { id: 'search', label: 'Search', Icon: SearchIcon },
    { id: 'library', label: 'Library', Icon: LibraryIcon },
  ]

  return (
    <nav className="app-tabbar" aria-label="Sections" data-testid="tab-bar">
      {tabs.map(({ id, label, Icon }) => {
        const active = activeTab === id
        return (
          <button
            key={id}
            type="button"
            style={{ ...st.tab, ...(active ? st.tabActive : {}) }}
            aria-current={active ? 'page' : undefined}
            onClick={() => setActiveTab(id)}
          >
            <Icon size={20} aria-hidden="true" />
            {label}
          </button>
        )
      })}
    </nav>
  )
}

const st: Record<string, React.CSSProperties> = {
  tab: {
    flex: 1,
    minHeight: 56,
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 3,
    padding: '6px 4px',
    background: 'transparent',
    border: 'none',
    borderTop: '2px solid transparent',
    font: '600 15px var(--font-heading)',
    letterSpacing: '0.04em',
    color: 'var(--color-neutral-700)',
    cursor: 'pointer',
  },
  tabActive: {
    color: 'var(--color-accent-700)',
    // Full shorthand: React clearing a longhand on deactivate would reset it to currentColor
    borderTop: '2px solid var(--color-accent)',
  },
}
