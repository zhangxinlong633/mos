# 约束

Matrix-OS，简写 Mos。它是 Decentralized Distributed Operating System。程序从 stardust 交上来，由系统相符的工人在自己的宿主上 fork。记录、文件和任务不集中在一台机器上。

Mos 承认各宿主已经把一台机器（或设备）做成了——Linux、macOS、Windows，以及按同一原则可延伸的 FreeBSD、Android、iOS 等。它站在这些系统上面，如同这些系统承认 GRUB、MBR 和 BIOS：使用它们把机器交出来的进程、文件和套接字，不过份改动这一层。其他宿主的后台与 GUI 方向见 [docs/hosts.md](docs/hosts.md)。

1. 本地系统保持原样。工人在宿主上 fork，套接字用宿主的网络，不另写内核，也不替换宿主的启动和进程模型。
2. 二进制带 `os` 和 `arch`。空的 `os` 按 `linux`。两者都是 `any` 时，任何有这条命令的节点都能跑。
3. 没有对应节点就告诉提交的人，不改派。
4. 要留下的文件写到该 worker 上 s3dfs 的 FUSE 挂载。关掉之后进入对象存储。LevelDB 的日志仍在本机目录。
5. 记录放在 dleveldb。不和 s3dfs 的对象索引混用。
6. 套接字用宿主自己的网络。stardust 不另做一套虚拟套接字。
7. Wasm 只有程序写了 `runtime: wasm` 且节点设置 `WASM=1` 才启用。
8. dleveldb、s3dfs 引擎和 neo 是各宿主上的本机程序，不放进 Wasm。
9. 记录、文件和任务都不落在单独一台机器上。KVDB 用 Chord 和多数确认，文件按副本分布，任务由对得上的工人领取。Neo Agent 在每台机器上，不掌管存储的法定人数。
