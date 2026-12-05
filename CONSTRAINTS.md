# 约束

DOS 是胶水。程序从 stardust 交上来，由系统相符的 worker 在自己的宿主上 fork。

1. 二进制带 `os` 和 `arch`。空的 `os` 按 `linux`。两者都是 `any` 时，任何有这条命令的节点都能跑。
2. 没有对应节点就告诉提交的人，不改派。
3. 要留下的文件写到该 worker 上 s3dfs 的 FUSE 挂载。关掉之后进入对象存储。LevelDB 的日志仍在本机目录。
4. 记录放在 dleveldb。不和 s3dfs 的对象索引混用。
5. 套接字用宿主自己的网络。stardust 不另做一套虚拟套接字。
6. Wasm 只有程序写了 `runtime: wasm` 且节点设置 `DOS_WASM=1` 才启用。
7. dleveldb、s3dfs 引擎和 neo 是各宿主上的本机程序，不放进 Wasm。
