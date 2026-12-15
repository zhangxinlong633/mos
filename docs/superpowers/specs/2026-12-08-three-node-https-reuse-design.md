# 三机复用现网 + 入口 HTTPS

## 目标

在 `10.0.181.190/191/192` 对称挂上 Mos 控制台与网关；浏览器走 HTTPS；**不**替换已在跑的 s3dfs / stardust / dleveldb 现网。

## 现状（部署时）

- 三机已有 s3dfs / stardust worker；190 另有 stardust API（本机 `19740`）与 nginx TLS（443/9740/9741）。
- 默认 `up.sh` 端口与现网冲突；`lost` 对象很多，属现网健康问题，本设计不在此修复。

## 方案

1. 每台安装 `/home/bruce/matrix-os`，只拉起 **Mos record `:9820` + gateway `:9780` + Next `:3000`**。
2. `config/system.env` 指向现网：`S3DFS_API_URL`、`STARDUST_API_URL`（190 用本机 `http://127.0.0.1:19740`；191/192 用 `https://10.0.181.190:9740`）。
3. 每台独立 nginx（`/etc/nginx/mos-nginx.conf`）监听 **`9443` ssl**，证书复用 `stardust-data/tls/`；反代 `/`→3000、`/api|/proxy`→9780。
4. 客户端支持 `*_API_URL` / host 覆盖（`src/client.ts`）；`loadSystemEnv` 允许进程环境覆盖 `MOS_/RECORD_/S3DFS_/STARDUST_`。

## 验收

- `https://10.0.181.190:9443/console`（及 191、192）返回 200（自签证书需浏览器信任或继续）。
- 网关根路径 `http://127.0.0.1:9780/` 返回 JSON。

## 非目标

- 不在此轮把四分部进程本身改成 TLS。
- 不清理现网 `lost` 对象、不重装 stardust。
