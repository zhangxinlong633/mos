#!/bin/sh
# 安装分布式去中心化的 OS，即安装分布式KVDB、分布式FS、分布式任务。Neo Agent 能编译则一并编上。
set -e
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

if ! command -v pnpm >/dev/null 2>&1; then
  echo "需要 pnpm 9+" >&2
  exit 1
fi
if ! command -v bun >/dev/null 2>&1; then
  echo "需要 bun 1.4+" >&2
  exit 1
fi

echo "== dleveldb =="
(cd deps/dleveldb && pnpm install)

echo "== s3dfs =="
(cd deps/s3dfs && pnpm install && pnpm build:engine && pnpm --filter dleveldb build && pnpm --filter @s3dfs/api exec tsc -p tsconfig.build.json --noCheck)

echo "== stardust =="
(cd deps/stardust && pnpm install && pnpm --filter @stardust/api exec tsc -p tsconfig.build.json --noCheck)

if command -v make >/dev/null 2>&1 && [ -f deps/neoagent/Makefile ]; then
  echo "== neoagent =="
  (cd deps/neoagent && make) || echo "neo 未编过，Wasm 里的 dos.neo 暂不可用。"
fi

echo "install ok"
