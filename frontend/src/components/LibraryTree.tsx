import { useEffect, useMemo, useRef, useState, forwardRef, useImperativeHandle } from 'react'
import {
  ChevronDownIcon,
  ChevronRightIcon,
  Volume2Icon,
  SearchIcon,
  XIcon,
  MicVocalIcon,
  Disc3Icon,
  ClapperboardIcon,
  MusicIcon,
  PlusIcon,
  DownloadIcon,
  SlidersHorizontalIcon,
  ArrowDownAZIcon,
  ArrowDownZAIcon,
  RotateCcwIcon,
} from 'lucide-react'
import { useLibraryStore } from '../store/libraryStore'
import { usePlayerStore } from '../store/playerStore'
import { useAuthStore } from '../store/authStore'
import { useUiStore } from '../store/uiStore'
import { searchLibrary, getLibraryFilters } from '../api/client'
import { enqueueWithFeedback } from '../api/enqueueWithFeedback'
import { useQueueStore } from '../store/queueStore'
import type { Media, SearchMedia, SearchResult, LibraryFilters, Album } from '../api/types'
import CoverArt from './CoverArt'
import AlphaScrubber from './AlphaScrubber'
import { SegmentedControl } from './ui/SegmentedControl'

type FieldFilter = 'all' | 'title' | 'artist' | 'album'
type MediaFilter = 'all' | 'audio' | 'video'

/**
 * full: search header + tree (desktop, playlist builder).
 * search: mobile Search tab, header + results, a hint instead of the tree.
 * browse: mobile Library tab, the tree without the search box.
 */
export type LibraryMode = 'full' | 'search' | 'browse'

export interface LibraryTreeHandle {
  focusSearch(): void
}

export interface LibraryTreeProps {
  /** When provided, overrides the default "add to queue" behavior on track click/add-button. */
  onAddTrack?: (media: Media | SearchMedia) => void
  mode?: LibraryMode
}

const SCOPES: { value: FieldFilter; label: string }[] = [
  { value: 'all', label: 'All' },
  { value: 'title', label: 'Title' },
  { value: 'artist', label: 'Artist' },
  { value: 'album', label: 'Album' },
]

const MEDIA_OPTIONS: { value: MediaFilter; label: string }[] = [
  { value: 'all', label: 'All' },
  { value: 'audio', label: 'Audio' },
  { value: 'video', label: 'Video' },
]

// Tree indents (px): album rows under an artist, track rows under an album
const ALBUM_INDENT = 22
const TRACK_INDENT = 46

function fmtDur(s: number | null) {
  if (!s) return ''
  const m = Math.floor(s / 60)
  const sec = Math.floor(s % 60)
  return `${m}:${sec.toString().padStart(2, '0')}`
}

// ---------------------------------------------------------------------------
// Rows
// ---------------------------------------------------------------------------

interface TrackRowProps {
  media: Media | SearchMedia
  /** Track number or type icon, replaced by a speaker icon while playing */
  lead: React.ReactNode
  /** Extra subline before the queue note (search results: artist · album · m:ss) */
  sub?: string
  indent: number
  playing: boolean
  queuePos?: number
  /** Search results: a "Queued" tag; tree rows put the duration there instead */
  showQueuedTag?: boolean
  addDisabled: boolean
  onAdd: (m: Media | SearchMedia) => void
}

function TrackRow({ media, lead, sub, indent, playing, queuePos, showQueuedTag, addDisabled, onAdd }: TrackRowProps) {
  const note = playing ? 'Now playing' : queuePos ? `In queue #${queuePos}` : ''
  const subline = [sub, note].filter(Boolean).join(' · ')
  return (
    <div
      className="track-row-wrap"
      style={{ ...st.trackRow, paddingLeft: indent, ...(playing ? st.playing : {}) }}
      aria-current={playing ? 'true' : undefined}
    >
      <span style={st.lead}>
        {playing ? <Volume2Icon size={16} aria-hidden="true" style={{ color: 'var(--color-accent-700)' }} /> : lead}
      </span>
      <div style={st.text}>
        <div style={{ ...st.trackTitle, ...(playing ? { color: 'var(--color-accent-800)' } : {}) }}>{media.title}</div>
        {subline && <div style={{ ...st.note, ...(playing ? { color: 'var(--color-accent-700)' } : {}) }}>{subline}</div>}
      </div>
      {showQueuedTag
        ? queuePos && !playing && <span style={st.tag}>Queued</span>
        : <span style={st.dur}>{fmtDur(media.duration_seconds)}</span>}
      <button
        className="btn btn-secondary btn-icon track-row-add-btn"
        disabled={addDisabled}
        aria-label={`Add ${media.title} to queue`}
        onClick={() => onAdd(media)}
      >
        <PlusIcon size={18} aria-hidden="true" />
      </button>
    </div>
  )
}

/** Expandable artist / album / "Music videos" row */
function NodeRow({ nodeKey, open, onToggle, indent, height, children, artistName }: {
  nodeKey: string
  open: boolean
  onToggle: () => void
  indent: number
  height: number
  children: React.ReactNode
  /** Set on real artist rows only, for the A–Z rail */
  artistName?: string
}) {
  const Chevron = open ? ChevronDownIcon : ChevronRightIcon
  return (
    <button
      type="button"
      className="lib-node"
      data-node={nodeKey}
      data-artist-name={artistName}
      aria-expanded={open}
      onClick={onToggle}
      style={{ minHeight: height, paddingLeft: indent + 4 }}
    >
      <Chevron size={16} aria-hidden="true" style={{ color: 'var(--color-neutral-600)', flexShrink: 0 }} />
      {children}
    </button>
  )
}

function SectionLabel({ children }: { children: React.ReactNode }) {
  return <div style={st.sectionLabel}>{children}</div>
}

// ---------------------------------------------------------------------------
// Search results
// ---------------------------------------------------------------------------

function SearchResults({ results, sortDir, artistName, albumTitle, renderTrack, onReveal }: {
  results: SearchResult
  sortDir: 'asc' | 'desc'
  artistName: (id: number) => string | undefined
  albumTitle: (m: SearchMedia) => string | undefined
  renderTrack: (m: SearchMedia, sub: string) => React.ReactNode
  onReveal: (artistId: number, albumId?: number) => void
}) {
  const ordered = <T,>(xs: T[]) => (sortDir === 'desc' ? xs.slice().reverse() : xs)
  const artists = ordered(results.artists)
  const albums = ordered(results.albums)
  const tracks = ordered(results.media.filter((m) => m.type === 'audio'))
  const videos = ordered(results.media.filter((m) => m.type === 'video'))

  if (artists.length + albums.length + tracks.length + videos.length === 0) {
    return <div style={st.message}>No results. Try another scope or reset the filters.</div>
  }

  const trackSub = (m: SearchMedia) =>
    [m.artist_name, albumTitle(m), fmtDur(m.duration_seconds)].filter(Boolean).join(' · ')

  return (
    <div data-testid="search-results">
      {artists.length > 0 && (
        <section aria-label="Artists">
          <SectionLabel>Artists · {artists.length}</SectionLabel>
          {artists.map((a) => (
            <button key={a.id} type="button" className="lib-node" style={st.resultRow} onClick={() => onReveal(a.id)}>
              <MicVocalIcon size={16} aria-hidden="true" style={st.resultIcon} />
              <span style={st.text}>
                <span style={st.trackTitle}>{a.name}</span>
                <span style={st.note}>{a.album_count} {a.album_count === 1 ? 'album' : 'albums'}</span>
              </span>
              <ChevronRightIcon size={16} aria-hidden="true" style={st.resultIcon} />
            </button>
          ))}
        </section>
      )}

      {albums.length > 0 && (
        <section aria-label="Albums">
          <SectionLabel>Albums · {albums.length}</SectionLabel>
          {albums.map((a: Album) => (
            <button key={a.id} type="button" className="lib-node" style={st.resultRow} onClick={() => onReveal(a.artist_id, a.id)}>
              <CoverArt url={a.cover_url} type="audio" size={24} radius={2} style={st.thumb} />
              <span style={st.text}>
                <span style={st.trackTitle}>{a.title}</span>
                <span style={st.note}>{[artistName(a.artist_id), a.release_year].filter(Boolean).join(' · ')}</span>
              </span>
              <ChevronRightIcon size={16} aria-hidden="true" style={st.resultIcon} />
            </button>
          ))}
        </section>
      )}

      {tracks.length > 0 && (
        <section aria-label="Tracks">
          <SectionLabel>Tracks · {tracks.length}</SectionLabel>
          {tracks.map((t) => renderTrack(t, trackSub(t)))}
        </section>
      )}

      {videos.length > 0 && (
        <section aria-label="Videos">
          <SectionLabel>Videos · {videos.length}</SectionLabel>
          {videos.map((v) => renderTrack(v, trackSub(v)))}
        </section>
      )}
    </div>
  )
}

// ---------------------------------------------------------------------------
// Main component
// ---------------------------------------------------------------------------

const LibraryTree = forwardRef<LibraryTreeHandle, LibraryTreeProps>(function LibraryTree(props, ref) {
  const { onAddTrack, mode = 'full' } = props
  const {
    artists, albumsByArtist, mediaByAlbum, videosByArtist,
    expanded, loadArtists, loadAlbums, loadMedia,
    loadArtistVideos, loadUnattributedVideos, toggleExpand, expand,
  } = useLibraryStore()
  const nowPlaying = usePlayerStore((s) => s.nowPlaying)
  const user = useAuthStore((s) => s.user)
  const guestRemaining = useQueueStore((s) => s.guestRemaining)
  const queueItems = useQueueStore((s) => s.items)
  // Guests out of hourly adds can't enqueue (the playlist builder's onAddTrack isn't rate-limited)
  const addDisabled = !onAddTrack && !user && guestRemaining === 0
  const { setDownloadVideoOpen, setActiveTab } = useUiStore()
  // Advanced covers the built-in kiosk account
  const canDownload = user?.role === 'admin' || user?.role === 'advanced'

  const [query, setQuery] = useState('')
  // Results are tagged with the search they answer, so "Searching…" is derived
  // (the key changed and no matching results yet) rather than set in an effect
  const [searchState, setSearchState] = useState<{ key: string; results: SearchResult } | null>(null)
  const [mediaFilter, setMediaFilter] = useState<MediaFilter>('all')
  const [showFilters, setShowFilters] = useState(false)
  // Tablet/desktop: the search bar opens from a Search button (phones have the Search tab)
  const collapsible = mode === 'full'
  const [searchOpen, setSearchOpen] = useState(false)
  const showSearch = mode === 'search' || (collapsible && searchOpen)
  const [genreFilter, setGenreFilter] = useState('')
  const [decadeFilter, setDecadeFilter] = useState('')
  const [fieldFilter, setFieldFilter] = useState<FieldFilter>('all')
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('asc')
  const [filterOptions, setFilterOptions] = useState<LibraryFilters | null>(null)
  const searchInputRef = useRef<HTMLInputElement>(null)
  const scrollRef = useRef<HTMLDivElement>(null)

  useImperativeHandle(ref, () => ({
    focusSearch() {
      searchInputRef.current?.focus()
    },
  }))

  useEffect(() => { loadArtists() }, [loadArtists])
  useEffect(() => { loadUnattributedVideos() }, [loadUnattributedVideos])
  useEffect(() => {
    getLibraryFilters().then(setFilterOptions).catch(() => setFilterOptions({ genres: [], decades: [] }))
  }, [])

  // The mobile Search tab puts the cursor straight in the box
  useEffect(() => {
    if (mode === 'search') searchInputRef.current?.focus()
  }, [mode])

  // Genre/decade can browse the library with no search text. The search
  // scope only applies to a text query, so it doesn't trigger browsing on its own.
  const hasExtraFilters = !!genreFilter || !!decadeFilter
  const activeFilterCount =
    (mediaFilter !== 'all' ? 1 : 0) + (genreFilter ? 1 : 0) + (decadeFilter ? 1 : 0) + (sortDir === 'desc' ? 1 : 0)

  // Debounced search: 300 ms after the user stops typing (or immediately when
  // genre/decade/search-scope filters change, even with an empty query)
  const searchKey = JSON.stringify([query.trim(), mediaFilter, genreFilter, decadeFilter, fieldFilter])
  useEffect(() => {
    const q = query.trim()
    if (!q && !hasExtraFilters) return
    let cancelled = false
    const timer = setTimeout(async () => {
      let results: SearchResult
      try {
        results = await searchLibrary(q, mediaFilter, {
          genre: genreFilter || undefined,
          decade: decadeFilter ? Number(decadeFilter) : undefined,
          field: fieldFilter,
        })
      } catch {
        results = { artists: [], albums: [], media: [] }
      }
      if (!cancelled) setSearchState({ key: searchKey, results })
    }, 300)
    return () => { cancelled = true; clearTimeout(timer) }
  }, [searchKey]) // eslint-disable-line react-hooks/exhaustive-deps

  // When switching to Video filter, eagerly load video metadata for all artists
  useEffect(() => {
    if (mediaFilter === 'video') {
      artists.forEach((a) => { loadArtistVideos(a.id) })
    }
  }, [mediaFilter, artists, loadArtistVideos])

  // media_id → 1-based position among pending queue items ("In queue #n")
  const queuePos = useMemo(() => {
    const m = new Map<number, number>()
    let n = 0
    for (const item of queueItems) {
      if (item.status !== 'pending') continue
      n++
      if (!m.has(item.media_id)) m.set(item.media_id, n)
    }
    return m
  }, [queueItems])

  async function handleArtistClick(artistId: number) {
    const key = `artist-${artistId}`
    if (!expanded.has(key)) {
      await Promise.all([loadAlbums(artistId), loadArtistVideos(artistId)])
    }
    toggleExpand(key)
  }

  async function handleAlbumClick(albumId: number) {
    const key = `album-${albumId}`
    if (!expanded.has(key)) await loadMedia(albumId)
    toggleExpand(key)
  }

  async function handleTrackClick(media: Media | SearchMedia) {
    if (onAddTrack) {
      onAddTrack(media)
      return
    }
    await enqueueWithFeedback(media)
  }

  /** Scroll a tree node into view once it has rendered (retries for a few frames). */
  function scrollToNode(key: string, tries = 20) {
    const el = scrollRef.current?.querySelector<HTMLElement>(`[data-node="${key}"]`)
    if (el) el.scrollIntoView({ block: 'start', behavior: 'smooth' })
    else if (tries > 0) requestAnimationFrame(() => scrollToNode(key, tries - 1))
  }

  /** Search result chevron: clear the search, open that artist (and album) in the tree, scroll to it. */
  async function revealInTree(artistId: number, albumId?: number) {
    setQuery('')
    setGenreFilter('')
    setDecadeFilter('')
    if (albumId != null && mediaFilter === 'video') setMediaFilter('all')
    if (mode === 'search') setActiveTab('library')
    await Promise.all([loadAlbums(artistId), loadArtistVideos(artistId)])
    expand(`artist-${artistId}`)
    if (albumId != null) {
      await loadMedia(albumId)
      expand(`album-${albumId}`)
    }
    scrollToNode(albumId != null ? `album-${albumId}` : `artist-${artistId}`)
  }

  /** Close the tablet/desktop search bar and go back to browsing the tree */
  function closeSearch() {
    setQuery('')
    setGenreFilter('')
    setDecadeFilter('')
    setFieldFilter('all')
    setShowFilters(false)
    setSearchOpen(false)
  }

  function resetFilters() {
    setMediaFilter('all')
    setGenreFilter('')
    setDecadeFilter('')
    setFieldFilter('all')
    setSortDir('asc')
  }

  const isSearching = mode !== 'browse' && (query.trim().length > 0 || hasExtraFilters)
  const searchResults = searchState?.key === searchKey ? searchState.results : null
  const showHint = mode === 'search' && !isSearching
  const showTree = !isSearching && !showHint

  const ordered = <T,>(xs: T[]) => (sortDir === 'desc' ? xs.slice().reverse() : xs)
  const treeArtists = ordered(artists).filter((artist) =>
    // Video filter: only artists that have videos loaded and non-empty
    mediaFilter !== 'video' || (videosByArtist[String(artist.id)] ?? []).length > 0)
  const unattributed = mediaFilter !== 'audio' ? videosByArtist['unattributed'] ?? [] : []
  const artistCount = treeArtists.length + (unattributed.length > 0 ? 1 : 0)

  const artistNameById = (id: number) => artists.find((a) => a.id === id)?.name
  const albumTitleFor = (m: SearchMedia) => {
    if (m.album_id == null) return m.type === 'video' ? 'Music videos' : undefined
    return m.album_title ?? undefined
  }

  function renderTrack(media: Media | SearchMedia, opts: { lead: React.ReactNode; indent: number; sub?: string; tag?: boolean }) {
    return (
      <TrackRow
        key={media.id}
        media={media}
        lead={opts.lead}
        sub={opts.sub}
        indent={opts.indent}
        playing={nowPlaying?.media_id === media.id}
        queuePos={queuePos.get(media.id)}
        showQueuedTag={opts.tag}
        addDisabled={addDisabled}
        onAdd={handleTrackClick}
      />
    )
  }

  const videoLead = <ClapperboardIcon size={15} aria-hidden="true" />

  function renderMusicVideos(key: string, videosRaw: Media[]) {
    const mvKey = `music-videos-${key}`
    const open = expanded.has(mvKey)
    return (
      <div key={mvKey}>
        <NodeRow nodeKey={mvKey} open={open} onToggle={() => toggleExpand(mvKey)} indent={ALBUM_INDENT} height={44}>
          <span style={st.iconThumb}><ClapperboardIcon size={14} aria-hidden="true" /></span>
          <span style={st.nodeLabel}>Music videos</span>
          <span style={st.meta}>{videosRaw.length} {videosRaw.length === 1 ? 'video' : 'videos'}</span>
        </NodeRow>
        {open && ordered(videosRaw).map((v) => renderTrack(v, { lead: videoLead, indent: TRACK_INDENT }))}
      </div>
    )
  }

  const scopeChips = (
    <div style={st.chipRow}>
      <div role="group" aria-label="Search in" style={st.chips}>
        {SCOPES.map((s) => (
          <button
            key={s.value}
            type="button"
            className="chip"
            aria-pressed={fieldFilter === s.value}
            onClick={() => setFieldFilter(s.value)}
          >
            {s.label}
          </button>
        ))}
      </div>
      <span style={st.vDivider} aria-hidden="true" />
      <button
        type="button"
        className="chip"
        aria-expanded={showFilters}
        aria-pressed={showFilters}
        onClick={() => setShowFilters((v) => !v)}
      >
        <SlidersHorizontalIcon size={14} aria-hidden="true" />
        Filters{activeFilterCount > 0 ? ` · ${activeFilterCount}` : ''}
      </button>
    </div>
  )

  const sortToggle = (
    <button
      type="button"
      className="btn btn-secondary"
      style={st.smallBtn}
      onClick={() => setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'))}
      aria-label={sortDir === 'asc' ? 'Sort: A to Z' : 'Sort: Z to A'}
      title={sortDir === 'asc' ? 'Sort: A to Z' : 'Sort: Z to A'}
    >
      {sortDir === 'asc'
        ? <><ArrowDownAZIcon size={15} aria-hidden="true" />A–Z</>
        : <><ArrowDownZAIcon size={15} aria-hidden="true" />Z–A</>}
    </button>
  )

  const mediaSeg = (
    <SegmentedControl options={MEDIA_OPTIONS} value={mediaFilter} onChange={setMediaFilter} aria-label="Media type" />
  )

  return (
    <div style={st.outer} data-testid="library-tree">
      <div style={st.header}>
        {collapsible && !searchOpen && (
          <div style={st.filterRow}>
            <button type="button" className="btn btn-secondary" style={st.searchBtn} onClick={() => setSearchOpen(true)}>
              <SearchIcon size={16} aria-hidden="true" />Search
            </button>
            {mediaSeg}
            {sortToggle}
          </div>
        )}
        {showSearch && (
          <>
            <div style={st.searchBox}>
              <SearchIcon size={18} aria-hidden="true" style={{ color: 'var(--color-neutral-600)', flexShrink: 0 }} />
              <input
                ref={searchInputRef}
                type="search"
                placeholder="Search songs, artists, albums…"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={collapsible ? (e) => { if (e.key === 'Escape') closeSearch() } : undefined}
                style={st.searchInput}
                aria-label="Search library"
                // Opened from the Search button: ready to type
                autoFocus={collapsible}
              />
              {query && !collapsible && (
                <button className="btn btn-ghost btn-icon" style={st.clearBtn} onClick={() => setQuery('')} aria-label="Clear search">
                  <XIcon size={16} aria-hidden="true" />
                </button>
              )}
              {collapsible && (
                <button className="btn btn-ghost btn-icon" style={st.clearBtn} onClick={closeSearch} aria-label="Close search">
                  <XIcon size={16} aria-hidden="true" />
                </button>
              )}
            </div>
            {scopeChips}
            {showFilters && (
              <div style={st.filterRow} data-testid="library-filters">
                {mediaSeg}
                <select
                  style={st.select}
                  value={genreFilter}
                  onChange={(e) => setGenreFilter(e.target.value)}
                  aria-label="Filter by genre"
                >
                  <option value="">All genres</option>
                  {filterOptions?.genres.map((g) => (
                    <option key={g} value={g}>{g}</option>
                  ))}
                </select>
                <select
                  style={st.select}
                  value={decadeFilter}
                  onChange={(e) => setDecadeFilter(e.target.value)}
                  aria-label="Filter by decade"
                >
                  <option value="">All years</option>
                  {filterOptions?.decades.map((d) => (
                    <option key={d} value={d}>{d}s</option>
                  ))}
                </select>
                {sortToggle}
                <button
                  type="button"
                  className="btn btn-ghost"
                  style={st.smallBtn}
                  onClick={resetFilters}
                  aria-label="Reset filters"
                >
                  <RotateCcwIcon size={14} aria-hidden="true" />Reset
                </button>
              </div>
            )}
          </>
        )}
        {/* Mobile Library tab: no search box, but the tree's own filters stay reachable */}
        {mode === 'browse' && (
          <div style={st.filterRow}>
            {mediaSeg}
            {sortToggle}
          </div>
        )}
      </div>

      <div style={st.listHeader}>
        <span style={st.listLabel}>
          {isSearching ? 'Results' : showHint ? 'Search' : `Artists · ${artistCount}`}
        </span>
        {canDownload && (
          <button
            className="btn btn-ghost"
            style={st.smallBtn}
            onClick={() => setDownloadVideoOpen(true)}
            aria-label="Download from YouTube"
            title="Download from YouTube"
          >
            <DownloadIcon size={15} aria-hidden="true" />From YouTube
          </button>
        )}
      </div>

      <div style={st.body}>
        <div ref={scrollRef} style={st.scrollArea} className="library-scroll">
          {showHint && (
            <div style={st.hint}>
              <SearchIcon size={28} aria-hidden="true" />
              <div style={st.hintTitle}>Find something to play</div>
              <div style={{ fontSize: 15 }}>Search by title, artist or album, or open Filters to browse by genre and decade.</div>
            </div>
          )}

          {isSearching && (
            !searchResults ? (
              <div style={st.message}>Searching…</div>
            ) : (
              <SearchResults
                results={searchResults}
                sortDir={sortDir}
                artistName={artistNameById}
                albumTitle={albumTitleFor}
                onReveal={revealInTree}
                renderTrack={(m, sub) => renderTrack(m, {
                  lead: m.type === 'video' ? videoLead : <MusicIcon size={15} aria-hidden="true" />,
                  indent: 4,
                  sub,
                  tag: true,
                })}
              />
            )
          )}

          {showTree && (
            <>
              {artists.length === 0 && unattributed.length === 0 && (
                <div style={st.hint}>
                  <Disc3Icon size={28} aria-hidden="true" />
                  <div style={st.hintTitle}>No media found</div>
                  <div style={{ fontSize: 15 }}>An admin can add a media folder and scan it in Settings → Library.</div>
                </div>
              )}

              {treeArtists.map((artist) => {
                const artistKey = `artist-${artist.id}`
                const isOpen = expanded.has(artistKey)
                const albums = ordered(albumsByArtist[artist.id] ?? [])
                const artistVideos = videosByArtist[String(artist.id)] ?? []
                return (
                  <div key={artist.id}>
                    <NodeRow
                      nodeKey={artistKey}
                      artistName={artist.name}
                      open={isOpen}
                      onToggle={() => handleArtistClick(artist.id)}
                      indent={0}
                      height={46}
                    >
                      <span style={{ ...st.nodeLabel, fontWeight: 600 }}>{artist.name}</span>
                    </NodeRow>

                    {isOpen && (
                      <>
                        {/* Synthetic "Music videos" album, first: only shown if the artist has videos */}
                        {mediaFilter !== 'audio' && artistVideos.length > 0 && renderMusicVideos(String(artist.id), artistVideos)}

                        {mediaFilter !== 'video' && albums.map((album) => {
                          const albumKey = `album-${album.id}`
                          const albumOpen = expanded.has(albumKey)
                          const tracks = mediaByAlbum[album.id] ?? []
                          return (
                            <div key={album.id}>
                              <NodeRow
                                nodeKey={albumKey}
                                open={albumOpen}
                                onToggle={() => handleAlbumClick(album.id)}
                                indent={ALBUM_INDENT}
                                height={44}
                              >
                                <CoverArt url={album.cover_url} type="audio" size={24} radius={2} style={st.thumb} />
                                <span style={st.nodeLabel}>{album.title}</span>
                                {album.release_year && <span style={st.meta}>{album.release_year}</span>}
                              </NodeRow>
                              {albumOpen && tracks.map((track) => renderTrack(track, {
                                lead: <span style={st.trackNum}>{track.track_number ?? ''}</span>,
                                indent: TRACK_INDENT,
                              }))}
                            </div>
                          )
                        })}
                      </>
                    )}
                  </div>
                )
              })}

              {/* Synthetic "Unknown Artist" for videos with no artist */}
              {unattributed.length > 0 && (
                <div>
                  <NodeRow
                    nodeKey="artist-unknown"
                    open={expanded.has('artist-unknown')}
                    onToggle={() => toggleExpand('artist-unknown')}
                    indent={0}
                    height={46}
                  >
                    <span style={{ ...st.nodeLabel, fontWeight: 600, fontStyle: 'italic', color: 'var(--color-neutral-700)' }}>
                      Unknown Artist
                    </span>
                  </NodeRow>
                  {expanded.has('artist-unknown') && renderMusicVideos('unattributed', unattributed)}
                </div>
              )}
            </>
          )}
        </div>
        {showTree && artists.length > 0 && (
          <AlphaScrubber scrollContainerRef={scrollRef} artists={treeArtists} sortDir={sortDir} />
        )}
      </div>
    </div>
  )
})

export default LibraryTree

const st: Record<string, React.CSSProperties> = {
  outer: { display: 'flex', flexDirection: 'column', height: '100%', overflow: 'hidden', background: 'var(--color-bg)' },
  header: { flexShrink: 0, display: 'flex', flexDirection: 'column', gap: 8, padding: '10px 12px 0' },
  searchBox: {
    display: 'flex',
    alignItems: 'center',
    gap: 8,
    minHeight: 44,
    padding: '0 4px 0 12px',
    border: '1px solid var(--color-text)',
    borderRadius: 'var(--radius-sm)',
    background: 'var(--color-bg)',
  },
  searchInput: {
    flex: 1,
    minWidth: 0,
    background: 'transparent',
    border: 'none',
    outline: 'none',
    font: 'inherit',
    fontSize: 17,
    color: 'var(--color-text)',
    padding: 0,
  },
  searchBtn: { minHeight: 36, gap: 6 },
  clearBtn: { width: 36, minHeight: 36, color: 'var(--color-neutral-700)' },
  chipRow: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' },
  chips: { display: 'flex', gap: 6, flexWrap: 'wrap' },
  vDivider: { width: 1, alignSelf: 'stretch', background: 'var(--color-divider)', margin: '4px 0' },
  filterRow: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' },
  select: {
    flex: '1 1 110px',
    minWidth: 0,
    height: 34,
    padding: '0 8px',
    font: 'inherit',
    fontSize: 15,
    color: 'var(--color-text)',
    background: 'var(--color-bg)',
    border: '1px solid var(--color-divider)',
    borderRadius: 'var(--radius-sm)',
    cursor: 'pointer',
  },
  smallBtn: { minHeight: 34, padding: '0 10px', fontSize: 15 },
  listHeader: {
    flexShrink: 0,
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    minHeight: 44,
    padding: '6px 12px 4px 16px',
    borderBottom: '1px solid var(--color-divider)',
  },
  listLabel: {
    font: '600 13px var(--font-heading)',
    letterSpacing: '0.14em',
    textTransform: 'uppercase',
    color: 'var(--color-neutral-600)',
  },
  body: { flex: 1, minHeight: 0, display: 'flex' },
  scrollArea: { flex: 1, minWidth: 0, overflowY: 'auto', padding: '0 6px 12px 8px' },
  trackRow: {
    display: 'flex',
    alignItems: 'center',
    gap: 10,
    minHeight: 48,
    paddingRight: 4,
    borderBottom: '1px solid var(--color-divider)',
  },
  playing: { background: 'var(--color-accent-100)' },
  lead: { width: 20, flexShrink: 0, display: 'flex', justifyContent: 'center', color: 'var(--color-neutral-600)' },
  trackNum: { fontSize: 14, fontVariantNumeric: 'tabular-nums' },
  text: { flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column' },
  trackTitle: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontWeight: 500, fontSize: 17 },
  note: { fontSize: 14, color: 'var(--color-neutral-700)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
  dur: { fontSize: 15, color: 'var(--color-neutral-600)', flexShrink: 0, fontVariantNumeric: 'tabular-nums' },
  tag: {
    flexShrink: 0,
    padding: '2px 6px',
    font: '600 13px var(--font-heading)',
    letterSpacing: '0.08em',
    textTransform: 'uppercase',
    color: 'var(--color-accent-700)',
    border: '1px solid var(--color-accent-400)',
    borderRadius: 'var(--radius-sm)',
  },
  nodeLabel: { flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontSize: 17 },
  meta: { flexShrink: 0, fontSize: 15, color: 'var(--color-neutral-600)', paddingRight: 8 },
  thumb: { border: '1px solid var(--color-divider)', flexShrink: 0 },
  iconThumb: {
    width: 24,
    height: 24,
    flexShrink: 0,
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    border: '1px solid var(--color-divider)',
    borderRadius: 2,
    color: 'var(--color-neutral-700)',
  },
  sectionLabel: {
    font: '600 13px var(--font-heading)',
    letterSpacing: '0.14em',
    textTransform: 'uppercase',
    color: 'var(--color-neutral-600)',
    padding: '14px 4px 4px',
  },
  resultRow: { minHeight: 52, paddingLeft: 4, gap: 10 },
  resultIcon: { color: 'var(--color-neutral-600)', flexShrink: 0 },
  message: { padding: '24px 4px', color: 'var(--color-neutral-700)' },
  hint: {
    display: 'flex',
    flexDirection: 'column',
    alignItems: 'center',
    gap: 6,
    padding: '40px 8px',
    textAlign: 'center',
    color: 'var(--color-neutral-700)',
  },
  hintTitle: { font: '600 18px var(--font-heading)', color: 'var(--color-text)' },
}
