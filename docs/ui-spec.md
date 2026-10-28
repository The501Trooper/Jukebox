# UI Specification Summary

> **Superseded for visuals (2026-10):** the current design is the Claude Design handoff in
> `docs/design/ui-redesign-handoff/` (README + prototypes), implemented in phases per
> `docs/phases/ui-redesign-todo.md`. The layout notes below describe the original v1 UI
> and are kept for history.

Full spec: `Jukebox_UI_Spec.md`
Reference implementation: `jukebox_ui_wireframe.html` — open in a browser, resize across 768px to see both layouts.

---

## Layout

Three fixed regions, two breakpoints:

```
┌─────────────────────────────────┐
│           AppHeader             │  full-width, flex, brand left / user-btn right
├──────────────────┬──────────────┤
│                  │              │  Desktop: two-column grid
│   LibraryTree    │  QueuePanel  │  Mobile: single column + TabBar above
│                  │              │         user switches panels via tabs
├──────────────────┴──────────────┤
│          NowPlayingBar          │  full-width, two rows (controls + progress)
└─────────────────────────────────┘
```

Breakpoint: **768px** (CSS only, no JS).

---

## Component File Map

```
frontend/src/
├── App.tsx                      # mounts StreamPlayer (hidden), routes panels
└── components/
    ├── AppHeader.tsx            # brand + user avatar button        [NEW]
    ├── UserMenu.tsx             # dropdown: profile, prefs, theme   [NEW]
    ├── TabBar.tsx               # mobile tab switcher               [NEW]
    ├── LibraryTree.tsx          # Artist → Album → Track tree
    ├── QueuePanel.tsx           # drag-to-reorder queue list
    ├── NowPlayingBar.tsx        # controls + progress bar
    └── StreamPlayer.tsx         # hidden <video> + hls.js
```

---

## Zustand Stores

| Store | Key state | Updated by |
|---|---|---|
| `usePlayerStore` | `nowPlaying`, `status`, `position`, `duration`, `volume` | WebSocket `playback_tick`, `now_playing_changed` |
| `useQueueStore` | `items`, `refetch()` | WebSocket `queue_updated`; after any mutation |
| `useLibraryStore` | `artists`, `expanded` (Set), `albumsByArtist`, `mediaByAlbum` | On-demand API fetches (lazy-loaded on expand) |
| `useUiStore` | `activeTab`, `userMenuOpen`, `theme` | Local UI interactions only |

---

## npm Packages (Phase 9)

```bash
npm install hls.js zustand lucide-react @fontsource/barlow @fontsource/barlow-condensed @dnd-kit/core @dnd-kit/sortable
```

| Package | Used for |
|---|---|
| `hls.js` | HLS stream playback in `StreamPlayer` |
| `zustand` | All four state stores |
| `lucide-react` | All icons throughout the UI (stroke 1.5 via `LucideProvider`) |
| `@dnd-kit/core` + `@dnd-kit/sortable` | Drag-to-reorder in `QueuePanel` |

No Tailwind. Styling uses plain CSS with custom properties (design tokens).

---

## Design Tokens

CSS variables defined in `frontend/src/index.css`. **Superseded (2026-10):** the token set is now "Hybrid Industry" — see `docs/design/ui-redesign-handoff/README.md` and `docs/phases/ui-redesign-todo.md`; the table below describes the pre-redesign names, which remain as aliases until the redesign completes.

| Token | Light | Purpose |
|---|---|---|
| `--bg-primary` | `#ffffff` | Main surfaces |
| `--bg-secondary` | `#f4f3ee` | Hover states, placeholders |
| `--bg-tertiary` | `#ebe9e0` | Page background |
| `--bg-info` | `#e6f1fb` | Currently-playing row |
| `--text-primary` | `#1f1e1d` | Body text |
| `--text-secondary` | `rgba(31,30,29,.62)` | Labels, subtitles |
| `--text-tertiary` | `rgba(31,30,29,.42)` | Timestamps, low-emphasis |
| `--text-info` | `#185fa5` | Currently-playing label |
| `--text-danger` | `#a32d2d` | Sign-out menu item |
| `--border-tertiary` | `rgba(0,0,0,.1)` | All dividers |

Dark mode: `@media (prefers-color-scheme: dark)` overrides. `useUiStore.theme` overrides system default.

Typography: system font stack, 14px body, 13px rows, 11–12px captions. Weights: 400 and 500 only.

---

## Interaction → API Map

| User action | API call | WebSocket result |
|---|---|---|
| Click track row | `POST /api/queue { media_id }` | `queue_updated` |
| Drag queue item | `PATCH /api/queue/{id} { sort_order }` | `queue_updated` |
| Click × on queue item | `DELETE /api/queue/{id}` | `queue_updated` |
| Click clear queue | `DELETE /api/queue` (bulk) | `queue_updated` |
| Click play/pause | `POST /api/playback/pause` or `/resume` | — |
| Click skip | `POST /api/playback/skip` | `now_playing_changed` |
| Adjust volume | `POST /api/playback/volume { level }` | — |
| Click artist/album row | local state toggle only | — |
| Click tab (mobile) | local state toggle only | — |

All mutations are optimistic — flip UI immediately, reconcile on WebSocket event.

---

## Accessibility Checklist

- All interactive elements are `<button>` or have `role="button"` + `tabindex="0"`
- Icon-only buttons have `aria-label`
- Decorative icons have `aria-hidden="true"`
- User menu: `role="menu"`, items `role="menuitem"`
- Currently-playing track row: `aria-current="true"`

---

## What's Stubbed in v1

These menu items and routes exist in the wireframe but have no destination yet. Wire them to a "coming soon" toast or `console.log`:

- Profile, Preferences, Keyboard shortcuts — routes TBD
- Sign out — auth not in v1
- Search bar — Phase 11 polish
- Fullscreen video — Phase 11 polish
