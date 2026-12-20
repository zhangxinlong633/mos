/**
 * 按命名空间的配额。提交前预检，超出就说明超了哪一项。
 */
import { getRecord, putRecord, type SystemEnv } from "./client.ts";
import { systemNamespace } from "./namespace.ts";

export type Quota = {
  concurrent?: number;
  cpuHours?: number;
  gpuHours?: number;
  storageMiB?: number;
};

export type QuotaUsage = {
  running: number;
  cpuHours: number;
  gpuHours: number;
  storageMiB: number;
};

function quotaKey(namespace: string): string {
  return `quota/${namespace}`;
}

export async function readQuota(env: SystemEnv, namespace: string): Promise<Quota | null> {
  const raw = await getRecord(env, systemNamespace(env), quotaKey(namespace));
  return raw ? JSON.parse(raw) as Quota : null;
}

export async function writeQuota(env: SystemEnv, namespace: string, quota: Quota): Promise<void> {
  await putRecord(env, systemNamespace(env), quotaKey(namespace), JSON.stringify(quota));
}

export function quotaExceeded(quota: Quota | null, usage: QuotaUsage, need: { cpu?: number; gpu?: number } = {}): string | null {
  if (!quota) return null;
  if (quota.concurrent !== undefined && usage.running >= quota.concurrent) {
    return `命名空间并发上限 ${quota.concurrent}，现在已有 ${usage.running} 件在跑或排队。`;
  }
  if (quota.cpuHours !== undefined && usage.cpuHours + (need.cpu ?? 0) > quota.cpuHours) {
    return `命名空间 CPU 核时上限 ${quota.cpuHours}，已用 ${usage.cpuHours}。`;
  }
  if (quota.gpuHours !== undefined && usage.gpuHours + (need.gpu ?? 0) > quota.gpuHours) {
    return `命名空间 GPU 时上限 ${quota.gpuHours}，已用 ${usage.gpuHours}。`;
  }
  if (quota.storageMiB !== undefined && usage.storageMiB > quota.storageMiB) {
    return `命名空间存储上限 ${quota.storageMiB} MiB，已用 ${usage.storageMiB} MiB。`;
  }
  return null;
}
