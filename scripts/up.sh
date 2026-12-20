#!/bin/sh
# 用 config/system.env 拉起分布式KVDB、分布式FS 和分布式任务。
# s3dfs 健康之后才启动 stardust，避免它退回进程内的临时存储。
set -e
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
set -a
# shellcheck disable=SC1091
. "$ROOT/config/system.env"
if [ -f "$ROOT/config/system.local.env" ]; then
  # shellcheck disable=SC1091
  . "$ROOT/config/system.local.env"
fi
set +a

# 节点编号或资源配置非法时，在拉起任何服务前退出。
STARDUST_WORKER_ID="$(bun "$ROOT/scripts/node-id.ts")"
export STARDUST_WORKER_ID
LAYOUT="$(bun "$ROOT/scripts/cluster-env.ts")"
eval "$LAYOUT"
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

# s3dfs 的健康检查在任何一个索引成员连不上时都是 503（丢失扫描看不全）。
# 拉起只要求本机能用：索引可读、布局满足；别的机器停着时照常拉起，把原因打出来。
wait_s3dfs() {
  url="http://127.0.0.1:$S3DFS_API_PORT/_s3dfs/health"
  i=0
  while [ "$i" -lt 60 ]; do
    body="$(curl -sS "$url" 2>/dev/null || true)"
    verdict="$(printf '%s' "$body" | python3 -c 'import json, sys
try:
    d = json.load(sys.stdin)
except Exception:
    sys.exit(0)
if d.get("ok"):
    print("ok")
elif d.get("indexOk") and (d.get("layout") or {}).get("ok", True) and not d.get("lost"):
    print("degraded " + "; ".join(d.get("reasons") or []))
' 2>/dev/null || true)"
    case "$verdict" in
      ok) return 0 ;;
      degraded*)
        echo "s3dfs 可用，但集群不完整：${verdict#degraded }" >&2
        return 0
        ;;
    esac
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

# 对端、广播地址、块节点和副本数由 scripts/cluster-env.ts 推出：
# 没有 MOS_CLUSTER 和 MOS_SEEDS 时是单机（兼容旧的 MOS_PEERS）；MOS_CLUSTER 按固定成员拉起本机这一份；
# MOS_SEEDS 从种子上的成员表推出对端，之后由 mos-mesh 跟着成员表改队列对端。
if [ "$MOS_MODE" = mesh ]; then
  echo "组网：成员表来自 $MOS_MESH_SOURCE，记录对端 ${MOS_REC_PEERS:-无}"
fi
bun -e "import { writeLayoutFile } from './deps/s3dfs/packages/control/src/layout.ts'; writeLayoutFile(process.argv[1]); writeLayoutFile(process.argv[2]);" \
  "$ROOT/$S3DFS_INDEX_DIR" "$ROOT/$S3DFS_BLOCK_DIR"

(
  export DLEVELDB_PORT="$RECORD_PORT"
  export DLEVELDB_DATA_DIR="$ROOT/$RECORD_DIR"
  export DLEVELDB_NODE_ID="$MOS_REC_NODE_ID"
  export DLEVELDB_ADVERTISE_ADDR="$MOS_REC_ADVERTISE"
  export DLEVELDB_PEERS="$MOS_REC_PEERS"
  export DLEVELDB_REPLICAS="$MOS_REC_REPLICAS"
  export DLEVELDB_VNODES=1
  export DLEVELDB_SYNC=1
  spawn "$ROOT" "$ROOT/var/log/record.log" bun "$ROOT/deps/dleveldb/packages/dleveldb/src/cli.ts"
) >"$ROOT/var/run/record.pid"

(
  export DLEVELDB_PORT="$S3DFS_INDEX_PORT"
  export DLEVELDB_DATA_DIR="$ROOT/$S3DFS_INDEX_DIR"
  export DLEVELDB_NODE_ID="$MOS_IDX_NODE_ID"
  export DLEVELDB_ADVERTISE_ADDR="$MOS_IDX_ADVERTISE"
  export DLEVELDB_PEERS="$MOS_IDX_PEERS"
  export DLEVELDB_REPLICAS="$MOS_IDX_REPLICAS"
  export DLEVELDB_VNODES=1
  export S3DFS_INDEX_URLS="$MOS_INDEX_URLS"
  export S3DFS_DATA_DIR="$ROOT/$S3DFS_BLOCK_DIR"
  export S3DFS_DATA_REPLICAS="$MOS_DATA_REPLICAS"
  export S3DFS_STRICT_LAYOUT="$MOS_STRICT_LAYOUT"
  export S3DFS_API_PORT="$S3DFS_API_PORT"
  export S3DFS_BLOCK_NODE_ID="$MOS_BLOCK_NODE_ID"
  export S3DFS_BLOCK_PORT="$S3DFS_BLOCK_PORT"
  export S3DFS_BLOCK_ADVERTISE="$MOS_BLOCK_ADVERTISE"
  export S3DFS_BLOCK_NODES="$MOS_BLOCK_NODES"
  spawn "$ROOT/deps/s3dfs" "$ROOT/var/log/s3dfs.log" bun apps/api/dist/main.js
) >"$ROOT/var/run/s3dfs.pid"

wait_http "http://$MOS_SELF_HOST:$RECORD_PORT/_dleveldb/chord/ping" || fail
wait_s3dfs || fail

# 登记进成员表。编号被另一台未退役的机器占着时，在领取任务之前退出。
bun "$ROOT/scripts/mos-member.ts" join || {
  "$ROOT/scripts/down.sh" >/dev/null 2>&1 || true
  exit 1
}
# 工人按成员表里的核定容量声明标签，不按本机探测值。
MOS_WORKER_LABELS="$(WASM="${WASM:-0}" bun "$ROOT/scripts/mos-member.ts" labels)" || fail

S3DFS_API_URL="http://127.0.0.1:$S3DFS_API_PORT"
QUEUE_PEERS="$MOS_QUEUE_PEER_LIST"
# 组网时队列对端写在文件里，stardust 每 5 秒重读；mos-mesh 跟着成员表改写它。
PEERS_FILE=""
if [ "$MOS_MODE" = mesh ]; then
  PEERS_FILE="$ROOT/var/run/queue-peers"
  printf '%s\n' "$QUEUE_PEERS" >"$PEERS_FILE"
  (
    export STARDUST_QUEUE_PEERS_FILE="$PEERS_FILE"
    export MOS_STRICT_LAYOUT="$MOS_STRICT_LAYOUT"
    spawn "$ROOT" "$ROOT/var/log/mesh.log" bun "$ROOT/scripts/mos-mesh.ts"
  ) >"$ROOT/var/run/mesh.pid"
fi
# 配了 MOS_NODE_CA 就开启节点认证：工人领取和心跳都要带凭证，密钥在 join 时生成。
NODE_KEY_FILE=""
if [ -n "${MOS_NODE_CA:-}" ]; then
  NODE_KEY_FILE="$ROOT/${MOS_NODE_KEY_FILE:-var/node/node.key}"
fi
# 队列只在 worker 进程里。api 用另一个节点名，把任务推到这台 worker。
(
  export S3DFS_API_URL="$S3DFS_API_URL"
  export STARDUST_TOKEN="$STARDUST_TOKEN"
  export STARDUST_REQUIRE_S3DFS=1
  export STARDUST_NODE_ID="$STARDUST_WORKER_ID"
  export STARDUST_WORKER_ID="$STARDUST_WORKER_ID"
  export STARDUST_QUEUE_PEERS="$QUEUE_PEERS"
  export STARDUST_QUEUE_PEERS_FILE="$PEERS_FILE"
  export STARDUST_QUEUE_LISTEN=1
  export STARDUST_QUEUE_HOST="$MOS_QUEUE_BIND"
  export STARDUST_QUEUE_PORT="$STARDUST_QUEUE_PORT"
  export STARDUST_LABELS="${STARDUST_LABELS:+$STARDUST_LABELS,}$MOS_WORKER_LABELS"
  export STARDUST_NODE_CA="${MOS_NODE_CA:-}"
  export STARDUST_NODE_KEY_FILE="$NODE_KEY_FILE"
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
  if curl -fsS "http://$MOS_QUEUE_BIND:$STARDUST_QUEUE_PORT/" >/dev/null 2>&1; then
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
  export STARDUST_NODE_CA="${MOS_NODE_CA:-}"
  export STARDUST_QUEUE_PEERS="$QUEUE_PEERS"
  export STARDUST_QUEUE_PEERS_FILE="$PEERS_FILE"
  spawn "$ROOT/deps/stardust" "$ROOT/var/log/stardust-api.log" bun apps/api/dist/main.js
) >"$ROOT/var/run/stardust-api.pid"
wait_http "http://127.0.0.1:$STARDUST_API_PORT/health" || {
  echo "---- stardust api ----" >&2
  tail -n 40 "$ROOT/var/log/stardust-api.log" >&2 || true
  fail
}
worker_alive || worker_gone
bun "$ROOT/scripts/mos-member.ts" credential || fail

echo $$ >"$ROOT/var/run/up.pid"
echo "up  $MOS_MODE $STARDUST_WORKER_ID@$MOS_SELF_HOST  record :$RECORD_PORT  s3dfs :$S3DFS_API_PORT  stardust :$STARDUST_API_PORT"
