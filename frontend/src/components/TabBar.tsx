import { useUiStore } from '../store/uiStore'
import { useQueueStore } from '../store/queueStore'

export default function TabBar() {
  const { activeTab, setActiveTab } = useUiStore()
  const items = useQueueStore((s) => s.items)
  const pendingCount = items.filter((i) => i.status === 'pending').length

  return (
    <div className="app-tabbar" style={{ width: '100%' }}>
      <button
        style={{ ...styles.tab, ...(activeTab === 'library' ? styles.tabActive : {}) }}
        onClick={() => setActiveTab('library')}
      >
        Library
      </button>
      <button
        style={{ ...styles.tab, ...(activeTab === 'queue' ? styles.tabActive : {}) }}
        onClick={() => setActiveTab('queue')}
      >
        Queue{pendingCount > 0 ? ` · ${pendingCount}` : ''}
      </button>
    </div>
  )
}

const styles: Record<string, React.CSSProperties> = {
  tab: {
    flex: 1,
    background: 'transparent',
    border: 'none',
    borderBottom: '2px solid transparent',
    padding: '12px 8px',
    fontSize: 13,
    fontFamily: 'inherit',
    fontWeight: 500,
    color: 'var(--text-secondary)',
    cursor: 'pointer',
  },
  tabActive: {
    color: 'var(--text-primary)',
    borderBottomColor: 'var(--text-primary)',
  },
}
