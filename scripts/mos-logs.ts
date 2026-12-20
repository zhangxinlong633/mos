/**
 * 按任务编号或关键字查日志。
 * 用法：bun scripts/mos-logs.ts [任务编号] [关键字]
 */
import { listTasks, openClient } from "../src/client.ts";
import { searchTaskLogs } from "../src/logs.ts";

const root = import.meta.dir + "/..";
const { env, namespace } = await openClient(root);
const job = process.argv[2];
const q = process.argv[3] ?? "";
const listed = await listTasks(env, namespace) as { jobs?: { id?: string }[] };
const ids = job ? [job] : (listed.jobs ?? []).map((row) => row.id).filter((id): id is string => Boolean(id)).slice(0, 40);
console.log(JSON.stringify(await searchTaskLogs(env, ids, q), null, 2));
