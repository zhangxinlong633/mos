#!/bin/sh
# 同时起 Bun 网关（API :9780）与 Next 控制台（:3000）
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

if ! command -v bun >/dev/null 2>&1; then
  echo "需要 bun" >&2
  exit 1
fi

cleanup() {
  kill "$GW_PID" "$WEB_PID" 2>/dev/null || true
}
trap cleanup INT TERM EXIT

CLIENT_PORT="${CLIENT_PORT:-9780}"
WEB_PORT="${WEB_PORT:-3000}"
export CLIENT_PORT MOS_ROOT="$ROOT"
SCHEME=http
if [ "${MOS_TLS:-0}" = 1 ]; then
  SCHEME=https
  # Next 反代到 HTTPS 网关时要信任集群 CA。
  export NODE_EXTRA_CA_CERTS="${NODE_EXTRA_CA_CERTS:-$ROOT/var/node/ca.crt}"
fi
export GATEWAY_ORIGIN="${GATEWAY_ORIGIN:-${SCHEME}://127.0.0.1:${CLIENT_PORT}}"

bun "$ROOT/apps/gateway/src/main.ts" &
GW_PID=$!

# 等网关起来再起 Next
i=0
while [ "$i" -lt 50 ]; do
  if [ "$SCHEME" = https ]; then
    bun "$ROOT/scripts/mos-tls.ts" probe "https://127.0.0.1:${CLIENT_PORT}/api/status" >/dev/null 2>&1 && break
  elif curl -fsS "http://127.0.0.1:${CLIENT_PORT}/api/status" >/dev/null 2>&1; then
    break
  fi
  i=$((i + 1))
  sleep 0.1
done

(
  cd "$ROOT/apps/web" || exit 1
  bun run dev -- --port "$WEB_PORT" --hostname 0.0.0.0
) &
WEB_PID=$!

echo "网关  ${SCHEME}://127.0.0.1:${CLIENT_PORT}/"
echo "控制台 http://127.0.0.1:${WEB_PORT}/console"
wait
