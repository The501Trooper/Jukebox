# "Join from your phone" Panel — TODO

**Status:** Implemented 2026-10-26 — awaiting Docker + phone verification
**Branch:** `feature/guest-join-info-panel/base`

A first-time guest standing at the kiosk should be able to get the Jukebox
onto their own phone without asking anyone. Joining the Wi-Fi itself is a
separate manual step — this panel only tells them *which* network, then gets
them to the page.

## Design decisions

- **Entry point:** new "Join from your phone" item in `UserMenu`, visible only
  to the Kiosk account (`username === 'kiosk'`) and Admins.
- **Panel layout (step-by-step):** modal titled with the Jukebox name; large
  numbered steps readable from a few feet away:
  1. Join the Wi-Fi — network name in large text (step hidden when unset)
  2. Scan with your camera — QR code
  3. Or type — the address in plain text
- **Why admin-configured values:** the container runs on Docker bridge
  networking under Docker Desktop/WSL2, so the only IP it can see is an
  internal `172.x` address, and it cannot see the host's Wi-Fi at all. The
  kiosk browser opens `localhost`, so the page can't infer the LAN address
  either.
- **New app_config keys:** `wifi_network_name` and `guest_address` (default
  `""`), editable in Settings → App → "Guest Onboarding". `guest_address` is a
  bare host/IP (optionally `:port`); a pasted `http(s)://` prefix or trailing
  path is stripped on save.
- **Address resolution (frontend):** `guest_address` if set → else
  `window.location.host` when the hostname is not `localhost`/`127.0.0.1`/`::1`
  → else an "ask an admin to set this up" message (with a shortcut to
  Settings → App for admins). No broken QR is ever shown.
- **Scheme:** QR + typed address use `http://` — nginx serves the full app on
  port 80, and the self-signed HTTPS cert would show guests a scary warning.
  Auth cookies don't set `secure`, so login works over HTTP.
- **Endpoint:** `GET /api/connect-info` → `{jukebox_name, wifi_network_name,
  guest_address}`; allowed for Admin or the `kiosk` user, 403 otherwise. The
  kiosk is Advanced role, so it can't use `/api/admin/config`.
- **QR generation:** `qrcode.react` in the browser — no external service, works
  offline.
- **Out of scope:** auto-detecting IP/Wi-Fi, auto-showing the panel when the
  kiosk is idle, Wi-Fi join QR (`WIFI:` scheme — needs the password).

## Tasks

- [x] Backend: config keys + `AppConfigResponse`/`AppConfigUpdate` fields + validation
- [x] Backend: `GET /api/connect-info` (admin or kiosk)
- [x] Backend tests (`backend/tests/test_connect_info.py`)
- [x] Frontend: `apiGetConnectInfo`, `ConnectModal.tsx`, `uiStore.connectOpen`, App mount
- [x] Frontend: UserMenu item (kiosk/admin only)
- [x] Frontend: Settings → App "Guest Onboarding" fields
- [x] Playwright tests (`frontend/tests/connect.spec.ts`)
- [x] Docs: `api-reference.md`, `architecture.md` note, CLAUDE.md status

## Verification

- [x] `pytest` passes (349 passed / 8 skipped)
- [x] `npx playwright test` — new `connect.spec.ts` 4/4; full suite 30–31/33, the 2–3
      failures (`queue.spec.ts` drag-reorder/remove, `settings.spec.ts` media-root
      strict-mode match) fail identically on `main` — pre-existing, unrelated
- [ ] In Docker: set Wi-Fi + Guest address, open panel on kiosk, scan QR with a
      phone on the same Wi-Fi, page loads without a certificate warning
