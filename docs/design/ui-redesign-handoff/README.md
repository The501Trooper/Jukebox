# Handoff: Jukebox UI redesign (Jukebox, Player, Kiosk, Admin)

## Overview
A redesign of the self-hosted LAN jukebox frontend (`frontend/src`). It covers four surfaces:

1. **Jukebox** (`/`): the silent remote on phones and laptops. The queue is the main stage; the library is search-first.
2. **Kiosk** (`/` signed in as `kiosk`): the same Jukebox at touch scale, plus an idle artwork screen.
3. **Player** (`/player`): the only surface that makes sound. A black, white and grey 10-foot view for audio and video, with lower-third title cards and an Up Next card.
4. **Admin** (`/admin`): the admin-only Settings tabs (Users, App, Library, Downloader, Issues) moved out of the modal onto a full page. Appearance moves into the user menu as "This device" settings.

There are three cross-cutting changes:
- **The user menu is grouped by role.**
- **A "this device is a remote" cue appears in the header,** without nagging the user.
- **There is one new admin setting,** the Up Next card duration.

## About the design files
The files in this bundle are **design references built in HTML**. They are prototypes that show the intended look and behavior, not production code. Recreate them in the existing codebase: React 18 + TypeScript, Vite, plain CSS custom properties, zustand stores, and inline style objects as used today. Keep the existing API calls, WebSocket handling and stores. Most of the work is in the components listed under "Screen → source map".

Each `.dc.html` opens directly in a browser. It depends on `support.js`, `lu-icon.js`, `image-slot.js` and `_ds/.../styles.css`, which are all in this folder. Tweakable props (role, theme and others) are listed at the bottom of each file in `data-props`.

## Fidelity
**High fidelity for layout, hierarchy, copy, interaction and states.** The styling uses the **Industry** design system:
- Barlow Condensed for headings and Barlow for body text
- a steel accent (`#5980a6`)
- square corners and hairline frames
- "+" corner registration marks on framed objects
- Lucide icons at stroke 1.5

Decide with the product owner whether to adopt Industry wholesale or map the layouts onto the current warm-neutral tokens (`index.css`). The layouts work with either. **The Player is always black, grey and white, with no accent color, regardless of theme.**

## Screen → source map
| Design file | Replaces / touches |
|---|---|
| `Jukebox Prototype.dc.html` | `App.tsx`, `AppHeader.tsx`, `TabBar.tsx`, `LibraryTree.tsx`, `AlphaScrubber.tsx`, `QueuePanel.tsx`, `NowPlayingBar.tsx` (folded into the queue column), `UserMenu.tsx`, `ConnectModal.tsx`, `PlaylistsModal.tsx`, `DownloadVideoModal.tsx`, `Toast.tsx` |
| `Jukebox Kiosk.dc.html` | Same as above, with kiosk-only header actions and an idle screen |
| `Jukebox Player.dc.html` | `PlayerView.tsx` (StreamPlayer stays as is) |
| `Jukebox Admin.dc.html` | `SettingsModal.tsx` admin tabs move to a new `/admin` route (`router.ts`); Appearance moves to the user menu |

---

## Screens

### 1. Jukebox (`/`)
**Desktop (≥768px):** the page is a column. A header (≈60px, 1px bottom divider) sits above a two-column grid, `minmax(0,5fr) minmax(0,7fr)`: **Library** on the left (1px right divider) and **Queue** on the right. There is no bottom bar on desktop, because Now Playing lives at the top of the Queue column.

**Mobile (<768px):** one column. A bottom tab bar has three equal tabs: **Queue · n**, **Search** and **Library** (56px min height, 20px icons, 2px accent top line on the active tab).
- The **Queue** tab shows the Now Playing card, then the queue.
- On **Search** and **Library**, a **slim Now Playing bar** appears above the tab bar:
  - 38px cover
  - title in Barlow Condensed 15px
  - "Artist · on the Living Room TV"
  - a chevron-up icon
  - a 2px progress line along the bottom edge
  - tapping it switches to the Queue tab
- The **Search** tab focuses the input and shows a hint until the user types.
- The **Library** tab hides the search bar and shows the tree.

**Header (left to right):**
- **Brand:** "JUKEBOX", Barlow Condensed 600 20px, letter-spacing .08em.
- **Kiosk tag:** shown only for the kiosk account.
- **Remote cue:**
  - Desktop: a ghost button with a volume-x icon and the text "This screen is silent. Sound plays on the **{playerName}**". The player name is bold, `--color-accent-800`.
  - Mobile: a compact secondary button with a TV icon and the player name, 36px tall.
  - Both open the explainer dialog.
- **Kiosk only:** the primary button "Join from your phone" (44px, QR icon, blueprint corners) and a fullscreen icon button (44px).
- **Avatar button:** 40px. The user icon becomes `monitor-cog` for the kiosk, with aria-label "Device menu".

**Library column:**
- **Search box:** 44px tall, 1px solid text-color border, search icon, placeholder "Search songs, artists, albums…", and a clear (x) button when there's text.
- **Scope chips:** All / Title / Artist / Album. The active chip has an accent fill with bg-colored text. A 1px divider follows, then a "Filters" toggle with a sliders icon that shows the active filter count ("Filters · 2").
- **Filters row:** a media type segmented control (All / Audio / Video), a Genre select, a Decade select, a sort toggle ("A–Z" / "Z–A" with an arrow icon) and Reset.
- **Tree:**
  - Header row: "ARTISTS · n" (Barlow Condensed 11px, .14em) with a "From YouTube" ghost button for Advanced, Admin and Kiosk.
  - Artist rows: 46px, chevron, name in 600, genre on the right.
  - Album rows: 44px, indented 22px, 24px framed cover thumbnail, title, year.
  - Track rows: 48px, indented 46px.
    - Number, or a volume icon if the track is playing now.
    - Title, with a note under it: "Now playing" or "In queue #n".
    - A "Missing" warning if the file isn't on disk; the row drops to 55% opacity and "+" is disabled.
    - Duration, then the "+" button (36px secondary icon).
    - The playing row gets the `--color-accent-100` fill.
  - Each artist that has videos gets a synthetic "Music videos" album with a clapperboard icon.
  - Unattributed videos go under an italic "Unknown Artist".
- **A–Z rail:** 26px wide, to the right of the tree, with a 1px left divider. Letters with no artists are dimmed. Tapping a letter smooth-scrolls to the first artist at or after it, respecting the sort direction.
- **Search results:** grouped as ARTISTS / ALBUMS / TRACKS / VIDEOS, each with a count. Artist and album rows have a chevron that clears the search, expands that artist in the tree and scrolls to it. Track and video rows show "Artist · Album · m:ss · In queue #n", a "Queued" tag if already queued, and "+". The empty result reads "No results. Try another scope or reset the filters."

**Queue column:**
- **Now Playing card:** blueprint frame with corner marks, 18px margin, 16px padding.
  - A 132px framed cover (84px on mobile).
  - Kicker: "NOW PLAYING · ADDED BY SAM", or "PAUSED · …", in accent-700, 11px, .14em.
  - Title in Barlow Condensed 600, 38px (28px on mobile); then "Artist · Album".
  - Progress: elapsed, a 3px bar with a 1s linear width transition, total. Display only, with no seeking.
  - Status line: "On the {playerName} · speakers about 2 s behind".
  - Controls (Advanced, Admin and Kiosk), all 44px tall:
    - **Pause/Resume:** primary blueprint button, label and icon swap.
    - **Skip:** secondary.
    - **Speaker {n}%:** secondary with a TV icon. It toggles an inline slider row: TV icon, player name, range input, value.
  - Guest or Basic: a lock icon with "Pause and skip need an Advanced account." and a "Sign in" ghost button.
- **Queue header:** "UP NEXT · n · m MIN", plus "Add a playlist" (Advanced and up) and "Clear". Clear takes two taps: the first changes the label to "Clear all?", and blur cancels.
- **Guest line:** "You can add n more songs this hour as a guest". At zero it reads "Guest limit reached for this hour. Sign in for more", and every "+" is disabled.
- **Queue rows:** a 56px grid with columns `36px 30px 1fr auto 40px`.
  - **Grip button:** drag handle; also responds to ArrowUp/ArrowDown.
  - **Number:** zero-padded "01", Barlow Condensed 18px, accent-700.
  - **Title and subline:** title (clapperboard icon for videos), then "Artist · Added by X".
  - **Duration.**
  - **Remove:** x button.
  - While dragging, the row drops to 40% opacity and a 2px accent line marks the drop target.
- **Empty queue:** a list-music icon, "The queue is empty", and "Add a song from the library. The house picks next." Below it sits a **one-time dismissable tip**, a blueprint box with a TV icon: "Songs you add play on the **{playerName}**. This device stays silent." Store the dismissal per device in localStorage.

**User menu:** 268px popover anchored under the avatar, with a header (name and role) and grouped sections. The group label is Barlow Condensed 10.5px, .16em, neutral-600. Items are 40px tall with a 16px icon.

| Group | Guest | Basic/Advanced | Admin | Kiosk |
|---|---|---|---|---|
| **You** | Sign in or register | Profile & history · Sign out | Profile & history · Sign out | (none) |
| **This device** | Theme · Text size · Use as the Player | Theme · Text size · Use as the Player · Switch to kiosk mode (Advanced and up) | same as Advanced | Theme · Text size · Fullscreen |
| **House** | (none) | (none) | Join from your phone · Playlist builder · Admin (/admin) · Issues (count) | (none) |
| **Exit kiosk** | (none) | (none) | (none) | Sign in as someone |

- Theme cycles Auto → Light → Dark.
- Text size cycles 85 → 100 → 115 → 130%, using CSS zoom as today. Set the root height to `calc(100vh / zoom)` so the layout doesn't overflow.

**Dialogs:** blueprint frame, max width 440px, backdrop is the text color at 45%, with a Close (x) button. The body text below is the exact copy.
- **Why is this device silent?** Smartphone → arrow → TV icons, then "This device is a remote. Everyone shares one stream, and it plays on the {playerName}." and "What you see here runs about 2 seconds ahead of the speakers, so a skip takes a moment to reach the room." Buttons: "Use this device as the Player" (navigates to `/player`) and the primary "Got it".
- **Join from your phone:** "1 · JOIN THE WI-FI / {wifi}" and "2 · SCAN, OR OPEN / {address}", a 150px QR code, and "Guests can add songs right away. No account needed." The Wi-Fi name and address come from the existing config fields.
- **Add a playlist:** rows for Top Songs, Rare Gems, Unplayed and the curated playlists, each with an "Add 5" button. The existing configure and preview flow in `PlaylistsModal` can stay; this dialog is a simplified view.
- **Download from YouTube:** Video | Audio segmented control, URL input, primary Download button.

**Toasts:** dark (text-color background, bg-color text), placed bottom center, above the slim bar and tab bar on mobile.
- After an add: `"{title}" added: #{position}, in about {m} min`, with an Undo button.
- After Pause: "Paused. The room goes quiet in about 2 s".
- After Skip: "Skipped. {next} is next on the {playerName}".

**Reconnecting banner:** a full-width strip under the header, accent-100 background, accent-800 text, 12.5px 600, refresh icon, text "Reconnecting to server…" (keeps the existing `role="alert"`).

### 2. Kiosk
- Identical to the Jukebox, with role `kiosk` and the whole UI scaled by `touchScale` (default **1.25**, CSS zoom).
- **Idle screen:**
  - **When:** after `idleSeconds` (default 60) with no pointerdown, keydown or wheel.
  - **Reset first:** clear the search, close menus, dialogs and the filters, and return to the Queue tab.
  - **What it shows:** a full-screen `#0a0a0a` layer with only the **Fallback image** (`default_cover_art`, from `/api/config/default-cover`), centered at 55vh square inside a 1px frame (white at 20%).
  - **What it doesn't show:** no text, no calls to action, no QR code.
  - Any tap dismisses it.

### 3. Player (`/player`)
Black, grey and white only:

| Element | Value |
|---|---|
| Ground | `#0a0a0a` |
| Cover plate fill | `#1c1c1e` |
| Video placeholder gradient | `#2b2b2d` → `#0a0a0a` |
| Titles | `#fff` |
| Secondary text | white at 85% / 70% / 55% |
| Hairlines | white at 20% |
| Progress track | white at 14% |
| Progress fill and title rule | `#fff` |

All sizes are in vh/vw so the view reads from a couch.

- **Audio:**
  - A 45vh square cover plate at top 9vh / right 6vw.
  - **Lower-third title card** at left 6vw / bottom 11vh, max 52vw wide, with a .45vh white left rule and 2.4vh left padding:
    - kicker "ADDED BY SAM": Barlow Condensed 2.2vh, .22em, white at 70%
    - title: Barlow Condensed 600 11vh/0.92
    - "Artist · Album": 3.6vh, white at 85%
  - The title card stays up for the whole audio track.
- **Video:**
  - The video fills the screen, with a bottom gradient (transparent → black at 80%, 42vh tall).
  - The same lower-third, with the kicker prefixed "VIDEO · ", shows for the **first 5 s** and then fades out.
  - The progress bar is hidden while no card is showing.
- **Up Next card:**
  - Position: right 6vw / bottom 11vh, width min(45vh, 34vw).
  - Style: black at 35%, 1px border white at 25%, padding 2vh 2.4vh.
  - Content: kicker "UP NEXT · ADDED BY X", then title (Barlow Condensed 3.6vh), then artist (2.4vh).
  - It appears for the **last N seconds** of every track. **N is the new admin setting, default 10; 0 disables it.**
- **Track change:** the title card, cover and Up Next card fade out (opacity, plus translateY 2vh for cards and scale .97 for the cover; 700ms ease). Then swap the content and fade back in. Drive this from `displayedTrack`, which is already latency-adjusted.
- **Progress:** a .45vh bar along the bottom edge, with a 1s linear width transition.
- **Empty queue:** the **Fallback image** (`default_cover_art`) at 45vh square, centered, framed. Below it, "Nothing queued" (Barlow Condensed 600 6vh) and "Add tracks from the library to begin" (2.6vh, white at 70%). Don't show joining or connection instructions here.
- **Audio locked:** a centered blueprint plate (black at 55%, white corner marks) with a volume icon, "Tap or press any key" (5vh) and "to unmute the speakers" (2.4vh). A click or keydown unlocks.
- **Chrome:** fullscreen and refresh buttons at top-right, 44px, black at 45%, 1px border white at 20%. They auto-hide after 5 s without mousemove or touchstart, and the cursor hides with them. This keeps today's behavior.

### 4. Admin (`/admin`)
**Shell:**
- Header: "← Jukebox" ghost link, divider, "ADMIN", and on the right "Changes apply to the whole house".
- Side nav, 220px: Users / App / Library / Downloader / Issues (Issues shows a count tag). The active item gets an accent-100 fill and a 2px accent left line. Below 768px it becomes a horizontal tab strip.
- Main area: max width 820px, an H1 for the tab name (Barlow Condensed 34px), and sections separated by a Barlow Condensed 13px accent-700 label over a 1px text-color rule. Field rows are a label and hint on the left with the control on the right, separated by 1px dividers.

The fields, validation and confirm flows are the same as in `SettingsModal.tsx` today. Changes:
- **Users:**
  - Rows have: a 36px initial, name, username, "You" and "Inactive" tags, a role select, PIN editing (4–6 digits, check and x buttons), Deactivate/Activate, and Delete (two taps, "Confirm?").
  - Below the rows is the "Add user" blueprint form.
- **App:**
  - **Branding:** Jukebox name.
  - **Default cover art:** the Fallback image, with the hint changed to "Shown when a track has no cover art, and on the Player when nothing is queued."
  - **Player (NEW):**
    - Field: **Up Next card** (seconds, 0–30, default 10).
    - Hint: "Seconds before a track ends that the Player shows the Up Next card. Use 0 to turn it off."
    - Hint when 0: "Turned off. The Player never shows the Up Next card."
  - **Guest access:** queue limit per hour.
  - **Guest onboarding:** Wi-Fi name and guest address.
  - **Bumpers:** on/off switch and songs between bumpers.
  - **Backups:** create, import, and restore with "Overwrite the live database?".
- **Library:**
  - Actions: "Scan all" (primary), "Update metadata", and "Remove missing (n)" (two taps).
  - The last metadata summary line sits under the actions.
  - Media folder rows: label, monospace path, counts, and scanned time; a progress bar while scanning; a "Bumpers" checkbox (only one folder at a time); Scan, Refresh, and Remove (two taps).
  - Below the folder rows is the "Add media folder" form (path, label auto-filled from the last path segment, Browse…, Add).
- **Downloader:**
  - Preferred video and audio format selects, which save on change.
  - Path template, which saves on blur.
  - **Maintenance:** "Convert…", with the confirm copy kept, a progress bar, and a result line.
- **Issues:**
  - Intro: "Files someone reported from the Now Playing bar. Reporting skips the track; clearing a file here makes it playable again."
  - Rows: title, "Artist · Album", monospace path, and "Clear" (two taps, "Clear status?").
  - Empty state: "No problem files reported."
- **Saved feedback:** a check icon plus "Saved" in accent-700 for 2 s.

---

## Interactions & behavior
- **Enqueue:** optimistic append, then a toast with position and wait time. "Undo" removes that queue item. Guests are counted against `guest_queue_limit_per_hour`.
- **Reorder:** drag with dnd-kit as today (mouse distance 5, touch delay 250). Add **keyboard reorder**: ArrowUp/ArrowDown on the focused grip.
- **Clear queue / remove:** as today. Clear keeps its two-step confirm.
- **Progress:** driven by server ticks (~1 s), with a 1 s linear CSS transition. Never imply instant sync: all transport copy mentions the ~2 s lag.
- **Skip / pause:** keep the existing HLS reload logic in `NowPlayingBar.handleSkip`.
- **Responsive breakpoint:** 768px, as today.
- **Theme:** Auto, Light and Dark for the Jukebox, Kiosk and Admin. The Player ignores the theme.
- **Accessibility:**
  - Every icon button has an aria-label (exact labels are in the prototypes).
  - Focus is a 2px accent ring with 2px offset (from the DS stylesheet).
  - The progress bar has `role="progressbar"` with `aria-valuenow`.
  - Tabs use `aria-current`, toggles use `aria-pressed`, and switches use `role="switch"`.
  - No state is shown by color alone: the playing row has an icon plus "Now playing", missing files have an icon plus "Missing", and queued tracks have a "Queued" tag.
  - Touch targets are at least 44px; the kiosk is scaled to 1.25×.

## State / backend changes needed
1. **New config:** `player_up_next_seconds` (int, 0–30, default 10). Expose it in public config so `/player` can read it.
2. **Search results need queue status per track** ("In queue #n" / "Queued"). This can be derived client-side from `queueStore`.
3. **Guest songs-left this hour.** Return the remaining count from the enqueue response or add an endpoint; it's needed for the guest line and for disabling "+".
4. **Player name** for the remote cue ("Living Room TV"). This can default to the Jukebox name. A dedicated `player_name` config would be optional.
5. *(Explored but not in the prototype)*: a count of connected Players, which would allow a "No Player is connected" warning. This needs the WebSocket server to count `/player` clients.
6. **Routes:** add `/admin`. `Settings → Appearance` moves into the user menu's "This device" group, and the Settings modal is removed for admins.

## Design tokens (Industry, light)
**Colors:**

| Role | Value |
|---|---|
| Background (`--color-bg`) | `#f2f2f3` |
| Surface (`--color-surface`) | `#e9e9ea` |
| Text (`--color-text`) | `#1d1f20` |
| Divider (`--color-divider`) | text at 16% |
| Accent | `#5980a6` |
| Accent 100 / 200 / 300 / 400 / 500 | `#eef6ff` / `#d6ebff` / `#b5d9fd` / `#94bce3` / `#749dc4` |
| Accent 600 / 700 / 800 / 900 | `#597ea3` / `#416180` / `#2c455d` / `#1d2d3d` |

Use accent-700 for small text in the accent color, to keep contrast at 4.5:1.

**Dark (Jukebox, Kiosk, Admin):** these overrides were set on the root in the prototypes.

| Token | Dark value |
|---|---|
| bg | `#1d2d3d` |
| surface | `#24384c` |
| text | `#f2f2f3` |
| divider | text at 16% |
| accent | `#94bce3` |
| accent-600 / 700 | `#b5d9fd` |
| accent-800 | `#d6ebff` |
| accent-100 | `#2c455d` |
| accent-300 | `#416180` |
| neutral-500 / 600 / 700 / 800 | text at 45% / 62% / 76% / 86% |

**Other tokens:**
- **Type:** headings are Barlow Condensed 600, uppercase labels with .08–.22em tracking. Body is Barlow 14px. Sizes are listed per screen above.
- **Spacing:** `--space-1…8` = 3.4 / 6.8 / 10.2 / 13.6 / 20.4 / 27.2px.
- **Radius:** the Industry radius tokens, effectively square. Framed objects have no rounding.
- **Shadows:** `--shadow-sm/md/lg`, used for menus, dialogs and toasts.
- **Blueprint frame:** `.blueprint` plus four `<i class="corner tl|tr|bl|br">` children, each an 11px "+" mark offset 6px outside the corners.
- **Buttons:** `.btn-primary` (solid accent, the only solid object), `.btn-secondary` (hairline), `.btn-ghost` (accent text). Hover and active states come from the accent ramp.

## Assets
- **Icons:** Lucide 0.454 at stroke-width 1.5, loaded via `lu-icon.js` (renders into a shadow root). In React, use `lucide-react` with `strokeWidth={1.5}`. This replaces Tabler.
- **Cover art and the Fallback image:** existing endpoints (`cover_url`, `/api/config/default-cover`). The prototypes use an image-drop placeholder in their place.
- **QR code:** a placeholder in the prototypes. Use the existing ConnectModal QR generation.
- **Fonts:** Barlow and Barlow Condensed (Google Fonts), loaded by the DS `styles.css`.

## Files
- `Jukebox Prototype.dc.html`: Jukebox. Responsive; Tweaks for role, theme, connected and player name.
- `Jukebox Kiosk.dc.html`: Kiosk. Tweaks for touch scale and idle seconds.
- `Jukebox Player.dc.html`: Player. Tweaks for mode (live / empty / locked), demo track length and the Up Next fallback. It reads `jb-admin-cfg` from localStorage, written by the Admin prototype.
- `Jukebox Admin.dc.html`: Admin. Tweaks for theme and initial tab.
- `Jukebox Directions.dc.html`: the exploration board (baseline recreation, directions 2a–2p, riffs 3a–3c). Chosen directions: **2b** (queue as stage), **2e/3c** (lower-third Player), **2h** (menu IA).
- `lu-icon.js`, `image-slot.js` and `support.js`: prototype runtime helpers. Not for production.
- `_ds/industry-5676b75e-0352-4123-8f6f-480dd1ed313b/styles.css`: the design-system token sheet and component classes.
