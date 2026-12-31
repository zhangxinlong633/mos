#!/bin/sh
# 一键将本地最新 Matrix-OS（含 stardust 沙箱与 worker 修复、归档定时器、权限收紧、Web 构建）滚动发布到三节点集群并执行 --prod 验收。
# 用法：sh scripts/mos-cluster-sync.sh [ip1 ip2 ip3]
set -e

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
NODES="${*:-10.0.181.190 10.0.181.191 10.0.181.192}"
FIRST_NODE="$(echo "$NODES" | awk '{print $1}')"

for ip in $NODES; do
  echo "================ Sync & Hardening $ip ================"
  rsync -az --delete --exclude '*.test.ts' "$ROOT/src/" "root@$ip:/home/bruce/matrix-os/src/"
  rsync -az "$ROOT/scripts/" "root@$ip:/home/bruce/matrix-os/scripts/"
  rsync -az "$ROOT/apps/web/next.config.ts" "root@$ip:/home/bruce/matrix-os/apps/web/next.config.ts"
  rsync -az --delete "$ROOT/apps/web/src/" "root@$ip:/home/bruce/matrix-os/apps/web/src/"
  rsync -az \
    "$ROOT/deps/stardust/packages/core/src/isolate/sandbox.ts" \
    "$ROOT/deps/stardust/packages/core/src/isolate/cgroup.ts" \
    "$ROOT/deps/stardust/packages/core/src/isolate/process.ts" \
    "root@$ip:/home/bruce/stardust/packages/core/src/isolate/"
  rsync -az \
    "$ROOT/deps/stardust/packages/core/src/worker/loop.ts" \
    "root@$ip:/home/bruce/stardust/packages/core/src/worker/loop.ts"
  rsync -az \
    "$ROOT/deps/stardust/packages/core/src/coord/node-auth.ts" \
    "root@$ip:/home/bruce/stardust/packages/core/src/coord/node-auth.ts"

  ssh -o ConnectTimeout=8 "root@$ip" '
    set -e
    chown -R bruce:bruce /home/bruce/matrix-os/src /home/bruce/matrix-os/scripts /home/bruce/matrix-os/apps/web/src /home/bruce/matrix-os/apps/web/next.config.ts /home/bruce/stardust/packages/core/src

    # 收紧密钥与本地配置文件权限为 0600
    chmod 600 /home/bruce/matrix-os/config/system.local.env 2>/dev/null || true
    chmod 600 /home/bruce/matrix-os/var/node/tls.key 2>/dev/null || true
    chmod 600 /home/bruce/stardust-data/stardust.env 2>/dev/null || true

    # 重建 Web 生产产物
    su - bruce -c "cd /home/bruce/matrix-os/apps/web && PATH=/usr/local/bin:/usr/bin:/bin /usr/local/bin/bun run build"

    # 重启服务
    systemctl restart stardust-worker mos-gateway mos-web
    if [ -f /etc/systemd/system/stardust-api.service ]; then
      systemctl restart stardust-api
    fi
    sleep 1
    systemctl is-active mos-record mos-gateway mos-web mos-nginx stardust-worker
  '
done

echo "================ Install mos-retention.timer on $FIRST_NODE ================"
ssh -o ConnectTimeout=8 "root@$FIRST_NODE" '
  set -e
  install -m 644 /home/bruce/matrix-os/scripts/systemd/mos-retention.service /etc/systemd/system/mos-retention.service
  install -m 644 /home/bruce/matrix-os/scripts/systemd/mos-retention.timer /etc/systemd/system/mos-retention.timer
  systemctl daemon-reload
  systemctl enable --now mos-retention.timer
  systemctl is-active mos-retention.timer
'

echo "================ Run --prod E2E across cluster ================"
for ip in $NODES; do
  if [ "$ip" = "$FIRST_NODE" ]; then
    ssh -o ConnectTimeout=8 "root@$ip" 'su - bruce -c "cd /home/bruce/matrix-os && PATH=/usr/local/bin:/usr/bin:/bin /usr/local/bin/bun scripts/mos-e2e-verify.ts --prod"'
  else
    ssh -o ConnectTimeout=8 "root@$ip" 'su - bruce -c "cd /home/bruce/matrix-os && PATH=/usr/local/bin:/usr/bin:/bin /usr/local/bin/bun scripts/mos-e2e-verify.ts --prod --skip-task"'
  fi
done
