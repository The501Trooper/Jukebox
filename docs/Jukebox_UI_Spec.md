# Jukebox UI Specification

Companion to `Jukebox_Architecture_v2.md`. Specifies the user-facing UI in enough detail that an implementing agent can build it without guessing.

**Reference:** `jukebox_ui_wireframe.html` is a working, responsive HTML implementation of this spec. Open it in a browser and resize across the 768px breakpoint to see desktop and mobile layouts. Pick visual details (spacing, colors, icon choices, hover states) directly from that file.

---

## 1. Layout Strategy

Three regions in both layouts:

1. **Header** — full-width strip at the top
2. **Main** — the middle, flexible-height area
3. **Media bar** — full-width strip at the bottom

**Desktop (≥768px):** Main is a two-column grid: Library on the left, Queue on the right.

**Mobile (<768px):** Main collapses to a single column with a tab bar above it; the user switches between Library and Queue.

The header and media bar are identical across breakpoints — only the main area changes shape.

**Breakpoint:** 768px. CSS media query; no JS needed.

---

## 2. Component Tree

Component file paths follow the layout in §7 of the architecture doc. Three components are new (not in the original plan); marked with *(new)*.

```
<App>
├── <AppHeader>                   (new)
│     └── <UserMenu>              (new)
├── <TabBar>                      (new, mobile only)
├── <LibraryTree>                 (planned)
├── <QueuePanel>                  (planned)
└── <NowPlayingBar>               (planned)
```

Suggested file additions under `frontend/src/components/`:
- `AppHeader.tsx`
- `UserMenu.tsx`
- `TabBar.tsx`

---

## 3. State Stores (Zustand)

Four stores. Each component subscribes to only what it needs.

### `usePlayerStore`
```ts
{
  nowPlaying: Media | null;
  status: 'playing' | 'paused' | 'idle';
  position: number;        // seconds, updated by playback_tick WebSocket
  duration: number;
  volume: number;          // 0–100
}
```
Updated by the WebSocket handler on `playback_tick` and `now_playing_changed`.

### `useQueueStore`
```ts
{
  items: QueueItem[];
  refetch: () => Promise<void>;
}
```
`refetch` triggered on `queue_updated` WebSocket event and after any mutation.

### `useLibraryStore`
```ts
{
  artists: Artist[];
  expanded: Set<string>;            // 'artist:42' or 'album:7' keys
  albumsByArtist: Record<id, Album[]>;
  mediaByAlbum: Record<id, Media[]>;
  loadArtists(): void;
  loadAlbums(artistId): void;
  loadMedia(albumId): void;
  toggleExpanded(key): void;
}
```
Lazy-loads children on first expand to avoid fetching everything upfront.

### `useUiStore`
```ts
{
  activeTab: 'library' | 'queue';   // mobile only
  userMenuOpen: boolean;
  theme: 'light' | 'dark' | 'auto';
}
```

---

## 4. Components

### 4.1 AppHeader

**Purpose:** App title on the left, user avatar button on the right.

**Layout:** `display: flex; justify-content: space-between;` with a thin bottom border.

**Renders:**
- Brand: headphones icon (`ti-headphones`) + "Jukebox" wordmark, 15px / weight 500
- User button: 32×32 circle button with a `ti-user` icon, opens `<UserMenu>` on click

**Behavior:** Clicking the user button toggles `useUiStore.userMenuOpen`. The header is `position: relative` so the dropdown can be `position: absolute` underneath the button.

### 4.2 UserMenu

**Purpose:** Dropdown anchored under the user avatar.

**Renders (top to bottom):**
- Account header: name + status. Shows "Guest / Not signed in" until auth lands (§8.1 of architecture doc).
- Section 1: Profile, Preferences, Keyboard shortcuts, Switch theme
- Divider
- Section 2: Sign out (danger color)

**Behavior:**
- Closes on outside click (use a `document` click listener with a check that the click isn't inside the menu or on the trigger button)
- Closes on Escape
- Each menu item should be focusable; arrow keys navigate (nice-to-have; not v1-critical)

**Future-friendliness:** The menu items map to routes that don't exist yet. For v1, wire them to `console.log` or a "coming soon" toast. The structure is what matters; the destinations come later.

### 4.3 TabBar (mobile only)

**Purpose:** Switches between Library and Queue panels on narrow screens.

**Renders:** Two equal-width buttons with bottom-border underline on the active tab.

**Visibility:** Display only at `<768px`. The same CSS that hides the second panel on mobile shows this bar.

**Labels:** "Library" and "Queue · N" where N is the live queue length from `useQueueStore`.

### 4.4 LibraryTree

**Purpose:** Browsable tree of Artists → Albums → Tracks.

**Visual elements per row:**
- **Artist row:** chevron + name (weight 500)
- **Album row:** chevron + `ti-disc` icon + title
- **Track row:** track number (or `ti-volume` icon if currently playing) + title; indented; smaller padding-left
- **Currently-playing track:** background uses `--bg-info`, text uses `--text-info`, and the track-number column is replaced with a `ti-volume` icon

**Behavior:**
- Click anywhere on an artist or album row → toggle `expanded` state in the store; flip chevron icon between `ti-chevron-right` (collapsed) and `ti-chevron-down` (expanded)
- Click on a track row → `POST /api/queue { media_id }` to append to queue
- Children are lazy-loaded: on first expand, fire `loadAlbums(artistId)` or `loadMedia(albumId)` if not already cached
- Video tracks use `ti-video` instead of `ti-disc` for their parent album marker; this distinction matters because video is half the library

**Future:**
- Search input above the tree (filters in-place)
- Right-click / long-press context menu for "play next", "play after current", "remove from library"

### 4.5 QueuePanel

**Purpose:** Shows what's coming up next.

**Header:** "UP NEXT · N" caption on the left, `ti-trash` "clear queue" icon on the right.

**Each queue item renders:**
- `ti-grip-vertical` drag handle (telegraphs reorder)
- 32×32 thumbnail square: shows `ti-disc` for audio, `ti-video` for video (later: actual cover art / video poster)
- Two-line metadata: title (truncated with ellipsis) + artist (smaller, secondary color)
- Duration on the right (`m:ss` format)

**Behavior:**
- Drag to reorder → `PATCH /api/queue/{id} { sort_order }`. Use the float-between-neighbors trick: new sort_order = `(prev.sort_order + next.sort_order) / 2`.
- Hover reveals a small `ti-x` button for removal → `DELETE /api/queue/{id}`
- Click on row body (not handle or x) → optional: jump-to-this-track (skip ahead through the queue)
- Clear queue → confirmation dialog → `DELETE /api/queue` (bulk endpoint, add if not present)
- Subscribes to `queue_updated` WebSocket event; refetches on receipt

**Drag-to-reorder library:** Use `@dnd-kit/sortable` — actively maintained, accessible, plays well with React.

### 4.6 NowPlayingBar

**Purpose:** Persistent player at the bottom of the viewport.

**Two-row layout:**

Row 1: `[ thumb (44px) ]  [ title / artist · album ]  [ ◀  ▶  ▶▶ ]  [ ◀)) ]`

Row 2: `[ 1:23 ]  [════════●═════════════ ]  [ 4:32 ]`

**Where the actual `<video>` element lives:** *not* in the media bar — it's a hidden element elsewhere in the tree (e.g. `<StreamPlayer>` mounted in `<App>`) that reads from `http://[host]/stream.m3u8` via hls.js. The bar shows metadata and controls; the player is the audio/video sink. When the current track is a video, the bar should offer a "fullscreen" button (or clicking the thumb expands the player into a fullscreen overlay).

**Behavior:**
- Subscribes to `playback_tick` for position updates (don't poll; WebSocket only)
- Subscribes to `now_playing_changed` for track changes
- Play/pause button → `POST /api/playback/pause` or `POST /api/playback/resume`; optimistically flips icon
- Skip back / forward → `POST /api/playback/skip` (and a previous-track equivalent if added)
- Progress bar: click to seek (future — needs a `POST /api/playback/seek` endpoint not in v1 spec); for v1, render as display-only but visually responsive
- Volume button → opens a popover slider; `POST /api/playback/volume { level }`

**Mobile compaction:** Slightly smaller thumb (38px), smaller icons (16px). Same two-row layout. Don't try to put everything on one row at 360px wide — it always looks cramped.

---

## 5. Design Tokens

CSS variables defined at the top of the wireframe HTML. Adapt these to whatever color system the frontend ends up using (Tailwind, CSS modules, etc.); the *intent* is what matters.

| Token | Light value | Used for |
|-------|-------------|----------|
| `--bg-primary` | `#ffffff` | Main surfaces |
| `--bg-secondary` | `#f4f3ee` | Hover backgrounds, thumb placeholders |
| `--bg-tertiary` | `#ebe9e0` | Outer page background |
| `--bg-info` | `#e6f1fb` | Currently-playing track row |
| `--text-primary` | `#1f1e1d` | Body text |
| `--text-secondary` | `rgba(31, 30, 29, 0.62)` | Subtitles, captions |
| `--text-tertiary` | `rgba(31, 30, 29, 0.42)` | Timestamps, low-emphasis |
| `--text-info` | `#185fa5` | Currently-playing track label |
| `--text-danger` | `#a32d2d` | Sign out menu item |
| `--border-tertiary` | `rgba(0, 0, 0, 0.1)` | All section dividers |
| `--radius-md` | `8px` | Most rounded corners |
| `--radius-lg` | `12px` | Cards (if any) |

**Dark mode:** the wireframe defines a `@media (prefers-color-scheme: dark)` block that swaps all the above. Honor system preference by default; the "Switch theme" menu item flips it manually via the `useUiStore.theme` value.

### Typography
- System font stack (`-apple-system, BlinkMacSystemFont, ...`)
- Body: 14px / weight 400
- Captions: 11–12px / weight 500 / `--text-secondary`
- Tree rows, queue items: 13px
- Brand wordmark: 15px / weight 500
- Two weights total: 400 (regular) and 500 (medium-bold). Never 600+.

### Icons
Tabler Icons (outline), used throughout:

| Icon | Used for |
|------|----------|
| `ti-headphones` | App brand |
| `ti-user` | User button, menu item |
| `ti-settings` | Preferences menu item |
| `ti-keyboard` | Shortcuts menu item |
| `ti-moon` | Theme toggle |
| `ti-logout` | Sign out |
| `ti-chevron-right` / `ti-chevron-down` | Tree expand/collapse |
| `ti-disc` | Album, audio track thumbnail |
| `ti-video` | Video track thumbnail |
| `ti-volume` | Currently-playing indicator, volume button |
| `ti-grip-vertical` | Queue drag handle |
| `ti-trash` | Clear queue |
| `ti-player-skip-back` / `ti-player-skip-forward` | Prev / next |
| `ti-player-play` / `ti-player-pause` | Play / pause |

Install: `npm install @tabler/icons-react` or load the webfont from a CDN as the wireframe does.

---

## 6. Interaction Reference

Every clickable element and what it does on the backend.

| Interaction | API call | WebSocket effect |
|-------------|----------|------------------|
| Click artist/album row | (none — local state only) | — |
| Click track row | `POST /api/queue { media_id }` | Triggers `queue_updated` |
| Drag queue item | `PATCH /api/queue/{id} { sort_order }` | Triggers `queue_updated` |
| Click queue item × | `DELETE /api/queue/{id}` | Triggers `queue_updated` |
| Click clear queue | `DELETE /api/queue` (bulk) | Triggers `queue_updated` |
| Click play/pause | `POST /api/playback/pause` or `/resume` | Position ticks pause/resume |
| Click skip forward | `POST /api/playback/skip` | Triggers `now_playing_changed` |
| Adjust volume slider | `POST /api/playback/volume { level }` | — |
| Click tab (mobile) | (none — local state only) | — |
| Click user avatar | (none — local state only) | — |
| Click menu item | varies (most TBD until auth lands) | — |

Every mutation is optimistic on the client, then reconciled when the corresponding WebSocket event arrives. If the WebSocket disconnects, fall back to refetching on next user interaction.

---

## 7. Accessibility Notes

- All interactive elements are `<button>` or have `role="button"` + `tabindex="0"`
- Icon-only buttons have an `aria-label`
- Decorative icons get `aria-hidden="true"`
- The user menu has `role="menu"` and items have `role="menuitem"`
- The currently-playing track row should also have `aria-current="true"` for screen readers
- Color contrast: the `--text-info` on `--bg-info` combination passes WCAG AA in both light and dark mode

---

## 8. What's *Not* in This Spec (Yet)

- **Search bar.** Will live above the library tree. Filters in-place using `GET /api/library/search`.
- **Fullscreen video view.** When a video plays, the user should be able to expand into a fullscreen player. UX TBD.
- **Album / artist detail views.** Clicking an artist could open a detail pane with bio, all albums, etc. For v1 the tree is sufficient.
- **Settings page.** Will be reached from the user menu's "Preferences" item. Manages media roots, default volume, etc. — bound to the `/api/admin/media-roots` endpoints.
- **Login screen.** Will appear when auth lands (§8.1 of architecture). PIN-entry numpad UI.

These are all stub-able for v1 — leave the menu items in place but wire them to placeholder routes or toasts.

---

## 9. Handoff Files

- `Jukebox_Architecture_v2.md` — the system architecture (backend, streaming pipeline, data model, APIs)
- `Jukebox_UI_Spec.md` — this file
- `jukebox_ui_wireframe.html` — a working, responsive HTML reference implementation of the spec

Open the wireframe HTML in a browser. Resize the window across 768px to see the layout shift. Inspect element to copy any spacing, color, or interaction detail. The CSS variables at the top of the file are the canonical token list.
