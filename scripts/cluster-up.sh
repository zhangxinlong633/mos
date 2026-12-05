#!/bin/sh
# 系统管理员用来启动集群。已经在跑就直接看现状。
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
if ! sh "$ROOT/scripts/up.sh" >/tmp/dos-up.out 2>&1; then
  if ! grep -q "已经在跑" /tmp/dos-up.out; then
    echo "集群没有启动起来。可以看 var/log 里的记录。" >&2
    cat /tmp/dos-up.out >&2
    exit 1
  fi
fi
exec bun "$ROOT/scripts/cluster-status.ts"
