import { useState } from 'react'
import {
  DndContext,
  closestCenter,
  MouseSensor,
  TouchSensor,
  useSensor,
  useSensors,
} from '@dnd-kit/core'
import type { DragEndEvent } from '@dnd-kit/core'
import {
  SortableContext,
  arrayMove,
  useSortable,
  verticalListSortingStrategy,
} from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import { IconGripVertical, IconTrash, IconX, IconPlaylist, IconAlertTriangle } from '@tabler/icons-react'
import { useQueueStore } from '../store/queueStore'
import { useUiStore } from '../store/uiStore'
import { useAuthStore } from '../store/authStore'
import { removeQueueItem, clearQueue, reorderQueueItem } from '../api/client'
import type { QueueItem } from '../api/types'
import CoverArt from './CoverArt'

function fmtDur(s: number | null) {
  if (!s) return ''
  const m = Math.floor(s / 60)
  const sec = Math.floor(s % 60)
  return `${m}:${sec.toString().padStart(2, '0')}`
}

function SortableItem({ item, isSelected, onSelect }: { item: QueueItem; isSelected: boolean; onSelect: () => void }) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: item.id,
  })
  const [hovered, setHovered] = useState(false)
  const { refetch } = useQueueStore()

  const style: React.CSSProperties = {
    transform: CSS.Transform.toString(transform),
    transition,
    opacity: isDragging ? 0.5 : item.is_missing ? 0.5 : 1,
    display: 'flex',
    alignItems: 'center',
    gap: 10,
    padding: '6px',
    borderRadius: 6,
    cursor: 'default',
    background: hovered || isSelected ? 'var(--bg-secondary)' : 'transparent',
  }

  async function handleRemove() {
    try {
      await removeQueueItem(item.id)
      await refetch()
    } catch { /* ignore */ }
  }

  return (
    <div
      ref={setNodeRef}
      style={style}
      data-testid="queue-item"
      data-status={item.status}
      onPointerEnter={(e) => { if (e.pointerType === 'mouse') setHovered(true) }}
      onPointerLeave={(e) => { if (e.pointerType === 'mouse') setHovered(false) }}
    >
      <button
        {...attributes}
        {...listeners}
        style={styles.grip}
        aria-label="Drag to reorder"
      >
        <IconGripVertical size={14} aria-hidden="true" />
      </button>

      {/* Tap zone: clicking/tapping cover art or track info toggles selection */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, flex: 1, minWidth: 0, cursor: 'pointer' }} onClick={onSelect}>
        <CoverArt url={item.cover_url} type={item.type} size={32} radius={4} />

        <div style={styles.meta}>
          <div style={styles.metaTitle} data-testid="queue-item-title">{item.title}</div>
          <div style={styles.metaSub}>
            {item.artist_name ?? ''}
            {item.artist_name && item.duration_seconds ? ' · ' : ''}
            {fmtDur(item.duration_seconds)}
          </div>
          {item.added_by && (
            <div style={styles.metaAttrib}>Added by {item.added_by}</div>
          )}
        </div>
      </div>

      <div style={styles.status}>
        {item.is_missing ? (
          <span title="File not found on disk" style={{ color: 'var(--text-warning, #f59e0b)', display: 'flex' }}>
            <IconAlertTriangle size={14} aria-label="File missing" />
          </span>
        ) : item.status === 'playing' ? (
          <span style={{ fontSize: 10, color: 'var(--text-info)', fontWeight: 500 }}>NOW</span>
        ) : null}
      </div>

      {(hovered || isSelected) && (
        <button
          style={styles.removeBtn}
          aria-label="Remove from queue"
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => { e.stopPropagation(); handleRemove() }}
        >
          <IconX size={14} aria-hidden="true" />
        </button>
      )}
    </div>
  )
}

export default function QueuePanel() {
  const { items, refetch } = useQueueStore()
  const { setPlaylistsOpen } = useUiStore()
  const user = useAuthStore((s) => s.user)
  const canUsePlaylists = user?.role === 'admin' || user?.role === 'advanced'
  const [confirmClear, setConfirmClear] = useState(false)
  const [selectedId, setSelectedId] = useState<number | null>(null)

  const activeItems = items.filter((i) => i.status === 'pending')

  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 5 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 250, tolerance: 5 } }),
  )

  async function handleDragEnd(event: DragEndEvent) {
    const { active, over } = event
    if (!over || active.id === over.id) return

    const activeIdx = activeItems.findIndex((i) => i.id === active.id)
    const overIdx = activeItems.findIndex((i) => i.id === over.id)
    if (activeIdx === -1 || overIdx === -1) return

    const reordered = arrayMove(activeItems, activeIdx, overIdx)
    const newIdx = reordered.findIndex((i) => i.id === active.id)
    const before = reordered[newIdx - 1]?.sort_order ?? 0
    const after = reordered[newIdx + 1]?.sort_order
    const newOrder = after != null ? (before + after) / 2 : before + 1

    try {
      await reorderQueueItem(active.id as number, newOrder)
      await refetch()
    } catch { /* ignore */ }
  }

  async function handleClear() {
    if (!confirmClear) { setConfirmClear(true); return }
    try {
      await clearQueue()
      await refetch()
    } catch { /* ignore */ }
    setConfirmClear(false)
  }

  return (
    <div style={styles.panel} data-testid="queue-panel">
      <div style={styles.header}>
        <span>UP NEXT · {activeItems.length}</span>
        <div style={{ display: 'flex', gap: 4, alignItems: 'center' }}>
          {canUsePlaylists && (
            <button
              style={styles.clearBtn}
              aria-label="Playlists"
              title="Playlists"
              onClick={() => setPlaylistsOpen(true)}
            >
              <IconPlaylist size={14} aria-hidden="true" />
            </button>
          )}
          {activeItems.length > 0 && (
            <button
              style={styles.clearBtn}
              aria-label={confirmClear ? 'Confirm clear queue' : 'Clear queue'}
              onClick={handleClear}
              onBlur={() => setConfirmClear(false)}
            >
              <IconTrash size={14} aria-hidden="true" />
              {confirmClear && <span style={{ fontSize: 11, marginLeft: 4 }}>Sure?</span>}
            </button>
          )}
        </div>
      </div>

      {activeItems.length === 0 && (
        <div style={styles.emptyState}>
          <div style={styles.emptyIcon}>♫</div>
          <div style={styles.emptyTitle}>Queue is empty</div>
          <div style={styles.emptySub}>Browse the library and click a track to add it</div>
        </div>
      )}

      <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={handleDragEnd}>
        <SortableContext items={activeItems.map((i) => i.id)} strategy={verticalListSortingStrategy}>
          {activeItems.map((item) => (
            <SortableItem
                key={item.id}
                item={item}
                isSelected={selectedId === item.id}
                onSelect={() => setSelectedId(selectedId === item.id ? null : item.id)}
              />
          ))}
        </SortableContext>
      </DndContext>
    </div>
  )
}

const styles: Record<string, React.CSSProperties> = {
  panel: {
    padding: 12,
    overflowY: 'auto',
    height: '100%',
    background: 'var(--bg-primary)',
    fontSize: 13,
  },
  header: {
    fontSize: 11,
    fontWeight: 500,
    color: 'var(--text-secondary)',
    letterSpacing: '0.5px',
    marginBottom: 8,
    padding: '0 4px',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  clearBtn: {
    background: 'transparent',
    border: 'none',
    cursor: 'pointer',
    color: 'var(--text-secondary)',
    display: 'flex',
    alignItems: 'center',
    padding: '2px 4px',
    borderRadius: 4,
    fontFamily: 'inherit',
  },
  grip: {
    background: 'transparent',
    border: 'none',
    cursor: 'grab',
    color: 'var(--text-tertiary)',
    padding: 2,
    display: 'flex',
    alignItems: 'center',
    touchAction: 'none',
  },
  meta: { flex: 1, minWidth: 0 },
  metaTitle: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontWeight: 500 },
  metaSub: { fontSize: 11, color: 'var(--text-secondary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
  metaAttrib: { fontSize: 10, color: 'var(--text-tertiary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
  status: { flexShrink: 0 },
  removeBtn: {
    background: 'transparent',
    border: 'none',
    cursor: 'pointer',
    color: 'var(--text-secondary)',
    display: 'flex',
    alignItems: 'center',
    padding: 4,
    borderRadius: 4,
    flexShrink: 0,
  },
  emptyState: {
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    padding: '40px 16px',
    textAlign: 'center',
  },
  emptyIcon: {
    fontSize: 32,
    color: 'var(--text-tertiary)',
    lineHeight: 1,
  },
  emptyTitle: {
    fontSize: 14,
    fontWeight: 500,
    color: 'var(--text-secondary)',
  },
  emptySub: {
    fontSize: 12,
    color: 'var(--text-tertiary)',
  },
}
