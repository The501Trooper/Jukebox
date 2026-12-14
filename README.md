<div align="center">

# Jukebox

**A self-hosted, shared jukebox for your home network.**

Point it at your music and music-video folders, put the player on the TV, and let everyone in the room
queue songs from their phone: no app to install, no accounts required to join in.

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
![Docker](https://img.shields.io/badge/runs%20in-Docker-2496ED?logo=docker&logoColor=white)
![FastAPI](https://img.shields.io/badge/backend-FastAPI-009688?logo=fastapi&logoColor=white)
![React](https://img.shields.io/badge/frontend-React-61DAFB?logo=react&logoColor=black)

![Jukebox library and queue](docs/screenshots/home.png)

</div>

## Why Jukebox?

Most home media servers give every person their own private stream. Jukebox does the opposite: there is
**one stream for the whole house**, like a bar jukebox. A TV, a laptop or a smart speaker plays it, and
anyone on the Wi-Fi can open the web page, browse the library and add songs to the shared queue. When the
queue runs dry, the house keeps the music going on its own.

- **One URL, forever.** Every screen tunes into the same HLS stream. Nothing to pair or configure.
- **Music and music videos, side by side.** Audio tracks play with their album art; videos play as video.
- **Built for a crowd.** Guests can queue a few songs an hour without signing in; trusted users get more control.
- **Runs anywhere Docker does.** One container on a NAS, a mini PC or your desktop.

## Screenshots

<p align="center">
  <img src="docs/screenshots/player.png" alt="Full-screen player for the TV" width="68%">
  &nbsp;
  <img src="docs/screenshots/mobile.png" alt="The queue on a phone" width="19.6%">
</p>
<p align="center"><em>The full-screen player for the TV, and the same queue on a guest's phone.</em></p>

<p align="center">
  <img src="docs/screenshots/connect.png" alt="Join from your phone, with a QR code" width="49%">
  <img src="docs/screenshots/admin.png" alt="Admin settings" width="49%">
</p>
<p align="center"><em>Inviting guests with a QR code, and the admin settings.</em></p>

## Features

**Listening together**
- Shared queue with drag-and-drop reordering, visible to everyone in real time (WebSockets)
- Each queued song shows who added it
- "Join from your phone" panel with a QR code and Wi-Fi details for guests
- Full-screen player page for a TV, plus a kiosk mode for a dedicated screen
- Installable as an app on Android and iOS (PWA)

**Your library**
- Browse by Artist → Album → Track with an A–Z scrubber, or search everything at once
- Filter by audio or video; music videos are grouped under each artist
- Cover art from your files, with optional MusicBrainz lookups for missing genre and year
- Several library folders (including network shares), with duplicates merged automatically
- Playlists, plus smart playlists: Top Songs, Rare Gems and Unplayed

**Running the house**
- Guest, Basic, Advanced and Admin roles with username + PIN sign-in
- Hourly queue limit for guests
- Built-in yt-dlp downloader: paste a YouTube link to add a music video, a song or a whole album
- Optional "bumper" clips between songs, TV-station style
- Admin page for users, library folders, downloads, reported problems and backups
- Light and dark themes, adjustable text size

## Quick start

You need [Docker](https://docs.docker.com/get-docker/) (Docker Desktop on Windows or macOS).

```bash
git clone https://github.com/The501Trooper/Jukebox.git
cd Jukebox

cp .env.example .env
# Edit .env: set LIBRARY_PATH_1 to your music folder (the other paths are optional)

docker compose up -d --build
```

Then open `http://<your-computer's-IP>` from any device on your network (or `http://localhost` on the same
machine). HTTPS is also served on port 443 with a self-signed certificate.

To create the first admin account, set `JUKEBOX_ADMIN_USERNAME` and `JUKEBOX_ADMIN_PIN` in `.env` before the first start.
Everyone else can use the jukebox as a guest straight away.

> **Tip:** on networks with mDNS, the jukebox is also reachable at `http://jukebox.local`.

### Configuration

The main settings live in `.env`:

| Variable | What it does |
|---|---|
| `LIBRARY_PATH_1` | Your music / video folder (mounted read-only). Add `LIBRARY_PATH_2`, `_3`, … for more. |
| `YTDLP_DOWNLOAD_PATH` | Where the downloader saves new files (they appear in the library automatically). |
| `YTDLP_DATA_PATH` | Folder for yt-dlp's `archive.txt` and, optionally, a `cookies.txt`. |
| `BACKUP_PATH` | Where database and cover-art backups are written (defaults to `./backups`). |
| `JUKEBOX_ADMIN_USERNAME` / `JUKEBOX_ADMIN_PIN` | Creates the first admin account on first boot. |

Everything else (jukebox name, guest limits, library folders, downloader options) is set from the admin
page in the app. Network shares, extra libraries and every other variable are covered in
[`docs/environment-variables.md`](docs/environment-variables.md) and [`docs/docker.md`](docs/docker.md).

## How it works

```
Phones, laptops, TVs ── LAN ──► Nginx (80 / 443)
                                 ├── /stream.m3u8  ──► HLS segments written by FFmpeg
                                 ├── /             ──► React web app
                                 └── /api, /ws     ──► FastAPI backend
                                                        ├── SQLite database
                                                        └── Playback loop (one FFmpeg process per track)
```

The backend is the DJ: it decides what plays next and FFmpeg encodes it into a single H.264/AAC HLS
stream. Audio files are turned into video using their album art, so clients always play one `<video>`
element from one URL and never have to switch sources. Everything runs in a single container.

| Layer | Technology |
|---|---|
| Streaming | FFmpeg → HLS, driven by a Python asyncio playback loop |
| Backend | FastAPI, SQLAlchemy (async), SQLite, Alembic |
| Frontend | React, Vite, Zustand, hls.js |
| Metadata | Mutagen, ffprobe, MusicBrainz |
| Web server | Nginx |
| Packaging | One Docker image, managed by supervisord |

More detail: [`docs/architecture.md`](docs/architecture.md).

## Development

```bash
# Backend (from backend/)
pip install -e ".[dev]"
alembic upgrade head
uvicorn app.main:app --reload --port 8000

# Frontend (from frontend/), proxies /api and /ws to :8000
npm install
npm run dev
```

Tests: `pytest` in `backend/`, and Playwright end-to-end tests in `frontend/`. See
[`docs/development-setup.md`](docs/development-setup.md) and [`docs/testing.md`](docs/testing.md).

| Document | Contents |
|---|---|
| [`docs/architecture.md`](docs/architecture.md) | System design and key decisions |
| [`docs/api-reference.md`](docs/api-reference.md) | REST and WebSocket API |
| [`docs/environment-variables.md`](docs/environment-variables.md) | Every configuration variable |
| [`docs/docker.md`](docs/docker.md) | Building, running and debugging the container |
| [`docs/git-workflow.md`](docs/git-workflow.md) | Branch naming and pull requests |
| [`ROADMAP.md`](ROADMAP.md) | What's done and what's next |

## Contributing

Issues and pull requests are welcome. Please branch using the convention in
[`docs/git-workflow.md`](docs/git-workflow.md) (`{category}/{short-description}/base`) and open a PR against `main`.

## License

[MIT](LICENSE) © 2026 Chandler Day
