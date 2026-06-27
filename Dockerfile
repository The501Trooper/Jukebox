# Jukebox-v2 — Production multi-stage Dockerfile
#
# Stage 1: Build React frontend (node:20-slim)
# Stage 2: Runtime image (debian:bookworm-slim) — Python, FFmpeg, Avahi, Nginx
#
# Build:  docker compose up --build
# Stream: http://jukebox.local/stream.m3u8
# UI:     http://jukebox.local

# ---------------------------------------------------------------------------
# Stage 1 — Node builder: compile TypeScript + bundle React app
# ---------------------------------------------------------------------------
FROM node:20-slim AS node-builder

WORKDIR /app/frontend

# Install deps first (cached layer if package.json unchanged)
COPY frontend/package*.json ./
RUN npm ci --include=dev

# Copy source and build
COPY frontend/ ./
RUN npm run build
# Output: /app/frontend/dist/

# ---------------------------------------------------------------------------
# Stage 2 — Runtime: everything that runs in the container
# ---------------------------------------------------------------------------
FROM debian:bookworm-slim

# System packages:
#   ffmpeg       — HLS encoding (Python drives it as a subprocess)
#   nginx        — serves HLS + React SPA; proxies /api and /ws to uvicorn
#   avahi-daemon — mDNS so jukebox.local resolves on the LAN
#   dbus         — avahi-daemon depends on the system bus
#   supervisor   — keeps all processes alive; restarts crashed subprocesses
#   python3      — FastAPI backend
RUN apt-get update && apt-get install -y --no-install-recommends \
    python3 \
    python3-venv \
    ffmpeg \
    nginx \
    avahi-daemon \
    avahi-utils \
    libnss-mdns \
    dbus \
    supervisor \
    curl \
    unzip \
    ca-certificates \
    && rm -rf /var/lib/apt/lists/*

# yt-dlp's YouTube extractor needs a JS runtime to deobfuscate player
# signatures — without one, downloads fail with "Requested format is not
# available". yt-dlp only auto-enables Deno (Node needs v23.5+, newer than
# any Debian/apt or node:slim image provides). Install Deno as a single
# static binary rather than pulling in a JS toolchain.
RUN curl -fsSL https://github.com/denoland/deno/releases/latest/download/deno-x86_64-unknown-linux-gnu.zip -o /tmp/deno.zip \
    && unzip -q /tmp/deno.zip -d /usr/local/bin \
    && chmod +x /usr/local/bin/deno \
    && rm /tmp/deno.zip

# Python virtual environment (avoids Debian PEP 668 "externally managed" block)
RUN python3 -m venv /opt/venv
ENV PATH="/opt/venv/bin:$PATH" \
    PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1

# Install Python backend dependencies
WORKDIR /app/backend
COPY backend/ ./
RUN pip install --no-cache-dir . yt-dlp

# ---------------------------------------------------------------------------
# Static assets and service configs
# ---------------------------------------------------------------------------

# React SPA (built in stage 1)
COPY --from=node-builder /app/frontend/dist /var/www/html

# Nginx: use our config; remove Debian's default site to avoid port 80 conflict
COPY nginx/nginx.conf /etc/nginx/conf.d/default.conf
RUN rm -f /etc/nginx/sites-enabled/default

# Avahi mDNS service advertisement
RUN mkdir -p /etc/avahi/services
COPY avahi/jukebox.service /etc/avahi/services/jukebox.service

# Supervisor process manager config
COPY supervisord.conf /etc/supervisor/conf.d/jukebox.conf

# Container startup script
COPY entrypoint.sh /entrypoint.sh
RUN chmod +x /entrypoint.sh

# ---------------------------------------------------------------------------
# Runtime directories
# ---------------------------------------------------------------------------
RUN mkdir -p \
    /var/www/hls \
    /data/db \
    /data/covers \
    /data/downloads \
    /var/log/supervisor \
    /run/dbus

EXPOSE 80

ENTRYPOINT ["/entrypoint.sh"]
