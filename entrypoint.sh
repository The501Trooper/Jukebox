#!/bin/bash
# Jukebox-v2 container entrypoint
# Runs database migrations then hands off to supervisord.
set -e

# Ensure runtime directories exist (volumes may shadow the ones baked into the image)
mkdir -p /var/www/hls /data/db /data/covers /var/log/supervisor /run/dbus /etc/nginx/ssl

# Start each container run with an empty HLS directory. Leftover segments from
# a previous run are never referenced again, and clearing them restarts the
# segment counter at 0 (it resyncs from whatever is on disk).
rm -f /var/www/hls/*.ts /var/www/hls/*.m3u8

# Generate a self-signed SSL certificate if one doesn't already exist.
# The /etc/nginx/ssl directory is a named Docker volume so the cert persists
# across container restarts — the browser only needs to accept it once.
if [ ! -f /etc/nginx/ssl/cert.pem ]; then
    echo "[entrypoint] Generating self-signed SSL certificate..."
    openssl req -x509 -newkey rsa:4096 \
        -keyout /etc/nginx/ssl/key.pem \
        -out  /etc/nginx/ssl/cert.pem \
        -days 3650 -nodes \
        -subj "/CN=jukebox.local/O=Jukebox" \
        -addext "subjectAltName=DNS:jukebox.local,DNS:localhost,IP:127.0.0.1" \
        2>/dev/null
    chmod 600 /etc/nginx/ssl/key.pem
    echo "[entrypoint] SSL certificate generated (valid 10 years)."
else
    echo "[entrypoint] SSL certificate already exists, skipping generation."
fi

# D-Bus machine ID — avahi-daemon requires this; generate once if missing
dbus-uuidgen --ensure 2>/dev/null || true

# Run Alembic migrations before any service starts.
# Uses JUKEBOX_DB_PATH env var (set in docker-compose) via app/config.py.
echo "[entrypoint] Running database migrations..."
cd /app/backend
alembic upgrade head
echo "[entrypoint] Migrations complete."

# Clear the queue so every session starts with a clean slate.
echo "[entrypoint] Clearing queue..."
python3 -c "
import os, sqlite3
db = os.environ.get('JUKEBOX_DB_PATH', '/data/db/jukebox.db')
if os.path.exists(db):
    conn = sqlite3.connect(db)
    conn.execute('DELETE FROM queue')
    conn.commit()
    conn.close()
print('[entrypoint] Queue cleared.')
"

# Upgrade yt-dlp to the latest version.
# Non-fatal: if PyPI is unreachable the installed version continues to work.
echo "[entrypoint] Checking for yt-dlp updates..."
pip install --upgrade yt-dlp --quiet --timeout 10 \
    && echo "[entrypoint] yt-dlp updated/current: $(yt-dlp --version)" \
    || echo "[entrypoint] yt-dlp update check failed (no internet?) — using installed version: $(yt-dlp --version)"

# Hand off to supervisord which manages all services.
# -n = nodaemon (stay in foreground so Docker captures logs)
# -c = explicit config path
echo "[entrypoint] Starting services via supervisord..."
exec /usr/bin/supervisord -n -c /etc/supervisor/supervisord.conf
