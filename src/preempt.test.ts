import { describe, expect, test } from "bun:test";
import { buildTaskRecord, jobOutputKeys, type TaskRecord } from "./task-record.ts";
import { executePreemption, pickPreemptVictims } from "./preempt.ts";

function makeRunning(id: string, opts: { priority?: number; startedAt?: number; label?: string; namespace?: string; state?: TaskRecord["state"]; requeuedAs?: string } = {}): TaskRecord {
  const base = buildTaskRecord({
    id,
    program: "work",
    namespace: opts.namespace ?? "mos",
    priority: opts.priority,
    label: opts.label ?? "mos.cap.native.linux.amd64.8.16384.1",
    outputs: jobOutputKeys(opts.namespace ?? "mos", id),
    now: opts.startedAt ?? 1000,
  });
  return {
    ...base,
    state: opts.state ?? "running",
    startedAt: opts.startedAt ?? 1000,
    ...(opts.requeuedAs ? { requeuedAs: opts.requeuedAs } : {}),
  };
}

describe("高优先级抢占", () => {
  test("只选同命名空间、同规格且优先级严格更低的运行中任务，按最低优先级和最晚启动排序", () => {
    const candidates = [
      makeRunning("same-prio", { priority: -5, startedAt: 5000 }),
      makeRunning("higher-prio", { priority: -10, startedAt: 6000 }),
      makeRunning("low-old", { priority: 5, startedAt: 1000 }),
      makeRunning("low-new", { priority: 5, startedAt: 4000 }),
      makeRunning("lowest", { priority: 10, startedAt: 2000 }),
      makeRunning("other-ns", { priority: 15, namespace: "team-b", startedAt: 9000 }),
      makeRunning("other-spec", { priority: 15, label: "mos.cap.native.linux.amd64.4.8192.0", startedAt: 9000 }),
      makeRunning("done", { priority: 20, state: "succeeded", startedAt: 9000 }),
      makeRunning("already-requeued", { priority: 20, requeuedAs: "job-next" }),
    ];

    const victims = pickPreemptVictims(
      { jobId: "high-1", namespace: "mos", priority: -5, label: "mos.cap.native.linux.amd64.8.16384.1" },
      candidates,
      2,
    );
    expect(victims.map((v) => v.id)).toEqual(["lowest", "low-new"]);
  });

  test("执行抢占：宽限期取消、重入队、记录被抢占次数与原因并写审计", async () => {
    const victim = makeRunning("low-1", { priority: 10, startedAt: 2000 });
    const cancelled: { id: string; grace?: number }[] = [];
    const saved: TaskRecord[] = [];
    const audits: { action: string; target: string; ok: boolean; detail?: Record<string, unknown> }[] = [];

    const outcomes = await executePreemption(
      {
        cancel: async (id, grace) => { cancelled.push({ id, grace }); },
        saveRecord: async (rec) => { saved.push(rec); },
        requeue: async (_v, nextCount) => `requeued-${nextCount}`,
        audit: async (entry) => { audits.push(entry); },
        now: () => 5000,
      },
      {
        incoming: { jobId: "high-1", namespace: "mos", priority: -10, label: victim.label },
        victims: [victim],
        graceSec: 15,
      },
    );

    expect(cancelled).toEqual([{ id: "low-1", grace: 15 }]);
    expect(outcomes).toHaveLength(1);
    expect(outcomes[0].requeuedId).toBe("requeued-1");
    expect(saved[0].state).toBe("cancelled");
    expect(saved[0].preemptedCount).toBe(1);
    expect(saved[0].preemptedBy).toBe("high-1");
    expect(saved[0].requeuedAs).toBe("requeued-1");
    expect(audits[0].action).toBe("task.preempt");
    expect(audits[0].ok).toBe(true);
  });
});
