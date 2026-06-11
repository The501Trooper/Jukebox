#!/bin/bash
# Jukebox-v2 database reset script
#
# Wipes all data while keeping the schema (tables, indexes, alembic_version).
# Designed to be run inside the running container via:
#   docker compose exec jukebox ./scripts/reset-db.sh
#
# By default the "users" table is preserved (accounts/PINs stay intact).
# Pass --with-users to also wipe user accounts.
#
# Pass --yes to skip the confirmation prompt (required when piping the
# script via stdin, e.g. `docker compose exec -T jukebox bash -s -- --yes < scripts/reset-db.sh`).
#
# Reads JUKEBOX_DB_PATH if set; falls back to the docker-compose default.

set -e

DB="${JUKEBOX_DB_PATH:-/data/db/jukebox.db}"

if [ ! -f "$DB" ]; then
    echo "[reset-db] ERROR: database not found at $DB"
    exit 1
fi

WITH_USERS=0
SKIP_CONFIRM=0
for arg in "$@"; do
    case "$arg" in
        --with-users) WITH_USERS=1 ;;
        --yes) SKIP_CONFIRM=1 ;;
    esac
done

if [ "$SKIP_CONFIRM" != "1" ]; then
    read -p "[reset-db] This will permanently delete all data in $DB (schema is kept). Continue? [y/N] " confirm < /dev/tty
    if [ "$confirm" != "y" ] && [ "$confirm" != "Y" ]; then
        echo "[reset-db] Aborted."
        exit 1
    fi
fi

python3 - "$DB" "$WITH_USERS" <<'EOF'
import sqlite3
import sys

db_path, with_users = sys.argv[1], sys.argv[2] == "1"

tables = [
    "play_history",
    "queue",
    "media_files",
    "media",
    "albums",
    "artists",
    "media_roots",
    "app_config",
]
if with_users:
    tables.append("users")

conn = sqlite3.connect(db_path)
cur = conn.cursor()
cur.execute("PRAGMA foreign_keys=OFF")
for table in tables:
    cur.execute(f"DELETE FROM {table}")
    print(f"[reset-db] cleared {table} ({cur.rowcount} rows)")
cur.execute("SELECT name FROM sqlite_master WHERE type='table' AND name='sqlite_sequence'")
if cur.fetchone():
    cur.execute("DELETE FROM sqlite_sequence")
conn.commit()
cur.execute("VACUUM")
conn.close()
print("[reset-db] done")
EOF
