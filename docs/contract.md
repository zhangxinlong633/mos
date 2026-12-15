# 提交合同

| | |
| --- | --- |
| 读者 | 要写程序清单或将来写 AI 工作单的人 |
| 本文回答 | 交上来的一份工作必须写清什么，系统据此接或不接 |
| 效力 | 合同。实现缺口见 [AI 视角](ai.md) 和 [后面要做的事](todo.md) |

Matrix-OS，简写 Mos。它是 Decentralized Distributed Operating System。合同写在提交物上，不写在某一台机器的会话里。对不上就不改派。

## 程序清单（现在）

清单是一份 JSON，放在 `programs/` 或调用方指定的路径。

| 字段 | 必填 | 含义 |
| --- | --- | --- |
| `name` | 是 | 程序名，写入任务记录时用来辨认 |
| `command` | 是 | 在宿主上 fork 的参数数组 |
| `os` | 否 | 目标系统。空按 `linux`。`any` 表示不限 |
| `arch` | 否 | 目标 CPU。空按 `any` |
| `runtime` | 否 | 写 `wasm` 时才走 Wasm；节点还要 `WASM=1` |

例子：

```json
{
  "name": "echo",
  "os": "any",
  "arch": "any",
  "command": ["echo", "ok"]
}
```

提交时 Mos 带上命名空间，默认 `mos`。没有对得上的节点就说明缺哪一种机器，程序不拉起。

## 提交之后应留下的键

| 落点 | 键或路径 | 内容 |
| --- | --- | --- |
| 分布式 KVDB `mos` | `node/<id>` | 统一节点身份：系统、CPU、能力、指纹、心跳 |
| 分布式 KVDB `mos` | `task/<id>` | 任务编号、程序名、命名空间、`state`、`verified`、`inputs`、`outputs` |
| 分布式 KVDB `mos` | `audit/<时间戳>-<序号>` | 管理动作留痕：谁、何时、对什么、成没成 |
| 分布式 S3DFS 桶 `stardust` | `ns/<namespace>/jobs/<id>/log` 与 `…/result` | 由分布式任务处理写入；读时不要再加运维命名空间前缀 |
| 分布式 S3DFS `mos` | 业务文件键（桶 `files` 等） | 仅已关闭的整份文件 |

`task/<id>` 的 `outputs` 至少包含 `bucket`、`log`、`result`。`inputs` 与 `files` 为对象引用数组；没有时为空数组。`files` 是业务上交进分布式 S3DFS 的输出。

### 任务状态（统一）

四个分部各有自己的状态，对外只认这一套：

```
submitted → scheduled → running → verifying → succeeded
                ↘ rejected      ↘ failed / cancelled
```

- `state` 是 MOS 状态；`status` 保留 stardust 原文，只作排查用。
- **stardust 的 `succeeded` 只代表进程退出码为 0**，一律先折成 `verifying`。
- 只有「退出码 0 + 结果对象非空 + 业务文件齐」才写 `succeeded` 且 `verified: true`。缺什么就留在 `verifying`，写进 `verifyReasons`。
- 非法流转被拒绝：已经 `failed` 的记录不会被晚到的成功改回 `succeeded`。
- 记录里带 `submittedAt` / `startedAt` / `finishedAt` / `durationMs` / `exitCode` / `resultBytes`。
- 停在 `verifying` 的记录可以补核：`operate` 的 `verify`，或 `POST /api/verify`（`{"id": "job_..."}`）。

提交可带 `idempotencyKey`。不带时由程序名与 `inputs`/`files` 稳定算出。同一键重复提交只保留一件工作（`created=false`）。

桌面 GUI 声明 `ui: "desktop"` 与可选 `uiTransport: local | vnc | webrtc | rdp`（默认 `local`）。看见的是每任务私有显示面或本机会话上的**这个程序**，不是工人真桌面。入口写入 `task/<id>.ui`。例程见 `programs/gui-*.json`，批量验收 `bun scripts/gui-run.ts`。详见 [桌面程序怎么给人看见](gui.md)。

带 `inputs` / `files` 时，任务环境里的 `MOS_INPUT_n` / `MOS_OUTPUT_n` 是带命名空间头的 s3dfs URL（本机 `127.0.0.1:S3DFS_API_PORT`）。例程在任务里用网络读入、写出，不依赖 FUSE，也不把文件预置进家目录（macOS 沙箱不能读家目录）。提交与文件交接前，分布式 S3DFS 必须健康，否则说明未就绪并拒绝。

## AI 工作单（还没有）

AI 工作应成为一等任务，而不是另一套聊天私货。建议字段如下；实现前不要把它们说成已经生效。

| 字段 | 含义 |
| --- | --- |
| `model` | 允许使用的模型 |
| `tools` | 允许调用的工具集合 |
| `deadline` | 时限 |
| `namespace` | 允许读写的命名空间，默认 `mos` |
| `inputs` | 分布式 S3DFS 里的输入键 |
| `outputs` | 期望交出的输出键 |
| `os` / `arch` | 与普通程序相同；对不上不改派 |

对话里用户确认「可以提交」或「以这次结果为准」的事，应写入分布式 KVDB 的 `mos`，不写进 Agent 记忆桶的另一套名字。

## 幂等

同一次提交重复送出，只应保留一件工作。现在提交用的幂等键仍带时间成分，还不能当成业务幂等已经成立。舰队要求见 [舰队](fleet.md)。
