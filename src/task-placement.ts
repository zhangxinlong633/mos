import { needOf, wantWasm, type Node, type Program } from "./place.ts";

export type WorkerHeartbeat = {
  id: string;
  stale?: boolean;
  drain?: boolean;
  labels?: string[] | null;
};

/** stardust 队列只按单个标签精确匹配，任务和工人都使用同一套标签约定。 */
export function taskLabel(program: Program): string {
  const need = needOf(program);
  return `mos.task.${wantWasm(program) ? "wasm" : "native"}.${need.os}.${need.arch}`;
}

/** 同时给出可查询的节点元数据与所有可领取的任务标签。 */
export function workerLabels(node: Node): string[] {
  const labels = [`mos.node.os.${node.os}`, `mos.node.arch.${node.arch}`];
  if (node.wasm) labels.push("mos.node.wasm.1");
  const runtimes = node.wasm ? ["native", "wasm"] : ["native"];
  for (const runtime of runtimes) {
    for (const os of [node.os, "any"]) {
      for (const arch of [node.arch, "any"]) {
        labels.push(`mos.task.${runtime}.${os}.${arch}`);
      }
    }
  }
  return [...new Set(labels)];
}

/** 把 stardust 心跳还原成 Mos 节点；没有 Mos 标签的旧工人返回 null。 */
export function nodeFromWorker(worker: WorkerHeartbeat): Node | null {
  if (!worker.id || worker.stale || worker.drain) return null;
  const labels = worker.labels ?? [];
  const os = valueAfter(labels, "mos.node.os.");
  const arch = valueAfter(labels, "mos.node.arch.");
  if (!os || !arch) return null;
  return { id: worker.id, os, arch, wasm: labels.includes("mos.node.wasm.1") };
}

function valueAfter(labels: string[], prefix: string): string | null {
  const found = labels.find((label) => label.startsWith(prefix));
  return found ? found.slice(prefix.length) || null : null;
}
