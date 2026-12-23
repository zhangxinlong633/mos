#!/bin/sh
# 前台托管本机四分部，给 systemd 用（scripts/systemd/mos-stack.service）。
# 1. 用 up.sh 按 config/system.env 拉起记录库、s3dfs、stardust 工人与 API（组网/TLS 时还有 mos-mesh）。
# 2. 每 5 秒看一次各进程。任何一个退出，整栈 down 掉并以非零退出，让 systemd 按 Restart=on-failure 重拉：
#    四分部有启动先后（s3dfs 健康后才起 stardust、join 在工人之前），整栈重拉比单个补起更不容易错序。
# 3. 收到 SIGTERM/SIGINT（systemctl stop）时执行 down.sh，以 0 退出。
set -u
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
INTERVAL="${MOS_STACK_CHECK_SEC:-5}"

stopping=0
stop() {
  stopping=1
  echo "mos-stack: 收到停止信号，执行 down"
  rm -f "$ROOT/var/run/stack.pid"
  sh "$ROOT/scripts/down.sh" || true
  exit 0
}
trap stop TERM INT

# 上次异常退出可能留下 pid 文件或端口占用；先收干净再拉起。
if [ -f "$ROOT/var/run/up.pid" ]; then
  sh "$ROOT/scripts/down.sh" >/dev/null 2>&1 || true
fi

if ! sh "$ROOT/scripts/up.sh"; then
  echo "mos-stack: up 失败" >&2
  exit 1
fi
echo $$ >"$ROOT/var/run/stack.pid"

names=""
for name in record s3dfs stardust-worker stardust-api mesh; do
  [ -f "$ROOT/var/run/$name.pid" ] && names="$names $name"
done
echo "mos-stack: 托管$names"

while [ "$stopping" -eq 0 ]; do
  for name in $names; do
    pidfile="$ROOT/var/run/$name.pid"
    pid="$(cat "$pidfile" 2>/dev/null || true)"
    if [ -z "$pid" ] || ! kill -0 "$pid" 2>/dev/null; then
      echo "mos-stack: $name（pid ${pid:-?}）已退出，整栈重拉" >&2
      tail -n 40 "$ROOT/var/log/$name.log" >&2 2>/dev/null || true
      sh "$ROOT/scripts/down.sh" >/dev/null 2>&1 || true
      rm -f "$ROOT/var/run/stack.pid"
      exit 1
    fi
  done
  # sleep 放后台再 wait，信号能立刻打断等待。
  sleep "$INTERVAL" &
  wait $! 2>/dev/null || true
done
