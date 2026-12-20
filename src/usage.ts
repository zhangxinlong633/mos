import { getRecord, scanRecordKeys, type SystemEnv } from "./client.ts";
import type { TaskRecord } from "./task-record.ts";
import type { QuotaUsage } from "./quota.ts";

export async function namespaceUsage(env: SystemEnv, namespace: string): Promise<QuotaUsage> {
  const keys = await scanRecordKeys(env, namespace, "task/", 5000);
  let running = 0;
  let cpuHours = 0;
  let gpuHours = 0;
  let storageMiB = 0;
  for (const key of keys) {
    const raw = await getRecord(env, namespace, key);
    if (!raw) continue;
    const record = JSON.parse(raw) as TaskRecord & { resources?: { cpu?: number; gpu?: number } };
    if (record.state === "scheduled" || record.state === "running" || record.state === "submitted" || record.state === "verifying") {
      running += 1;
    }
    const hours = (record.durationMs ?? 0) / 3_600_000;
    cpuHours += hours * (record.resources?.cpu ?? 1);
    gpuHours += hours * (record.resources?.gpu ?? 0);
    storageMiB += ((record.resultBytes ?? 0) / 1048576);
  }
  return { running, cpuHours, gpuHours, storageMiB };
}
