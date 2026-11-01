# Environment Variables

Jukebox uses two separate sets of environment variables that are easy to
confuse because some names overlap. Understanding the distinction is the
key to this whole page:

1. **Host-side `.env` vars** — read by `docker-compose.yml` *on the host*,
   at `docker compose up` time, purely to fill in volume-mount paths and a
   couple of passthrough values. The app inside the container never sees
   most of these names directly.
2. **Container-side `JUKEBOX_*` vars** — read by `backend/app/config.py`
   (via `pydantic-settings`, `env_prefix="JUKEBOX_"`) *inside* the running
   container. Most of these are hardcoded in `docker-compose.yml`'s
   `environment:` block to fixed container paths and are not meant to be
   changed for a normal Docker deployment.

If you're running `docker compose up --build`, you almost always only need
to touch section 1. Section 2 matters if you're running the backend directly
(`uvicorn app.main:app`) for development, or doing something advanced like
swapping in PostgreSQL.

---

## 1. Host-side `.env` variables

Set these in `.env` (copy from `.env.example`). They are consumed by
`docker-compose.yml` for volume mounts and a couple of passthrough values —
*not* read directly by the FastAPI app.

| Variable | Required | Purpose |
|---|---|---|
| `LIBRARY_PATH_1` | Yes | Host path to your primary music/video library. Mounted read-only at `/media/library1`. |
| `LIBRARY_PATH_2`, `LIBRARY_PATH_3` | No | Additional library folders. Uncomment the matching `volumes:` line in `docker-compose.yml` and add the container path to `MEDIA_PATHS`. |
| `YTDLP_DOWNLOAD_PATH` | Yes | Host folder where yt-dlp downloads land. Mounted at `/media/downloads` and included in `MEDIA_PATHS` so downloads are scanned automatically. |
| `YTDLP_DATA_PATH` | Yes | Host folder containing `cookies.txt` / `archive.txt` for yt-dlp. Mounted at `/data/ytdlp`. |
| `BACKUP_PATH` | No (defaults to `./backups`) | Host folder where `POST /api/admin/backup` writes `.db`/cover-art backups. Mounted at `/data/backups`. |
| `NAS_USER`, `NAS_PASS` | No | Only used by the optional CIFS named-volume block at the bottom of `docker-compose.yml`, for mounting a Windows/SMB share directly as a Docker volume. |
| `JUKEBOX_ADMIN_USERNAME`, `JUKEBOX_ADMIN_PIN` | No | Passed through unchanged into the container's `JUKEBOX_*` environment (see below) — bootstraps the first admin account on first boot. |

`MEDIA_PATHS` itself is set directly in `docker-compose.yml`'s `environment:`
block (not in `.env`) — it's a comma-separated list of *container-side*
paths and must be kept in sync with the volumes you mount above.

---

## 2. Container-side `JUKEBOX_*` variables

These are read by `Settings` in `backend/app/config.py`. The "Set by" column
shows where each one comes from in a standard Docker deployment.

| Variable | Default | Set by (Docker) | Purpose |
|---|---|---|---|
| `JUKEBOX_DB_PATH` | `./jukebox.db` | `docker-compose.yml` → `/data/db/jukebox.db` | SQLite database file path. Ignored if `JUKEBOX_DB_URL` is set. |
| `JUKEBOX_DB_URL` | _(empty)_ | not set — dev/advanced only | Full async SQLAlchemy URL. Set this to switch to PostgreSQL, e.g. `postgresql+asyncpg://user:pass@host/db`. Overrides `JUKEBOX_DB_PATH`. To use with Docker, add a line to the `environment:` block in `docker-compose.yml`. |
| `JUKEBOX_HLS_DIR` | `/tmp/hls` | `docker-compose.yml` → `/var/www/hls` | Directory where FFmpeg writes HLS segments, served by Nginx. |
| `JUKEBOX_COVERS_DIR` | `/tmp/covers` | `docker-compose.yml` → `/data/covers` | Directory where extracted/enriched cover art and video thumbnails are stored. |
| `JUKEBOX_FFMPEG_BIN` | `ffmpeg` | not set — dev/advanced only | Path to the `ffmpeg` binary. Only needed if `ffmpeg` isn't on `PATH`. |
| `JUKEBOX_BACKUP_PATH` | `/data/backups` | `docker-compose.yml` | Directory for database/cover-art backups (see `BACKUP_PATH` above). |
| `JUKEBOX_MEDIA_BROWSE_ROOT` | `/media` | `docker-compose.yml` | Root directory the Settings → Library "Add Root" folder picker (`GET /api/admin/browse-directories`) is allowed to browse. Requests outside this tree are rejected. |
| `JUKEBOX_YTDLP_DOWNLOAD_PATH` | _(empty)_ | `docker-compose.yml` → `/media/downloads` | Where yt-dlp saves downloaded videos. |
| `JUKEBOX_YTDLP_COOKIES_PATH` | _(empty)_ | `docker-compose.yml` → `/data/ytdlp` | Directory containing `cookies.txt` for authenticated YouTube downloads. |
| `JUKEBOX_YTDLP_BROWSER_PROFILE` | _(empty)_ | not set | Browser profile directory inside the container, used when an admin picks a browser under Settings → Downloader → Cookies From Browser (`--cookies-from-browser <browser>:<this path>`). Mount the host profile read-only, e.g. Firefox's `%APPDATA%\Mozilla\Firefox\Profiles\<name>.default-release`. Blank = yt-dlp's default Linux location for that browser. Note: Chrome and Edge on Windows encrypt cookies with keys a Linux container can't read, so in practice only a Firefox profile works from a Windows host. If the browser attempt fails, yt-dlp retries with `cookies.txt`. |
| `JUKEBOX_YTDLP_ARCHIVE_PATH` | _(empty)_ | `docker-compose.yml` → `/data/ytdlp` | Directory containing `archive.txt`, yt-dlp's download-history file (prevents re-downloading). Audio-only downloads use a separate `archive-audio.txt` in the same directory, so downloading a song's video doesn't block downloading its audio (or the reverse). |
| `JUKEBOX_SECRET_KEY` | _(empty)_ | not set — auto-generated | JWT signing key. If blank, a random key is generated on first boot and persisted in the `app_config` table, so sessions survive restarts without setting this manually. |
| `JUKEBOX_ADMIN_USERNAME` | _(empty)_ | from `.env` via `docker-compose.yml` | If set (with `JUKEBOX_ADMIN_PIN`), bootstraps an admin account with this username on first boot. |
| `JUKEBOX_ADMIN_PIN` | _(empty)_ | from `.env` via `docker-compose.yml` | PIN (4–6 digits) for the bootstrapped admin account above. |

### Non-Docker / local development

When running the backend directly (`uvicorn app.main:app --reload`), none of
the `docker-compose.yml` defaults apply — `Settings` falls back to its
built-in defaults (e.g. `JUKEBOX_DB_PATH=./jukebox.db`, `JUKEBOX_HLS_DIR=/tmp/hls`).
Set any `JUKEBOX_*` variable in `backend/.env` (loaded automatically via
`env_file=".env"`) or in your shell environment to override.

---

## See Also

- [`README.md`](../README.md) — Quick Start and high-level configuration
- [`.env.example`](../.env.example) — committed reference for host-side `.env`
- [`docs/development-setup.md`](development-setup.md) — local dev environment setup
- [`docs/docker.md`](docker.md) — Docker Desktop guide
