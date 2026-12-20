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
| `resources` | 否 | 单台工人须同时满足的下限：`cpu`（逻辑 CPU）、`memoryMiB`（MiB）、`gpu`（设备数）。至少写一项，值为正整数 |
| `timeoutSec` | 否 | `operate submit` 经 stardust 每次执行的秒数上限，1–3600，默认 30。不包含排队时间 |
| `priority` | 否 | 越小越先跑，-20 到 20 |
| `delaySec` | 否 | 延迟多少秒再进入可领取 |
| `dependsOn` | 否 | 要等成功的任务编号 |
| `waitPolicy` | 否 | `fail` 立刻说明没有机器；`wait` 先收下再等 |
| `secrets` | 否 | 要注入的密钥名 |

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

### 工人容量与只读预检

`scripts/up.sh` 启动工人时自动探测逻辑 CPU 和总内存。可在各机启动环境或 `config/system.env` 设置 `MOS_CPU`、`MOS_MEMORY_MIB` 下调上报值。`MOS_GPU` 由管理员按实际可供使用的设备数填写，默认 0，不探测驱动。改完重启该工人。多机要使用不同的节点编号（`MOS_NODE_ID`，默认短主机名，也是 stardust 工人编号），并接入同一任务队列和共享存储。手动启动工人时，把 `bun scripts/worker-labels.ts` 的输出加入 `STARDUST_LABELS`，不要手填 `mos.cap.*`。

用 [resource-check.json](../programs/resource-check.json) 查看有多少 Linux 工人声明了至少 8 个逻辑 CPU、32 GiB 内存和 1 个 GPU：

```sh
echo '{"op":"plan","program":"programs/resource-check.json","count":20}' | bun src/operate.ts
```

- `matched` 是满足单机要求的不同工人 ID 数，`shortfall` 是与 `count` 相比还差多少。`workers` 列出这些工人、容量和领取标签。只读心跳，排除过期和排空工人，不创建任务。`count` 不代表要启动的进程数。
- `label` 是本次选中的规格，`claimable` 是其中有该标签的工人数。不同工作键可分散到不同规格；同一批工人和同一工作键的选择稳定。预检时应传入与提交相同的 `inputs`、`files` 和显式幂等键（如有）。提交时重新检查，不保证预检结果不变。
- 带 `resources` 的任务不回退到 `MOS_NODES` 或提交机。选定规格后，只有系统、架构、运行时和容量标签匹配的工人能领。若该规格全部离线，已排队的任务不会自动改派到其他规格。未声明资源的程序沿用旧标签。本机 GUI 不支持这两个新字段。
- 容量不是即时空闲量。预检不检查应用或驱动，不预留资源、不分配 GPU 编号，也不保证多台同时起跑。建议每台先只起一个工人，保持 `STARDUST_CONCURRENCY=1`。示例命令只验证派发，不能证明设备本身可用。
- 以 stardust 的心跳判定是否纳入预检；工人执行长任务、占满并发槽时也可能停止刷新工人心跳。暂时没被计入不代表机器宕机或正在执行的任务失败。

`submit` 指定 `wait: true` 或声明 `files` 时，客户端默认轮询约 10 秒；CLI 可用 `waitSec` 设置轮询预算（1–3600 秒）。等待到期返回 `waitTimedOut: true`、任务编号和当前状态，任务不会因此取消。之后用 `{"op":"verify","id":"任务编号"}` 更新状态；只有任务服务报告执行成功才检查产物。等待预算与 `timeoutSec` 互相独立。

### 批量提交独立任务

命令行向 `bun src/operate.ts` 传 `op: "submit-batch"`；网关用 `POST /api/submit-batch`，请求体同下（可省略 `op`）。`jobs` 每批 1–500 项，每项须有不同的显式 `idempotencyKey`。键应在同一命名空间内标识同一份工作；重试要复用原键及提交内容。

```json
{
  "op": "submit-batch",
  "jobs": [
    { "program": "programs/resource-check.json", "idempotencyKey": "check-01" },
    { "program": "programs/resource-check.json", "idempotencyKey": "check-02" }
  ]
}
```

- 批内最多 8 项并发提交，复用同一清单读取和最近 5 秒的工人清单。刷新失败不沿用旧名单，只用带实际领取标签且未排空、未过期的工人。文件业务探活和本机身份写入也在每批内复用。
- 批量只等任务受理及任务账写入；即使有 `files` 也不轮询执行，不支持 `wait`、`waitSec` 或本机 GUI。每个任务仍有独立的 `jobId`，可用 `get`、`verify` 寻址。
- 按输入顺序返回 `results`，另有 `accepted`、`failed` 数量。处理了整批且拿到回执时 HTTP 200（CLI 退出 0），可能仍有 `ok: false` 的项。若任务已受理而任务账写入未确认，失败项也带 `jobId`。失败或请求断线后用原键重提，不会因为重试再建一件相同的任务。网关按调用方限流：调用方取请求头 `x-mos-caller`，没有就取对端地址，每个调用方一个令牌桶（`MOS_GATEWAY_BURST` 默认 1000 件，`MOS_GATEWAY_RATE` 默认每秒 200 件）；全网关在途超过 `MOS_GATEWAY_MAX_INFLIGHT`（默认 2000 件）时也返回 429。收到 429 按 `retry-after` 等待，用原键重提。
- 批次不具备事务语义。`accepted` 不等于执行成功，也不意味着占了同样数量的工人。200 件任务可以由少于 200 个合格工人分次领取。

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

提交可带 `idempotencyKey`。不带时由程序名、`inputs`/`files` 和声明的资源下限、执行时限稳定算出。未写新字段时自动键不变。同一键重复提交只保留一件工作（`created=false`）。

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

同一次提交重复送出，只应保留一件工作。不同批次即使输入相同也要独立执行时，使用不同的显式工作键。舰队要求见 [舰队](fleet.md)。
