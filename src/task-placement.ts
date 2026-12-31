import { createHash } from "node:crypto";
import { explain, fits, needOf, softTaintPenalty, wantWasm, type Node, type NodeTaint, type Program, type TaintEffect } from "./place.ts";
import type { Capacity } from "./resources.ts";

export type WorkerHeartbeat = {
  id: string;
  stale?: boolean;
  late?: boolean;
  drain?: boolean;
  labels?: string[] | null;
  active?: number;
  slots?: number;
  skewMs?: number;
  seenAt?: string;
  intervalMs?: number;
  remainingCpu?: number;
  remainingMemoryMiB?: number;
  remainingGpu?: number;
  version?: string;
  refuseReason?: string;
  /** stardust 开启节点认证后，心跳没通过核对的原因；这样的工人已按离线算。 */
  authError?: string;
};

/** 队列只精确匹配一个标签。按实际规格分组，不枚举所有资源下限。 */
function capacityLabel(node: Node, runtime: string, capacity: Capacity): string {
  const { cpu, memoryMiB, gpu } = capacity;
  const label = `mos.cap.${runtime}.${node.os}.${node.arch}.${cpu}.${memoryMiB}.${gpu}`;
  if (label.length > 64 || !/^[\w.-]+$/.test(label)) throw new Error("资源规格超过 stardust 标签限制。");
  return label;
}

function parseCapacityLabel(label: string): Node | null {
  if (label.length > 64) return null;
  const match = /^mos\.cap\.(native|wasm)\.([\w-]+)\.([\w-]+)\.([1-9]\d*)\.([1-9]\d*)\.(0|[1-9]\d*)$/.exec(label);
  if (!match) return null;
  const [, runtime, os, arch] = match;
  const [cpu, memoryMiB, gpu] = match.slice(4).map(Number);
  if (![cpu, memoryMiB, gpu].every(Number.isSafeInteger)) return null;
  return { id: label, os, arch, wasm: runtime === "wasm", capacity: { cpu, memoryMiB, gpu } };
}

/** 幂等命中时按原任务标签校验，不假定两次提交期间工人列表不变。 */
export function acceptsCapacityLabel(program: Program, label?: string): boolean {
  const spec = label && parseCapacityLabel(label);
  return !!spec && spec.wasm === wantWasm(program) && fits(program, spec);
}

export function taskLabel(program: Program, selected?: Node): string {
  const runtime = wantWasm(program) ? "wasm" : "native";
  if (program.resources !== undefined) {
    if (!selected?.capacity || !fits(program, selected)) throw new Error("资源任务缺少符合条件的工人。");
    return capacityLabel(selected, runtime, selected.capacity);
  }
  const need = needOf(program);
  return `mos.task.${runtime}.${need.os}.${need.arch}`;
}

/** 预检与提交共用。先按数据就近、空闲槽位与历史耗时分层，只在最高优层内按工作键分散，避免哈希覆盖就近与空闲优先。 */
export function planPlacement(program: Program, nodes: Node[], key: string, durationByNode: Record<string, number> = {}, nearBlocks: string[] = []) {
  const nearSet = new Set(nearBlocks);
  const isNear = (node: Node) => Boolean(node.block && nearSet.has(node.block));
  const freeSlots = (node: Node) => Math.max(0, (node.load?.slots ?? 1) - (node.load?.active ?? 0));
  const matches = nodes.filter((node) => fits(program, node)).sort((a, b) => {
    const nearA = isNear(a) ? 1 : 0;
    const nearB = isNear(b) ? 1 : 0;
    if (nearA !== nearB) return nearB - nearA;
    const penA = softTaintPenalty(program, a);
    const penB = softTaintPenalty(program, b);
    if (penA !== penB) return penA - penB;
    const hasFreeA = freeSlots(a) > 0 ? 1 : 0;
    const hasFreeB = freeSlots(b) > 0 ? 1 : 0;
    if (hasFreeA !== hasFreeB) return hasFreeB - hasFreeA;
    const freeA = freeSlots(a);
    const freeB = freeSlots(b);
    if (freeA !== freeB) return freeB - freeA;
    const slowA = durationByNode[a.id] ?? 0;
    const slowB = durationByNode[b.id] ?? 0;
    if (slowA !== slowB) return slowA - slowB;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
  const workers = matches.map((node) => ({
    id: node.id, capacity: node.capacity, label: taskLabel(program, node),
  }));
  let selectedIndex = 0;
  if (workers.length && program.resources) {
    const best = matches[0];
    const bestNear = isNear(best);
    const bestPenalty = softTaintPenalty(program, best);
    const bestHasFree = freeSlots(best) > 0;
    const bestDuration = durationByNode[best.id];
    const topIndices: number[] = [];
    for (let i = 0; i < matches.length; i += 1) {
      const node = matches[i];
      if (isNear(node) !== bestNear) break;
      if (softTaintPenalty(program, node) !== bestPenalty) break;
      if ((freeSlots(node) > 0) !== bestHasFree) break;
      // 若最优节点有历史耗时，显著慢于它的节点（> 1.5 倍）不进入同一优选层
      const d = durationByNode[node.id];
      if (bestDuration && d && d > bestDuration * 1.5) continue;
      topIndices.push(i);
    }
    const pick = createHash("sha256").update(key).digest().readUInt32BE(0) % topIndices.length;
    selectedIndex = topIndices[pick] ?? 0;
  }
  const label = workers[selectedIndex]?.label ?? null;
  const same = matches.filter((_, i) => workers[i]?.label === label);
  const busy = same.filter(isBusy).length;
  return {
    label,
    matched: workers.length,
    claimable: same.length,
    busy,
    workers,
    nearMatched: matches.filter(isNear).length,
    reason: label ? null : explain(program, nodes),
    note: label && busy === same.length ? `同规格 ${busy} 台在线，都在满载，任务会排队等它们空下来。` : null,
    estimateMs: null as number | null,
  };
}

/** 按程序名统计各节点最近已完成任务的平均耗时（毫秒）。 */
export function averageDurationByNode(
  records: { program?: string; node?: string; durationMs?: number; state?: string; verified?: boolean }[],
  programName: string,
): Record<string, number> {
  const sums = new Map<string, { total: number; count: number }>();
  for (const row of records) {
    if (row.program !== programName || !row.node) continue;
    if (typeof row.durationMs !== "number" || !Number.isFinite(row.durationMs) || row.durationMs <= 0) continue;
    if (row.state && row.state !== "succeeded") continue;
    const acc = sums.get(row.node) ?? { total: 0, count: 0 };
    acc.total += row.durationMs;
    acc.count += 1;
    sums.set(row.node, acc);
  }
  const out: Record<string, number> = {};
  for (const [nodeId, acc] of sums) {
    out[nodeId] = Math.round(acc.total / acc.count);
  }
  return out;
}

function isBusy(node: Node): boolean {
  return !!node.load && node.load.active >= node.load.slots;
}

function encodeTaintLabel(taint: NodeTaint): string | null {
  const base = taint.value ? `${taint.key}__${taint.value}` : taint.key;
  const label = `mos.node.taint.${base}.${taint.effect}`;
  if (label.length > 64 || !/^[\w.-]+$/.test(label)) return null;
  return label;
}

function parseTaintLabel(label: string): NodeTaint | null {
  if (!label.startsWith("mos.node.taint.")) return null;
  const rest = label.slice("mos.node.taint.".length);
  const dot = rest.lastIndexOf(".");
  if (dot <= 0) return null;
  const effect = rest.slice(dot + 1) as TaintEffect;
  if (effect !== "NoSchedule" && effect !== "PreferNoSchedule" && effect !== "NoExecute") return null;
  const left = rest.slice(0, dot);
  const sep = left.indexOf("__");
  if (sep >= 0) {
    const key = left.slice(0, sep);
    const value = left.slice(sep + 2);
    return key && value ? { key, value, effect } : null;
  }
  return left ? { key: left, effect } : null;
}

/** 同时给出可查询的节点元数据与所有可领取的任务标签。 */
export function workerLabels(node: Node): string[] {
  const labels = [`mos.node.os.${node.os}`, `mos.node.arch.${node.arch}`];
  if (node.wasm) labels.push("mos.node.wasm.1");
  if (node.zone && /^[\w.-]+$/.test(node.zone) && `mos.node.zone.${node.zone}`.length <= 64) {
    labels.push(`mos.node.zone.${node.zone}`);
  }
  for (const taint of node.taints ?? []) {
    const encoded = encodeTaintLabel(taint);
    if (encoded) labels.push(encoded);
  }
  const runtimes = node.wasm ? ["native", "wasm"] : ["native"];
  for (const runtime of runtimes) {
    if (node.capacity) labels.push(capacityLabel(node, runtime, node.capacity));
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
  if (!worker.id || worker.stale || worker.late || worker.drain || worker.refuseReason) return null;
  const labels = worker.labels ?? [];
  if (!Array.isArray(labels) || !labels.every((item) => typeof item === "string")) return null;
  const os = valueAfter(labels, "mos.node.os.");
  const arch = valueAfter(labels, "mos.node.arch.");
  if (!os || !arch || !/^[\w-]+$/.test(os) || !/^[\w-]+$/.test(arch)) return null;
  const load = Number.isSafeInteger(worker.active) && Number.isSafeInteger(worker.slots) && worker.slots! > 0
    ? { load: { active: worker.active!, slots: worker.slots! } }
    : {};
  const remaining = {
    ...(worker.remainingCpu !== undefined ? { cpu: worker.remainingCpu } : {}),
    ...(worker.remainingMemoryMiB !== undefined ? { memoryMiB: worker.remainingMemoryMiB } : {}),
    ...(worker.remainingGpu !== undefined ? { gpu: worker.remainingGpu } : {}),
  };
  const block = valueAfter(labels, "mos.block.");
  const zone = valueAfter(labels, "mos.node.zone.");
  const taints = labels
    .map((label) => parseTaintLabel(label))
    .filter((t): t is NodeTaint => t !== null);
  const node: Node = {
    id: worker.id, os, arch, wasm: labels.includes("mos.node.wasm.1"), ...load,
    ...(Object.keys(remaining).length ? { remaining } : {}),
    ...(block ? { block } : {}),
    ...(zone ? { zone } : {}),
    ...(taints.length ? { taints } : {}),
  };
  const prefix = `mos.cap.native.${os}.${arch}.`;
  const specs = labels.filter((label) => label.startsWith(prefix));
  const capacity = specs.length === 1 ? parseCapacityLabel(specs[0])?.capacity : undefined;
  if (!capacity) return node;
  if (node.wasm && !labels.includes(capacityLabel(node, "wasm", capacity))) return node;
  return { ...node, capacity };
}

function valueAfter(labels: string[], prefix: string): string | null {
  const found = labels.find((label) => label.startsWith(prefix));
  return found ? found.slice(prefix.length) || null : null;
}

/** 派发按成员表的核定容量计：逐项取上报和核定的较小者。没有核定值时原样返回。 */
export function capToApproved(node: Node, approved: Capacity | undefined): Node {
  if (!approved || !node.capacity) return node;
  const capped = {
    cpu: Math.min(node.capacity.cpu, approved.cpu),
    memoryMiB: Math.min(node.capacity.memoryMiB, approved.memoryMiB),
    gpu: Math.min(node.capacity.gpu, approved.gpu),
  };
  return { ...node, capacity: capped };
}

/** 心跳里上报的容量和核定值不一样的在线工人。 */
export function capacityMismatches(
  workers: WorkerHeartbeat[],
  approved: Map<string, Capacity>,
): { id: string; reported: Capacity; approved: Capacity }[] {
  const out: { id: string; reported: Capacity; approved: Capacity }[] = [];
  for (const worker of workers) {
    const node = nodeFromWorker(worker);
    const want = node && approved.get(node.id);
    if (!node?.capacity || !want) continue;
    const { cpu, memoryMiB, gpu } = node.capacity;
    if (cpu !== want.cpu || memoryMiB !== want.memoryMiB || gpu !== want.gpu) {
      out.push({ id: node.id, reported: node.capacity, approved: want });
    }
  }
  return out;
}
