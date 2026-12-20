/**
 * 扩缩信号：各规格积压和空闲。
 * 用法：bun scripts/mos-scale.ts
 */
import { listTasks, listWorkers, openClient } from "../src/client.ts";
import { capacityOverview } from "../src/capacity.ts";

const root = import.meta.dir + "/..";
const { env, namespace } = await openClient(root);
const workers = await listWorkers(env);
const listed = await listTasks(env, namespace) as { jobs?: { status?: string; label?: string | null }[] };
const queued: Record<string, number> = {};
for (const job of listed.jobs ?? []) {
  if (job.status !== "queued") continue;
  const label = job.label || "普通";
  queued[label] = (queued[label] ?? 0) + 1;
}
const specs = capacityOverview(workers, queued);
const signals = specs.map((row) => ({
  spec: row.spec,
  backlog: row.queued,
  idle: Math.max(0, row.online - row.busy),
  add: row.queued > row.online ? row.queued - row.online : 0,
}));
console.log(JSON.stringify({ namespace, signals }, null, 2));
