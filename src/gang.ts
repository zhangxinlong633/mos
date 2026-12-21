/**
 * 成组调度（Gang Scheduling，3.7）：
 * 1. 逐项模拟扣减节点空闲槽位与剩余资源，保证整组要么全部拿到空闲资源一起开跑，要么一件都不开跑；
 * 2. 生成统一组编号与成员索引，供任务启动后发现彼此；
 * 3. 组内提交中途有失败时，自动回滚取消已受理的成员。
 */
import { randomBytes } from "node:crypto";
import { fits, type Node, type Program } from "./place.ts";
import { taskLabel } from "./task-placement.ts";

export type GangMemberPlan = {
  index: number;
  program: string;
  nodeId: string;
  label: string;
};

export type GangPlanResult =
  | { ok: true; assignments: GangMemberPlan[] }
  | { ok: false; failedIndex: number; reason: string };

export function newGangId(now = Date.now()): string {
  return `gang-${now.toString(36)}-${randomBytes(4).toString("hex")}`;
}

/**
 * 逐个成员扣减空闲槽位和资源余量。
 * 避免“16 台机器里 10 台满载却放行 16 件任务”或“多个成员重复占用同一槽位”的假通过。
 */
export function planGangPlacement(programs: Program[], nodes: Node[]): GangPlanResult {
  if (!programs.length) {
    return { ok: false, failedIndex: 0, reason: "成组调度需要至少 1 件任务。" };
  }

  type SimNode = {
    node: Node;
    freeSlots: number;
    remCpu?: number;
    remMem?: number;
    remGpu?: number;
  };

  const sim: SimNode[] = nodes.map((node) => {
    const slots = node.load?.slots ?? 1;
    const active = node.load?.active ?? 0;
    const freeSlots = Math.max(0, slots - active);
    return {
      node,
      freeSlots,
      remCpu: node.remaining?.cpu ?? node.capacity?.cpu,
      remMem: node.remaining?.memoryMiB ?? node.capacity?.memoryMiB,
      remGpu: node.remaining?.gpu ?? node.capacity?.gpu,
    };
  });

  const assignments: GangMemberPlan[] = [];
  for (let i = 0; i < programs.length; i += 1) {
    const program = programs[i];
    // 优先选空闲槽位多的节点，保证成组尽量摊开在不同节点
    const candidates = sim
      .filter((s) => {
        if (s.freeSlots <= 0) return false;
        const view: Node = {
          ...s.node,
          ...(s.remCpu !== undefined || s.remMem !== undefined || s.remGpu !== undefined
            ? { remaining: { cpu: s.remCpu, memoryMiB: s.remMem, gpu: s.remGpu } }
            : {}),
        };
        return fits(program, view);
      })
      .sort((a, b) => {
        if (a.freeSlots !== b.freeSlots) return b.freeSlots - a.freeSlots;
        return a.node.id < b.node.id ? -1 : a.node.id > b.node.id ? 1 : 0;
      });

    const chosen = candidates[0];
    if (!chosen) {
      const totalFit = nodes.filter((n) => fits(program, n)).length;
      return {
        ok: false,
        failedIndex: i,
        reason: `成组调度：第 ${i + 1}/${programs.length} 件（${program.name}）没有足够的空闲槽位（总匹配节点 ${totalFit} 台，已被前面 ${i} 件或现有负载占满），一件都不开跑。`,
      };
    }

    chosen.freeSlots -= 1;
    if (program.resources?.cpu && chosen.remCpu !== undefined) {
      chosen.remCpu = Math.max(0, chosen.remCpu - program.resources.cpu);
    }
    if (program.resources?.memoryMiB && chosen.remMem !== undefined) {
      chosen.remMem = Math.max(0, chosen.remMem - program.resources.memoryMiB);
    }
    if (program.resources?.gpu && chosen.remGpu !== undefined) {
      chosen.remGpu = Math.max(0, chosen.remGpu - program.resources.gpu);
    }

    assignments.push({
      index: i,
      program: program.name,
      nodeId: chosen.node.id,
      label: taskLabel(program, chosen.node),
    });
  }

  return { ok: true, assignments };
}

/** 组内提交中途有成员失败时，回滚取消已受理的成员。 */
export async function rollbackGangSubmissions(
  jobIds: string[],
  cancel: (jobId: string) => Promise<void>,
): Promise<{ cancelled: string[]; failed: { id: string; error: string }[] }> {
  const cancelled: string[] = [];
  const failed: { id: string; error: string }[] = [];
  for (const id of jobIds) {
    try {
      await cancel(id);
      cancelled.push(id);
    } catch (err) {
      failed.push({ id, error: err instanceof Error ? err.message : String(err) });
    }
  }
  return { cancelled, failed };
}
