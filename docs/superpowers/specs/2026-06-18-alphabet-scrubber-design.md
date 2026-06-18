# Alphabet Scrubber — Design Spec
**Date:** 2026-06-18

## Context

The library panel can contain hundreds of artists. Without quick navigation, finding an artist requires scrolling through the entire list. Plex-style alphabet scrubbers (a vertical strip of letters on the right edge) solve this by letting users jump directly to a letter — a common pattern on both mobile and desktop music apps.

## Goal

Add an alphabet scrubber to the library panel that works in both desktop (50/50 split) and mobile (full-width tab) layouts. Tapping or dragging across the strip scrolls the artist tree to the first artist whose name starts with that letter.

---

## Architecture

A single new component `AlphaScrubber.tsx` is rendered inside `LibraryTree.tsx`. The library tree's root scroll div gets `position: relative`; the scrubber uses `position: absolute` anchored to the right edge. No layout changes needed outside `LibraryTree.tsx`.

---

## Behavior

**Letter list:** `#` + A–Z (27 items). `#` targets artists whose names start with a non-letter character (numbers, punctuation).

**Tap / click:** Finds the first artist row whose `data-artist-name` attribute starts with the tapped letter. Calls `scrollIntoView({ block: 'start', behavior: 'smooth' })`. If no exact match, jumps to the nearest artist alphabetically.

**Touch drag:** A `touchmove` handler on the strip maps the finger's Y position to a letter in real time and triggers the same scroll — allows scrubbing by sliding a finger, matching iOS Contacts behavior.

**Bubble label:** A floating pill showing the current letter appears to the left of the strip during any interaction (touch or mouse drag), then fades out ~800ms after the finger/mouse is released.

**Visibility:** Hidden whenever `searchQuery` is non-empty or any filter (genre, decade) is active. Shown only in normal tree-browse mode.

**Sort direction:** When `sortDir === 'desc'` (Z→A), the letter list renders bottom-to-top so the visual order of letters matches the tree order (Z at top, A at bottom).

**No auto-expand:** Jumping to a letter scrolls the target artist row into view but does not expand it.

---

## Visual Styling

| Property | Value |
|---|---|
| Strip width | 16px |
| Strip position | Absolute, right: 0, top: 0, full height |
| Strip background | Transparent |
| Letter font size | 10px |
| Letter color (default) | `var(--text-secondary)` |
| Letter color (active during drag) | `var(--text-primary)`, 11px |
| Letter layout | Flex column, `justify-content: space-between` |
| Hover (desktop) | Letter under cursor → `var(--text-primary)` |
| Bubble size | 28px wide pill |
| Bubble background | `var(--bg-secondary)` |
| Bubble position | To the left of the strip, vertically centered on active letter |
| Bubble fade | CSS opacity transition, disappears ~800ms after release |
| Tree right padding | `paddingRight: 16px` added to scroll container so artist names don't hide behind the strip |

---

## Files Changed

### New
- `frontend/src/components/AlphaScrubber.tsx` — self-contained component; accepts a `scrollContainerRef`, the `artists` array, and `sortDir`.

### Modified
- `frontend/src/components/LibraryTree.tsx`:
  - Add `data-artist-name` attribute to every artist row element.
  - Add `paddingRight: 16px` to the scroll container div.
  - Add `position: relative` to the scroll container div.
  - Render `<AlphaScrubber>` when `searchQuery === ''` and no active filters.
  - Pass a `ref` to the scroll container so `AlphaScrubber` can call `scrollIntoView`.

### No changes needed
- Stores, API, backend, nginx, tests (Playwright smoke tests will continue to pass; no new routes or state).

---

## No New Dependencies

Implemented with pure React + CSS. No additional npm packages required.

---

## Verification

1. Start the Vite dev server (`npm run dev` from `frontend/`).
2. Open the library panel; confirm the letter strip appears on the right edge.
3. Click a letter — confirm the tree scrolls to the first artist starting with that letter.
4. Click a letter with no matching artists (e.g. `X` if none exist) — confirm it scrolls to the nearest artist.
5. Drag a finger/mouse across the strip — confirm real-time scrolling and bubble label.
6. Type a search query — confirm the scrubber disappears.
7. Clear the query — confirm the scrubber reappears.
8. Toggle sort direction to Z→A — confirm the letter strip reverses order.
9. Resize below 768px — confirm the scrubber works correctly in mobile tab view.
10. Run `npx playwright test` — confirm all existing tests still pass.
