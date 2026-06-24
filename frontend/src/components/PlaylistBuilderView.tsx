import { useEffect, useState } from 'react'
import {
  DndContext, closestCenter, MouseSensor, TouchSensor, useSensor, useSensors,
} from '@dnd-kit/core'
import type { DragEndEvent } from '@dnd-kit/core'
import {
  SortableContext, arrayMove, useSortable, verticalListSortingStrategy,
} from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import { IconGripVertical, IconX, IconArrowLeft, IconTrash } from '@tabler/icons-react'
import { navigate } from '../router'
import { useUiStore } from '../store/uiStore'
import { usePlaylistBuilderStore } from '../store/playlistBuilderStore'
import type { PlaylistItemDetail } from '../api/playlists'
import LibraryTree from './LibraryTree'
import CoverArt from './CoverArt'

function fmtDur(s: number | null) {
  if (!s) return ''
  const m = Math.floor(s / 60)
  const sec = Math.floor(s % 60)
  return `${m}:${sec.toString().padStart(2, '0')}`
}

function SortableItem({ item, onRemove }: { item: PlaylistItemDetail; onRemove: () => void }) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: item.item_id })
  const [hovered, setHovered] = useState(false)

  const style: React.CSSProperties = {
    transform: CSS.Transform.toString(transform),
    transition,
    opacity: isDragging ? 0.5 : 1,
    display: 'flex',
    alignItems: 'center',
    gap: 10,
    padding: '6px',
    borderRadius: 6,
    background: hovered ? 'var(--bg-secondary)' : 'transparent',
  }

  return (
    <div
      ref={setNodeRef}
      style={style}
      onPointerEnter={(e) => { if (e.pointerType === 'mouse') setHovered(true) }}
      onPointerLeave={(e) => { if (e.pointerType === 'mouse') setHovered(false) }}
    >
      <button {...attributes} {...listeners} style={styles.grip} aria-label="Drag to reorder">
        <IconGripVertical size={14} aria-hidden="true" />
      </button>
      <CoverArt url={item.cover_url} type={item.type} size={32} radius={4} />
      <div style={styles.meta}>
        <div style={styles.metaTitle}>{item.title}</div>
        <div style={styles.metaSub}>
          {item.artist_name ?? ''}
          {item.artist_name && item.duration_seconds ? ' · ' : ''}
          {fmtDur(item.duration_seconds)}
        </div>
      </div>
      {hovered && (
        <button
          style={styles.removeBtn}
          aria-label="Remove from playlist"
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => { e.stopPropagation(); onRemove() }}
        >
          <IconX size={14} aria-hidden="true" />
        </button>
      )}
    </div>
  )
}

export default function PlaylistBuilderView({ playlistId }: { playlistId: number | null }) {
  const { showToast } = useUiStore()
  const {
    name, items, playlistId: loadedId,
    loadPlaylist, reset, setName, addItem, removeItem, reorderItem, save, deletePlaylist,
  } = usePlaylistBuilderStore()
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [mobileTab, setMobileTab] = useState<'library' | 'playlist'>('library')

  useEffect(() => {
    if (playlistId != null) {
      loadPlaylist(playlistId)
    } else {
      reset()
    }
    return () => reset()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playlistId])

  const sensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 5 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 250, tolerance: 5 } }),
  )

  async function handleAddTrack(media: { id: number; title: string }) {
    const result = await addItem(media.id)
    if (result === 'added') showToast(`Added "${media.title}" to playlist`, 'success')
    else if (result === 'duplicate') showToast('Already in this playlist', 'error')
    else showToast('Failed to add to playlist', 'error')
  }

  async function handleDragEnd(event: DragEndEvent) {
    const { active, over } = event
    if (!over || active.id === over.id) return
    const activeIdx = items.findIndex((i) => i.item_id === active.id)
    const overIdx = items.findIndex((i) => i.item_id === over.id)
    if (activeIdx === -1 || overIdx === -1) return

    const reordered = arrayMove(items, activeIdx, overIdx)
    const newIdx = reordered.findIndex((i) => i.item_id === active.id)
    const before = reordered[newIdx - 1]?.sort_order ?? 0
    const after = reordered[newIdx + 1]?.sort_order
    const newOrder = after != null ? (before + after) / 2 : before + 1

    try {
      await reorderItem(active.id as number, newOrder)
    } catch { /* ignore */ }
  }

  async function handleSave() {
    const id = await save()
    if (id != null) {
      showToast('Playlist saved', 'success')
      navigate(`/playlists?id=${id}`)
    }
  }

  async function handleDelete() {
    if (!confirmDelete) { setConfirmDelete(true); return }
    await deletePlaylist()
    showToast('Playlist deleted', 'success')
    navigate('/')
  }

  return (
    <div style={styles.app}>
      <div style={styles.toolbar}>
        <button style={styles.backBtn} onClick={() => navigate('/')} aria-label="Back">
          <IconArrowLeft size={16} aria-hidden="true" />
        </button>
        <input
          style={styles.nameInput}
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="Playlist name"
          aria-label="Playlist name"
        />
        <button style={styles.saveBtn} onClick={handleSave}>Save</button>
        {loadedId != null && (
          <button
            style={styles.deleteBtn}
            onClick={handleDelete}
            onBlur={() => setConfirmDelete(false)}
            aria-label={confirmDelete ? 'Confirm delete playlist' : 'Delete playlist'}
          >
            <IconTrash size={14} aria-hidden="true" />
            {confirmDelete && <span style={{ fontSize: 11, marginLeft: 4 }}>Sure?</span>}
          </button>
        )}
      </div>

      <div className="app-tabbar" style={{ width: '100%' }}>
        <button
          style={{ ...styles.tab, ...(mobileTab === 'library' ? styles.tabActive : {}) }}
          onClick={() => setMobileTab('library')}
        >
          Library
        </button>
        <button
          style={{ ...styles.tab, ...(mobileTab === 'playlist' ? styles.tabActive : {}) }}
          onClick={() => setMobileTab('playlist')}
        >
          Playlist{items.length > 0 ? ` · ${items.length}` : ''}
        </button>
      </div>

      <main style={styles.main} className="app-main">
        <section
          style={styles.panel}
          className={mobileTab === 'playlist' ? 'panel-library-mobile-hidden' : ''}
        >
          <LibraryTree onAddTrack={handleAddTrack} />
        </section>
        <section
          style={{ ...styles.panel, borderLeft: '0.5px solid var(--border-tertiary)' }}
          className={mobileTab === 'library' ? 'panel-queue-mobile-hidden' : ''}
        >
          <div style={styles.itemsPanel}>
            <div style={styles.itemsHeader}>PLAYLIST · {items.length}</div>
            {items.length === 0 && (
              <div style={styles.emptyState}>
                <div style={styles.emptyTitle}>No tracks yet</div>
                <div style={styles.emptySub}>Browse the library and click a track to add it</div>
              </div>
            )}
            <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={handleDragEnd}>
              <SortableContext items={items.map((i) => i.item_id)} strategy={verticalListSortingStrategy}>
                {items.map((item) => (
                  <SortableItem key={item.item_id} item={item} onRemove={() => removeItem(item.item_id)} />
                ))}
              </SortableContext>
            </DndContext>
          </div>
        </section>
      </main>
    </div>
  )
}

const styles: Record<string, React.CSSProperties> = {
  app: { display: 'flex', flexDirection: 'column', height: '100dvh', background: 'var(--bg-primary)' },
  toolbar: {
    display: 'flex', alignItems: 'center', gap: 8,
    padding: '10px 16px', borderBottom: '0.5px solid var(--border-tertiary)', flexShrink: 0,
  },
  backBtn: {
    background: 'transparent', border: '0.5px solid var(--border-tertiary)', borderRadius: '50%',
    width: 32, height: 32, display: 'flex', alignItems: 'center', justifyContent: 'center',
    cursor: 'pointer', color: 'var(--text-primary)', flexShrink: 0,
  },
  nameInput: {
    flex: 1, fontSize: 15, fontWeight: 500, padding: '8px 10px', borderRadius: 6,
    border: '0.5px solid var(--border-tertiary)', background: 'var(--bg-secondary)',
    color: 'var(--text-primary)', fontFamily: 'inherit', outline: 'none',
  },
  saveBtn: {
    padding: '8px 16px', borderRadius: 6, border: 'none',
    background: 'var(--text-primary)', color: 'var(--bg-primary)',
    fontSize: 13, fontWeight: 600, cursor: 'pointer', fontFamily: 'inherit', flexShrink: 0,
  },
  deleteBtn: {
    display: 'flex', alignItems: 'center', padding: '8px 10px', borderRadius: 6,
    border: '0.5px solid var(--border-tertiary)', background: 'transparent',
    color: 'var(--text-secondary)', cursor: 'pointer', fontFamily: 'inherit', flexShrink: 0,
  },
  main: { flex: 1, display: 'grid', gridTemplateColumns: '1fr 1fr', minHeight: 0, overflow: 'hidden' },
  panel: { overflow: 'hidden' },
  itemsPanel: { padding: 12, overflowY: 'auto', height: '100%', background: 'var(--bg-primary)', fontSize: 13 },
  itemsHeader: {
    fontSize: 11, fontWeight: 500, color: 'var(--text-secondary)', letterSpacing: '0.5px',
    marginBottom: 8, padding: '0 4px',
  },
  grip: {
    background: 'transparent', border: 'none', cursor: 'grab', color: 'var(--text-tertiary)',
    padding: 2, display: 'flex', alignItems: 'center', touchAction: 'none',
  },
  meta: { flex: 1, minWidth: 0 },
  metaTitle: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontWeight: 500 },
  metaSub: { fontSize: 11, color: 'var(--text-secondary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
  removeBtn: {
    background: 'transparent', border: 'none', cursor: 'pointer', color: 'var(--text-secondary)',
    display: 'flex', alignItems: 'center', padding: 4, borderRadius: 4, flexShrink: 0,
  },
  emptyState: { display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 6, padding: '40px 16px', textAlign: 'center' },
  emptyTitle: { fontSize: 14, fontWeight: 500, color: 'var(--text-secondary)' },
  emptySub: { fontSize: 12, color: 'var(--text-tertiary)' },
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
