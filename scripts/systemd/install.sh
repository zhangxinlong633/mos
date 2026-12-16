#!/bin/sh
# 把 scripts/systemd/ 下的单元装到 /etc/systemd/system 并启用。
# 用法（在目标机器上以 root 执行）：sh scripts/systemd/install.sh
set -e
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"

if [ "$(id -u)" != "0" ]; then
  echo "需要 root：脚本要写 /etc/systemd/system" >&2
  exit 1
fi

for unit in mos-record mos-gateway mos-web; do
  src="$ROOT/scripts/systemd/$unit.service"
  [ -f "$src" ] || { echo "缺少 $src" >&2; exit 1; }
  install -m 644 "$src" "/etc/systemd/system/$unit.service"
  echo "installed $unit"
done

systemctl daemon-reload
for unit in mos-record mos-gateway mos-web; do
  systemctl enable "$unit" >/dev/null 2>&1 || true
done
echo "已 enable；用 systemctl start mos-record mos-gateway mos-web 启动"
