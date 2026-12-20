/**
 * 按命名空间汇总任务件数和已记录耗时。
 * 用法：bun scripts/mos-usage.ts
 */
import { getRecord, openClient, scanRecordKeys } from "../src/client.ts";
import type { TaskRecord } from "../src/task-record.ts";

const root = import.meta.dir + "/..";
const { env, namespace } = await openClient(root);
const keys = await scanRecordKeys(env, namespace, "task/", 5000);
let durationMs = 0;
let succeeded = 0;
let cpuHours = 0;
let gpuHours = 0;
let storageMiB = 0;
for (const key of keys) {
  const raw = await getRecord(env, namespace, key);
  if (!raw) continue;
  const record = JSON.parse(raw) as TaskRecord;
  durationMs += record.durationMs ?? 0;
  const hours = (record.durationMs ?? 0) / 3_600_000;
  cpuHours += hours * (record.resources?.cpu ?? 1);
  gpuHours += hours * (record.resources?.gpu ?? 0);
  storageMiB += (record.resultBytes ?? 0) / 1048576;
  if (record.state === "succeeded" && record.verified) succeeded += 1;
}
console.log(JSON.stringify({
  namespace,
  tasks: keys.length,
  succeeded,
  durationMs,
  cpuHours: Number(cpuHours.toFixed(4)),
  gpuHours: Number(gpuHours.toFixed(4)),
  storageMiB: Number(storageMiB.toFixed(4)),
}, null, 2));
