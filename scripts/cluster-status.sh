#!/bin/sh
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
exec bun "$ROOT/scripts/cluster-status.ts" "$@"
