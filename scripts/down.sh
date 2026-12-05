#!/bin/sh
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
set -a
# shellcheck disable=SC1091
. "$ROOT/config/system.env"
set +a

for name in stardust-worker stardust-api s3dfs record; do
  pidfile="$ROOT/var/run/$name.pid"
  if [ -f "$pidfile" ]; then
    kill "$(cat "$pidfile")" 2>/dev/null || true
    rm -f "$pidfile"
  fi
done
rm -f "$ROOT/var/run/up.pid"

for port in "$RECORD_PORT" "$S3DFS_INDEX_PORT" "$S3DFS_BLOCK_PORT" "$S3DFS_API_PORT" "$STARDUST_API_PORT" "$STARDUST_QUEUE_PORT"; do
  pids="$(lsof -nP -tiTCP:"$port" -sTCP:LISTEN 2>/dev/null || true)"
  if [ -n "$pids" ]; then
    # shellcheck disable=SC2086
    kill $pids 2>/dev/null || true
  fi
done
echo "down"
