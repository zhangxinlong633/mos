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

1. **客户端（Next 控制台）：** `apps/web` + `apps/gateway` / `mos-cockpit.sh`。已含总览仪表盘、任务筛选分页、结果/日志/业务文件查看、上传提交、Neo 多模态入口（截图见 [hosts.md](hosts.md#当前界面截图)）。后续可加令牌登录页、原生壳（PWA/Capacitor），仍不在此步要求手机当工人。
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
| 节点身份认证 | 未授权节点无法加入 | 未做：仍是本机令牌 |
| 统一资源调度 | 按 CPU、内存、网络挑节点 | 部分：已按单机 CPU、内存、GPU 声明容量预检和派发；未按网络、实时余量调度，未做资源预留 |
| 三节点故障演练 | 丢一台仍满足承诺 | 未做：需真机 + 可重复脚本 |
| 统一健康管理 | 四部故障关联与修复计划 | 未做 |

## 实干

1. 在第二台机器上启动工人，两端配置记录与队列对端、同一份任务存储和令牌。提交一条只有那边对得上的程序，由带对应标签的工人领取并跑完，本机不跑。

## 对照公开资料还没做的

出处见 [公开资料里的边界](survey.md)。

1. 不把 Mos 说成虚拟单机。系统和 CPU 对不上时说明缺哪一种机器，不迁移正在跑的进程。
2. 一件工作可以带上自己的名字空间视图。现在只有集群级的默认名字 `mos`。
3. 慢和死要能分开说。健康检查失败写未就绪，不把超时说成已经完成。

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

1. Neo Agent 在同一轮里提交、等到结束、读回结果和已交接的文件，回答只引用这些事实。
2. 任务记录写明输入文件和输出文件在分布式 S3DFS 的 `mos` 里的键。
3. 对话中决定提交或确认的事写入分布式 KVDB 的 `mos`，不写进另一套记忆桶。
4. 提交 AI 工作时带上模型、工具、时限和允许使用的命名空间。对不上的机器不改派。
5. 另一台机器上的 Neo Agent 凭命名空间 `mos` 读到同一件任务的记录和文件，不依赖原来那台的会话文件。
