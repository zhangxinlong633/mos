# 还缺什么

| | |
| --- | --- |
| 读者 | 要知道现在能运营到哪一步的人 |
| 本文回答 | 四项业务里，哪些已经接上，哪些还是空的 |
| 效力 | 现状。结构见 [一件事怎样走完](architecture.md)。还没做完的事见 [后面要做的事](todo.md) |

## 已经接上

- 一台机器上可以安装、拉起、关掉分布式 KVDB、分布式 S3DFS、分布式任务处理和 Neo Agent。配置在 `config/system.env`。
- 程序按 `os` 和 `arch` 派发。没有对得上的节点就说明，不改派。
- Neo Agent 可以查看四项业务是否在岗，也可以启动这一节点。
- 三个组件接受命名空间。不传时保持原来的键。Mos 调用时使用 `MOS_NAMESPACE`，默认 `mos`。

`scripts/up.sh` 拉起的是一个节点。记录和文件的副本按单机收成 1。

## 还是空的

| 缺的 | 现在 | 材料在哪 |
| --- | --- | --- |
| 任务单 | `src/operate.ts` 已提交到 stardust，并带上 `mos`。日志和结果在 s3dfs | 本机 `var/jobs.json` 不再是任务单 |
| 任务状态 | 统一状态机在 `src/task-state.ts`：stardust 的成功先落 `verifying`，结果与业务文件核实后才 `succeeded` | 记录字段见 [提交合同](contract.md) |
| 记录 | 提交时写入 `task/<id>`，含 `state`/`verified`/`inputs`/`outputs` | 授权仍只有本机令牌，没有单独的授权记录 |
| 统一节点身份 | `node/<id>` 写入系统、CPU、能力、指纹与心跳（`src/node-identity.ts`） | 跨节点注册与失效检测仍未自动 |
| 统一审计 | 管理动作写 `audit/<时间戳>-<序号>`；`/api/audit` 与 `mos-diag audit` 可看 | 没有独立的审计存储与保留策略 |
| 文件交接 | `file` 把整份文件写入 s3dfs 的 `mos`。拉起路径仍不挂 FUSE | s3dfs 的 FUSE 可以把桶挂成目录 |
| 第二台机器 | `MOS_NODES` 里的工人可以匹配并领取。真正的进程仍要在那台机器上运行 | stardust 的工人用心跳和租约领取 |
| 改完再跑 | 没有更新参数后重提 | stardust 已有取消和重提 |
| 哪台更快 | 不记录耗时，不据此挑选节点 | 任务记录已有 `durationMs`，但派发还没用它 |

套接字用工人那台机器自己的网络。Neo Agent 不参与存储的副本确认。

深空与 DTN 不在当前缺口里实现：只作语义预留，见 [深空与 DTN](dtn.md)。
