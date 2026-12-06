# Matrix-OS

Matrix-OS，简写 Mos。它是 Decentralized Distributed Operating System（分布式去中心化的 OS），把业务交到对得上的机器上完成，由 dleveldb 的分布式 KVDB 保存记录、s3dfs 的分布式 S3DFS 交接文件、stardust 的分布式任务处理执行工作、neoagent 的 Neo Agent 负责人与系统的对话，并且不让任何一台机器独占这些业务。

Mos 承认 Linux、macOS、Windows 已经把一台机器做成了，站在它们上面，不过份改动这一层。安装 Matrix-OS，就是把这四项业务装好，并按同一份配置拉起来。端口和目录写在 `config/system.env`。

## 四项业务

**分布式 KVDB** 对应仓库 dleveldb。它保管业务上要长期查询的记录：节点、名字空间、授权，以及任务要留下的小块状态。记录按键分散到各节点，写入要多数确认。少一台机器，其余节点上的记录仍然可以读、可以写。它不和文件的对象索引混用，避免一份目录既当业务账本又当文件地图。

**分布式 S3DFS** 对应仓库 s3dfs。它保管要在机器之间接着用的文件。程序把整份文件写完并关闭，对象按副本放在不同机器上。另一台机器挂上同一个桶，可以读到已经关闭的文件，并从这里继续。它适合慢改变的整份文件、备份与对象语义的引擎；不代替 PostgreSQL 一类热库自己的本机盘和高可用。数据库自己的日志仍留在那台机器的本地目录，不放到挂载点上。分工见 [docs/storage.md](docs/storage.md)。

**分布式任务处理** 对应仓库 stardust。工作从这里提交。每台工人看自己的系统和 CPU，只领取对得上的程序，在自己的宿主里 fork。标记为空时按 Linux 理解。`os` 和 `arch` 都是 `any` 的命令，任何装有这条命令的节点都可以跑。集群里没有所需的系统，就告诉提交的人，程序不会被拉起，也不会改派到另一套系统上硬跑。任务的日志和结果写进分布式 S3DFS，换一台机器还能查。Wasm 可以提交，默认关闭，只有程序写了 `runtime: wasm` 且节点设置 `WASM=1` 才启用。

**AI 交互** 对应仓库 neoagent。它站在每一台机器上，是人和这套系统说话的地方。用户用它查看四项业务是否在岗，也可以让它把本机的业务拉起来。它说明的是业务现在能不能用，而不是把端口和内部编号堆给用户。它不参与 KVDB 和 S3DFS 的副本确认。一台机器上的 Neo Agent 不在了，别的机器上的 Neo Agent 仍可查看各自节点。

运维上可以用命名空间把记录、文件和任务分开。组件不传命名空间时不加这一层。Matrix-OS 的默认命名空间是 `mos`。一件事怎样走完、提交合同、故障边界、日常运维和桌面 GUI 见 [docs/README.md](docs/README.md)。桌面例程：`bun scripts/gui-run.ts`（说明见 [docs/gui.md](docs/gui.md)）。Web 控制台：`sh scripts/mos-cockpit.sh`（见 [docs/hosts.md](docs/hosts.md)）。

### Web / 控制台（Next + Bun 网关）

```bash
sh scripts/up.sh
sh scripts/mos-cockpit.sh   # 网关 :9780 + Next 控制台 :3000
# 只要 API：sh scripts/mos-client.sh
```

- 站点：`http://127.0.0.1:3000/`
- 控制台：`http://127.0.0.1:3000/console`（总览 / 任务 / 作业 / Neo）
- API 网关：`apps/gateway`（Bun）；UI：`apps/web`（Next.js 16 + Turbopack）
- 截图见 [docs/hosts.md](docs/hosts.md#当前界面截图)。

## 要求

- bun 1.4 或更高
- pnpm 9 或更高
- 已检出的四个子模块（`git submodule update --init`）
- 编译 neo 时需要本机的 `make`。没有 `make` 时，其余组件仍可安装，Wasm 例程暂不可用

## 安装

在仓库根目录执行：

```bash
sh scripts/install.sh
```

这一步会安装 dleveldb、s3dfs 和 stardust，并编译 s3dfs 引擎。本机可以编译时，一并生成 `deps/neoagent/neo`。

## 启动与停止

```bash
sh scripts/up.sh
sh scripts/down.sh
```

`up` 按 `config/system.env` 拉起四样进程：记录库、s3dfs、stardust API、本机 worker。s3dfs 健康之后才启动 stardust，任务队列落在 worker 上。本机访问令牌是 `local`。

| 服务 | 地址 | 数据目录 |
| --- | --- | --- |
| 记录库 | `http://127.0.0.1:9820` | `var/record` |
| s3dfs | `http://127.0.0.1:9000` | 索引 `var/s3dfs/index`，块 `var/s3dfs/block` |
| stardust | `http://127.0.0.1:9740` | 任务、日志、结果写入 s3dfs 桶 `stardust` |
| 任务队列 | `127.0.0.1:9750` | worker 进程内，由 API 把任务推过来 |

已经在跑时，先执行 `scripts/down.sh`。日志在 `var/log/`。

整机自检会拉起上述进程，提交 `echo dos-together`，等到 worker 跑完再关掉：

```bash
sh scripts/test-run.sh
```

通过时最后一行是 `test-run ok`。

## 用 neo 看集群

仓库根目录的 `./neo` 使用 `deps/neoagent/neo`。本机配置在 `.neo/config.json5`，模型沿用原来的 DeepSeek 配置，密钥只留在这份不入库的文件里。默认角色 `admin` 是分布式去中心化的 OS 的系统管理员。配置里的说法固定为分布式KVDB、分布式FS、分布式任务和 Neo Agent。

这些话不经过模型，直接读集群：

```bash
./neo 看一下当前dleveldb是不是正常
./neo 看一下 s3dfs 是不是正常
./neo 系统上有多少组件
./neo 看集群的任务状态
```

`delvedb` 也会对到记录库。其它对话才走模型，并以管理员角色回答。

## 提交程序

程序清单是一份 JSON。`command` 是要 fork 的参数数组。`os` 省略时按 `linux`。`arch` 省略时按 `any`。

```json
{
  "name": "echo",
  "os": "any",
  "arch": "any",
  "command": ["echo", "dos-fork"]
}
```

有两条提交路径。

本机派发不依赖已经拉起的集群。`src/run.ts` 只把当前这台机器当作节点，匹配之后立刻 fork：

```bash
bun src/run.ts programs/echo.json
```

集群提交走已经 `up` 的 stardust。API 把任务交给 worker，日志和结果留在 s3dfs：

```bash
curl -fsS -X POST http://127.0.0.1:9740/v1/jobs \
  -H 'content-type: application/json' \
  -H 'authorization: Bearer local' \
  -d '{"shell":"echo ok","idempotencyKey":"echo-1","namespace":"mos"}'
```

返回里的 `job.id` 用于查询。状态从 `queued` 变为 `succeeded` 即表示 worker 已跑完：

```bash
curl -fsS -H 'authorization: Bearer local' \
  http://127.0.0.1:9740/v1/jobs/JOB_ID
```

运营入口是 `src/operate.ts`。它从标准输入读 JSON，完成提交、查看、列出和删除，并把结果记在 `var/jobs.json`。这条路径服务本机操作，不代替 stardust 桶里的任务记录。

```bash
printf '%s\n' '{"op":"submit","program":"programs/echo.json"}' | bun src/operate.ts
printf '%s\n' '{"op":"list"}' | bun src/operate.ts
printf '%s\n' '{"op":"get","id":"echo"}' | bun src/operate.ts
printf '%s\n' '{"op":"delete","id":"echo"}' | bun src/operate.ts
```

`op` 只能是 `submit`、`get`、`list`、`delete`。

## 基础例程

仓库里的三份清单覆盖日常会碰到的三种结果：跑成、因系统不符而拒绝、因 Wasm 未开启而拒绝。

### 通用命令

`programs/echo.json` 标记为 `any` / `any`，在装有 `echo` 的节点上运行。

```bash
bun src/run.ts programs/echo.json
```

标准输出含有 `dos-fork`，最后一行是 `exit=0 isolation=process`。

### 系统不符

`programs/linux-only.json` 要求 `linux` / `amd64`。在 macOS 上执行：

```bash
bun src/run.ts programs/linux-only.json
```

进程以状态 2 退出，并说明需要 `linux/amd64`，以及当前有哪些节点。程序不会被拉起。

### Wasm

`wasm/hello.json` 的 `runtime` 为 `wasm`。默认节点不接 Wasm：

```bash
bun src/run.ts wasm/hello.json
```

进程以状态 2 退出，说明集群没有开启 Wasm。

本机已经编出 `deps/neoagent/neo` 之后，打开 Wasm 再跑。模块会调用该节点上的 neo：

```bash
WASM=1 bun src/run.ts wasm/hello.json
```

### 集群里的一条任务

先安装，再做整机自检。自检本身会启动和关闭组件：

```bash
sh scripts/install.sh
sh scripts/test-run.sh
```

需要让服务保持运行时，用 `scripts/up.sh`，按上一节的方式向 `:9740` 提交。用完执行 `scripts/down.sh`。

## 数据放在哪里

| 内容 | 位置 |
| --- | --- |
| 要在节点之间接着用的文件 | 该 worker 上 s3dfs 挂出的目录。文件关闭后进入对象存储 |
| 节点、名字空间、授权和任务要留下的小块状态 | dleveldb，目录 `var/record`，不和 s3dfs 索引混用 |
| 任务、日志、结果 | stardust 写入 s3dfs 桶 `stardust` |
| 本机运营命令留下的任务单 | `var/jobs.json` |
| 当场的网络连接 | worker 宿主自己的套接字 |

当前的 `scripts/up.sh` 拉起记录库、s3dfs API 和 stardust。FUSE 挂载不在这条启动路径里。LevelDB 的日志仍在本机目录，不放到挂载点上。

## 仓库

| 路径 | 内容 |
| --- | --- |
| `src/place.ts` | 按 `os`、`arch`、Wasm 开关选择节点，对不上时给出说明 |
| `src/run.ts` | 本机派发并 fork |
| `src/operate.ts` | 提交、查看、列出、删除 |
| `programs/` | 随仓库提供的程序清单 |
| `wasm/` | 可选的 Wasm 例程，默认不启用 |
| `config/system.env` | 各组件共用的端口和目录 |
| `scripts/` | 安装、启动、停止、整机自检 |
| `deps/` | 四个子模块，不在本仓库里改它们的业务 |
