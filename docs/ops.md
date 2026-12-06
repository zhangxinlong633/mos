# 日常运维

| | |
| --- | --- |
| 读者 | 要在本机或小集群上安装、拉起、查看的人 |
| 本文回答 | 常用命令、配置落点、以及运维时不要越界的事 |
| 效力 | 操作说明。端口与安装步骤以仓库根 [README.md](../README.md) 为准 |

Matrix-OS，简写 Mos。它是 Decentralized Distributed Operating System。运维管的是四项业务是否在岗、命名空间是否一致、节点是否对得上，不改本地内核。

## 常用动作

| 动作 | 命令 |
| --- | --- |
| 安装组件 | `sh scripts/install.sh` |
| 拉起本节点 | `sh scripts/up.sh` |
| 关掉本节点 | `sh scripts/down.sh` |
| 整机自检 | `sh scripts/test-run.sh` |
| 看四项是否在岗 | `./neo 看一下当前dleveldb是不是正常` 等 |
| 看任务 | `./neo 看集群的任务状态` |
| 本机待办检查 | `bun scripts/todo-run.ts` |
| 任务∩存储联调 | `bun scripts/task-storage-run.ts`（含业务文件 copy 与幂等） |
| 统一值班 | `bun scripts/mos-status.ts`（四分部、任务运行时、账货） |
| 桌面 GUI 例程 | `bun scripts/gui-run.ts`（按能力跑 dialog/notify/page/webrtc 等；见 [gui.md](gui.md)） |
| Web 控制台 | `sh scripts/mos-cockpit.sh`（Next `:3000/console` + Bun 网关 `:9780`；见 [hosts.md](hosts.md#当前界面截图)） |
| 仅 API 网关 | `sh scripts/mos-client.sh` 或 `bun apps/gateway/src/main.ts` |

已经在跑时先 `down` 再 `up`。日志在 `var/log/`。

本机 `up` 若卡在 s3dfs 健康检查 503，多半是索引里留着丢失对象标记。单机开发可先 `down`，清掉 `var/s3dfs/index/shards` 后再 `up`（会丢掉该索引上的对象目录，块目录仍在）。上线清单见 [上线前](launch.md)。

## 配置落点

| 文件 | 用途 |
| --- | --- |
| `config/system.env` | 端口、目录、`MOS_NAMESPACE`、`MOS_PEERS`、`MOS_NODES`、`WASM` |
| `config/config.json5` | 组件侧配置 |
| `.neo/config.json5` | 本机 Neo 角色与模型；密钥不入库 |

默认命名空间是 `mos`。组件自己不设默认；Mos 调用时带上它。

## 多机时要人手写的

- `MOS_NODES`：对端工人的系统和 CPU，供本机判断能不能交出去。
- `MOS_PEERS`：对端记录地址，供分布式 KVDB 互认。
- 对端机器上同样安装并拉起四项业务。真正的进程只在领取到的那台宿主上跑。

第二台真机领取仍是未做完的实干项，见 [后面要做的事](todo.md)。

## 运维不要做的事

1. 不要把本机 LevelDB 日志目录交进分布式 S3DFS。
2. 不要把 PostgreSQL 的数据目录或热 WAL 挂到 s3dfs 上当共享盘；高可用用数据库自己的集群。存储分工见 [热数据和慢货放哪](storage.md)。
3. 不要在没有对得上的节点时改派到另一套系统。
4. 不要把 Neo Agent 的会话文件当成全集群账本。
5. 不要在单机副本数为 1 时声称「少一台还在」。
6. 不要把 Agent 记忆桶里的名字和运维命名空间 `mos` 当成同一格。

## 查看时的口气

Neo 默认安静。需要细节时再加详细开关。对外说明用业务语言：分布式 KVDB、分布式 FS、分布式任务、Neo Agent。端口和内部编号留给配置文件，不堆进日常回答。
