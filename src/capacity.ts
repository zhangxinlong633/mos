import type { WorkerHeartbeat } from "./task-placement.ts";
import { nodeFromWorker } from "./task-placement.ts";

export type SpecRow = {
  spec: string;
  registered: number;
  online: number;
  busy: number;
  queued: number;
};

export function capacityOverview(workers: WorkerHeartbeat[], queuedByLabel: Record<string, number> = {}): SpecRow[] {
  const rows = new Map<string, SpecRow>();
  for (const worker of workers) {
    const node = nodeFromWorker({ ...worker, stale: false, drain: false });
    const spec = node?.capacity
      ? `cpu=${node.capacity.cpu} memoryMiB=${node.capacity.memoryMiB} gpu=${node.capacity.gpu}`
      : "未报容量";
    const row = rows.get(spec) ?? { spec, registered: 0, online: 0, busy: 0, queued: 0 };
    row.registered += 1;
    if (!worker.stale && !worker.drain) {
      row.online += 1;
      if (worker.slots && (worker.active ?? 0) >= worker.slots) row.busy += 1;
    }
    rows.set(spec, row);
  }
  for (const [label, count] of Object.entries(queuedByLabel)) {
    const row = rows.get(label) ?? { spec: label, registered: 0, online: 0, busy: 0, queued: 0 };
    row.queued += count;
    rows.set(label, row);
  }
  return [...rows.values()].sort((a, b) => a.spec.localeCompare(b.spec));
}
