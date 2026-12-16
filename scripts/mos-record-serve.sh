#!/bin/sh
# 记录库启动包装：把 Mos 的 MOS_* 变量映射成 dleveldb 的 DLEVELDB_*。
#
# systemd 的 Environment 不支持 shell 展开，直接写 DLEVELDB_* 会丢掉
# MOS_PEERS / MOS_RECORD_ADVERTISE / MOS_RECORD_NODE_ID 这些映射，
# 三节点集群会退化成三台互不相识的单机。这里按原 up 脚本的规则显式映射。
set -e
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT" || exit 1

set -a
# shellcheck disable=SC1091
. "$ROOT/config/system.env"
if [ -f "$ROOT/config/system.local.env" ]; then
  # shellcheck disable=SC1091
  . "$ROOT/config/system.local.env"
fi
set +a

RECORD_PORT="${RECORD_PORT:-9820}"
export DLEVELDB_PORT="$RECORD_PORT"
export DLEVELDB_DATA_DIR="$ROOT/${RECORD_DIR:-var/record}"
export DLEVELDB_NODE_ID="${MOS_RECORD_NODE_ID:-mos-record}"
export DLEVELDB_ADVERTISE_ADDR="${MOS_RECORD_ADVERTISE:-0.0.0.0:$RECORD_PORT}"
export DLEVELDB_PEERS="${MOS_PEERS:-}"
export DLEVELDB_REPLICAS="${MOS_RECORD_REPLICAS:-1}"
export DLEVELDB_VNODES="${MOS_RECORD_VNODES:-1}"
export DLEVELDB_SYNC=1

mkdir -p "$DLEVELDB_DATA_DIR" "$ROOT/var/log" "$ROOT/var/run"
exec bun "$ROOT/deps/dleveldb/packages/dleveldb/src/cli.ts"
