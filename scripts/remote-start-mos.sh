#!/bin/bash
set -e
NODE="${1:?node id e.g. node2}"
ROOT=/home/bruce/matrix-os
export PATH=/usr/local/bin:$PATH
set -a
# shellcheck disable=SC1091
. "$ROOT/config/system.env"
if [ -f "$ROOT/config/system.local.env" ]; then
  # shellcheck disable=SC1091
  . "$ROOT/config/system.local.env"
fi
set +a

pkill -f "$ROOT/deps/dleveldb/packages/dleveldb/src/cli" 2>/dev/null || true
pkill -f "$ROOT/apps/gateway/src/main.ts" 2>/dev/null || true
sleep 0.4

rm -rf "$ROOT/var/record"
mkdir -p "$ROOT/var/record" "$ROOT/var/log" "$ROOT/var/run"
chown -R bruce:bruce "$ROOT/var"

runuser -u bruce -- env PATH=/usr/local/bin:$PATH \
  DLEVELDB_PORT=9820 \
  DLEVELDB_DATA_DIR=$ROOT/var/record \
  DLEVELDB_NODE_ID=mos-$NODE \
  DLEVELDB_ADVERTISE_ADDR=0.0.0.0:9820 \
  DLEVELDB_PEERS= \
  DLEVELDB_REPLICAS=1 \
  DLEVELDB_VNODES=1 \
  DLEVELDB_SYNC=1 \
  bash -c "nohup bun $ROOT/deps/dleveldb/packages/dleveldb/src/cli.ts >>$ROOT/var/log/mos-record.log 2>&1 & echo \$! > $ROOT/var/run/mos-record.pid"

for i in $(seq 1 30); do
  if curl -fsS http://127.0.0.1:9820/_dleveldb/chord/ping >/dev/null 2>&1; then
    echo "record ok"
    break
  fi
  sleep 0.3
done
curl -fsS http://127.0.0.1:9820/_dleveldb/chord/ping; echo

runuser -u bruce -- env PATH=/usr/local/bin:$PATH \
  MOS_ROOT=$ROOT CLIENT_PORT=9780 WEB_PORT=3000 \
  GATEWAY_ORIGIN=http://127.0.0.1:9780 \
  NODE_TLS_REJECT_UNAUTHORIZED=0 \
  bash -c "cd $ROOT && nohup bun apps/gateway/src/main.ts >>$ROOT/var/log/mos-gateway.log 2>&1 & echo \$! > $ROOT/var/run/mos-gateway.pid"

sleep 1
curl -m 2 -fsS http://127.0.0.1:9780/ | head -c 200; echo

if ! ss -lntp | grep -q ':3000 '; then
  runuser -u bruce -- env PATH=/usr/local/bin:$PATH GATEWAY_ORIGIN=http://127.0.0.1:9780 \
    bash -c "cd $ROOT/apps/web && nohup bun run dev -- --port 3000 --hostname 0.0.0.0 >>$ROOT/var/log/mos-web.log 2>&1 & echo \$! > $ROOT/var/run/mos-web.pid; disown || true"
fi

cat > /etc/nginx/mos-nginx.conf <<'NGINX'
worker_processes auto;
error_log /var/log/nginx/mos-error.log;
pid /run/nginx-mos.pid;
events { worker_connections 1024; }
http {
  include /etc/nginx/mime.types;
  map $http_upgrade $connection_upgrade {
    default upgrade;
    "" close;
  }
  server {
    listen 9443 ssl;
    listen [::]:9443 ssl;
    server_name _;
    ssl_certificate /home/bruce/stardust-data/tls/fullchain.crt;
    ssl_certificate_key /home/bruce/stardust-data/tls/server.key;
    client_max_body_size 64m;
    location /api/ {
      proxy_pass http://127.0.0.1:9780/api/;
      proxy_http_version 1.1;
      proxy_set_header Host $http_host;
      proxy_set_header X-Forwarded-Proto https;
      proxy_read_timeout 300s;
    }
    location /proxy/ {
      proxy_pass http://127.0.0.1:9780/proxy/;
      proxy_http_version 1.1;
      proxy_set_header Host $http_host;
      proxy_set_header X-Forwarded-Proto https;
      proxy_read_timeout 300s;
    }
    location / {
      proxy_pass http://127.0.0.1:3000/;
      proxy_http_version 1.1;
      proxy_set_header Host $http_host;
      proxy_set_header Upgrade $http_upgrade;
      proxy_set_header Connection $connection_upgrade;
      proxy_set_header X-Forwarded-Proto https;
    }
  }
}
NGINX

if [ -f /run/nginx-mos.pid ]; then
  kill "$(cat /run/nginx-mos.pid)" 2>/dev/null || true
  sleep 0.3
fi
nginx -c /etc/nginx/mos-nginx.conf -t
nginx -c /etc/nginx/mos-nginx.conf

for i in $(seq 1 40); do
  code=$(curl -sk -m 2 -o /dev/null -w "%{http_code}" https://127.0.0.1:9443/console || true)
  if [ "$code" = "200" ]; then
    echo "https_console 200"
    break
  fi
  sleep 1
done
ss -lntp | grep -E ':9443|:3000|:9780|:9820' || true
