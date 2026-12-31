/**
 * 高优先级任务等待超时后的抢占逻辑（3.8）：
 * 只抢占同命名空间、规格兼容且优先级严格更低的运行中任务，
 * 按“优先级最低 → 启动最晚（损失最小）”挑选受害者，取消后重新入队并留痕。
 */
import { inferState, transitionTaskRecord, type TaskRecord } from "./task-record.ts";

export const DEFAULT_PRIORITY = 0;

export function effectivePriority(priority?: number): number {
  if (typeof priority !== "number" || !Number.isFinite(priority)) return DEFAULT_PRIORITY;
  return Math.max(-20, Math.min(20, Math.trunc(priority)));
}

export type PreemptRequest = {
  jobId: string;
  namespace: string;
  priority?: number;
  label?: string;
  limit?: number;
  /** 战时/全舰紧急模式下允许跨命名空间抢占低优先级任务。 */
  crossNamespace?: boolean;
  /** 跨命名空间抢占时受保护的命名空间列表（不可被抢占，如核心维生/控台）。 */
  protectedNamespaces?: string[];
};

/** 挑出可被抢占的运行中低优先级任务。 */
export function pickPreemptVictims(
  incoming: PreemptRequest,
  candidates: TaskRecord[],
  limit = incoming.limit ?? 1,
): TaskRecord[] {
  if (limit <= 0) return [];
  const incomingPriority = effectivePriority(incoming.priority);
  const protectedSet = new Set(incoming.protectedNamespaces ?? []);
  const eligible = candidates.filter((row) => {
    if (row.id === incoming.jobId) return false;
    if (!incoming.crossNamespace && row.namespace !== incoming.namespace) return false;
    if (incoming.crossNamespace && protectedSet.has(row.namespace)) return false;
    if (row.requeuedAs) return false;
    if (inferState(row) !== "running") return false;
    if (incoming.label && row.label && row.label !== incoming.label) return false;
    return effectivePriority(row.priority) > incomingPriority;
  });

  eligible.sort((a, b) => {
    // 优先级数值越大表示优先级越低，优先被抢占
    const prioDiff = effectivePriority(b.priority) - effectivePriority(a.priority);
    if (prioDiff !== 0) return prioDiff;
    // 同等低优先级下，启动越晚损失越小，优先被抢占
    const startA = a.startedAt ?? a.submittedAt ?? 0;
    const startB = b.startedAt ?? b.submittedAt ?? 0;
    if (startA !== startB) return startB - startA;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });

  return eligible.slice(0, limit);
}

export type PreemptOutcome = {
  victimId: string;
  requeuedId?: string;
  reason: string;
};

export type PreemptDeps = {
  cancel(jobId: string, graceSec?: number): Promise<void>;
  saveRecord(record: TaskRecord): Promise<void>;
  requeue?: (victim: TaskRecord, nextCount: number) => Promise<string | null>;
  audit?: (entry: {
    action: string;
    target: string;
    ok: boolean;
    detail?: Record<string, unknown>;
    error?: string;
  }) => Promise<void>;
  now?: () => number;
};

/** 对选中的低优先级任务执行宽限期取消、写账并重新入队。 */
export async function executePreemption(
  deps: PreemptDeps,
  input: {
    incoming: PreemptRequest;
    victims: TaskRecord[];
    graceSec?: number;
  },
): Promise<PreemptOutcome[]> {
  const outcomes: PreemptOutcome[] = [];
  const now = deps.now ?? Date.now;
  for (const victim of input.victims) {
    const reason = `被高优先级任务 ${input.incoming.jobId}（priority=${effectivePriority(input.incoming.priority)}）抢占`;
    const nextCount = (victim.preemptedCount ?? 0) + 1;
    try {
      await deps.cancel(victim.id, input.graceSec);
      const requeuedId = deps.requeue ? (await deps.requeue(victim, nextCount)) ?? undefined : undefined;
      const base = transitionTaskRecord(victim, "cancelled", { now: now(), lastError: reason }) ?? {
        ...victim,
        state: "cancelled" as const,
        verified: false,
        lastError: reason,
        finishedAt: now(),
      };
      const updated: TaskRecord = {
        ...base,
        preemptedCount: nextCount,
        preemptedBy: input.incoming.jobId,
        preemptedReason: reason,
        ...(requeuedId ? { requeuedAs: requeuedId } : {}),
      };
      await deps.saveRecord(updated);
      await deps.audit?.({
        action: "task.preempt",
        target: `task/${victim.id}`,
        ok: true,
        detail: {
          by: input.incoming.jobId,
          victimPriority: effectivePriority(victim.priority),
          incomingPriority: effectivePriority(input.incoming.priority),
          preemptedCount: nextCount,
          ...(requeuedId ? { requeuedAs: requeuedId } : {}),
        },
      });
      outcomes.push({ victimId: victim.id, requeuedId, reason });
    } catch (err) {
      await deps.audit?.({
        action: "task.preempt",
        target: `task/${victim.id}`,
        ok: false,
        error: err instanceof Error ? err.message : String(err),
        detail: { by: input.incoming.jobId },
      });
    }
  }
  return outcomes;
}
