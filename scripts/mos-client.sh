#!/bin/sh
# 只起 Bun API 网关。完整控制台用 scripts/mos-cockpit.sh（网关 + Next）。
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
export MOS_ROOT="$ROOT"
exec bun "$ROOT/apps/gateway/src/main.ts"
