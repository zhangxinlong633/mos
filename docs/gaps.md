# 还差什么

| | |
| --- | --- |
| 读者 | 要用 neo 把这套系统当分布式 OS 来运营的人 |
| 本文回答 | 四套东西合在一起，现在能运营到哪，哪里还是空的 |

neo 通过本机命令 `dos` 做任务的提交、查看、列出和删除。命令读标准输入里的 JSON，再调用 `src/operate.ts`。匹配和 fork 用 `src/place.ts`、`src/fork.ts`，fork 走 stardust 的进程隔离。

## 现在能运营的

| 动作 | 发生的事 |
| --- | --- |
| 提交 `programs/echo.json` | 本机节点系统对得上，fork `echo`，任务记到 `var/jobs.json` |
| 提交 `programs/linux-only.json` | 没有 linux/amd64 节点，任务记为 rejected，原文返回给调用方 |
| 查看、列出、删除 | 读写 `var/jobs.json` 里已经有的任务 |
| 提交 Wasm 包 | 仅当 `WASM=1`。否则拒绝 |

## 还没接上的

这些是分布式去中心化的 OS 还缺的部分。材料都在现有的四个仓库里，还没有把它们接成一条运营路径。

| 缺口 | 现在 | 四个仓库里已有的对应物 |
| --- | --- | --- |
| 任务的持久位置 | `var/jobs.json`，只在这一台机器 | stardust 把任务、日志、结果写进 s3dfs 桶，换一台还能查 |
| 文件 | fork 出来的 `echo` 不写挂载点 | s3dfs 的 FUSE 把桶挂成目录，关闭文件后对象在集群里 |
| 记录 | 没有写入 dleveldb | dleveldb 的 `node/`、`grant/`、`ns/` |
| 领取 | 只看本机这一个节点 | stardust worker 的心跳和租约。多台机器各自领取自己能跑的二进制 |
| 更新任务 | 没有改参数后再跑 | stardust 的取消和重提 |
| 套接字 | 没有给程序分配端口 | 宿主自己的套接字。stardust 不虚拟网络 |
| 评优 | 不记录耗时，不选更快的节点 | 没有现成服务。要自己把结果写回记录 |
| neo 的权限 | 仓库根的 `./neo` 可以查看四个组件的状态。任务的提交、查看、列出、删除仍走本机 `src/operate.ts` | neo 的白名单。还没有接上 stardust 的 MCP |

接上之后，neo 仍只调用这一条 `dos` 命令。命令后面改为读写 stardust 的桶和 dleveldb，而不是 `var/jobs.json`。程序标记和「没有节点就说明」保持不变。
