# 给在本仓库工作的 Agent

先读 [CONSTRAINTS.md](CONSTRAINTS.md) 和 [docs/scope.md](docs/scope.md)。

分布式去中心化的 OS 不实现内核。派发在 `src/place.ts`，执行在 `src/run.ts`。程序清单在 `programs/`。Wasm 运行时在 `src/wasm-run.ts`，默认不开启。四个部分是分布式KVDB、分布式FS、分布式任务和 Neo Agent。

字节用 s3dfs，记录用 dleveldb，任务用 stardust，守护进程用 neoagent。这些仓库保持独立，不要把它们的源码复制进来。
