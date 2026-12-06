# Next 控制台迁移 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 用 Next.js 承载 Web/控制台 UI，用 Bun 网关继续提供 `/api`，仓库形成 `apps/web` + `apps/gateway`。

**Architecture:** Gateway 从 `scripts/client-serve.ts` 迁到 `apps/gateway`（路径指回仓库根）。Web 用 App Router，`/console` 下迁现驾驶台逻辑；`next.config` rewrite `/api` 与 `/proxy` 到 `CLIENT_PORT`（默认 9780）。

**Tech Stack:** Bun 1.4+、Next.js 15（App Router）、TypeScript、现有 `app.css` / Chart.js vendor。

---

### Task 1: 仓库工作区与 Gateway

- [x] 根 `package.json` workspaces：`apps/*`
- [x] `apps/gateway/package.json` + `src/main.ts`（调用/迁入现网关逻辑，root 解析为 `../../..` 或 `../..`）
- [x] `scripts/mos-client.sh` 改为起 gateway（保持端口 9780）
- [x] `scripts/mos-cockpit.sh` 同时起网关 + Next

### Task 2: Next 应用壳

- [x] `bunx create-next-app` → `apps/web`（TS、App Router、无 Tailwind 先用全局 CSS）
- [x] `rewrites`：`/api/:path*`、`/proxy/:path*` → gateway
- [x] `/` 简单落地；`/console` 布局 + 底栏

### Task 3: 迁驾驶台

- [x] 迁 `app.css`、`vendor/chart.umd.min.js`
- [x] 将 `clients/mobile/app.ts` 拆/迁为 console client 模块
- [x] 四页可切换并调 API

### Task 4: 文档与兼容

- [x] 更新 README / hosts / ops：只留 Next 控制台
- [x] 冒烟：echo 结果可读（`/api/artifacts?job=…` 经 Next rewrite）
- [x] 删除 `clients/mobile`，网关不再直出静态页
