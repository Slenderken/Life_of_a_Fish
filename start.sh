#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")" && pwd)"
PORT="${PORT:-8774}"
HOST="${HOST:-127.0.0.1}"
DB_PATH="${FISH_DB:-$ROOT_DIR/data/manor.sqlite3}"
DIST_DIR="$ROOT_DIR/fish-manor-three/dist"

if [ ! -f "$DIST_DIR/index.html" ] || [ ! -f "$DIST_DIR/models/Estate.glb" ]; then
  echo "[Life of a Fish] Building Three.js frontend..."
  (cd "$ROOT_DIR/fish-manor-three" && npm install && npm run build)
fi

mkdir -p "$(dirname "$DB_PATH")"
echo "[Life of a Fish] Starting server at http://${HOST}:${PORT}"
cd "$ROOT_DIR"
exec python3 -m backend.server \
  --host "$HOST" \
  --port "$PORT" \
  --db "$DB_PATH" \
  --web-root "$DIST_DIR"
