#!/bin/sh
# 把 scripts/systemd/ 下的单元装到 /etc/systemd/system 并启用。
# 用法（在目标机器上以 root 执行）：sh scripts/systemd/install.sh
#
# mos-stack 托管本机四分部（记录库、s3dfs、stardust、组网），任何一个退出就整栈重拉。
# 旧的 mos-record 只拉记录库，和 mos-stack 抢同一个端口，装 mos-stack 时会停用它。
set -e
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"

if [ "$(id -u)" != "0" ]; then
  echo "需要 root：脚本要写 /etc/systemd/system" >&2
  exit 1
fi

units="mos-stack.service mos-gateway.service mos-web.service mos-alert.service mos-alert.timer mos-backup.service mos-backup.timer mos-retention.service mos-retention.timer"
for unit in $units; do
  src="$ROOT/scripts/systemd/$unit"
  [ -f "$src" ] || { echo "缺少 $src" >&2; exit 1; }
  install -m 644 "$src" "/etc/systemd/system/$unit"
  echo "installed $unit"
done

if systemctl list-unit-files mos-record.service >/dev/null 2>&1; then
  systemctl disable --now mos-record.service >/dev/null 2>&1 || true
  echo "已停用旧的 mos-record（由 mos-stack 接管）"
fi

systemctl daemon-reload
for unit in mos-stack.service mos-gateway.service mos-web.service mos-alert.timer mos-backup.timer mos-retention.timer; do
  systemctl enable "$unit" >/dev/null 2>&1 || true
done
echo "已 enable；启动：systemctl start mos-stack mos-gateway mos-web mos-alert.timer mos-backup.timer mos-retention.timer"
echo "上线前：bun scripts/mos-preflight.ts --prod"
