/**
 * 按命名空间的加权公平共享调度（3.9）：
 * 按资源用量（CPU + 4*GPU + Memory/4096）而不是件数计，
 * 计算各命名空间的加权占用比，优先把后续提交排给占用份额更低的命名空间，
 * 避免一个命名空间提交 5000 件任务时把其他命名空间饿死。
 */
import type { Resources } from "./resources.ts";

export type FairShareJob<T = unknown> = {
  namespace: string;
  resources?: Resources;
  payload: T;
};

/** 把一次任务的资源声明折算为统一的资源权重单元。 */
export function resourceUnits(resources?: Resources): number {
  if (!resources) return 1;
  const cpu = resources.cpu ?? 0;
  const gpu = resources.gpu ?? 0;
  const memUnits = (resources.memoryMiB ?? 0) / 4096;
  return Math.max(1, cpu + gpu * 4 + memUnits);
}

/**
 * 按加权公平共享对多命名空间任务队列重排（Deficit / Weighted Fair Queuing）：
 * - 已有用量 `usageByNs` 越低、权重 `weightsByNs` 越高的命名空间越先出队；
 * - 每排入一件任务就动态累加该命名空间的虚拟已用资源，天然交错出队；
 * - 同命名空间内部严格保持原有提交顺序（FIFO）。
 */
export function orderByFairShare<T>(
  jobs: FairShareJob<T>[],
  usageByNs: Record<string, number> = {},
  weightsByNs: Record<string, number> = {},
): FairShareJob<T>[] {
  if (jobs.length <= 1) return [...jobs];

  const queues = new Map<string, FairShareJob<T>[]>();
  const nsOrder: string[] = [];
  for (const job of jobs) {
    let q = queues.get(job.namespace);
    if (!q) {
      q = [];
      queues.set(job.namespace, q);
      nsOrder.push(job.namespace);
    }
    q.push(job);
  }

  if (queues.size <= 1) return [...jobs];

  const virtualUsed = new Map<string, number>();
  for (const ns of nsOrder) {
    virtualUsed.set(ns, Math.max(0, usageByNs[ns] ?? 0));
  }

  const out: FairShareJob<T>[] = [];
  while (out.length < jobs.length) {
    let bestNs: string | null = null;
    let bestRatio = Infinity;

    for (const ns of nsOrder) {
      const q = queues.get(ns)!;
      if (q.length === 0) continue;
      const weight = Math.max(0.01, weightsByNs[ns] ?? 1);
      const ratio = (virtualUsed.get(ns) ?? 0) / weight;
      if (ratio < bestRatio) {
        bestRatio = ratio;
        bestNs = ns;
      }
    }

    if (!bestNs) break;
    const next = queues.get(bestNs)!.shift()!;
    out.push(next);
    virtualUsed.set(bestNs, (virtualUsed.get(bestNs) ?? 0) + resourceUnits(next.resources));
  }

  return out;
}
