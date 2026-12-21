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
| `config/system.env` | 端口、目录、`MOS_NAMESPACE`、记录与队列对端、`WASM` |
| `config/config.json5` | 组件侧配置 |
| `.neo/config.json5` | 本机 Neo 角色与模型；密钥不入库 |

默认命名空间是 `mos`。组件自己不设默认；Mos 调用时带上它。

## 多机时要配置的

- `MOS_PEERS`：对端记录地址，供分布式 KVDB 互认。
- `STARDUST_QUEUE_HOST`：本机队列监听的内网地址；单机保持 `127.0.0.1`。
- `MOS_QUEUE_ADVERTISE`：其他工人访问本机队列的可达地址。
- `MOS_QUEUE_PEERS`：其他工人的 `id=url`，与它们各自的节点编号一致。
- `MOS_CLUSTER`：多机成员表，格式 `编号@地址[/故障域]`，含本机，每台写同一份。`up.sh` 按本机编号推出记录、索引、块节点和队列的对端，副本数取 `min(3, 台数)`，开启 s3dfs 严格布局，故障域默认是编号。配了它就不要再配 `MOS_PEERS`、`MOS_QUEUE_PEERS`、`MOS_QUEUE_ADVERTISE`，并要设置 `S3DFS_ACCESS_KEY`、`S3DFS_SECRET_KEY`。地址不能是回环地址。配置有误时 `up.sh` 在拉起任何服务前退出。`bun scripts/cluster-env.ts` 可看推出来的值（要先 source 配置）。
- `config/system.local.env`：本机覆盖，`up.sh`、`down.sh` 和客户端都会读。
- `MOS_NODE_ID`：本机节点编号，也是 stardust 工人编号。默认短主机名，`bun scripts/node-id.ts` 可看。多机时每台必须不同，撞编号的工人拒绝启动。
- 成员表：`up.sh` 拉起时把本机登记进系统命名空间（`MOS_SYSTEM_NAMESPACE`，默认 `mos-system`）。`bun scripts/mos-member.ts list` 看全部机器和版本号，`drain`、`activate`、`retire <编号>` 改状态，`watch` 跟着看变化。编号被另一台未退役的机器登记过时 `up.sh` 退出；那台机器确实不用了，先 `retire` 它的编号。
- 节点认证：在一台机器上执行 `bun scripts/mos-member.ts ca`，生成集群 CA 私钥（`var/ca/node-ca.key`，只放在这一台，备份好），把打印出来的 `MOS_NODE_CA=…` 写进每台机器的 `config/system.local.env`，重新 `up`。持有 CA 的机器自己批准自己；别的机器 `up` 后是待批，工人不领取，在持有 CA 的机器上执行 `mos-member approve <编号>` 后 5 秒内开始领取。`retire` 会同时吊销凭证。凭证默认 30 天（`MOS_NODE_CRED_DAYS`），要定时执行 `mos-member renew`。
- 自动组网：每台的 `config/system.local.env` 写 `MOS_SEEDS=种子1,种子2`（记录地址，端口默认本机 `RECORD_PORT`；建议至少两台）、`MOS_ADVERTISE_HOST=本机内网地址`，可选 `MOS_ZONE=机架名`，再 `up`。第一台把自己写进种子。`up` 会打印成员表从哪台读来；`mos-member list` 显示本机 `mos-mesh` 跟到的版本，以及要重启才生效的设置（比如故障域够 3 个后打开 s3dfs 严格布局）。`mos-mesh` 的日志在 `var/log/mesh.log`。不要和 `MOS_CLUSTER` 同时配。
- 传输加密：先按上面开启节点认证，再在每台的 `config/system.local.env` 写 `MOS_TLS=1`，并且用 `MOS_SEEDS` 组网。`up` 会先领证书：持有 CA 的机器自己签，其余机器到种子的领证口（记录端口加 9）登记，待批时在持有 CA 的机器上 `mos-member approve`。证书在 `var/node/tls.key`、`tls.crt`、`ca.crt`。`mos-status` 显示传输是加密还是明文。`mos-member renew` 会重签快到期的 TLS 证书，那台机器重新 `up` 后换上。不要只开一部分机器的 TLS。
- 核定容量：`mos-member list` 每台显示“核定 …”，探测值不同时括号里写“探测 …”，`mos-diag tasks` 标“容量不符”。派发只按核定值算。确实加了卡或换了机器，执行 `mos-member capacity <编号> accept`，那台重新 `up`；要少给某台派活，`mos-member capacity <编号> gpu=0`（只能下调）。开启认证时这两步会重签凭证。
- 按命名空间授权：先 `bun scripts/mos-grant.ts bootstrap`，再给其他人 `set <主体> <命名空间> read|submit|ops`。然后在 `config/system.local.env` 写 `MOS_AUTHZ=1`，并配好 `S3DFS_ACCESS_KEY` 和 `S3DFS_SECRET_KEY`。命令行用 `MOS_CALLER` 指明主体；网关看请求头 `x-mos-caller`。工人只领 `MOS_NAMESPACE` 里的任务。
- 登录：`bun scripts/mos-user.ts add <名字> <密码>`，网关打开 `MOS_LOGIN=1`，浏览器走 `/login`。
- 密钥、配额、用量：`mos-secret`、`mos-quota`、`mos-usage`。
- 日志、容量、扩缩信号：`bun scripts/mos-logs.ts`、`GET /api/capacity`、`bun scripts/mos-scale.ts`。
- 备份和恢复：`bun scripts/mos-backup.ts`，再按 [灾难恢复](disaster-recovery.md) 用 `mos-restore`。
- 机架：`MOS_ZONE` 之外可写 `MOS_RACK`。队列总份数：`STARDUST_QUEUE_REPLICAS`，建议至少 3。
- Neo 控制：`bun scripts/sync-neo-config.ts` 后，`mos_operate` 管任务的 plan/submit/wait/result/log/verify/delete，`mos_system` 管容量、用量、成员、日志、备份、本机升级自检、续签、配额和授权。`mos_system` 只跑白名单脚本；开了授权时维护动作要求运维角色并写审计，密钥值不提供给对话工具。
- 两端要使用同一份 s3dfs 任务桶和相同的 `STARDUST_TOKEN`。工人启动时自动写能力和租约；`MOS_NODES` 只供不支持新版心跳的旧环境兜底。

真正执行仍在领取到任务的宿主上。跨机队列配置和故障接管尚未由仓库自动完成，见 [还缺什么](gaps.md)。

## 运维不要做的事

1. 不要把本机 LevelDB 日志目录交进分布式 S3DFS。
2. 不要把 PostgreSQL 的数据目录或热 WAL 挂到 s3dfs 上当共享盘；高可用用数据库自己的集群。存储分工见 [热数据和慢货放哪](storage.md)。
3. 不要在没有对得上的节点时改派到另一套系统。
4. 不要把 Neo Agent 的会话文件当成全集群账本。
5. 不要在单机副本数为 1 时声称「少一台还在」。
6. 不要把 Agent 记忆桶里的名字和运维命名空间 `mos` 当成同一格。

## 查看时的口气

Neo 默认安静。需要细节时再加详细开关。对外说明用业务语言：分布式 KVDB、分布式 FS、分布式任务、Neo Agent。端口和内部编号留给配置文件，不堆进日常回答。
