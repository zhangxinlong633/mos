# DOS

DOS 把程序交到对得上的系统上跑。二进制从 stardust 提交，worker 在自己的宿主里 `fork`。文件写到 s3dfs 用 FUSE 挂出的目录，记录放在 dleveldb。

```bash
bun src/run.ts programs/echo.json
bun src/run.ts programs/linux-only.json
DOS_WASM=1 bun src/run.ts wasm/hello.json
```

能做和不能做的场景在 [docs/scope.md](docs/scope.md)。约束在 [CONSTRAINTS.md](CONSTRAINTS.md)。

| 仓库 | 本机路径 | DOS 用它做什么 |
| --- | --- | --- |
| s3dfs | `deps/s3dfs` | 对象，以及挂到 worker 上的目录 |
| dleveldb | `deps/dleveldb` | 记录 |
| stardust | `deps/stardust` | 提交和 fork |
| neoagent | `deps/neoagent` | 节点上的本机守护进程。固定在 tag `v0.1.0` |

s3dfs、stardust、neoagent 固定在各自的 `v0.1.0`。dleveldb 没有 tag，子模块记在当时的 `main`（`c64eeff`）。
