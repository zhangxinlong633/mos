# 上线前：任务与存储一起用

| | |
| --- | --- |
| 读者 | 要对外提供「分布式任务 + 分布式存储」的人 |
| 本文回答 | 单机一起用、真·多机分布式，上线前各要做完什么；什么可以后做 |
| 效力 | 上线清单。细则仍落在 [后面要做的事](todo.md) |

Matrix-OS，简写 Mos。单机上四项业务已经能拉起：`up` 会先等分布式 S3DFS 健康再起任务处理。上线前要把「活」和「货」收成同一条可重复的业务链。

## 单机一起用（P0，先做）

| 项 | 含义 | 状态 |
| --- | --- | --- |
| 固定联调 | 提交 → 跑完 → 在 s3dfs 读到日志/结果 → KV 有 `task/<id>` | 已接：`scripts/task-storage-run.ts` |
| 账货键 | `task/<id>` 写明输入/输出对象键（至少含任务结果键） | 已接：`src/task-record.ts` + `operate` |
| 存储门闩 | s3dfs 不健康时说明未就绪，拒绝依赖存储的提交与文件交接 | 已接：`operate` 提交/交接前检查 |

## 单机增强（P1）

| 项 | 含义 | 状态 |
| --- | --- | --- |
| 任务读写业务文件 | 任务环境里的 `MOS_INPUT_n` / `MOS_OUTPUT_n` 是 s3dfs URL；例程用网络读写（避开 macOS 沙箱不能读家目录）。不挂 FUSE | 已接：`programs/copy-file.json` + `operate` |
| 幂等提交 | 同一 `idempotencyKey`（或由程序+账货引用算出）重复送只留一件工作 | 已接：`src/idempotency.ts` + stardust |
| 运维边界 | 安装 / `up` / `down` / 自检与本机令牌写清 | 见 [日常运维](ops.md) |

## 真·多机分布式一起用

| 项 | 含义 |
| --- | --- |
| 第二台真领取 | 对端进程跑完，本机不跑 |
| 文件跨船 | 甲写完的文件，乙在同一 `mos` 能读 |
| 任务跨船可问 | 乙能问到甲提交的任务状态与结果 |
| 副本 > 1 | 之后才谈「少一台还在」 |

## 统一值班（任务运行时）

| 项 | 含义 | 状态 |
| --- | --- | --- |
| 四分部 + 运行时 | 在岗、工人数、等候/运行中计数 | 已接：`scripts/mos-status.ts` |
| 最近任务状态 | queued / running / succeeded / failed 等 | 同上 |
| 账货抽查 | `task/<id>` 与结果/业务文件是否可读 | 同上 |

时序指标、告警通道、多机舰队视图后做。

## 上线可以后做

- DTN / 深空（见 [深空与 DTN](dtn.md)）
- Neo 提交等待闭环、AI 工作单
- 每任务私有名字空间、按耗时选节点
- 用 s3dfs 扛 PostgreSQL 热库（见 [热数据和慢货放哪](storage.md)）
- Prometheus 一类时序监控与告警
- 桌面 GUI 的真 WebRTC 媒体轨、Windows RDP、darwin 单窗流（`local`/浏览器入口/Linux VNC 已接，见 [桌面程序怎么给人看见](gui.md)）

## 怎么验收

- 本机：`sh scripts/up.sh` 后跑 `bun scripts/task-storage-run.ts`（含 copy 业务文件与幂等）。
- 值班：`bun scripts/mos-status.ts`。
- 桌面 GUI：`bun scripts/gui-run.ts`（darwin 上通常通过 demo/notify/page/webrtc，跳过 vnc/rdp）。
- Web 控制台：`sh scripts/mos-cockpit.sh`，打开 `/console`，作业页提交 `echo`，任务页点结果应见 `ok`（界面见 [hosts.md](hosts.md#当前界面截图)）。
- 既有检查：`bun scripts/todo-run.ts`、`sh scripts/test-run.sh`。
