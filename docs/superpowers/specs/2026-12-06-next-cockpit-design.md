# Next 控制台 + Bun 网关

## 目标

Web 站与控制台一体、功能会持续变重。前台改 **Next.js（App Router）**，控制台 API 仍用 **Bun 网关**（由现 `client-serve` 演进），**不上 Nest**。运行时以 Bun 为主。

## 目录

```
apps/web/       # Next.js：对外页 + /console/*
apps/gateway/   # Bun：/api/*、产物代理、Neo、提交
packages/       # 预留 api-types / ui（首期可空）
```

## 边界

| 层 | 职责 |
| --- | --- |
| Next | UI、路由、未来登录页/文档站；开发时 rewrite `/api` → gateway |
| Gateway | 聚合四分部、上传、任务、artifacts、Neo；不托管业务真相 |
| 四分部 | dleveldb / s3dfs / stardust / neo 仍独立 |

## 首期交付

1. `apps/gateway` 可独立 `bun` 起在 `:9780`（行为对齐现网关）。
2. `apps/web` 控制台四页（总览/任务/作业/Neo）接同一套 API。
3. `sh scripts/mos-cockpit.sh` 同时起网关 + Next；`mos-client.sh` 只起网关。
4. 旧 `clients/mobile` 静态驾驶台已移除；UI 只留 Next。

## 非目标（首期）

- Nest.js
- 完整营销站内容
- 鉴权登录页
- 把 Chart / Neo 多模态全部重写为全新设计

## 验收

- `bun apps/gateway/...` + `bun --cwd apps/web dev` 后，浏览器打开控制台能值班、列表任务、点开 echo 结果见 `ok`。
