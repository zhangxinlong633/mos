# 灾难恢复

| | |
| --- | --- |
| 读者 | 整个站点不可用、要在新机器上重建的人 |
| 本文回答 | 只靠备份和文档怎样把集群拉起来 |
| 效力 | 操作步骤。单机副本数为 1 时，备份不能代替多数确认 |

1. 在新机器上安装组件：`sh scripts/install.sh`。
2. 放回集群 CA 私钥（如果开了节点认证）和 `config/system.local.env`。
3. `sh scripts/up.sh` 拉起本机四分部。
4. `bun scripts/mos-restore.ts <备份目录>` 写回成员、授权、任务和审计。
5. 文件对象从 s3dfs 自己的备份恢复。Mos 的记录备份不含对象正文。
6. `bun scripts/task-storage-run.ts` 确认任务和存储能一起用。
7. 其他机器按原来的 `MOS_SEEDS` 或 `MOS_CLUSTER` 加入。

恢复用时主要取决于备份大小和对象数量。每年至少按这个顺序演练一次。
