# 后面要做的事

| | |
| --- | --- |
| 读者 | 要接着做 Matrix-OS 的人 |
| 本文回答 | 三个方向里还没有做完的事 |
| 效力 | 工作顺序。这一台机器上的检查见 `bun scripts/todo-run.ts`。舰队和思想见 [舰队](fleet.md)、[适合我们的思想](ideas.md)。结构见 [一件事怎样走完](architecture.md)，合同见 [提交合同](contract.md)，故障见 [故障时还剩什么](failure.md) |

这一台机器上的测试、业务和实干检查已经跑过。AI 视角见 [AI 视角](ai.md)。上线前「任务与存储一起用」见 [上线前](launch.md)。还没有做完的如下。

## 上线前 P0（任务∩存储）— 已接上

1. 固定联调：`bun scripts/task-storage-run.ts`（提交 → 跑完 → 读结果对象 → KV 有 `task/<id>`）。
2. `task/<id>` 含 `inputs` / `outputs`（`src/task-record.ts`，`operate` 提交时写入）。
3. 分布式 S3DFS 不健康时，`operate` 的提交与文件交接说明未就绪并拒绝。

清单总表见 [上线前](launch.md)。

## 上线前 P1（任务∩存储）— 已接上

1. 任务经 `MOS_INPUT_n` / `MOS_OUTPUT_n`（s3dfs URL）读写业务文件，例程 `programs/copy-file.json`。
2. 提交带稳定 `idempotencyKey`（可显式，或由程序与输入/输出引用算出）；重复送 `created=false`，同一任务编号。
3. 运维边界见 [日常运维](ops.md)。

## 统一值班（任务运行时）— 已接上

1. `bun scripts/mos-status.ts`：四分部、等候/运行中、最近任务状态、账货是否可读。
2. Neo 问「任务状态 / 统一监控 / 值班」走 `mos_status`。

## 桌面 GUI

方向见 [桌面程序怎么给人看见](gui.md)。

### 已接上

1. 清单 `ui: desktop` + `uiTransport`；节点探测 `gui`；对不上说明并拒绝。
2. 例程：`gui-demo` / `gui-notify` / `gui-page`（local），`gui-webrtc`（浏览器入口页），`gui-vnc`（linux），`gui-rdp`（占位）。`bun scripts/gui-run.ts` 按能力批量跑。
3. darwin / windows：`local` 本机会话；`webrtc` 开本机浏览器入口页（媒体轨未接）。
4. linux：Xvfb 私有屏；有 x11vnc 时 `vnc`/`webrtc` 可外送 localhost VNC，并写 `task.ui`。
5. `task/<id>.ui` 含 kind / url / note。GUI 不经 stardust seatbelt。

### 还没做

1. Linux 私有 Wayland + XWayland 替换 Xvfb。
2. 真 WebRTC 媒体轨（现在主要是浏览器入口页；linux 可附 VNC）。
3. Windows RemoteApp/RDP。
4. darwin 虚拟屏 + ScreenCaptureKit 单窗流。

## 其他宿主（仅方向）

见 [其他宿主](hosts.md)。

1. **客户端（Next 控制台）：** `apps/web` + `apps/gateway` / `mos-cockpit.sh`。已含总览仪表盘、任务筛选分页、结果/日志/业务文件查看、上传提交、Neo 多模态入口、`/login` 登录页（截图见 [hosts.md](hosts.md#当前界面截图)）。原生壳（PWA/Capacitor）仍不在此步要求手机当工人。
2. FreeBSD 工人冒烟：标 `os=freebsd` 的命令由该船领取并跑完。
3. Android / iOS **工人**与后台寿命、权限模型单独立项；GUI 用各平台组件，不照搬 Xvfb。
4. 清单 `os` 取值与节点上报对齐后，无工人时仍说明、不改派。

## 跨模块（GPT-6.3 审计 P0/P1）

| 项 | 验收条件 | 状态 |
| --- | --- | --- |
| 统一任务状态 | 不出现虚假成功：stardust 成功但结果没落盘时停在 `verifying` | **已接**：`src/task-state.ts` + `task/<id>.state` |
| 完成核实 | 退出码、结果对象、业务文件三者齐了才 `verified: true` | **已接**：`verifyCompletion` |
| 统一节点身份 | 四个分部共用一份 `node/<id>`（系统、CPU、能力、指纹、心跳） | **已接**：`src/node-identity.ts` |
| 统一审计 | 提交、取消、交接、启动都留痕，可查 | **已接**：`audit/*`、`/api/audit`、`mos-diag audit` |
| 补核 | 停在 `verifying` 的旧记录可重新核实 | **已接**：`operate` 的 `verify`、`POST /api/verify` |
| 节点身份认证 | 未授权节点无法加入 | **已接**：配 `MOS_NODE_CA` 后工人领取和心跳要凭证。默认没开 |
| 统一资源调度 | 按 CPU、内存、网络挑节点 | 部分：已按声明容量、实时余量预检和派发，提交可预留。未按网络挑节点 |
| 三节点故障演练 | 丢一台仍满足承诺 | 本机脚本 `drill-run` 只核对探活和读写。三台真机还没跑 |
| 统一健康管理 | 四部故障关联与修复计划 | **已接**：`GET /api/health-plan` |

## 平台短板（从近到远）

本机已经接上的，写在各档前面。还没过真机验收的，不当作可对外承诺的能力。每条的现状、原因和验收见 [平台短板（从近到远）](platform-gaps.md)，编号和那里一致。

### 第 0 档：现在就会出错

0.1 到 0.8 已全部完成并在三台真机（`10.0.181.190/191/192`）完成 3 副本 `dleveldb` 环与成员表一致、跨机文件读写与任务查询验证，见 [平台短板](platform-gaps.md)。

### 第 1 档：近，200 台铺不开

1.1 成员表、1.2 自动组网、1.3 节点认证、1.4 核定容量、1.5 传输加密、1.6 按命名空间授权已做，见 [平台短板](platform-gaps.md)。0.6 工人清单改为读一份汇总。

本机已接上：1.7 登录页 `/login`，1.8 工人日志和结果遮掉密钥，1.9 按历史累计核时和存储，1.10 十万件历史后再提交只写自己的摘要。

还要真机或另立项的：

- [ ] 1.2 尾巴：在两台真机上用 `MOS_SEEDS` 验证；dleveldb 环离开已在工作区改了，还没在两台真机上验；neoagent 逐台重启没做；多机时有进程收到 SIGTERM 不退出（`down.sh` 强制结束兜底），原因待查。
- [ ] 1.3 尾巴：确认、续租、写结果仍只认 stardust 共用令牌；s3dfs 和 dleveldb 不区分节点，拿到存储密钥就能写心跳和结果对象（只是不被认）。一次性加入令牌自动批准已接在领证口，还没在组网栈上验完。`mos-mesh` 会自己 renew。
- [x] 1.4 尾巴：已在三台真机（`190/191/192`）全面开启 `MOS_NODE_CA` + `STARDUST_NODE_CA`，签发并登记 3 台 Ed25519 节点凭证，实测签名心跳零 `authError` 且任务正常运行。
- [x] 1.5 尾巴：已在三台真机（`190/191/192`）全面开启 `MOS_TLS=1` 双向 TLS（记录、s3dfs 索引/块/API、stardust API/队列/工人、网关 HTTPS、控制台 HTTPS 与任务专用 `:9001` 代理），实测明文与无证连接全部被拒、`mos-e2e-verify --prod` 全绿；证书续期仍需重启生效。

### 第 2 档：中近，发现问题、扛住故障

本机已接上：`GET /metrics`、告警脚本、审计摘要链和 `mos-audit-archive`、`GET /api/logs` 与跟随、追踪编号和六段阶段耗时、心跳迟到与离线分开、网关无状态说明、队列副本 `STARDUST_QUEUE_REPLICAS`、值班报副本、`GET /api/capacity`。

- [ ] 2.6 尾巴：已完成三机实测停记录节点（2/3 多数读写成立）、停工人节点（其余节点接管）、独立停队列口 `:9750`（连续提交均由其余节点接管）、暂停块节点（已关闭对象仍可读）、少数派分区（写入超时未假装成功）及实时 `skewMs`/`diskFreeMiB` 核验；剩余真实磁盘写满与强改系统时钟跳变待后续专项演练。

### 第 3 档：中，操作系统该有的保证

本机已接上代码：Linux cgroup v2、GPU 编号分配、磁盘不足停止领取、可选 iptables 拦控制面端口、按余量派发、预留、成组提交（按空闲槽位与余量模拟扣减 + 统一 `gangId` + 中途失败自动回滚）、高优先级等待超时抢占与重入队（`preemptAfterSec` + `src/preempt.ts`）、按命名空间资源用量的加权公平共享调度（`src/fair-share.ts`）、分层数据就近/空闲/历史耗时派发、按命名空间轮转、成员表 `MOS_RACK`、周期任务入口、等待超时、按历史耗时预检。这台 Mac 上没有 Linux cgroup、CUDA 和 iptables，这三项要在 Linux 工人上验。

- [ ] 3.8 尾巴：抢占逻辑与重入队已接上（`src/preempt.ts` + `operator`）；多机满载场景下宽限期信号收敛还需真机验收。
- [x] 3.10 尾巴：Mos 侧已改为分层就近优先且扫描全部输入副本；三台在线 `s3dfs` 已升级到支持 `GET /_s3dfs/locate` 与双向 TLS 的版本。
- [ ] 3.3 尾巴：每任务独立临时目录与按字节磁盘配额清理已接入（`src/task-workdir.ts` + `src/fork.ts`）；多机容器/OS 级硬限额仍需在 Linux 工人上验。

### 第 4 档：远，运维生命周期

本机已接上：`mos-rollout` 状态机与失败熔断回滚（`src/rollout.ts`）、`mos-member safe-retire` 安全退役 5 步闭环（`src/retire.ts`）、`mos-upgrade` 排空自检、版本不符拒绝领取、`mos-config`、`mos-backup` / `mos-restore`（含 SHA-256 校验与对象恢复）、[灾难恢复](disaster-recovery.md)、`mos-scale`、用量含 GPU 时和存储量。stardust 已能按发布版本拉取程序。

- [ ] 4.1 尾巴：已接上跨节点远程滚动升级控制通道（`/api/rollout/node` + `mos-rollout.ts --ref` + `scripts/mos-node-upgrade.sh` 真实切版本/安装/重启/回滚）；待在三机上做一次带业务的实盘灰度演练。
- [ ] 4.5 尾巴：已在三台真机（`190/191/192`）完成全量 SHA-256 备份与真实灾备恢复（`mos-backup` → 清空受损 `s3dfs` → `mos-restore` 48 秒无损恢复 199 份校验文件含 189 个对象与全量记录）；剩余异地归档与整桶冷快照待补充。
- [ ] 4.8 FreeBSD 冒烟测试，然后是 Windows 工人；移动端单独立项。

### 第 5 档：更远，存储语义与跨站点

本机已接上：条件写和追加写、`mos-mount`、`mos-multipart`、任务只拿到声明过的输入输出地址、回调死信查询和重送、[跨站点](cross-site.md)。

- [ ] 5.2 尾巴：拉起路径默认仍不挂 FUSE；要本机装好 s3dfs FUSE。
- [ ] 5.3 尾巴：50 GB 断点续传还没在真机上跑。
- [ ] 5.6 尾巴：跨站点语义已写清，复制仍由 dleveldb 和 s3dfs 实现。
- [ ] 5.7 断连与长延迟，见 [深空与 DTN](dtn.md)，另行立项。

## 实干

已全部在三台真机（`190/191/192`）验证通过（排空 `node1` 后 `sysinfo` 仅由 `node2` 执行；`node1` 写文件由 `node3` 读回；`node3` 查询 `node1` 任务核实通过）。

## 对照公开资料还没做的

出处见 [公开资料里的边界](survey.md)。

1. 不把 Mos 说成虚拟单机。系统和 CPU 对不上时说明缺哪一种机器，不迁移正在跑的进程。
2. 一件工作可以带上自己的名字空间视图。开了授权后，任务只拿到声明过的输入和输出地址。
3. 慢和死要能分开说。心跳超过 20 秒算迟到，超过 40 秒算离线。健康检查失败写未就绪，不把超时说成已经完成。

## 深空与 DTN（仅预留）

方向见 [深空与 DTN](dtn.md)。**当前不实现 Bundle 协议栈。**

1. 文档已固定：DTN 若出现，停在宿主投递层；Mos 只预留离线提交、接触窗口同步、custody=已关闭对象、分区下不假装多数确认。
2. 地面多船与账货闭环之前，不排可选收敛层的实现任务。

## 舰队

方向见 [舰队](fleet.md) 和 [适合我们的思想](ideas.md)。

1. 在任何一台已加入的机器上提交，其他机器用同一命名空间 `mos` 能问到同一件任务的状态和结果。
2. 写完的文件换一台机器，在同一命名空间里能读到。记录里的输入键和输出键能对上这件任务。
3. 少一台机器时，多数副本还在的记录仍可查询。单机副本数为 1 时，不把这一点说成已经成立。
4. 同一次提交重复送出，只保留一件工作。

## AI

已接上：Neo Agent 用 `mos_operate` 规划、提交、等待、核实并读回任务结果与日志；受约束读回已交接业务文件正文（`op: "read-file"`）；对话提交/确认决策落分布式 KVDB 并跨节点按命名空间续接（`src/ai-session.ts`、`ai-decision`/`ai-resume`，Neo 工作台调用工具时自动落账）；AI 工作单合同字段校验（`src/ai-contract.ts`）；用 `mos_system` 查看系统容量、用量、成员和日志，并在授权与审计下执行备份、本机升级自检、续签、配额和授权变更。任务记录已有输入、输出和业务文件键。

还没做：

1. Neo 原生 C 语言 CLI 对话循环（`deps/neoagent`）里自动调用 `ai-decision`/`ai-resume`（Mos 侧工作台与 `operate` 协议层已完成）。
