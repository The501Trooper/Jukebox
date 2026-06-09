#!/bin/bash
# Jukebox-v2 restore script
#
# Usage:
#   ./scripts/restore.sh <jukebox_YYYYMMDD_HHMMSS.db> [covers_YYYYMMDD_HHMMSS.tar.gz]
#
# Restores database and optionally cover art from a backup.
# Restart the container/server after restoring.

set -e

DB_BACKUP="$1"
COVERS_BACKUP="$2"
TARGET_DB="${JUKEBOX_DB_PATH:-./jukebox.db}"
COVERS_DIR="${JUKEBOX_COVERS_DIR:-./covers}"

if [ -z "$DB_BACKUP" ]; then
    echo "Usage: $0 <jukebox_*.db> [covers_*.tar.gz]"
    echo ""
    echo "Available backups:"
    ls -1 ./backups/*.db 2>/dev/null || echo "  (none found in ./backups/)"
    exit 1
fi

if [ ! -f "$DB_BACKUP" ]; then
    echo "ERROR: database backup not found: $DB_BACKUP"
    exit 1
fi

# Restore database
cp "$DB_BACKUP" "$TARGET_DB"
echo "[restore] Database restored from $DB_BACKUP → $TARGET_DB"

# Restore cover art (optional)
if [ -n "$COVERS_BACKUP" ]; then
    if [ ! -f "$COVERS_BACKUP" ]; then
        echo "ERROR: covers backup not found: $COVERS_BACKUP"
        exit 1
    fi
    tar -xzf "$COVERS_BACKUP" -C "$(dirname "$COVERS_DIR")"
    echo "[restore] Cover art restored from $COVERS_BACKUP → $COVERS_DIR"
fi

echo "[restore] Done. Restart the server/container to apply."
