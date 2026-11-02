# UI Redesign (Jukebox · Player · Kiosk · Admin) — TODO

**Status:** All six phases implemented (2026-10-27/28). Remaining: the manual checks (real phone, kiosk touchscreen, TV `/player`, `docker compose up --build` from a second device).
**Base branch:** `feature/ui-redesign/base`. It is based on
`feature/guest-join-info-panel/base` because the redesign restyles
`ConnectModal`, so merge that branch first.
**Design source:** `docs/design/ui-redesign-handoff/`, a Claude Design handoff
copied into the repo. Read `README.md` there first. Open the `.dc.html`
prototypes in a browser for the exact layout, copy and states. The chosen
directions are 2b (queue as stage), 2e/3c (lower-third Player) and 2h (menu IA).

Each phase below is its own branch (`feature/ui-redesign-<phase>/base`), cut
from the previous phase's branch. Each phase ships, is tested and is merged
before the next one starts.

## Decisions (agreed 2026-10-27)

- **Styling: Hybrid Industry.** We take the parts of the Industry design system
  listed below:
  - Barlow and Barlow Condensed type.
  - The steel accent ramp (`#5980a6`, 100–900).
  - The bg/surface/text/divider tokens, light and dark.
  - Hairline 1px frames, `--shadow-sm/md/lg`, and the three button tiers
    (primary/secondary/ghost).
  - The 2px accent focus ring.
  - Uppercase condensed kicker labels.

  We **skip** the blueprint "+" corner registration marks. We **keep modest
  rounding**: 4px on controls, 8px on cards, dialogs and menus. We don't use
  Industry's near-square 2/4/7px radii.
- **Player** is always black, grey and white with no accent, whatever the theme
  (per the handoff).
- **Icons: Tabler → Lucide** (`lucide-react`, `strokeWidth={1.5}`). Remove
  `@tabler/icons-react` once nothing imports it.
- **Fonts are bundled, not loaded from Google Fonts.** The jukebox is LAN-only
  and must work with no internet, so use `@fontsource/barlow` and
  `@fontsource/barlow-condensed`. Do not import the DS `styles.css` directly:
  port its tokens into `index.css`.
- Implementation stays in the current idiom: React 19, inline style objects,
  CSS custom properties, zustand. The handoff says React 18; the repo is on 19,
  which makes no difference here.

## Open questions (resolved 2026-10-27)

- [x] **Existing functionality comes first (applies to every phase).** The
      handoff is a *style* target. Every existing action, option and flow is
      kept and restyled to fit; design features are added on top, never in
      place of something. If something can't fit, ask.
- [x] **Player name:** a new `player_name` app_config key (Settings → App →
      Player; public config). When it's blank, use `jukebox_name`.
- [x] **Report problem file:** keep it, restyled to match the new Now Playing
      card (same permissions and confirm behaviour as today).
- [x] **Add a playlist:** keep the existing `PlaylistsModal` flow in full
      (type picker, smart/curated lists, count, shuffle, type filter,
      preview, enqueue, "Edit playlist"), restyled. No functionality is
      dropped for the simplified "Add 5" design.
- [ ] **Connected-Player count** ("No Player is connected" warning). Not in the
      prototype, so it's deferred and not in any phase below.

---

## Phase 0 — Foundation (`feature/ui-redesign-foundation/base`)

No layout changes. The app should look like today, restyled with the new
tokens.

### Frontend
- [x] Add `@fontsource/barlow` (400/500/700) and `@fontsource/barlow-condensed`
      (400/600), and import them in `main.tsx`.
- [x] `index.css`: replace the `:root` tokens with the Hybrid set:
      `--color-bg/surface/text/divider`, `--color-accent` + 100–900,
      `--color-neutral-500…800`, `--space-1…8`,
      `--radius-sm:4px / --radius-md:8px`, `--shadow-sm/md/lg`,
      `--font-heading/body`. Add dark overrides for both
      `prefers-color-scheme` and `[data-theme="dark"]`, as today.
- [x] Map the old token names (`--bg-primary`, `--text-secondary`, …) onto the
      new ones as aliases so untouched components keep working. Remove the
      aliases in Phase 5.
- [x] Global focus ring: `:focus-visible { outline: 2px solid var(--color-accent); outline-offset: 2px }`.
- [x] Shared primitives in `components/ui/`, inline-style based to match the
      codebase:
      - `Button` (primary/secondary/ghost, sizes 36/44)
      - `IconButton` (required `aria-label`)
      - `Kicker` (uppercase condensed label)
      - `Dialog` (frame, 440px max, 45% text-colour backdrop, Close ×,
        Esc/backdrop to close, focus trap)
      - `SegmentedControl` (`aria-pressed`)
      - `TwoTapButton` (the "Clear all?" / "Confirm?" pattern; blur cancels)

      Button and segmented-control looks live as `.btn*` / `.seg*` classes in
      `index.css`, because they need `:hover`/`:active`. `ConnectModal` now
      uses `Dialog` as the first consumer.
- [x] Swap Tabler for Lucide in every component (a mechanical 1:1 swap of
      the nearest icons), then uninstall `@tabler/icons-react`. Uses the
      `*Icon` export names (e.g. `XIcon`, `UserIcon`) so they can't collide
      with types like `User`. Stroke 1.5 is set once via `LucideProvider` in
      `main.tsx`. Video icons are now `ClapperboardIcon`, per the handoff.

### Verification
- [x] `npm run build` is clean. `npx playwright test`: 27/33 on the first run; on
      rerun only the 3 queue drag/remove/clear specs and the settings
      media-root strict-mode spec failed. Both are existing failures: the dev
      backend's live playback loop plays the fixture tracks and removes them
      from the queue mid-test, and the media-root text matches two elements.
      `connect.spec.ts` (now on the `Dialog` primitive) passes 4/4. (2026-10-27 @claude)
- [x] Visual spot check in light and dark at 375px and 1280px, including the user menu. (2026-10-27 @claude)

---

## Phase 1 — Player (`/player`) (`feature/ui-redesign-player/base`)

This phase is self-contained and the most visible to the room, so it goes
first.

### Backend
- [x] New app_config key `player_up_next_seconds` (int 0–30, default 10). Add
      it to the admin config response/update with validation, and expose it in
      the public `GET /api/config` (`PublicConfigResponse`).
- [x] Fix `/api/config/default-cover` returning 404 when unset (from the
      ROADMAP bug list). Serve a bundled neutral placeholder so the empty
      Player and the Kiosk idle screen always have an image. Close that
      ROADMAP bug item here.
- [x] Tests: config validation (bounds, 0 allowed) and the public config field.
- [x] *(Added)* `is_bumper` in the `GET /api/now-playing` response and the
      `now_playing_changed` payload, so `/player` can hide its cards during
      bumpers. "Added by" is derived client-side from the queue's `playing`
      item (`GET /api/queue` already includes it), so no backend change was
      needed for that.

### Frontend
- [x] `configStore`: load `playerUpNextSeconds` from public config.
- [x] Rewrite `PlayerView.tsx` to the handoff spec: black/grey/white palette
      table, sizes in vh/vw.
      - Audio: 45vh cover plate top-right, plus a lower-third title card
        (kicker "ADDED BY X", 11vh title, "Artist · Album") that stays up for
        the whole track.
      - Video: full-bleed video, bottom gradient, and a lower-third prefixed
        "VIDEO · " that fades after 5s. Progress is hidden while no card shows.
      - Up Next card for the last N seconds (`playerUpNextSeconds`; 0 = off),
        reading the next pending item from `queueStore`.
      - Track change: fade out (700ms; translateY 2vh on cards, scale .97 on
        the cover), swap, fade in. Keyed off `displayedTrack` (already
        latency-adjusted).
      - A .45vh bottom progress bar with a 1s linear transition and
        `role="progressbar"`.
      - Empty state: the fallback image plus "Nothing queued / Add tracks from
        the library to begin".
      - Audio-locked plate: "Tap or press any key / to unmute the speakers".
        Keydown unlocks too, not just click.
      - Top-right chrome: keep the current 5s auto-hide, and hide the cursor
        along with it.
- [x] Hide the Up Next card and kicker while a bumper plays, matching today's
      blank now-playing during bumpers.
- [x] `StreamPlayer` is unchanged.
- [x] *(Pulled forward from Phase 5)* Settings → App → **Player** "Up Next
      card" field, so the setting is usable before `/admin` exists. Phase 5
      moves it.
- [x] *(Fix)* Settings → App's config load ignores the stale response from
      StrictMode's first effect run. It used to overwrite what an admin had
      typed in between, which made the `connect.spec.ts` save test flaky.

### Tests / Verification
- [x] New `frontend/tests/player.spec.ts`: audio card, video card fade, Up Next
      appears in the last N s, Up Next off at 0, empty state, locked overlay
      unlock by key.
- [x] `pytest`: 355 passed / 8 skipped. `npx playwright test`: `player.spec.ts`
      8/8 and `connect.spec.ts` 4/4 (3/3 on `--repeat-each 3`); full suite
      36/41. The 5 failures are the known queue playback-consumption issue
      and the settings media-root strict-mode match. (2026-10-27 @claude)
- [ ] Manual: `/player` on a TV or large monitor, readable from across the room. 1600×900 screenshots look right (title card, Up Next, empty, audio-locked); a real TV check is still pending.

---

## Phase 2 — Jukebox shell + Queue column (`feature/ui-redesign-queue/base`)

### Backend
- [x] Guest songs-left: `GET /api/queue/guest-allowance` → `{limit, remaining}`
      (reuses `rate_limit.py` without consuming a slot; nulls when signed in).
      The frontend re-reads it after every guest add and whenever the queue
      changes, so `POST /api/queue` didn't need a `guest_remaining` field.
- [x] `player_name` config key (default `""` → frontend falls back to
      `jukebox_name`): admin config + public config, plus a Settings → App →
      Player field.
- [x] Tests for both.

### Frontend
- [x] `App.tsx` desktop grid `minmax(0,5fr) minmax(0,7fr)` (Library | Queue).
      Remove the bottom `NowPlayingBar` (deleted). On phones the card heads the
      Queue tab, and a slim Now Playing bar (`SlimNowPlaying`, pulled forward
      from Phase 3) shows on the Library tab so phones don't lose the
      now-playing line.
- [x] `AppHeader`: "JUKEBOX" brand, remote cue (desktop ghost button with the
      "This screen is silent. Sound plays on the **{playerName}**" text; mobile
      compact TV-icon button), and a 40px avatar button. Kept: the configured
      jukebox name as the brand (uppercased), the "Open player view" button,
      and the kiosk fullscreen button (the menu IA moves in Phase 4).
- [x] New `RemoteExplainerDialog` ("Why is this device silent?"): exact copy,
      "Use this device as the Player" → `/player`, primary "Got it".
- [x] New `NowPlayingCard` (replaces `NowPlayingBar`):
      - 132/84px cover, kicker (NOW PLAYING / PAUSED · ADDED BY X),
        38/28px title.
      - Display-only progress, plus "On the {playerName} · speakers about 2 s
        behind".
      - Pause/Skip/"Speaker n%" (inline slider row) for Advanced, Admin and
        Kiosk; lock line plus Sign in for Guest/Basic.
      - Report problem file kept (any signed-in user, two-tap confirm), restyled
        as a secondary/ghost button in the control row.
      - Keep the `handleSkip` HLS reload logic as is.
- [x] `QueuePanel`:
      - "UP NEXT · n · m MIN" header, Add a playlist, two-tap Clear.
      - Guest allowance line, and disable "+" app-wide at 0.
      - 56px row grid (grip / 01 / title+"Artist · Added by X" / duration / ×),
        40% opacity drag ghost and a 2px drop line.
      - **Keyboard reorder** with ArrowUp/ArrowDown on the focused grip.
      - Empty state, plus a one-time dismissable "Songs you add play on the
        {playerName}" tip (localStorage, try/catch).
      - Grip, ×, Clear and "Add a playlist" are shown only to Advanced/Admin/
        Kiosk, matching the backend (reorder/remove/clear were already
        Advanced-only and returned 403 to everyone else). The missing-file
        warning, video icon and "Added by" are kept. Per the design, rows show
        a number instead of the old 32px cover thumbnail.
- [x] Toasts: dark style, bottom-centre, above the mobile bars. Add toast gets
      "#pos, in about m min" plus **Undo** (removes that queue item). Pause and
      Skip toasts use the handoff copy. Undo is offered only to roles that can
      remove queue items. A guest at the limit gets "Guest limit reached for
      this hour. Sign in for more" instead of the generic failure toast.
- [x] Reconnecting banner restyle (accent-100/800, refresh icon, keeps
      `role="alert"`).
- [x] Restyle `PlaylistsModal` (full existing flow kept; opened from the queue
      header's "Add a playlist") and the Download from YouTube dialog
      (Video | Audio segmented control, URL, Download). Behaviour unchanged.

### Tests / Verification
- [x] Update `queue.spec.ts`, `playback.spec.ts` and `smoke.spec.ts` selectors.
      Add tests for keyboard reorder, undo toast, two-tap clear, the guest
      allowance line and limit, and the explainer dialog.
- [x] `pytest`: 360 passed / 8 skipped. `npx playwright test`: 48/52. The 4
      failures are the known ones: the real-backend `queue.spec.ts`
      drag/remove/clear tests (playback consumes pending items on native
      Windows) and the settings media-root strict-mode match. The new
      `queue-ui.spec.ts` (fake queue) and `remote.spec.ts` pass. The login
      helper is now scoped to the Sign in dialog, because the guest Now
      Playing card has its own "Sign in". (2026-10-27 @claude)
- [x] Visual check at 1280×800 (light, dark, guest, explainer, playlists) and
      375×760 (Queue tab, Library tab with slim bar).

---

## Phase 3 — Library column + mobile tabs (`feature/ui-redesign-library/base`)

### Frontend
- [x] Search-first header:
      - 44px search box with clear ×, placeholder "Search songs, artists,
        albums…".
      - Scope chips All/Title/Artist/Album.
      - "Filters · n" toggle → filters row: media type (All/Audio/Video), Genre,
        Decade, A–Z/Z–A, Reset. The count covers media type, genre, decade and
        Z–A. Reset now also clears media type and sort (it used to clear only
        genre/decade/scope), and it no longer closes the row.
- [x] Tree restyle:
      - "ARTISTS · n" header with a "From YouTube" ghost button (Advanced,
        Admin, Kiosk).
      - Row heights 46/44/48, indents 22/46, 24px album thumbs.
      - Playing row: accent-100 fill, volume icon and "Now playing".
      - "In queue #n" notes, derived client-side from `queueStore`.
      - Missing: 55% opacity, "Missing" label, "+" disabled. **Not built:**
        the library endpoints already exclude missing files
        (`Media.is_missing == False`), so a missing row can't reach the tree or
        search results. Missing files still show in the queue.
      - Artist rows don't show a genre on the right (artists have no genre
        field). Album rows show `release_year`.
- [x] A synthetic "Music videos" album per artist with videos, and an italic
      "Unknown Artist" for unattributed videos. Both already existed
      (`/artists/{id}/videos`, `/videos/unattributed`) and were restyled.
      Unknown Artist now sits at the end of the tree and is skipped by the
      A–Z rail.
- [x] `AlphaScrubber` → 26px A–Z rail with dimmed empty letters. Smooth-scroll
      to the first artist at or after the letter, respecting the sort
      direction.
- [x] Grouped search results (ARTISTS / ALBUMS / TRACKS / VIDEOS with counts).
      An artist/album chevron clears the search, expands that node and scrolls
      to it. Track rows show "Queued" tags. Empty-results copy per the handoff.
      An album chevron also expands that album. `GET /api/library/search`
      media items gained `album_title` for the "Artist · Album · m:ss" line.
- [x] Mobile (<768px):
      - Replace `TabBar` with a three-tab bottom bar: Queue · n / Search /
        Library (56px, `aria-current`).
      - A slim Now Playing bar above it on Search/Library (38px cover, 2px
        progress line; tap → Queue tab).
      - The Search tab focuses the input and shows a hint.
      - The Library tab hides the search box but keeps a media-type control
        and the sort toggle, so the tree's filters stay reachable. A result
        chevron on the Search tab switches to the Library tab. The `/` shortcut
        switches to the Search tab on phones. Phones now open on the Queue tab
        (it used to be Library).

### Tests / Verification
- [x] Update `library.spec.ts`. Add tests for scope chips, filter count, the
      media type filter, grouped results jump-to-tree, the A–Z rail, mobile
      tabs and the slim bar (375px viewport).
- [x] `npx playwright test`: 54/58 (the 4 known failures: the real-backend
      `queue.spec.ts` drag/remove/clear and the settings media-root match).
      `pytest`: 361 passed / 8 skipped. Screenshots at 1280×800 (light and
      dark, tree and search) and 375×760 (Search hint, results, Library tab,
      Queue tab). (2026-10-28 @claude)
- [ ] Manual pass on a real phone.

---

## Phase 4 — User menu IA + Kiosk (`feature/ui-redesign-kiosk/base`)

### Frontend
- [x] `UserMenu` rebuilt as a 268px grouped popover following the role table in
      the handoff:
      - You
      - This device: Theme, Text size, Use as the Player, Switch to kiosk mode
      - House (admin): Join from your phone, Playlist builder, Admin, Issues (n)
      - Exit kiosk
      Kept beyond the role table, so nothing that worked before is lost:
      - "Switch to kiosk mode" stays visible to guests and Basic users,
        because `POST /api/auth/kiosk` is open to everyone today.
      - "Display settings" (opens the Settings modal) stays for everyone: its
        slider has finer steps than the four text-size presets.
      - The kiosk keeps "Profile & history" and a plain "Sign out" alongside
        "Sign in as someone".
      - "Admin" opens the Settings modal on the Users tab until `/admin`
        lands in Phase 5. "Issues (n)" opens the Issues tab, with the count
        from `GET /api/admin/problem-files`.
- [x] Text size cycles 85 → 100 → 115 → 130%. Update `UI_SCALE_OPTIONS`/labels
      and migrate stored values to the nearest option. Set the root height to
      `calc(100dvh / zoom)` so zoomed layouts don't overflow.
      Done without a migration: 115% was added to `UI_SCALE_OPTIONS`, so
      every stored value stays valid. The menu item steps to the next preset
      above the current scale (`nextTextSize`), wrapping to 85%.
- [x] Kiosk header:
      - KIOSK tag.
      - Primary "Join from your phone" (44px, QR icon) and a fullscreen button.
      - `monitor-cog` avatar with `aria-label="Device menu"`.
- [x] `ConnectModal` restyle: "1 · JOIN THE WI-FI" / "2 · SCAN, OR OPEN", 150px
      QR, "Guests can add songs right away. No account needed." Same config
      source as today.
- [x] Kiosk touch scale of 1.25 (CSS zoom), applied only for the kiosk account
      on top of the text size.
- [x] Kiosk idle screen: after 60s with no pointerdown, keydown or wheel,
      - reset the UI (clear search, close menus, dialogs and filters, go to the
        Queue tab),
      - then show a full-screen `#0a0a0a` layer with only the fallback image
        (55vh, 1px white-20% frame).
      Any tap dismisses it, and that tap must not fall through to the UI
      underneath.
      `KioskIdle.tsx`: `resetForIdle()` closes menus and dialogs and returns to
      the Queue tab. It bumps `idleResetCount`, which keys `LibraryTree` so the
      search and filters reset. The layer wakes on `click`, and a key press
      also wakes it (and is swallowed). The 55vh art divides out the CSS zoom.

### Tests / Verification
- [x] Menu contents per role (guest/basic/advanced/admin/kiosk) in
      `auth.spec.ts` or a new `menu.spec.ts`. Kiosk idle (use a short test
      override for the idle seconds). Text size cycling.
- [x] `npx playwright test`: 63/68. The failures are the known real-backend
      `queue.spec.ts` tests (playback consumes pending items on native
      Windows; "enqueue a track" also flakes, passing on re-run) and the
      settings media-root match. Screenshots: the admin menu (light and dark),
      the guest menu on a phone, the kiosk at 1366×768 (header, menu, Join
      dialog) and the idle screen (measured at 55% of the viewport height).
      (2026-10-28 @claude)
- [ ] Manual: kiosk touchscreen at 1.25×; check the touch targets.

---

## Phase 5 — Admin page (`/admin`) + cleanup (`feature/ui-redesign-admin/base`)

### Frontend
- [x] Add an `/admin` route in `App.tsx`/`router.ts` with an admin-only guard
      that redirects others to `/`. `StreamPlayer` stays mounted.
- [x] `AdminView` shell:
      - "← Jukebox" link, "ADMIN", "Changes apply to the whole house".
      - A 220px side nav (Users / App / Library / Downloader / Issues with a
        count tag) that becomes a tab strip under 768px.
      - An 820px main column with H1, section labels and field rows.
- [x] Move the tabs out of `SettingsModal.tsx` into `components/admin/*Tab.tsx`.
      Fields, validation and confirm flows stay the same; the layout is
      restyled.
      - Users rows get two-tap Delete.
      - App gets a new **Player** section with the Up Next seconds field (with
        the 0 = off hint) and Player name (if added). The Default cover hint
        copy changes.
      - Library and Downloader follow the handoff layout.
      - Issues gets the new intro copy.
      - "Saved" feedback shows for 2s.
      Done: the tabs were moved with their logic unchanged and restyled through
      `admin/adminStyles.ts`; `SaveFeedback` shows a check + "Saved". Users
      already had two-tap Delete, and the App → Player section landed in
      Phase 1/2. Issues now lists files directly (no collapsed header), with a
      two-tap "Clear" → "Clear status?". Library puts its actions first, then
      the metadata summary, then "Media folders" and "Add media folder". The
      Bumpers on/off control is a `.switch`.
- [x] Delete `SettingsModal` (Appearance now lives in the user menu) and the
      `settingsOpen`/`settingsTab` UI state. Update any "open Settings → App"
      shortcuts (e.g. in `ConnectModal`) to navigate to `/admin?tab=app`.
      Kept: Appearance's finer text-size slider (90/95/110/120%, which the
      menu's four presets skip) moved into a small `DisplaySettingsDialog`,
      opened from the menu's "Display settings". The guard waits for the first
      `checkAuth()` (new `authStore.checked`).
- [x] Remove the Phase 0 legacy token aliases and confirm nothing references
      them.

### Tests / Verification
- [x] Rewrite `settings.spec.ts` → `admin.spec.ts`. Update `connect.spec.ts`
      and `downloader.spec.ts` paths.
- [x] Full `pytest` plus `npx playwright test`: pytest 361 passed / 8 skipped;
      Playwright 73/73 on this run (the real-backend `queue.spec.ts` tests stay
      flaky on native Windows). (2026-10-28 @claude)
- [ ] `docker compose up --build`, then a full UI pass from a second device:
      phone remote, kiosk, `/player` on the TV, `/admin`.
      **Partly done 2026-10-28 (@claude), without touching production:** the
      redesign stays off `main` (users aren't ready), so instead of
      `docker compose up --build` (which would retag the live
      `jukebox-jukebox` image) it was built as `jukebox-redesign:test` and run
      as container `jukebox-redesign-test` on ports 8081/8444. It used the
      fixture media and throwaway `jukebox-redesign-test-*` volumes; the admin
      is bootstrapped as `e2eadmin`/`123456`. A scripted pass against it
      passed:
      - Barlow fonts load from the image (no network needed)
      - the library scans and lists the fixture media
      - `/admin` opens from the menu and lists the media folder
      - no page errors
      - phones open on the Queue tab, and the Search tab focuses the box
      - `/player` renders
      - the kiosk header, 1.25 zoom, and a layout that fits the viewport
      On Git Bash, `docker run` needs `MSYS_NO_PATHCONV=1`, or `/data/...`
      paths get rewritten to Windows paths.
      Still manual: real phone, kiosk touchscreen, TV.

---

## Docs (each phase)
- [x] `docs/architecture.md`: frontend surfaces (Jukebox/Player/Kiosk/Admin),
      tokens, UI primitives.
- [x] `docs/api-reference.md`: new config keys and the guest allowance
      endpoint.
- [x] `docs/testing.md`: new spec files.
- [x] Update `docs/ui-spec.md` / `Jukebox_UI_Spec.md` to point at the handoff
      as the current spec.
- [x] CLAUDE.md: Current Status, plus fix the stale "No Tailwind / Tabler"
      key-frontend-decisions lines.
