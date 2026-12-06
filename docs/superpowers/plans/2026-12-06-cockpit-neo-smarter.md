# 控制台 Neo 更智能 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 控制台 Neo 少空话、会值班查现状，并能在控制台语境下列任务、指路结果/日志。

**Architecture:** 网关 `/api/neo/chat` 注入轻量「驾驶台快照」；重写 `admin` 提示与 `brief.md`；对齐 `config/config.json5` 工具/DAG 并同步本机 `.neo` 非密钥字段。

**Tech Stack:** Bun 网关（`scripts/client-serve.ts`）、neoagent CLI、json5 配置。

## Global Constraints

- 快照不做逐条 FS `getFile` 验货；硬上限约 2–3KB、最近任务最多 8 条。
- 不把 `.neo` 里的 api_key 写入仓库或日志。
- 不换模型供应商；不上独立 skill 包（首期）。

---

### Task 1: 网关驾驶台快照

**Files:**
- Modify: `scripts/client-serve.ts`（`buildTasksLite` / `buildCockpitSnapshot` / `askNeo`）

- [x] 实现 `buildCockpitSnapshot()`：`buildStatus` + `listTasks`（无逐条 FS 验货）+ 上传缓存，截断 ~2500 字符
- [x] `askNeo` 注入快照；失败时提示改用工具
- [x] 手工计时：status ~10ms；对话冒烟约 1s 级（含模型）

### Task 2: 提示词与 brief

**Files:**
- Modify: `config/config.json5`（`roles.admin`）
- Modify: `config/brief.md`

- [x] 重写 admin prompt（先快照/工具后结论、禁编造、控制台干活边界）
- [x] brief 增加控制台四页与结果/日志点开约定

### Task 3: 工具 / DAG 与本机 .neo 同步

**Files:**
- Modify: `config/config.json5`（commands/dags when/match）
- Modify: `.neo/config.json5`（仅非密钥：roles、bootstrap、capability_matrix、dags；保留 api_key）

- [x] 扩展 DAG match：值班、跑得怎样、最近任务、job 结果、失败怎么办
- [x] 确保 `mos_status` 在 commands 与相关 DAG 中
- [x] `scripts/sync-neo-config.ts` 同步 `.neo` 并保留 api_key

### Task 4: 前端欢迎语 + 冒烟

**Files:**
- Modify: `apps/web/src/cockpit/legacy-app.ts`（Neo 欢迎语）

- [x] 欢迎语改为先看现状再答
- [x] 冒烟：问「现在值班怎样」→ 与快照一致的短答
