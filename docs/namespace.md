# 命名空间

Matrix-OS（简写 Mos）的运维按命名空间把记录、文件和任务分开。组件自己不设默认命名空间：不传就保持原来的键。Matrix-OS 的默认命名空间是 `ddos`，写在 `config/system.env` 的 `MOS_NAMESPACE`。Mos 调用这三套仓库时带上它。名字只允许小写字母、数字和连字符。

| 业务 | 仓库 | 怎么指定 | 落在哪里 |
| --- | --- | --- | --- |
| 分布式 KVDB | dleveldb | 请求头 `x-dleveldb-namespace` | 键前面加上 `命名空间/`。扫描只返回这一格里的键 |
| 分布式 S3DFS | s3dfs | 请求头 `x-s3dfs-namespace` | 对象键前面加上 `命名空间/`。列出对象时前缀也限在这一格 |
| 分布式任务处理 | stardust | 提交 JSON 的 `namespace`，或列出时 `?namespace=` | 日志、结果、载荷放在 `ns/<命名空间>/jobs/<id>/`。任务单仍按 id 放在 `jobs/`，工人按 id 领取。KV 接口原有的 `/v1/kv/:namespace` 继续可用 |

s3dfs 给 Agent 记笔记时，原来的 `{namespace}/{key}` 仍在记忆桶里，和这次对象键上的运维命名空间是两件事。
