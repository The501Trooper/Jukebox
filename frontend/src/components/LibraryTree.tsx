import { useEffect, useRef, useState, forwardRef, useImperativeHandle } from 'react'
import {
  ChevronDownIcon,
  ChevronRightIcon,
  Volume2Icon,
  SearchIcon,
  XIcon,
  MicVocalIcon,
  ClapperboardIcon,
  PlusIcon,
  DownloadIcon,
  SlidersHorizontalIcon,
  ArrowDownAZIcon,
  ArrowDownZAIcon,
} from 'lucide-react'
import { useLibraryStore } from '../store/libraryStore'
import { usePlayerStore } from '../store/playerStore'
import { useAuthStore } from '../store/authStore'
import { useUiStore } from '../store/uiStore'
import { searchLibrary, getLibraryFilters } from '../api/client'
import { enqueueWithFeedback } from '../api/enqueueWithFeedback'
import { useQueueStore } from '../store/queueStore'
import type { Media, SearchMedia, SearchResult, LibraryFilters } from '../api/types'
import CoverArt from './CoverArt'
import AlphaScrubber from './AlphaScrubber'

type FieldFilter = 'all' | 'title' | 'artist' | 'album'

export interface LibraryTreeHandle {
  focusSearch(): void
}

export interface LibraryTreeProps {
  /** When provided, overrides the default "add to queue" behavior on track click/add-button. */
  onAddTrack?: (media: Media | SearchMedia) => void
}

function fmtDur(s: number | null) {
  if (!s) return ''
  const m = Math.floor(s / 60)
  const sec = Math.floor(s % 60)
  return `${m}:${sec.toString().padStart(2, '0')}`
}

// ---------------------------------------------------------------------------
// Search results sub-component
// ---------------------------------------------------------------------------

function SearchSection({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <div style={searchStyles.sectionLabel}>{label}</div>
      {children}
    </div>
  )
}

function SearchResults({ results, onEnqueue, sortDir, addDisabled }: { results: SearchResult; onEnqueue: (m: SearchMedia) => void; sortDir: 'asc' | 'desc'; addDisabled: boolean }) {
  const reverse = sortDir === 'desc'
  const artists = reverse ? results.artists.slice().reverse() : results.artists
  const albums = reverse ? results.albums.slice().reverse() : results.albums
  const tracksRaw = results.media.filter((m) => m.type === 'audio')
  const videosRaw = results.media.filter((m) => m.type === 'video')
  const tracks = reverse ? tracksRaw.slice().reverse() : tracksRaw
  const videos = reverse ? videosRaw.slice().reverse() : videosRaw
  const total = artists.length + albums.length + results.media.length

  if (total === 0) {
    return <div style={searchStyles.empty}>No results found.</div>
  }

  return (
    <div>
      {artists.length > 0 && (
        <SearchSection label="ARTISTS">
          {artists.map((a) => (
            <div key={a.id} style={searchStyles.row}>
              <MicVocalIcon size={13} aria-hidden="true" style={{ color: 'var(--text-tertiary)', flexShrink: 0 }} />
              <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{a.name}</span>
            </div>
          ))}
        </SearchSection>
      )}

      {albums.length > 0 && (
        <SearchSection label="ALBUMS">
          {albums.map((a) => (
            <div key={a.id} style={searchStyles.row}>
              <CoverArt url={a.cover_url} type="audio" size={20} radius={3} />
              <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{a.title}</span>
            </div>
          ))}
        </SearchSection>
      )}

      {tracks.length > 0 && (
        <SearchSection label="TRACKS">
          {tracks.map((t) => (
            <div key={t.id} className="track-row-wrap" style={searchStyles.row}>
              <CoverArt url={null} type="audio" size={20} radius={3} />
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={searchStyles.trackTitle}>{t.title}</div>
                {t.artist_name && (
                  <div style={searchStyles.trackSub}>{t.artist_name}</div>
                )}
              </div>
              <span style={searchStyles.dur}>{fmtDur(t.duration_seconds)}</span>
              <button
                className="track-row-add-btn"
                disabled={addDisabled}
                style={searchStyles.addBtn}
                aria-label={`Add ${t.title} to queue`}
                onClick={() => onEnqueue(t)}
              >
                <PlusIcon size={12} aria-hidden="true" />
              </button>
            </div>
          ))}
        </SearchSection>
      )}

      {videos.length > 0 && (
        <SearchSection label="VIDEOS">
          {videos.map((v) => (
            <div key={v.id} className="track-row-wrap" style={searchStyles.row}>
              <CoverArt url={null} type="video" size={20} radius={3} />
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={searchStyles.trackTitle}>{v.title}</div>
                {v.artist_name && (
                  <div style={searchStyles.trackSub}>{v.artist_name}</div>
                )}
              </div>
              <span style={searchStyles.dur}>{fmtDur(v.duration_seconds)}</span>
              <button
                className="track-row-add-btn"
                disabled={addDisabled}
                style={searchStyles.addBtn}
                aria-label={`Add ${v.title} to queue`}
                onClick={() => onEnqueue(v)}
              >
                <PlusIcon size={12} aria-hidden="true" />
              </button>
            </div>
          ))}
        </SearchSection>
      )}
    </div>
  )
}

// ---------------------------------------------------------------------------
// Main component
// ---------------------------------------------------------------------------

const LibraryTree = forwardRef<LibraryTreeHandle, LibraryTreeProps>(function LibraryTree(props, ref) {
  const { onAddTrack } = props
  const {
    artists, albumsByArtist, mediaByAlbum, videosByArtist,
    expanded, loadArtists, loadAlbums, loadMedia,
    loadArtistVideos, loadUnattributedVideos, toggleExpand,
  } = useLibraryStore()
  const nowPlaying = usePlayerStore((s) => s.nowPlaying)
  const user = useAuthStore((s) => s.user)
  const guestRemaining = useQueueStore((s) => s.guestRemaining)
  // Guests out of hourly adds can't enqueue (the playlist builder's onAddTrack isn't rate-limited)
  const addDisabled = !onAddTrack && !user && guestRemaining === 0
  const { setDownloadVideoOpen } = useUiStore()
  const canDownload = user?.role === 'admin' || user?.role === 'advanced'

  const [query, setQuery] = useState('')
  const [searchResults, setSearchResults] = useState<SearchResult | null>(null)
  const [searching, setSearching] = useState(false)
  const [mediaFilter, setMediaFilter] = useState<'all' | 'audio' | 'video'>('all')
  const [showFilters, setShowFilters] = useState(false)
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

  // Genre/decade can browse the library with no search text. The "Search in"
  // field scope only applies to a text query, so it doesn't trigger browsing
  // on its own.
  const hasExtraFilters = !!genreFilter || !!decadeFilter

  // Debounced search: 300 ms after the user stops typing (or immediately when
  // genre/decade/search-scope filters change, even with an empty query)
  useEffect(() => {
    const q = query.trim()
    if (!q && !hasExtraFilters) {
      setSearchResults(null)
      setSearching(false)
      return
    }
    setSearching(true)
    const timer = setTimeout(async () => {
      try {
        const results = await searchLibrary(q, mediaFilter, {
          genre: genreFilter || undefined,
          decade: decadeFilter ? Number(decadeFilter) : undefined,
          field: fieldFilter,
        })
        setSearchResults(results)
      } catch {
        setSearchResults({ artists: [], albums: [], media: [] })
      } finally {
        setSearching(false)
      }
    }, 300)
    return () => clearTimeout(timer)
  }, [query, mediaFilter, genreFilter, decadeFilter, fieldFilter])

  // When switching to Video filter, eagerly load video metadata for all artists
  useEffect(() => {
    if (mediaFilter === 'video') {
      artists.forEach((a) => { loadArtistVideos(a.id) })
    }
  }, [mediaFilter, artists, loadArtistVideos])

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

  async function handleMusicVideosClick(artistKey: string) {
    const key = `music-videos-${artistKey}`
    toggleExpand(key)
  }

  async function handleUnknownArtistClick() {
    toggleExpand('artist-unknown')
  }

  async function handleTrackClick(media: Media | SearchMedia) {
    if (onAddTrack) {
      onAddTrack(media)
      return
    }
    await enqueueWithFeedback(media)
  }

  const isSearching = query.trim().length > 0 || hasExtraFilters

  function resetExtraFilters() {
    setGenreFilter('')
    setDecadeFilter('')
    setFieldFilter('all')
    setShowFilters(false)
  }

  return (
    <div style={styles.treeOuter} data-testid="library-tree">
    <div style={styles.treeMain}>
      <div style={styles.stickyHeader}>
        <div style={{ ...styles.panelHeader, display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          <span>LIBRARY</span>
          {canDownload && (
            <button
              style={styles.headerBtn}
              onClick={() => setDownloadVideoOpen(true)}
              aria-label="Download from YouTube"
              title="Download from YouTube"
            >
              <DownloadIcon size={14} aria-hidden="true" />
            </button>
          )}
        </div>

        {/* Search input */}
        <div style={styles.searchBox}>
          <SearchIcon size={13} aria-hidden="true" style={{ color: 'var(--text-tertiary)', flexShrink: 0 }} />
          <input
            ref={searchInputRef}
            type="text"
            placeholder="Search..."
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            style={styles.searchInput}
            aria-label="Search library"
          />
          {query && (
            <button
              style={styles.clearSearch}
              onClick={() => setQuery('')}
              aria-label="Clear search"
            >
              <XIcon size={12} aria-hidden="true" />
            </button>
          )}
        </div>

        {/* Filter pills: All / Audio / Video */}
        <div style={styles.filterRow}>
          {(['all', 'audio', 'video'] as const).map((f) => (
            <button
              key={f}
              style={{ ...styles.filterPill, ...(mediaFilter === f ? styles.filterPillActive : {}) }}
              onClick={() => setMediaFilter(f)}
              aria-pressed={mediaFilter === f}
            >
              {f.charAt(0).toUpperCase() + f.slice(1)}
            </button>
          ))}
          <button
            style={{ ...styles.filterPill, ...(showFilters ? styles.filterPillActive : {}), flex: '0 0 auto', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 4, padding: '5px 10px' }}
            onClick={() => setShowFilters((v) => !v)}
            aria-pressed={showFilters}
            aria-label="More filters"
            title="More filters"
          >
            <SlidersHorizontalIcon size={14} aria-hidden="true" />
          </button>
        </div>

        {/* Extra filters: Genre / Decade / Search-in scope */}
        {showFilters && (
          <div style={styles.extraFilterRow}>
            <button
              style={styles.sortToggle}
              onClick={() => setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'))}
              aria-label={sortDir === 'asc' ? 'Sort: A to Z' : 'Sort: Z to A'}
              title={sortDir === 'asc' ? 'Sort: A to Z' : 'Sort: Z to A'}
            >
              {sortDir === 'asc'
                ? <ArrowDownAZIcon size={14} aria-hidden="true" />
                : <ArrowDownZAIcon size={14} aria-hidden="true" />
              }
            </button>
            <select
              style={styles.filterSelect}
              value={genreFilter}
              onChange={(e) => setGenreFilter(e.target.value)}
              aria-label="Filter by genre"
            >
              <option value="">All Genres</option>
              {filterOptions?.genres.map((g) => (
                <option key={g} value={g}>{g}</option>
              ))}
            </select>
            <select
              style={styles.filterSelect}
              value={decadeFilter}
              onChange={(e) => setDecadeFilter(e.target.value)}
              aria-label="Filter by decade"
            >
              <option value="">All Years</option>
              {filterOptions?.decades.map((d) => (
                <option key={d} value={d}>{d}s</option>
              ))}
            </select>
            <select
              style={styles.filterSelect}
              value={fieldFilter}
              onChange={(e) => setFieldFilter(e.target.value as FieldFilter)}
              aria-label="Search in"
            >
              <option value="all">Search: All</option>
              <option value="title">Search: Title</option>
              <option value="artist">Search: Artist</option>
              <option value="album">Search: Album</option>
            </select>
            <button
              style={styles.clearSearch}
              onClick={resetExtraFilters}
              aria-label="Reset filters"
              title="Reset filters"
            >
              <XIcon size={14} aria-hidden="true" />
            </button>
          </div>
        )}
      </div>

      <div ref={scrollRef} style={styles.scrollArea} className="library-scroll">
      {/* Search results OR normal tree */}
      {isSearching ? (
        searching ? (
          <div style={{ color: 'var(--text-tertiary)', fontSize: 12, padding: '12px 4px' }}>Searching…</div>
        ) : searchResults ? (
          <SearchResults results={searchResults} onEnqueue={handleTrackClick} sortDir={sortDir} addDisabled={addDisabled} />
        ) : null
      ) : (
        <>
          {artists.length === 0 && (
            <div style={styles.emptyState}>
              <div style={styles.emptyIcon}>♫</div>
              <div style={styles.emptyTitle}>No media found</div>
              <div style={styles.emptySub}>Add a media root via the API and trigger a scan</div>
            </div>
          )}
          {/* Synthetic "Unknown Artist" entry for videos with no artist */}
          {mediaFilter !== 'audio' && (videosByArtist['unattributed'] ?? []).length > 0 && (() => {
            const isOpen = expanded.has('artist-unknown')
            const mvOpen = expanded.has('music-videos-unattributed')
            const videosRaw = videosByArtist['unattributed'] ?? []
            const videos = sortDir === 'desc' ? videosRaw.slice().reverse() : videosRaw
            return (
              <div key="unknown-artist">
                <div
                  data-artist-name="Unknown Artist"
                  style={{ ...styles.row, ...styles.artistRow }}
                  onClick={handleUnknownArtistClick}
                  role="button"
                  tabIndex={0}
                  onKeyDown={(e) => e.key === 'Enter' && handleUnknownArtistClick()}
                >
                  {isOpen
                    ? <ChevronDownIcon size={14} aria-hidden="true" style={{ color: 'var(--text-secondary)', flexShrink: 0 }} />
                    : <ChevronRightIcon size={14} aria-hidden="true" style={{ color: 'var(--text-secondary)', flexShrink: 0 }} />
                  }
                  <span style={{ color: 'var(--text-tertiary)', fontStyle: 'italic' }}>Unknown Artist</span>
                </div>
                {isOpen && (
                  <div style={{ paddingLeft: 18 }}>
                    <div
                      style={styles.row}
                      onClick={() => handleMusicVideosClick('unattributed')}
                      role="button"
                      tabIndex={0}
                      onKeyDown={(e) => e.key === 'Enter' && handleMusicVideosClick('unattributed')}
                    >
                      {mvOpen
                        ? <ChevronDownIcon size={14} aria-hidden="true" style={{ color: 'var(--text-secondary)', flexShrink: 0 }} />
                        : <ChevronRightIcon size={14} aria-hidden="true" style={{ color: 'var(--text-secondary)', flexShrink: 0 }} />
                      }
                      <ClapperboardIcon size={16} aria-hidden="true" style={{ color: 'var(--text-tertiary)', flexShrink: 0 }} />
                      <span>Music Videos</span>
                    </div>
                    {mvOpen && videos.map((video) => {
                      const isPlaying = nowPlaying?.media_id === video.id
                      return (
                        <div
                          key={video.id}
                          className="track-row-wrap"
                          style={{ ...styles.trackRow, ...(isPlaying ? styles.trackPlaying : {}) }}
                          aria-current={isPlaying ? 'true' : undefined}
                        >
                          {isPlaying
                            ? <Volume2Icon size={13} aria-hidden="true" style={{ flexShrink: 0 }} />
                            : <ClapperboardIcon size={13} aria-hidden="true" style={{ color: 'var(--text-tertiary)', flexShrink: 0 }} />
                          }
                          <span style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                            {video.title}
                          </span>
                          <span style={styles.dur}>{fmtDur(video.duration_seconds)}</span>
                          <button
                            className="track-row-add-btn"
                            disabled={addDisabled}
                            style={styles.addBtn}
                            aria-label={`Add ${video.title} to queue`}
                            onClick={() => handleTrackClick(video)}
                          >
                            <PlusIcon size={12} aria-hidden="true" />
                          </button>
                        </div>
                      )
                    })}
                  </div>
                )}
              </div>
            )
          })()}

          {(sortDir === 'desc' ? artists.slice().reverse() : artists).filter((artist) => {
            if (mediaFilter === 'video') {
              // Only show artists that have videos loaded and non-empty
              return (videosByArtist[String(artist.id)] ?? []).length > 0
            }
            return true
          }).map((artist) => {
            const artistKey = `artist-${artist.id}`
            const isOpen = expanded.has(artistKey)
            const albumsRaw = albumsByArtist[artist.id] ?? []
            const albums = sortDir === 'desc' ? albumsRaw.slice().reverse() : albumsRaw
            const artistVideosRaw = videosByArtist[String(artist.id)] ?? []
            const artistVideos = sortDir === 'desc' ? artistVideosRaw.slice().reverse() : artistVideosRaw
            const mvKey = `music-videos-${artist.id}`
            const mvOpen = expanded.has(mvKey)
            return (
              <div key={artist.id}>
                <div
                  data-artist-name={artist.name}
                  style={{ ...styles.row, ...styles.artistRow }}
                  onClick={() => handleArtistClick(artist.id)}
                  role="button"
                  tabIndex={0}
                  onKeyDown={(e) => e.key === 'Enter' && handleArtistClick(artist.id)}
                >
                  {isOpen
                    ? <ChevronDownIcon size={14} aria-hidden="true" style={{ color: 'var(--text-secondary)', flexShrink: 0 }} />
                    : <ChevronRightIcon size={14} aria-hidden="true" style={{ color: 'var(--text-secondary)', flexShrink: 0 }} />
                  }
                  <span>{artist.name}</span>
                </div>

                {isOpen && (
                  <>
                    {mediaFilter !== 'video' && albums.map((album) => {
                      const albumKey = `album-${album.id}`
                      const albumOpen = expanded.has(albumKey)
                      const tracks = mediaByAlbum[album.id] ?? []
                      return (
                        <div key={album.id} style={{ paddingLeft: 18 }}>
                          <div
                            style={styles.row}
                            onClick={() => handleAlbumClick(album.id)}
                            role="button"
                            tabIndex={0}
                            onKeyDown={(e) => e.key === 'Enter' && handleAlbumClick(album.id)}
                          >
                            {albumOpen
                              ? <ChevronDownIcon size={14} aria-hidden="true" style={{ color: 'var(--text-secondary)', flexShrink: 0 }} />
                              : <ChevronRightIcon size={14} aria-hidden="true" style={{ color: 'var(--text-secondary)', flexShrink: 0 }} />
                            }
                            <CoverArt url={album.cover_url} type="audio" size={20} radius={3} />
                            <span>{album.title}</span>
                          </div>

                          {albumOpen && tracks.map((track) => {
                            const isPlaying = nowPlaying?.media_id === track.id
                            return (
                              <div
                                key={track.id}
                                className="track-row-wrap"
                                style={{ ...styles.trackRow, ...(isPlaying ? styles.trackPlaying : {}) }}
                                aria-current={isPlaying ? 'true' : undefined}
                              >
                                {isPlaying
                                  ? <Volume2Icon size={13} aria-hidden="true" style={{ flexShrink: 0 }} />
                                  : <span style={styles.trackNum}>{track.track_number ?? ''}</span>
                                }
                                <span style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                  {track.title}
                                </span>
                                <span style={styles.dur}>{fmtDur(track.duration_seconds)}</span>
                                <button
                                  className="track-row-add-btn"
                                  disabled={addDisabled}
                                  style={styles.addBtn}
                                  aria-label={`Add ${track.title} to queue`}
                                  onClick={() => handleTrackClick(track)}
                                >
                                  <PlusIcon size={12} aria-hidden="true" />
                                </button>
                              </div>
                            )
                          })}
                        </div>
                      )
                    })}

                    {/* Synthetic "Music Videos" album — only shown if artist has videos */}
                    {mediaFilter !== 'audio' && artistVideos.length > 0 && (
                      <div style={{ paddingLeft: 18 }}>
                        <div
                          style={styles.row}
                          onClick={() => handleMusicVideosClick(String(artist.id))}
                          role="button"
                          tabIndex={0}
                          onKeyDown={(e) => e.key === 'Enter' && handleMusicVideosClick(String(artist.id))}
                        >
                          {mvOpen
                            ? <ChevronDownIcon size={14} aria-hidden="true" style={{ color: 'var(--text-secondary)', flexShrink: 0 }} />
                            : <ChevronRightIcon size={14} aria-hidden="true" style={{ color: 'var(--text-secondary)', flexShrink: 0 }} />
                          }
                          <ClapperboardIcon size={16} aria-hidden="true" style={{ color: 'var(--text-tertiary)', flexShrink: 0 }} />
                          <span>Music Videos</span>
                        </div>
                        {mvOpen && artistVideos.map((video) => {
                          const isPlaying = nowPlaying?.media_id === video.id
                          return (
                            <div
                              key={video.id}
                              className="track-row-wrap"
                              style={{ ...styles.trackRow, ...(isPlaying ? styles.trackPlaying : {}) }}
                              aria-current={isPlaying ? 'true' : undefined}
                            >
                              {isPlaying
                                ? <Volume2Icon size={13} aria-hidden="true" style={{ flexShrink: 0 }} />
                                : <ClapperboardIcon size={13} aria-hidden="true" style={{ color: 'var(--text-tertiary)', flexShrink: 0 }} />
                              }
                              <span style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                {video.title}
                              </span>
                              <span style={styles.dur}>{fmtDur(video.duration_seconds)}</span>
                              <button
                                className="track-row-add-btn"
                                disabled={addDisabled}
                                style={styles.addBtn}
                                aria-label={`Add ${video.title} to queue`}
                                onClick={() => handleTrackClick(video)}
                              >
                                <PlusIcon size={12} aria-hidden="true" />
                              </button>
                            </div>
                          )
                        })}
                      </div>
                    )}
                  </>
                )}
              </div>
            )
          })}
        </>
      )}
      </div>
    </div>
      {!isSearching && (
        <AlphaScrubber
          scrollContainerRef={scrollRef}
          artists={artists}
          sortDir={sortDir}
        />
      )}
    </div>
  )
})

export default LibraryTree

const styles: Record<string, React.CSSProperties> = {
  treeOuter: { display: 'flex', flexDirection: 'row', height: '100%', overflow: 'hidden', background: 'var(--bg-primary)' },
  treeMain: { display: 'flex', flexDirection: 'column', flex: 1, minWidth: 0, height: '100%', overflow: 'hidden', fontSize: 14, background: 'var(--bg-primary)' },
  stickyHeader: { flexShrink: 0, padding: '12px 12px 8px', background: 'var(--bg-primary)', borderBottom: '0.5px solid var(--border-tertiary)' },
  scrollArea: { flex: 1, overflowY: 'auto', padding: '8px 12px 12px', minHeight: 0 },
  panelHeader: {
    fontSize: 11,
    fontWeight: 500,
    color: 'var(--text-secondary)',
    letterSpacing: '0.5px',
    marginBottom: 8,
    padding: '0 4px',
  },
  headerBtn: {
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
  searchBox: {
    display: 'flex',
    alignItems: 'center',
    gap: 6,
    background: 'var(--bg-secondary)',
    borderRadius: 'var(--radius-md)',
    padding: '5px 8px',
    marginBottom: 8,
    border: '0.5px solid var(--border-tertiary)',
  },
  searchInput: {
    flex: 1,
    background: 'transparent',
    border: 'none',
    outline: 'none',
    fontSize: 12,
    color: 'var(--text-primary)',
    fontFamily: 'inherit',
    padding: 0,
  },
  clearSearch: {
    background: 'transparent',
    border: 'none',
    cursor: 'pointer',
    color: 'var(--text-tertiary)',
    display: 'flex',
    alignItems: 'center',
    padding: 2,
    borderRadius: 3,
    flexShrink: 0,
  },
  row: {
    display: 'flex',
    alignItems: 'center',
    gap: 4,
    padding: '10px 6px',
    minHeight: 44,
    borderRadius: 4,
    cursor: 'pointer',
    userSelect: 'none',
  },
  artistRow: { fontWeight: 500 },
  trackRow: {
    display: 'flex',
    alignItems: 'center',
    gap: 6,
    padding: '10px 6px 10px 22px',
    minHeight: 44,
    borderRadius: 4,
    cursor: 'default',
    userSelect: 'none',
  },
  trackPlaying: {
    background: 'var(--bg-info)',
    color: 'var(--text-info)',
  },
  trackNum: { color: 'var(--text-tertiary)', fontSize: 12, minWidth: 14 },
  dur: { fontSize: 12, color: 'var(--text-tertiary)', flexShrink: 0 },
  addBtn: {
    display: 'flex', alignItems: 'center', justifyContent: 'center',
    width: 28, height: 28, borderRadius: 5, flexShrink: 0,
    border: '0.5px solid var(--border-secondary)',
    background: 'var(--bg-secondary)', color: 'var(--text-secondary)',
    cursor: 'pointer',
  },
  filterRow: {
    display: 'flex',
    gap: 6,
    marginBottom: 10,
  },
  filterPill: {
    flex: 1,
    fontSize: 12,
    fontWeight: 500,
    padding: '5px 0',
    borderRadius: 20,
    border: '0.5px solid var(--border-secondary)',
    background: 'var(--bg-secondary)',
    color: 'var(--text-secondary)',
    cursor: 'pointer',
    fontFamily: 'inherit',
    transition: 'background 0.15s, color 0.15s',
  },
  filterPillActive: {
    background: 'var(--text-primary)',
    color: 'var(--bg-primary)',
    border: '0.5px solid transparent',
  },
  extraFilterRow: {
    display: 'flex',
    gap: 6,
    marginBottom: 10,
  },
  sortToggle: {
    flex: '0 0 auto',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    padding: '5px 6px',
    borderRadius: 'var(--radius-md)',
    border: '0.5px solid var(--border-secondary)',
    background: 'var(--bg-secondary)',
    color: 'var(--text-secondary)',
    cursor: 'pointer',
    fontFamily: 'inherit',
  },
  filterSelect: {
    flex: 1,
    fontSize: 12,
    fontWeight: 500,
    padding: '5px 6px',
    borderRadius: 'var(--radius-md)',
    border: '0.5px solid var(--border-secondary)',
    background: 'var(--bg-secondary)',
    color: 'var(--text-secondary)',
    cursor: 'pointer',
    fontFamily: 'inherit',
    minWidth: 0,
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
  emptyIcon: { fontSize: 32, color: 'var(--text-tertiary)', lineHeight: 1 },
  emptyTitle: { fontSize: 14, fontWeight: 500, color: 'var(--text-secondary)' },
  emptySub: { fontSize: 12, color: 'var(--text-tertiary)' },
}

const searchStyles: Record<string, React.CSSProperties> = {
  sectionLabel: {
    fontSize: 10,
    fontWeight: 600,
    color: 'var(--text-tertiary)',
    letterSpacing: '0.6px',
    padding: '8px 4px 4px',
  },
  row: {
    display: 'flex',
    alignItems: 'center',
    gap: 6,
    padding: '9px 6px',
    minHeight: 44,
    borderRadius: 4,
    userSelect: 'none',
  },
  clickable: {
    cursor: 'pointer',
  },
  trackTitle: {
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
    fontWeight: 500,
  },
  trackSub: {
    fontSize: 12,
    color: 'var(--text-secondary)',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
  },
  dur: { fontSize: 12, color: 'var(--text-tertiary)', flexShrink: 0 },
  addBtn: {
    display: 'flex', alignItems: 'center', justifyContent: 'center',
    width: 28, height: 28, borderRadius: 5, flexShrink: 0,
    border: '0.5px solid var(--border-secondary)',
    background: 'var(--bg-secondary)', color: 'var(--text-secondary)',
    cursor: 'pointer',
  },
  empty: { color: 'var(--text-tertiary)', fontSize: 12, padding: '12px 4px' },
}
