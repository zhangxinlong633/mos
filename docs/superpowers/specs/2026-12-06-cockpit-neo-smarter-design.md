# 控制台 Neo 更会值班、更会干活

## 目标

控制台 Neo 页主要解决两类问题：

1. **少空话**：先查现状再答，不凭印象编四分部/任务状态。
2. **会干活**：在控制台语境下列任务、看结果/日志、引导提交，而不是只复读「我是管理员」。

模型仍用本机 DeepSeek（当前配置名 `deepseek-chat`；换 flash 属可选，不挡本设计）。不上新后端框架。

## 现状

- 网关 `POST /api/neo/chat` → `neo -c … --role admin -S cockpit`。
- `admin` 提示词短，偏口头值班说明。
- 工具/DAG 在 `config/config.json5`；本机生效的 `.neo/config.json5` 可能落后（缺 `mos_status` 等）。
- 用户消息几乎不带总览/任务快照；附件只拼元数据。

## 方案（已选 B）

**网关注入精简上下文 + 收紧 admin 角色与工具/DAG**，并保证入库配置与本机 `.neo` 能力对齐（密钥仍只留本机）。

### 1. 网关：每次对话附带「驾驶台快照」

在 `askNeo` / `enrichNeoMessage` 之前组装一段短上下文（硬上限约 2–3KB），拼进发给 neo 的用户文本前缀或独立块，例如：

```
【驾驶台快照】命名空间 mos
值班：…（lead）
四分部：KVDB/FS/任务/Neo — 正常|未就绪（可带 ms）
运行时：工人 n · 排队 n · 运行 n
最近任务（最多 8 条）：id · status · program · 账货短语
上传缓存：最近 n 个 key（可选）
```

数据优先复用已有 `buildStatus` / `buildTasks` 的轻量结果；**禁止**为快照再对每条任务做全量 FS 验货（避免把对话拖慢）。任务行用列表里已有 `cargo.phrase` / status 即可；必要时单独做 `buildTasksLite`（只读 stardust list + 记录，不 `getFile`）。

快照失败时：仍可对话，但提示词要求说明「快照不可用，将改调工具」。

### 2. 角色提示：`admin` → 控制台值班员

重写 `roles.admin.prompt`（`config/config.json5`，并同步到本机 `.neo` 的**非密钥**字段）：

- 身份：Mos 控制台值班员；用语固定为分布式KVDB / 分布式FS / 分布式任务 / Neo Agent。
- 流程：**先工具或快照，后结论**；快照与工具冲突时以工具为准。
- 禁止：编造 job id、退出码、文件是否存在；堆端口/内部计数当正文。
- 能干：解释快照、列出/定位任务、说明如何看结果与日志、引导作业页提交；用户明确要求操作时走 `mos_operate` / `mos_status` 等已有命令。
- 多模态：附件仅元数据时，如实说文本链路限制，并给出下一步（例如到任务/作业页查看）。

`config/brief.md` 补 5–10 行控制台约定（底栏四页、结果在任务页点开等），纳入 bootstrap。

### 3. 工具与 DAG：对齐「值班 + 干活」

以入库的 `config/config.json5` 为源：

- 保留并强调 `mos_status`、`mos_operate`、`cluster_status` 等。
- DAG `when`/`match` 覆盖口语：值班、跑得怎样、最近任务、某个 job 结果、提交 echo、失败了怎么办。
- 本机 `.neo/config.json5`：合并同等 `roles` / `capability_matrix` / `dags` / `bootstrap`；**不**把 api_key 写入仓库、不在日志打印密钥。

首期**不**新增独立 skill 包 / 多角色（留给以后）；先把现有 commands + DAG 用满。

### 4. 前端（可选、小）

- Neo 欢迎语改为「可问值班、任务、结果；我会先看现状再答」。
- 不强制改 UI 结构。

## 非目标

- 换模型供应商或上 Agent 新运行时。
- 让 Neo CLI 原生看懂图片/视频内容。
- 在对话里实现完整 GUI 远程桌面。
- 把 `clients/mobile` 加回来。

## 验收

1. 问「现在值班怎样」：回答与当前四分部一致，且能看出用了快照或 `mos_status`，不是套话。
2. 问「最近任务」或点名某个 `job_…`：能对应到列表中的 id/状态，并说明结果/日志在控制台任务页如何点开；需要时调用工具。
3. 问与快照无关的空泛闲聊：仍可答，但不编造集群数据。
4. `/api/neo/chat` 在快照组装后延迟不明显（健康集群上快照组装目标 &lt; 200ms 量级；不引入逐条 FS 验货）。

## 主要改动面

| 位置 | 改动 |
| --- | --- |
| `scripts/client-serve.ts` | 组装驾驶台快照；`askNeo` 注入 |
| `config/config.json5` | `admin` prompt、brief、DAG/when |
| `config/brief.md` | 控制台约定 |
| `.neo/config.json5`（本机） | 同步非密钥配置 |
| `apps/web/.../legacy-app.ts` | 欢迎语（可选） |

## 风险

- 快照过长挤占上下文 → 硬截断 + 只留最近 N 条。
- `.neo` 与仓库配置漂移 → 文档写明以 `config/config.json5` 为准，安装/同步步骤只合并结构。
- 小模型仍偶发不调工具 → 靠提示词 + DAG match + 快照兜底，不在首期做强制 tool router。
