#!/bin/sh
# 用 config/system.env 拉起分布式KVDB、分布式FS 和分布式任务。
# s3dfs 健康之后才启动 stardust，避免它退回进程内的临时存储。
set -e
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
set -a
# shellcheck disable=SC1091
. "$ROOT/config/system.env"
set +a

# 节点编号或资源配置非法时，在拉起任何服务前退出。
STARDUST_WORKER_ID="$(bun "$ROOT/scripts/node-id.ts")"
export STARDUST_WORKER_ID
MOS_WORKER_LABELS="$(WASM="${WASM:-0}" bun "$ROOT/scripts/worker-labels.ts")"

mkdir -p "$ROOT/var/log" "$ROOT/$RECORD_DIR" "$ROOT/$S3DFS_INDEX_DIR" "$ROOT/$S3DFS_BLOCK_DIR" "$ROOT/var/run"
if [ -f "$ROOT/var/run/up.pid" ]; then
  busy=0
  for port in "$RECORD_PORT" "$S3DFS_API_PORT" "$STARDUST_API_PORT"; do
    if lsof -nP -tiTCP:"$port" -sTCP:LISTEN >/dev/null 2>&1; then
      busy=1
    fi
  done
  if [ "$busy" -eq 1 ]; then
    echo "已经在跑。先执行 scripts/down.sh" >&2
    exit 1
  fi
  rm -f "$ROOT/var/run/"*.pid
fi

wait_http() {
  url="$1"
  i=0
  while [ "$i" -lt 60 ]; do
    if curl -fsS "$url" >/dev/null 2>&1; then
      return 0
    fi
    i=$((i + 1))
    sleep 1
  done
  echo "等不到 $url" >&2
  return 1
}

# 脱离当前终端的进程组，避免启动命令结束后服务被一起关掉。
spawn() {
  dir="$1"
  log="$2"
  shift 2
  python3 -c 'import os, subprocess, sys
os.chdir(sys.argv[1])
out = open(sys.argv[2], "ab")
proc = subprocess.Popen(sys.argv[3:], stdout=out, stderr=subprocess.STDOUT, start_new_session=True)
print(proc.pid)
' "$dir" "$log" "$@"
}

fail() {
  echo "---- record ----" >&2
  tail -n 40 "$ROOT/var/log/record.log" >&2 || true
  echo "---- s3dfs ----" >&2
  tail -n 40 "$ROOT/var/log/s3dfs.log" >&2 || true
  "$ROOT/scripts/down.sh" >/dev/null 2>&1 || true
  exit 1
}

# 单机副本数为 1。MOS_PEERS 写出多于一台时，记录按多数确认，文件按副本分布。
MOS_REPLICAS=1
if [ -n "$MOS_PEERS" ]; then
  MOS_REPLICAS=3
fi

bun -e "import { writeLayoutFile } from './deps/s3dfs/packages/control/src/layout.ts'; writeLayoutFile(process.argv[1]); writeLayoutFile(process.argv[2]);" \
  "$ROOT/$S3DFS_INDEX_DIR" "$ROOT/$S3DFS_BLOCK_DIR"

(
  export DLEVELDB_PORT="$RECORD_PORT"
  export DLEVELDB_DATA_DIR="$ROOT/$RECORD_DIR"
  export DLEVELDB_NODE_ID=node-1
  export DLEVELDB_ADVERTISE_ADDR="127.0.0.1:$RECORD_PORT"
  export DLEVELDB_PEERS="$MOS_PEERS"
  export DLEVELDB_REPLICAS="$MOS_REPLICAS"
  export DLEVELDB_VNODES=1
  export DLEVELDB_SYNC=1
  spawn "$ROOT" "$ROOT/var/log/record.log" bun "$ROOT/deps/dleveldb/packages/dleveldb/src/cli.ts"
) >"$ROOT/var/run/record.pid"

(
  export DLEVELDB_PORT="$S3DFS_INDEX_PORT"
  export DLEVELDB_DATA_DIR="$ROOT/$S3DFS_INDEX_DIR"
  export DLEVELDB_NODE_ID=index1
  export DLEVELDB_ADVERTISE_ADDR="127.0.0.1:$S3DFS_INDEX_PORT"
  export DLEVELDB_REPLICAS=1
  export DLEVELDB_VNODES=1
  export S3DFS_DATA_DIR="$ROOT/$S3DFS_BLOCK_DIR"
  export S3DFS_DATA_REPLICAS="${MOS_REPLICAS:-1}"
  export S3DFS_STRICT_LAYOUT=0
  export S3DFS_API_PORT="$S3DFS_API_PORT"
  export S3DFS_BLOCK_NODE_ID=block1
  export S3DFS_BLOCK_PORT="$S3DFS_BLOCK_PORT"
  export S3DFS_BLOCK_ADVERTISE="127.0.0.1:$S3DFS_BLOCK_PORT"
  export S3DFS_BLOCK_NODES="block1=127.0.0.1:$S3DFS_BLOCK_PORT"
  spawn "$ROOT/deps/s3dfs" "$ROOT/var/log/s3dfs.log" bun apps/api/dist/main.js
) >"$ROOT/var/run/s3dfs.pid"

wait_http "http://127.0.0.1:$RECORD_PORT/_dleveldb/chord/ping" || fail
wait_http "http://127.0.0.1:$S3DFS_API_PORT/_s3dfs/health" || fail

S3DFS_API_URL="http://127.0.0.1:$S3DFS_API_PORT"
LOCAL_QUEUE_PEER="$STARDUST_WORKER_ID=${MOS_QUEUE_ADVERTISE:-http://127.0.0.1:$STARDUST_QUEUE_PORT}"
QUEUE_PEERS="$LOCAL_QUEUE_PEER${MOS_QUEUE_PEERS:+,$MOS_QUEUE_PEERS}"
# 队列只在 worker 进程里。api 用另一个节点名，把任务推到这台 worker。
(
  export S3DFS_API_URL="$S3DFS_API_URL"
  export STARDUST_TOKEN="$STARDUST_TOKEN"
  export STARDUST_REQUIRE_S3DFS=1
  export STARDUST_NODE_ID="$STARDUST_WORKER_ID"
  export STARDUST_WORKER_ID="$STARDUST_WORKER_ID"
  export STARDUST_QUEUE_PEERS="$QUEUE_PEERS"
  export STARDUST_QUEUE_LISTEN=1
  export STARDUST_QUEUE_HOST="${STARDUST_QUEUE_HOST:-127.0.0.1}"
  export STARDUST_QUEUE_PORT="$STARDUST_QUEUE_PORT"
  export STARDUST_LABELS="${STARDUST_LABELS:+$STARDUST_LABELS,}$MOS_WORKER_LABELS"
  spawn "$ROOT/deps/stardust" "$ROOT/var/log/stardust-worker.log" bun apps/worker/src/main.ts
) >"$ROOT/var/run/stardust-worker.pid"
worker_alive() {
  kill -0 "$(cat "$ROOT/var/run/stardust-worker.pid")" 2>/dev/null
}
worker_gone() {
  echo "worker 启动后退出了（工人编号被占用时也会这样，见下方日志）" >&2
  tail -n 40 "$ROOT/var/log/stardust-worker.log" >&2 || true
  fail
}
i=0
while [ "$i" -lt 30 ]; do
  worker_alive || worker_gone
  if curl -fsS "http://127.0.0.1:$STARDUST_QUEUE_PORT/" >/dev/null 2>&1; then
    break
  fi
  if lsof -nP -tiTCP:"$STARDUST_QUEUE_PORT" -sTCP:LISTEN >/dev/null 2>&1; then
    break
  fi
  i=$((i + 1))
  sleep 1
done
if [ "$i" -eq 30 ]; then
  echo "worker 的队列没有起来" >&2
  tail -n 40 "$ROOT/var/log/stardust-worker.log" >&2 || true
  fail
fi

(
  export S3DFS_API_URL="$S3DFS_API_URL"
  export STARDUST_API_PORT="$STARDUST_API_PORT"
  export STARDUST_TOKEN="$STARDUST_TOKEN"
  export STARDUST_REQUIRE_S3DFS=1
  export STARDUST_NODE_ID=dos-api
  export STARDUST_QUEUE_PEERS="$QUEUE_PEERS"
  spawn "$ROOT/deps/stardust" "$ROOT/var/log/stardust-api.log" bun apps/api/dist/main.js
) >"$ROOT/var/run/stardust-api.pid"
wait_http "http://127.0.0.1:$STARDUST_API_PORT/health" || {
  echo "---- stardust api ----" >&2
  tail -n 40 "$ROOT/var/log/stardust-api.log" >&2 || true
  fail
}
worker_alive || worker_gone

echo $$ >"$ROOT/var/run/up.pid"
echo "up  record :$RECORD_PORT  s3dfs :$S3DFS_API_PORT  stardust :$STARDUST_API_PORT"
