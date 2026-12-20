#!/bin/sh
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
set -a
# shellcheck disable=SC1091
. "$ROOT/config/system.env"
if [ -f "$ROOT/config/system.local.env" ]; then
  # shellcheck disable=SC1091
  . "$ROOT/config/system.local.env"
fi
set +a

stopped=""
for name in mesh stardust-worker stardust-api s3dfs record; do
  pidfile="$ROOT/var/run/$name.pid"
  if [ -f "$pidfile" ]; then
    pid="$(cat "$pidfile")"
    kill "$pid" 2>/dev/null || true
    stopped="$stopped $pid"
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

# 等端口真正放开，紧接着 up 才不会撞上 EADDRINUSE。
i=0
while [ "$i" -lt 20 ]; do
  busy=0
  for port in "$RECORD_PORT" "$S3DFS_INDEX_PORT" "$S3DFS_BLOCK_PORT" "$S3DFS_API_PORT" "$STARDUST_API_PORT" "$STARDUST_QUEUE_PORT"; do
    if lsof -nP -tiTCP:"$port" -sTCP:LISTEN >/dev/null 2>&1; then busy=1; fi
  done
  [ "$busy" -eq 0 ] && break
  i=$((i + 1))
  sleep 0.5
done
# 端口放开了进程不一定退出：卡在退出流程里的 s3dfs 还占着 LevelDB 的锁，紧接着 up 会打不开库。
i=0
while [ "$i" -lt 20 ]; do
  alive=""
  for pid in $stopped; do
    if kill -0 "$pid" 2>/dev/null; then alive="$alive $pid"; fi
  done
  [ -z "$alive" ] && break
  i=$((i + 1))
  sleep 0.5
done
for pid in $alive; do
  echo "进程 $pid 10 秒没有退出，强制结束" >&2
  kill -9 "$pid" 2>/dev/null || true
done
echo "down"
