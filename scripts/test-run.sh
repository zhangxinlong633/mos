#!/bin/sh
# 整体跑一遍：四个组件按同一份配置起来，提交一条任务，再关掉。
set -e
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
set -a
# shellcheck disable=SC1091
. "$ROOT/config/system.env"
set +a

if [ ! -d deps/s3dfs/node_modules ] || [ ! -d deps/stardust/node_modules ]; then
  echo "还没有安装。先执行 scripts/install.sh" >&2
  exit 1
fi

"$ROOT/scripts/down.sh" >/dev/null
"$ROOT/scripts/up.sh"
cleanup() { "$ROOT/scripts/down.sh" >/dev/null 2>&1 || true; }
trap cleanup EXIT

i=0
while [ "$i" -lt 30 ]; do
  if curl -fsS -H "authorization: Bearer $STARDUST_TOKEN" "http://127.0.0.1:$STARDUST_API_PORT/health" >/dev/null 2>&1; then
    break
  fi
  i=$((i + 1))
  sleep 1
done
if [ "$i" -eq 30 ]; then
  echo "等不到 stardust" >&2
  tail -n 40 "$ROOT/var/log/stardust-api.log" >&2 || true
  tail -n 40 "$ROOT/var/log/stardust-worker.log" >&2 || true
  exit 1
fi

key="run-$$"
body="$(curl -fsS -X POST "http://127.0.0.1:$STARDUST_API_PORT/v1/jobs" \
  -H 'content-type: application/json' \
  -H "authorization: Bearer $STARDUST_TOKEN" \
  -d "{\"shell\":\"echo ok\",\"idempotencyKey\":\"$key\",\"namespace\":\"$MOS_NAMESPACE\"}")"
echo "$body"
id="$(printf '%s' "$body" | bun -e 'const j = JSON.parse(await Bun.stdin.text()); console.log(j.job.id)')"

i=0
status=""
while [ "$i" -lt 30 ]; do
  job="$(curl -fsS -H "authorization: Bearer $STARDUST_TOKEN" "http://127.0.0.1:$STARDUST_API_PORT/v1/jobs/$id")"
  status="$(printf '%s' "$job" | bun -e 'const j = JSON.parse(await Bun.stdin.text()); console.log(j.job.status)')"
  echo "job $id $status"
  if [ "$status" = "succeeded" ]; then
    break
  fi
  if [ "$status" = "failed" ] || [ "$status" = "rejected" ]; then
    echo "$job" >&2
    tail -n 40 "$ROOT/var/log/stardust-worker.log" >&2 || true
    exit 1
  fi
  i=$((i + 1))
  sleep 1
done
if [ "$status" != "succeeded" ]; then
  echo "任务没有跑完: $status" >&2
  tail -n 40 "$ROOT/var/log/stardust-worker.log" >&2 || true
  exit 1
fi

echo "test-run ok"
