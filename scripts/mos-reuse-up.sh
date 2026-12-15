#!/bin/sh
# 复用本机已有 s3dfs/stardust，只拉起 Mos 记录库 + 控制台网关（不跑 up.sh 全套）。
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

mkdir -p "$ROOT/var/log" "$ROOT/var/run" "$ROOT/${RECORD_DIR:-var/record}"
RECORD_URL="${RECORD_URL:-http://127.0.0.1:${RECORD_PORT:-9820}}"
export RECORD_URL

if [ -f "$ROOT/var/run/mos-record.pid" ]; then
  old=$(cat "$ROOT/var/run/mos-record.pid" 2>/dev/null || true)
  if [ -n "$old" ] && kill -0 "$old" 2>/dev/null; then
    echo "record 已在跑 pid=$old"
  else
    rm -f "$ROOT/var/run/mos-record.pid"
  fi
fi

if ! curl -fsS "$RECORD_URL/_dleveldb/chord/ping" >/dev/null 2>&1; then
  export DLEVELDB_PORT="${RECORD_PORT:-9820}"
  export DLEVELDB_DATA_DIR="$ROOT/${RECORD_DIR:-var/record}"
  export DLEVELDB_NODE_ID="${MOS_RECORD_NODE_ID:-mos-record}"
  export DLEVELDB_ADVERTISE_ADDR="${MOS_RECORD_ADVERTISE:-127.0.0.1:${RECORD_PORT:-9820}}"
  export DLEVELDB_PEERS="${MOS_PEERS:-}"
  export DLEVELDB_REPLICAS="${MOS_RECORD_REPLICAS:-1}"
  export DLEVELDB_VNODES=1
  export DLEVELDB_SYNC=1
  nohup bun "$ROOT/deps/dleveldb/packages/dleveldb/src/cli.ts" \
    >>"$ROOT/var/log/mos-record.log" 2>&1 &
  echo $! >"$ROOT/var/run/mos-record.pid"
  i=0
  while [ "$i" -lt 40 ]; do
    if curl -fsS "$RECORD_URL/_dleveldb/chord/ping" >/dev/null 2>&1; then
      break
    fi
    i=$((i + 1))
    sleep 0.25
  done
  if [ "$i" -eq 40 ]; then
    echo "record 没起来，见 var/log/mos-record.log" >&2
    exit 1
  fi
  echo "record :${RECORD_PORT:-9820}"
else
  echo "record 已可连 :${RECORD_PORT:-9820}"
fi

CLIENT_PORT="${CLIENT_PORT:-9780}"
WEB_PORT="${WEB_PORT:-3000}"
export CLIENT_PORT WEB_PORT MOS_ROOT="$ROOT"
export GATEWAY_ORIGIN="${GATEWAY_ORIGIN:-http://127.0.0.1:${CLIENT_PORT}}"
# 内网自签 CA 时允许网关访问 https://…:9740
export NODE_TLS_REJECT_UNAUTHORIZED="${NODE_TLS_REJECT_UNAUTHORIZED:-0}"

if [ -f "$ROOT/var/run/mos-gateway.pid" ]; then
  kill "$(cat "$ROOT/var/run/mos-gateway.pid")" 2>/dev/null || true
  rm -f "$ROOT/var/run/mos-gateway.pid"
fi
if [ -f "$ROOT/var/run/mos-web.pid" ]; then
  kill "$(cat "$ROOT/var/run/mos-web.pid")" 2>/dev/null || true
  rm -f "$ROOT/var/run/mos-web.pid"
fi

nohup bun "$ROOT/apps/gateway/src/main.ts" >>"$ROOT/var/log/mos-gateway.log" 2>&1 &
echo $! >"$ROOT/var/run/mos-gateway.pid"

i=0
while [ "$i" -lt 50 ]; do
  if curl -fsS "http://127.0.0.1:${CLIENT_PORT}/api/status" >/dev/null 2>&1; then
    break
  fi
  i=$((i + 1))
  sleep 0.15
done

(
  cd "$ROOT/apps/web" || exit 1
  nohup bun run dev -- --port "$WEB_PORT" --hostname 0.0.0.0 >>"$ROOT/var/log/mos-web.log" 2>&1 &
  echo $! >"$ROOT/var/run/mos-web.pid"
)

echo "gateway http://127.0.0.1:${CLIENT_PORT}/"
echo "console http://127.0.0.1:${WEB_PORT}/console"
