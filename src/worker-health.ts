import type { WorkerHeartbeat } from "./task-placement.ts";

/** 超过这个偏差就提示对时；在线判断已按 s3dfs 服务器时间换算，不受影响。 */
export const SKEW_LIMIT_MS = 5000;

export function summarizeWorkers(workers: WorkerHeartbeat[], skewLimitMs = SKEW_LIMIT_MS) {
  let online = 0;
  let busy = 0;
  let offline = 0;
  let late = 0;
  let draining = 0;
  const skewed: { id: string; skewMs: number }[] = [];
  const unverified: { id: string; reason: string }[] = [];
  for (const worker of workers) {
    if (worker.drain) {
      draining += 1;
      continue;
    }
    if (worker.late && !worker.stale) {
      late += 1;
      continue;
    }
    if (worker.stale) {
      offline += 1;
      if (worker.authError) unverified.push({ id: worker.id, reason: worker.authError });
      continue;
    }
    online += 1;
    if (worker.slots && (worker.active ?? 0) >= worker.slots) busy += 1;
    if (typeof worker.skewMs === "number" && Math.abs(worker.skewMs) > skewLimitMs) {
      skewed.push({ id: worker.id, skewMs: worker.skewMs });
    }
  }
  return { total: workers.length, online, busy, late, offline, draining, skewed, unverified };
}
