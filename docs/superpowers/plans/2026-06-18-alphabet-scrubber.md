# Alphabet Scrubber Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a Plex-style vertical alphabet scrubber to the library panel that lets users tap or drag to jump to any artist by first letter, on both mobile and desktop.

**Architecture:** A new `AlphaScrubber.tsx` component is rendered inside `LibraryTree.tsx`, absolutely positioned over the right edge of the tree's scroll container. The tree div gains `position: relative`, a forwarded ref, `paddingRight: 16px`, and `data-artist-name` attributes on artist rows — no layout changes needed anywhere else.

**Tech Stack:** React, TypeScript, CSS custom properties (existing tokens). No new npm packages.

## Global Constraints

- No new npm packages — pure React + CSS only.
- Use existing CSS custom property tokens: `--text-primary`, `--text-secondary`, `--bg-secondary`, `--bg-primary`.
- Follow existing inline-style pattern from `LibraryTree.tsx` (no Tailwind, no CSS modules).
- Branch: work on a correctly named `feature/` branch, never `main`.
- All artist rows in the rendered DOM must carry `data-artist-name` with the artist name value.
- Scrubber must be hidden whenever `isSearching` is true (i.e., `query.trim().length > 0 || hasExtraFilters`).

---

### Task 1: AlphaScrubber component

**Files:**
- Create: `frontend/src/components/AlphaScrubber.tsx`

**Interfaces:**
- Produces:
  ```ts
  interface AlphaScrubberProps {
    scrollContainerRef: React.RefObject<HTMLDivElement>
    artists: { id: number; name: string }[]
    sortDir: 'asc' | 'desc'
  }
  export default function AlphaScrubber(props: AlphaScrubberProps): JSX.Element
  ```

- [ ] **Step 1: Create the branch**

  ```bash
  git checkout -b feature/alphabet-scrubber/base
  ```

- [ ] **Step 2: Create `AlphaScrubber.tsx` with the full implementation**

  Create `frontend/src/components/AlphaScrubber.tsx`:

  ```tsx
  import { useRef, useState, useCallback } from 'react'

  const LETTERS = ['#', 'A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J', 'K',
    'L', 'M', 'N', 'O', 'P', 'Q', 'R', 'S', 'T', 'U', 'V', 'W', 'X', 'Y', 'Z']

  interface AlphaScrubberProps {
    scrollContainerRef: React.RefObject<HTMLDivElement>
    artists: { id: number; name: string }[]
    sortDir: 'asc' | 'desc'
  }

  export default function AlphaScrubber({ scrollContainerRef, artists: _artists, sortDir }: AlphaScrubberProps) {
    const [activeLetter, setActiveLetter] = useState<string | null>(null)
    // bubbleTopPct: top position of bubble as percentage of strip height (0–100)
    const [bubbleTopPct, setBubbleTopPct] = useState(0)
    const [hoveredLetter, setHoveredLetter] = useState<string | null>(null)
    const fadeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
    const stripRef = useRef<HTMLDivElement>(null)

    const letters = sortDir === 'desc' ? [...LETTERS].reverse() : LETTERS

    function scrollToLetter(letter: string) {
      const container = scrollContainerRef.current
      if (!container) return
      const rows = Array.from(container.querySelectorAll<HTMLElement>('[data-artist-name]'))
      if (rows.length === 0) return

      let target: HTMLElement | null = null

      if (letter === '#') {
        target = rows.find((el) => !/^[a-zA-Z]/.test(el.dataset.artistName ?? '')) ?? null
        if (!target) target = rows[0]
      } else {
        target = rows.find((el) =>
          (el.dataset.artistName ?? '').toUpperCase().startsWith(letter)
        ) ?? null

        if (!target) {
          const letterCode = letter.charCodeAt(0)
          let best: HTMLElement | null = null
          let bestDist = Infinity
          for (const row of rows) {
            const name = (row.dataset.artistName ?? '').toUpperCase()
            if (!name) continue
            const dist = Math.abs(name.charCodeAt(0) - letterCode)
            if (dist < bestDist) { bestDist = dist; best = row }
          }
          target = best
        }
      }

      if (target) {
        target.scrollIntoView({ block: 'start', behavior: 'smooth' })
      }
    }

    function letterFromY(clientY: number): { letter: string; topPct: number } | null {
      const strip = stripRef.current
      if (!strip) return null
      const rect = strip.getBoundingClientRect()
      const ratio = Math.max(0, Math.min(1, (clientY - rect.top) / rect.height))
      const index = Math.min(letters.length - 1, Math.floor(ratio * letters.length))
      // Center the bubble on the chosen letter slot
      const topPct = ((index + 0.5) / letters.length) * 100
      return { letter: letters[index], topPct }
    }

    const startFadeTimer = useCallback(() => {
      if (fadeTimerRef.current) clearTimeout(fadeTimerRef.current)
      fadeTimerRef.current = setTimeout(() => setActiveLetter(null), 800)
    }, [])

    function handleClick(e: React.MouseEvent) {
      const result = letterFromY(e.clientY)
      if (!result) return
      setActiveLetter(result.letter)
      setBubbleTopPct(result.topPct)
      scrollToLetter(result.letter)
      startFadeTimer()
    }

    function handleTouchStart(e: React.TouchEvent) {
      e.preventDefault()
      const touch = e.touches[0]
      const result = letterFromY(touch.clientY)
      if (!result) return
      setActiveLetter(result.letter)
      setBubbleTopPct(result.topPct)
      scrollToLetter(result.letter)
    }

    function handleTouchMove(e: React.TouchEvent) {
      e.preventDefault()
      const touch = e.touches[0]
      const result = letterFromY(touch.clientY)
      if (!result) return
      if (result.letter !== activeLetter) {
        setActiveLetter(result.letter)
        setBubbleTopPct(result.topPct)
        scrollToLetter(result.letter)
      }
    }

    function handleTouchEnd() {
      startFadeTimer()
    }

    return (
      <div
        ref={stripRef}
        style={{
          position: 'absolute',
          right: 0,
          top: 0,
          width: 16,
          height: '100%',
          display: 'flex',
          flexDirection: 'column',
          justifyContent: 'space-between',
          alignItems: 'center',
          paddingTop: 4,
          paddingBottom: 4,
          zIndex: 10,
          cursor: 'pointer',
          userSelect: 'none',
          WebkitUserSelect: 'none',
        }}
        onClick={handleClick}
        onTouchStart={handleTouchStart}
        onTouchMove={handleTouchMove}
        onTouchEnd={handleTouchEnd}
      >
        {/* Bubble label — position: absolute inside the strip, to its left */}
        {activeLetter && (
          <div
            style={{
              position: 'absolute',
              top: `${bubbleTopPct}%`,
              right: '100%',
              transform: 'translateY(-50%)',
              marginRight: 6,
              width: 28,
              height: 28,
              borderRadius: 14,
              background: 'var(--bg-secondary)',
              color: 'var(--text-primary)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              fontSize: 13,
              fontWeight: 600,
              pointerEvents: 'none',
              boxShadow: '0 1px 4px rgba(0,0,0,0.3)',
              whiteSpace: 'nowrap',
            }}
          >
            {activeLetter}
          </div>
        )}

        {letters.map((letter) => {
          const isActive = activeLetter === letter
          const isHovered = hoveredLetter === letter
          return (
            <span
              key={letter}
              onMouseEnter={() => setHoveredLetter(letter)}
              onMouseLeave={() => setHoveredLetter(null)}
              style={{
                fontSize: isActive ? 11 : 10,
                lineHeight: 1,
                color: (isActive || isHovered) ? 'var(--text-primary)' : 'var(--text-secondary)',
                fontWeight: isActive ? 600 : 400,
                transition: 'color 0.1s, font-size 0.1s',
              }}
            >
              {letter}
            </span>
          )
        })}
      </div>
    )
  }
  ```

- [ ] **Step 3: Verify the file was created and TypeScript is satisfied**

  ```bash
  cd frontend && npx tsc --noEmit 2>&1 | head -30
  ```

  Expected: no errors referencing `AlphaScrubber.tsx` (other pre-existing errors are acceptable if already present in the codebase).

- [ ] **Step 4: Commit**

  ```bash
  git add frontend/src/components/AlphaScrubber.tsx
  git commit -m "feat: add AlphaScrubber component"
  ```

---

### Task 2: Wire AlphaScrubber into LibraryTree

**Files:**
- Modify: `frontend/src/components/LibraryTree.tsx`

**Interfaces:**
- Consumes: `AlphaScrubber` from `./AlphaScrubber` (default export, props defined in Task 1)
- Consumes from existing store: `artists` array from `useLibraryStore()` — already destructured at line 147
- Consumes existing local state: `sortDir` (line 164), `isSearching` (line 251)

**What changes in `LibraryTree.tsx`:**

1. Add `scrollRef` — a `useRef<HTMLDivElement>(null)` pointing to the tree scroll div.
2. The root `<div style={styles.tree}>` (line 261) becomes a ref-attached div and gains `position: relative`.
3. Every artist row div (two places: the regular artist at line 484, and "Unknown Artist" at line 405) gains `data-artist-name={artist.name}` (or `"Unknown Artist"` for the synthetic entry).
4. `styles.tree` gets `paddingRight: 16` added.
5. `<AlphaScrubber>` is rendered as the last child of the tree div, conditionally when `!isSearching`.

- [ ] **Step 1: Add the `scrollRef` and import**

  In `LibraryTree.tsx`, add the import at the top of the file (after existing imports):

  ```ts
  import AlphaScrubber from './AlphaScrubber'
  ```

  Inside the `LibraryTree` function body, after the existing `searchInputRef` declaration (line 166), add:

  ```ts
  const scrollRef = useRef<HTMLDivElement>(null)
  ```

- [ ] **Step 2: Attach `scrollRef` and `position: relative` to the root div**

  At line 261, the root div is:
  ```tsx
  <div style={styles.tree} data-testid="library-tree">
  ```

  Change it to:
  ```tsx
  <div ref={scrollRef} style={{ ...styles.tree, position: 'relative' }} data-testid="library-tree">
  ```

- [ ] **Step 3: Add `paddingRight` to `styles.tree`**

  In the `styles` object at the bottom of the file, `styles.tree` is:
  ```ts
  tree: { fontSize: 14, padding: 12, overflowY: 'auto', height: '100%', background: 'var(--bg-primary)' },
  ```

  Change it to:
  ```ts
  tree: { fontSize: 14, padding: 12, paddingRight: 20, overflowY: 'auto', height: '100%', background: 'var(--bg-primary)' },
  ```

  (20px instead of 16px gives a small visual gap between the last letter of an artist name and the strip.)

- [ ] **Step 4: Add `data-artist-name` to the Unknown Artist row**

  At line 405, the "Unknown Artist" row div is:
  ```tsx
  <div
    style={{ ...styles.row, ...styles.artistRow }}
    onClick={handleUnknownArtistClick}
    role="button"
    tabIndex={0}
    onKeyDown={(e) => e.key === 'Enter' && handleUnknownArtistClick()}
  >
  ```

  Change it to:
  ```tsx
  <div
    data-artist-name="Unknown Artist"
    style={{ ...styles.row, ...styles.artistRow }}
    onClick={handleUnknownArtistClick}
    role="button"
    tabIndex={0}
    onKeyDown={(e) => e.key === 'Enter' && handleUnknownArtistClick()}
  >
  ```

- [ ] **Step 5: Add `data-artist-name` to regular artist rows**

  At line 484, the regular artist row div is:
  ```tsx
  <div
    style={{ ...styles.row, ...styles.artistRow }}
    onClick={() => handleArtistClick(artist.id)}
    role="button"
    tabIndex={0}
    onKeyDown={(e) => e.key === 'Enter' && handleArtistClick(artist.id)}
  >
  ```

  Change it to:
  ```tsx
  <div
    data-artist-name={artist.name}
    style={{ ...styles.row, ...styles.artistRow }}
    onClick={() => handleArtistClick(artist.id)}
    role="button"
    tabIndex={0}
    onKeyDown={(e) => e.key === 'Enter' && handleArtistClick(artist.id)}
  >
  ```

- [ ] **Step 6: Render `<AlphaScrubber>` inside the tree div**

  The tree div closes at line 607 with `</div>`. Before that closing tag, inside the `isSearching` conditional's else branch is the normal tree. The `<AlphaScrubber>` should be rendered as the last child of the root div — outside the `isSearching` conditional so it can use the ref regardless, but conditional on `!isSearching`.

  Immediately before the closing `</div>` of the root div (the one that also carries `data-testid="library-tree"`), add:

  ```tsx
  {!isSearching && (
    <AlphaScrubber
      scrollContainerRef={scrollRef}
      artists={artists}
      sortDir={sortDir}
    />
  )}
  ```

- [ ] **Step 7: Verify TypeScript**

  ```bash
  cd frontend && npx tsc --noEmit 2>&1 | head -30
  ```

  Expected: no new errors.

- [ ] **Step 8: Commit**

  ```bash
  git add frontend/src/components/LibraryTree.tsx
  git commit -m "feat: wire AlphaScrubber into LibraryTree"
  ```

---

### Task 3: Manual verification

No automated tests are needed for this feature — it is purely visual/interactive and the existing Playwright suite covers the library panel.

- [ ] **Step 1: Start the dev server**

  ```bash
  cd frontend && npm run dev
  ```

  Open `http://localhost:5173` in a browser. Log in if prompted.

- [ ] **Step 2: Verify scrubber appears**

  Open the Library panel. Confirm a thin vertical strip of letters (`#` A–Z) is visible on the right edge of the library panel, floating over the tree.

- [ ] **Step 3: Verify click-to-jump**

  Click a letter that has matching artists (e.g., `A`). Confirm the tree scrolls to the first artist starting with `A`.

- [ ] **Step 4: Verify nearest-letter fallback**

  Click a letter known to have no matching artists (e.g., `X` if no artists start with X). Confirm the tree still scrolls somewhere (nearest artist alphabetically) rather than staying put.

- [ ] **Step 5: Verify bubble label**

  Click any letter and confirm a small pill appears to the left of the strip showing the letter, then fades out ~800ms later.

- [ ] **Step 6: Verify search hides scrubber**

  Type any text in the search box. Confirm the letter strip disappears. Clear the text — confirm it reappears.

- [ ] **Step 7: Verify genre/decade filter hides scrubber**

  Open filters (gear icon), select any genre or decade. Confirm the strip disappears. Reset filters — confirm it reappears.

- [ ] **Step 8: Verify sort direction**

  Open filters and toggle sort to Z→A. Confirm the letter strip now shows Z at top and A at bottom, matching the tree order.

- [ ] **Step 9: Verify mobile layout**

  Resize the browser below 768px (or use DevTools device emulation). Switch to the Library tab. Confirm the scrubber is present and functional.

- [ ] **Step 10: Run Playwright suite**

  ```bash
  cd frontend && npx playwright test
  ```

  Expected: all existing tests pass (24+ tests green). No new tests are required for this feature.

- [ ] **Step 11: Final commit (if any fixups needed) and push**

  ```bash
  git push -u origin feature/alphabet-scrubber/base
  ```
