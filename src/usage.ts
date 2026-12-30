import { getRecord, scanRecordKeys, type SystemEnv } from "./client.ts";
import type { TaskRecord } from "./task-record.ts";
import type { QuotaUsage } from "./quota.ts";

export async function namespaceUsage(env: SystemEnv, namespace: string): Promise<QuotaUsage> {
  const keys = await scanRecordKeys(env, namespace, "task/", 5000);
  let running = 0;
  let cpuHours = 0;
  let gpuHours = 0;
  let storageMiB = 0;
  // 分批并发读取，避免几百条任务记录串行 RTT。
  const BATCH = 32;
  for (let i = 0; i < keys.length; i += BATCH) {
    const chunk = keys.slice(i, i + BATCH);
    const raws = await Promise.all(chunk.map((key) => getRecord(env, namespace, key).catch(() => null)));
    for (const raw of raws) {
      if (!raw) continue;
      try {
        const record = JSON.parse(raw) as TaskRecord & { resources?: { cpu?: number; gpu?: number } };
        if (record.state === "scheduled" || record.state === "running" || record.state === "submitted" || record.state === "verifying") {
          running += 1;
        }
        const hours = (record.durationMs ?? 0) / 3_600_000;
        cpuHours += hours * (record.resources?.cpu ?? 1);
        gpuHours += hours * (record.resources?.gpu ?? 0);
        storageMiB += ((record.resultBytes ?? 0) / 1048576);
      } catch {
        // 跳过坏记录
      }
    }
  }
  return {
    running,
    cpuHours: Number(cpuHours.toFixed(4)),
    gpuHours: Number(gpuHours.toFixed(4)),
    storageMiB: Number(storageMiB.toFixed(2)),
  };
}
