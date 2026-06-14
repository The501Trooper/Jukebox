#!/bin/bash
# Jukebox-v2 update script
#
# Usage:
#   ./scripts/update-jukebox.sh
#
# Checks GitHub for the latest release tag, checks it out, and rebuilds/
# restarts the docker compose stack. Persistent data (database, cover art,
# SSL certs) lives in named Docker volumes and .env is gitignored, so neither
# is affected by this update.

set -e

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
cd "$PROJECT_ROOT"

if ! git rev-parse --git-dir >/dev/null 2>&1; then
    echo "[update] ERROR: $PROJECT_ROOT is not a git repository."
    exit 1
fi

if [ -n "$(git status --porcelain)" ]; then
    echo "[update] ERROR: local changes detected in $PROJECT_ROOT."
    echo "[update] Commit, stash, or discard them before updating."
    exit 1
fi

echo "[update] Fetching latest release info..."
git fetch --tags --quiet origin

LATEST_TAG=$(git tag --sort=-v:refname | head -n1)
if [ -z "$LATEST_TAG" ]; then
    echo "[update] ERROR: no release tags found."
    exit 1
fi

CURRENT_TAG=$(git describe --tags --exact-match 2>/dev/null || echo "none")

if [ "$CURRENT_TAG" = "$LATEST_TAG" ]; then
    echo "[update] Already on $LATEST_TAG, nothing to do."
    exit 0
fi

echo "[update] Updating from $CURRENT_TAG to $LATEST_TAG..."
git checkout --quiet "$LATEST_TAG"

echo "[update] Rebuilding and restarting containers..."
docker compose up --build -d

echo "[update] Cleaning up old images..."
docker image prune -f || true

echo "[update] Done. Now running $LATEST_TAG. Check https://localhost"
