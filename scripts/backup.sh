#!/bin/bash
# Jukebox-v2 backup script
#
# Usage (from project root or inside the container):
#   ./scripts/backup.sh              # saves to ./backups/
#   ./scripts/backup.sh /mnt/nas     # saves to /mnt/nas/
#
# Reads JUKEBOX_DB_PATH and JUKEBOX_COVERS_DIR env vars if set;
# falls back to local dev defaults.

set -e

OUTDIR="${1:-./backups}"
TIMESTAMP=$(date +%Y%m%d_%H%M%S)
DB="${JUKEBOX_DB_PATH:-./jukebox.db}"
COVERS="${JUKEBOX_COVERS_DIR:-./covers}"

mkdir -p "$OUTDIR"

# Database
if [ -f "$DB" ]; then
    cp "$DB" "$OUTDIR/jukebox_${TIMESTAMP}.db"
    echo "[backup] Database → $OUTDIR/jukebox_${TIMESTAMP}.db"
else
    echo "[backup] WARNING: database not found at $DB"
fi

# Cover art
if [ -d "$COVERS" ]; then
    tar -czf "$OUTDIR/covers_${TIMESTAMP}.tar.gz" \
        -C "$(dirname "$COVERS")" "$(basename "$COVERS")"
    echo "[backup] Cover art → $OUTDIR/covers_${TIMESTAMP}.tar.gz"
else
    echo "[backup] WARNING: covers directory not found at $COVERS"
fi

echo "[backup] Done. Files saved to $OUTDIR/"
