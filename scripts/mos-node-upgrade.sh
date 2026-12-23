#!/bin/sh
# 本机升级或回滚一台节点（滚动升级里“升级”和“回滚”两步的实际动作）。
# 用法：
#   sh scripts/mos-node-upgrade.sh upgrade <git 引用> [--no-fetch] [--skip-install]
#   sh scripts/mos-node-upgrade.sh rollback
#
# upgrade：记下当前提交到 var/rollout/prev，切到目标引用并更新子模块，跑 install.sh，再重启本机四分部。
# rollback：切回 var/rollout/prev 记下的提交，同样安装并重启。
# 重启：有 mos-stack 托管（var/run/stack.pid 活着）时只 down，托管进程退出后由 systemd 用新代码重拉；
#       没有托管时直接 down + up。最后等 stardust 健康才返回。
# 有未提交的改动时拒绝，免得覆盖现场修改。
set -eu
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
mkdir -p "$ROOT/var/rollout" "$ROOT/var/log"

action="${1:-}"
[ -n "$action" ] || { echo "用法：mos-node-upgrade.sh upgrade <引用> | rollback" >&2; exit 2; }
shift
ref=""
fetch=1
install=1
if [ "$action" = upgrade ]; then
  ref="${1:-}"
  [ -n "$ref" ] || { echo "upgrade 需要目标引用" >&2; exit 2; }
  shift
fi
for arg in "$@"; do
  case "$arg" in
    --no-fetch) fetch=0 ;;
    --skip-install) install=0 ;;
    *) echo "不认识的参数 $arg" >&2; exit 2 ;;
  esac
done

case "$ref" in
  *[!A-Za-z0-9._/-]*) echo "引用只能含字母、数字和 ._/-：$ref" >&2; exit 2 ;;
esac

# 子模块里 install 产生的构建物不算改动；子模块指向的提交变了才算。
if ! git diff --quiet --ignore-submodules=dirty HEAD -- 2>/dev/null; then
  echo "工作区有未提交的改动，拒绝升级（先提交或还原）" >&2
  exit 3
fi

current="$(git rev-parse HEAD)"
case "$action" in
  upgrade)
    # 先记下升级前的提交：后面任何一步失败，回滚都回到这里，不会回到更早的一次。
    printf '%s\n' "$current" >"$ROOT/var/rollout/prev"
    if [ "$fetch" -eq 1 ]; then
      git fetch --tags origin
    fi
    target="$(git rev-parse --verify "$ref^{commit}" 2>/dev/null || git rev-parse --verify "origin/$ref^{commit}")"
    ;;
  rollback)
    [ -f "$ROOT/var/rollout/prev" ] || { echo "没有可回滚的上一版（var/rollout/prev 不存在）" >&2; exit 4; }
    target="$(cat "$ROOT/var/rollout/prev")"
    ;;
  *)
    echo "动作只能是 upgrade 或 rollback" >&2
    exit 2
    ;;
esac

echo "$action: $current -> $target"
git checkout --quiet --detach "$target"
git submodule update --init --recursive
if [ "$install" -eq 1 ]; then
  sh "$ROOT/scripts/install.sh"
fi
printf '%s %s %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$action" "$target" >>"$ROOT/var/rollout/history"

# shellcheck disable=SC1091
set -a; . "$ROOT/config/system.env"; [ -f "$ROOT/config/system.local.env" ] && . "$ROOT/config/system.local.env"; set +a

supervised=0
if [ -f "$ROOT/var/run/stack.pid" ] && kill -0 "$(cat "$ROOT/var/run/stack.pid")" 2>/dev/null; then
  supervised=1
fi

if [ "$supervised" -eq 1 ]; then
  echo "由 mos-stack 托管：down 后等 systemd 用新代码重拉"
  sh "$ROOT/scripts/down.sh"
else
  sh "$ROOT/scripts/down.sh"
  sh "$ROOT/scripts/up.sh"
fi

# 等本机四分部重新就绪：up.pid 出现且 stardust 健康。
i=0
while [ "$i" -lt 240 ]; do
  if [ -f "$ROOT/var/run/up.pid" ] && bun "$ROOT/scripts/mos-node-upgrade-probe.ts" >/dev/null 2>&1; then
    echo "$action 完成，当前 $(git rev-parse --short HEAD)"
    exit 0
  fi
  i=$((i + 1))
  sleep 1
done
echo "$action 之后 240 秒内本机没有就绪" >&2
exit 5
