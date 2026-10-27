import { useEffect, useState } from 'react'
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
import { GripVerticalIcon, Trash2Icon, XIcon, ListMusicIcon, TriangleAlertIcon, ClapperboardIcon, TvIcon } from 'lucide-react'
import { useQueueStore } from '../store/queueStore'
import { useUiStore } from '../store/uiStore'
import { useAuthStore } from '../store/authStore'
import { usePlayerName } from '../store/configStore'
import { removeQueueItem, clearQueue, reorderQueueItem } from '../api/client'
import { canEditQueue } from '../api/enqueueWithFeedback'
import type { QueueItem } from '../api/types'
import { Button, IconButton, TwoTapButton } from './ui/Button'
import NowPlayingCard from './NowPlayingCard'

const TIP_DISMISSED_KEY = 'jukebox_remote_tip_dismissed'
const GUEST_ALLOWANCE_POLL_MS = 60_000

function fmtDur(s: number | null) {
  if (!s) return ''
  const m = Math.floor(s / 60)
  const sec = Math.floor(s % 60)
  return `${m}:${sec.toString().padStart(2, '0')}`
}

/** sort_order that places `moved` between its new neighbours (float midpoint) */
function sortOrderAt(reordered: QueueItem[], movedId: number): number {
  const idx = reordered.findIndex((i) => i.id === movedId)
  const before = reordered[idx - 1]?.sort_order ?? 0
  const after = reordered[idx + 1]?.sort_order
  return after != null ? (before + after) / 2 : before + 1
}

interface SortableItemProps {
  item: QueueItem
  index: number
  canEdit: boolean
  onMove: (delta: -1 | 1) => void
}

function SortableItem({ item, index, canEdit, onMove }: SortableItemProps) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging, isOver } = useSortable({
    id: item.id,
    disabled: !canEdit,
  })

  const style: React.CSSProperties = {
    ...st.row,
    gridTemplateColumns: canEdit ? '36px 30px minmax(0,1fr) auto 40px' : '30px minmax(0,1fr) auto',
    transform: CSS.Transform.toString(transform),
    transition,
    opacity: isDragging ? 0.4 : item.is_missing ? 0.55 : 1,
    boxShadow: isOver && !isDragging ? 'inset 0 2px 0 var(--color-accent)' : undefined,
  }

  function handleGripKey(e: React.KeyboardEvent) {
    if (e.key === 'ArrowUp') { e.preventDefault(); onMove(-1) }
    else if (e.key === 'ArrowDown') { e.preventDefault(); onMove(1) }
  }

  const sub = [item.artist_name, item.added_by && `Added by ${item.added_by}`].filter(Boolean).join(' · ')

  return (
    <div
      ref={setNodeRef}
      style={style}
      role="listitem"
      data-testid="queue-item"
      data-status={item.status}
    >
      {canEdit && (
        <button
          {...attributes}
          {...listeners}
          onKeyDown={handleGripKey}
          style={st.grip}
          aria-label={`Reorder ${item.title}. Drag, or use arrow keys`}
        >
          <GripVerticalIcon size={16} aria-hidden="true" />
        </button>
      )}

      <span style={st.num}>{String(index + 1).padStart(2, '0')}</span>

      <div style={{ minWidth: 0 }}>
        <div style={st.title}>
          {item.type === 'video' && <ClapperboardIcon size={14} aria-label="Video" style={{ flexShrink: 0 }} />}
          <span style={st.ellipsis} data-testid="queue-item-title">{item.title}</span>
        </div>
        <div style={st.sub}>
          {item.is_missing && (
            <span style={st.missing} title="File not found on disk">
              <TriangleAlertIcon size={12} aria-hidden="true" />Missing
            </span>
          )}
          <span style={st.ellipsis}>{sub}</span>
        </div>
      </div>

      <span style={st.dur}>{fmtDur(item.duration_seconds)}</span>

      {canEdit && (
        <IconButton
          variant="ghost"
          aria-label={`Remove ${item.title} from queue`}
          onPointerDown={(e) => e.stopPropagation()}
          onClick={() => { removeQueueItem(item.id).catch(() => {}) }}
          style={st.remove}
        >
          <XIcon size={16} aria-hidden="true" />
        </IconButton>
      )}
    </div>
  )
}

function readTipDismissed(): boolean {
  try { return localStorage.getItem(TIP_DISMISSED_KEY) === '1' } catch { return false }
}

export default function QueuePanel() {
  const { items, guestRemaining, refreshGuestAllowance } = useQueueStore()
  const { setPlaylistsOpen } = useUiStore()
  const user = useAuthStore((s) => s.user)
  const playerName = usePlayerName()
  const canEdit = canEditQueue(user?.role)
  const isGuest = !user
  const [tipDismissed, setTipDismissed] = useState(readTipDismissed)

  const activeItems = items.filter((i) => i.status === 'pending')
  const totalMinutes = Math.round(activeItems.reduce((sum, i) => sum + (i.duration_seconds ?? 0), 0) / 60)

  // Guests see how many songs they have left this hour. Re-read whenever the
  // queue changes (their own adds) and once a minute (slots expire hourly).
  useEffect(() => {
    if (!isGuest) return
    refreshGuestAllowance()
    const timer = setInterval(refreshGuestAllowance, GUEST_ALLOWANCE_POLL_MS)
    return () => clearInterval(timer)
  }, [isGuest, items, refreshGuestAllowance])

  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 5 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 250, tolerance: 5 } }),
  )

  async function moveTo(itemId: number, fromIdx: number, toIdx: number) {
    if (toIdx < 0 || toIdx >= activeItems.length || fromIdx === toIdx) return
    const reordered = arrayMove(activeItems, fromIdx, toIdx)
    try {
      await reorderQueueItem(itemId, sortOrderAt(reordered, itemId))
    } catch { /* ignore */ }
  }

  function handleDragEnd(event: DragEndEvent) {
    const { active, over } = event
    if (!over || active.id === over.id) return
    const activeIdx = activeItems.findIndex((i) => i.id === active.id)
    const overIdx = activeItems.findIndex((i) => i.id === over.id)
    if (activeIdx === -1 || overIdx === -1) return
    moveTo(active.id as number, activeIdx, overIdx)
  }

  function dismissTip() {
    setTipDismissed(true)
    try { localStorage.setItem(TIP_DISMISSED_KEY, '1') } catch { /* ignore */ }
  }

  return (
    <div style={st.panel} data-testid="queue-panel">
      <NowPlayingCard />

      <div style={st.header}>
        <span style={st.headerLabel}>
          Up next · {activeItems.length}{activeItems.length > 0 ? ` · ${totalMinutes} min` : ''}
        </span>
        <div style={{ display: 'flex', gap: 4, alignItems: 'center' }}>
          {canEdit && (
            <Button variant="ghost" onClick={() => setPlaylistsOpen(true)} style={st.headerBtn}>
              <ListMusicIcon size={15} aria-hidden="true" />Add a playlist
            </Button>
          )}
          {canEdit && activeItems.length > 0 && (
            <TwoTapButton
              variant="ghost"
              aria-label="Clear queue"
              confirmAriaLabel="Confirm clear queue"
              confirmLabel={<><Trash2Icon size={15} aria-hidden="true" />Clear all?</>}
              onConfirm={() => { clearQueue().catch(() => {}) }}
              style={st.headerBtn}
            >
              <Trash2Icon size={15} aria-hidden="true" />Clear
            </TwoTapButton>
          )}
        </div>
      </div>

      {isGuest && guestRemaining !== null && (
        <div style={st.guestLine} data-testid="guest-allowance">
          {guestRemaining > 0
            ? `You can add ${guestRemaining} more song${guestRemaining === 1 ? '' : 's'} this hour as a guest`
            : 'Guest limit reached for this hour. Sign in for more'}
        </div>
      )}

      <div role="list" aria-label="Up next" style={st.list}>
        <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={handleDragEnd}>
          <SortableContext items={activeItems.map((i) => i.id)} strategy={verticalListSortingStrategy}>
            {activeItems.map((item, idx) => (
              <SortableItem
                key={item.id}
                item={item}
                index={idx}
                canEdit={canEdit}
                onMove={(delta) => moveTo(item.id, idx, idx + delta)}
              />
            ))}
          </SortableContext>
        </DndContext>

        {activeItems.length === 0 && (
          <div style={st.empty}>
            <ListMusicIcon size={30} aria-hidden="true" />
            <div style={st.emptyTitle}>The queue is empty</div>
            <div style={{ fontSize: 13 }}>Add a song from the library. The house picks next.</div>
            {!tipDismissed && (
              <div style={st.tip}>
                <TvIcon size={20} aria-hidden="true" style={{ flexShrink: 0 }} />
                <span style={{ flex: 1 }}>
                  Songs you add play on the <b style={{ fontWeight: 600 }}>{playerName}</b>. This device stays silent.
                </span>
                <IconButton variant="ghost" aria-label="Dismiss tip" onClick={dismissTip} style={{ width: 32, minHeight: 32 }}>
                  <XIcon size={15} aria-hidden="true" />
                </IconButton>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  )
}

const st: Record<string, React.CSSProperties> = {
  panel: {
    display: 'flex',
    flexDirection: 'column',
    overflowY: 'auto',
    height: '100%',
    background: 'var(--color-bg)',
  },
  header: {
    padding: '0 18px',
    display: 'flex',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 8,
    flexShrink: 0,
    flexWrap: 'wrap',
  },
  headerLabel: {
    font: '600 13px var(--font-heading)',
    letterSpacing: '0.14em',
    textTransform: 'uppercase',
  },
  headerBtn: { fontFamily: 'var(--font-body)', fontWeight: 500, fontSize: 12.5, letterSpacing: 0, gap: 4 },
  guestLine: { padding: '2px 18px 0', fontSize: 12, color: 'var(--color-neutral-600)' },
  list: { padding: '4px 18px 18px' },
  row: {
    display: 'grid',
    gap: 8,
    alignItems: 'center',
    minHeight: 56,
    borderBottom: '1px solid var(--color-divider)',
    background: 'var(--color-bg)',
  },
  grip: {
    width: 36,
    height: 44,
    border: 'none',
    background: 'transparent',
    color: 'var(--color-neutral-500)',
    cursor: 'grab',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    touchAction: 'none',
    borderRadius: 'var(--radius-sm)',
  },
  num: { font: '600 18px var(--font-heading)', color: 'var(--color-accent-700)' },
  title: { fontWeight: 600, fontSize: 14, display: 'flex', gap: 6, alignItems: 'center', minWidth: 0 },
  ellipsis: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', minWidth: 0 },
  sub: { fontSize: 12, color: 'var(--color-neutral-700)', display: 'flex', gap: 6, alignItems: 'center', minWidth: 0 },
  missing: { display: 'inline-flex', alignItems: 'center', gap: 3, color: 'var(--color-warning-text)', fontWeight: 600, flexShrink: 0 },
  dur: { fontSize: 12, color: 'var(--color-neutral-600)', textAlign: 'right' },
  remove: { width: 40, minHeight: 40, color: 'var(--color-neutral-700)' },
  empty: {
    padding: '36px 8px',
    textAlign: 'center',
    display: 'flex',
    flexDirection: 'column',
    gap: 8,
    alignItems: 'center',
    color: 'var(--color-neutral-700)',
  },
  emptyTitle: { font: '600 20px var(--font-heading)', color: 'var(--color-text)' },
  tip: {
    marginTop: 10,
    padding: '10px 12px',
    display: 'flex',
    gap: 10,
    alignItems: 'center',
    textAlign: 'left',
    fontSize: 13,
    maxWidth: 380,
    border: '1px solid var(--color-divider)',
    borderRadius: 'var(--radius-md)',
    color: 'var(--color-text)',
  },
}
